import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type {
  connectedPayload,
  Hocuspocus,
  onAuthenticatePayload,
  onUpgradePayload,
  WebSocketLike,
} from '@hocuspocus/server';
import { ipKeyGenerator } from 'express-rate-limit';
import { WebSocketServer, type WebSocket } from 'ws';
import { CollabSocketBudget, MAX_FRAME_BYTES } from './collab-socket-budget.js';
import { clientIp, readTrustedProxyHops } from './middleware/client-ip.js';

// Sockets one address may have open that have not joined a document yet.
// Joining takes well under a second and gives the place back, so an office
// reconnecting after a deploy fits; a refused client retries with backoff.
const MAX_WAITING_SOCKETS_PER_IP = 50;
// The same, counting the sockets that were refused a document and stay open.
const MAX_UNJOINED_SOCKETS_PER_IP = 500;

// Node cuts small Buffers from shared 8 KB blocks, and an answer of a few bytes that a
// client leaves unread would keep a whole block. On its own it costs what is counted for it.
Buffer.poolSize = 0;

/**
 * The way into the collab server. Hocuspocus authenticates per document, after
 * the socket is open, and until then keeps whatever the socket sends; its own
 * upgrade handler offers no way to limit that. This takes the upgrade over
 * (onUpgrade), so each socket carries a CollabSocketBudget and each address
 * has a limited number of sockets that have not joined a document. The hooks
 * it returns go to the Server; `authenticate` is that server's sign-in.
 */
export function createCollabGate<Context>(
  authenticate: (payload: onAuthenticatePayload<Context>) => Promise<Context>
) {
  const trustedHops = readTrustedProxyHops();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    handleProtocols: () => false,
    // The budget answers pings: `ws` would do it without looking at what is still unread.
    autoPong: false,
  });
  // By the Request each socket is handed to Hocuspocus with, which every hook gets back.
  const budgets = new WeakMap<Request, CollabSocketBudget>();
  const waiting = new CountByIp();
  const unjoined = new CountByIp();

  function accept(
    hocuspocus: Hocuspocus<Context>,
    req: IncomingMessage,
    socket: Socket,
    head: Buffer
  ): void {
    // A request target can also be `*` or a full URL; every Chord client sends a path.
    if (!req.url?.startsWith('/')) {
      refuse(socket, '400 Bad Request');
      return;
    }
    const request = new Request(`http://collab${req.url}`);
    const ip = ipKeyGenerator(clientIp(req, trustedHops));
    if (
      waiting.of(ip) >= MAX_WAITING_SOCKETS_PER_IP ||
      unjoined.of(ip) >= MAX_UNJOINED_SOCKETS_PER_IP
    ) {
      refuse(socket, '429 Too Many Requests');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const budget = new CollabSocketBudget(ws, socket, {
        notWaiting: waiting.add(ip),
        joinedOrClosed: unjoined.add(ip),
      });
      budgets.set(request, budget);
      const connection = hocuspocus.handleConnection(limitUnread(ws, budget), request);
      ws.on('message', (data) => {
        // `ws` hands a message over as one Buffer unless binaryType is changed.
        const frame = data as Buffer;
        if (budget.admits(frame)) connection.handleMessage(frame);
      });
      ws.on('ping', (payload) => budget.pong(payload));
      ws.on('error', (err) => console.error('[hocuspocus] socket error:', err.message));
      ws.on('close', (code, reason) => {
        budget.socketClosed();
        connection.handleClose({ code, reason: reason.toString() });
      });
    });
  }

  return {
    async onUpgrade({ request, socket, head, instance }: onUpgradePayload): Promise<void> {
      accept(instance as Hocuspocus<Context>, request, socket, head);
      // How a Hocuspocus hook says it handled the upgrade itself.
      return Promise.reject(null);
    },

    async onAuthenticate(payload: onAuthenticatePayload<Context>): Promise<Context> {
      const budget = budgets.get(payload.request)!;
      try {
        const context = await authenticate(payload);
        budget.signedIn(payload.documentName);
        return context;
      } catch (err) {
        budget.refusedSignIn();
        throw err;
      }
    },

    async connected({ connection }: connectedPayload<Context>): Promise<void> {
      budgets.get(connection.request)!.documentJoined(connection);
    },
  };
}

/** The socket as Hocuspocus sees it: it sends without looking at what is still unread. */
function limitUnread(ws: WebSocket, budget: CollabSocketBudget): WebSocketLike {
  return {
    get readyState() {
      return ws.readyState;
    },
    send: (message: Uint8Array) => budget.send(message),
    close: (code, reason) => ws.close(code, reason),
  };
}

class CountByIp {
  private readonly counts = new Map<string, number>();

  of(ip: string): number {
    return this.counts.get(ip) ?? 0;
  }

  /** Counts one socket; the returned function takes it off again, once. */
  add(ip: string): () => void {
    this.counts.set(ip, this.of(ip) + 1);
    let counted = true;
    return () => {
      if (!counted) return;
      counted = false;
      const left = this.of(ip) - 1;
      if (left === 0) this.counts.delete(ip);
      else this.counts.set(ip, left);
    };
  }
}

function refuse(socket: Socket, status: string): void {
  socket.on('error', () => socket.destroy());
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}
