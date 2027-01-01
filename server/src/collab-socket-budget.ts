import type { Socket } from 'node:net';
import { IncomingMessage, MessageType, type Connection } from '@hocuspocus/server';
import type { WebSocket } from 'ws';
import { createWsRateLimiter } from './middleware/rate-limit.js';

// The largest single message: a whole document with its embedded pictures, on
// a first sync. The same ceiling a version upload has (json-body-parsers.ts).
// A client with more unsynced content than this cannot sync it.
export const MAX_FRAME_BYTES = 20 * 1024 * 1024;

// What may wait for a client to read it, on top of the largest message sent to it
// so far: a whole document, of any size, takes a slow connection a while to read.
const MAX_UNREAD_BYTES = 2 * MAX_FRAME_BYTES;
// What a waiting message costs on top of its bytes, about: an empty one is not free.
const WAITING_MESSAGE_BYTES = 512;

interface Allowance {
  bytes: number;
  frames: number;
}

// Before sign-in is answered a client sends its token, a state vector, its
// cursor and what is typed meanwhile. One that goes over (a large local copy
// replayed while its token is fetched) reconnects and sends it after signing in.
const BEFORE_SIGN_IN: Allowance = { bytes: 1024 * 1024, frames: 200 };
// Once signed in, a client sends its local copy and every offline edit at once,
// while the server still loads the document.
const WHILE_LOADING: Allowance = { bytes: MAX_FRAME_BYTES, frames: 10_000 };
// Under this, a refused socket costs next to nothing and gives its place back.
const REFUSED_BYTES = 64 * 1024;
// How long a socket may stay open with no document: before its first, and after its last.
const NO_DOCUMENT_TIMEOUT_MS = 60_000;

// Far above live editing (a frame per keystroke and per cursor move), and room
// for a document full of pictures; only a socket over it for three seconds
// running is closed.
const RATE_LIMITS = { maxMessages: 500, maxBytes: 40 * 1024 * 1024 };
const TOO_MUCH = 'too much sent before joining the document';

/** What a socket has sent for documents it has not joined, against what it may. */
class Spending {
  private bytes = 0;
  private frames = 0;

  constructor(private readonly allowance: Allowance) {}

  add(frameBytes: number): boolean {
    this.bytes += frameBytes;
    this.frames += 1;
    return this.bytes <= this.allowance.bytes && this.frames <= this.allowance.frames;
  }
}

/**
 * What one collab socket may make the server hold. Hocuspocus queues every
 * frame for a document the socket has not joined (joined = signed in to and
 * loaded), so those frames share allowances that last the life of the socket.
 * Until the first sign-in the raw bytes count too: a frame still arriving
 * takes memory before it is a message. What the socket does not read is held
 * too, for as long as it is open, so that has a limit of its own.
 *
 * Every limit here is one socket's. What all the joined sockets of one user
 * hold together has none yet (devstation-zb8y.13).
 */
export class CollabSocketBudget {
  /** Documents signed in to and still loading. */
  private readonly loading = new Set<string>();
  /** Addresses a sign-in was sent for: only their frames will ever be handled. */
  private readonly asked = new Set<string>();
  private readonly joined = new Set<string>();
  private readonly beforeSignIn = new Spending(BEFORE_SIGN_IN);
  private readonly whileLoading = new Spending(WHILE_LOADING);
  private readonly rateLimiter = createWsRateLimiter(Date.now, RATE_LIMITS);
  private noDocumentTimer: NodeJS.Timeout | undefined;
  private rawBytes = 0;
  private rawBytesLimit = BEFORE_SIGN_IN.bytes;
  private waitingMessages = 0;
  private largestMessage = 0;
  private closing = false;
  private closed = false;

  constructor(
    private readonly ws: WebSocket,
    private readonly socket: Socket,
    /** Take the socket off its address's counts; each may be called again. */
    private readonly uncount: { notWaiting: () => void; joinedOrClosed: () => void }
  ) {
    socket.on('data', this.countRawBytes);
    this.expectDocument();
  }

  /** Whether Hocuspocus may have this frame; the socket is closed when it may not. */
  admits(frame: Uint8Array): boolean {
    if (this.closing) return false;
    if (this.rateLimiter.consume(frame.byteLength) === 'terminate') {
      this.refuse('rate limit exceeded');
      return false;
    }
    const header = readHeader(frame);
    if (header === null) {
      this.refuse('unreadable frame');
      return false;
    }
    const { address, isSignIn } = header;
    // Hocuspocus's own routing: `name\0session` falls back to the plain name.
    const documentName = address.split('\0')[0]!;
    if (this.joined.has(address) || this.joined.has(documentName)) return true;

    if (isSignIn) this.asked.add(address);
    const isLoading = this.loading.has(documentName) && this.asked.has(address);
    const spending = isLoading ? this.whileLoading : this.beforeSignIn;
    if (spending.add(frame.byteLength)) return true;
    this.refuse(TOO_MUCH);
    return false;
  }

  /** Sends to the client, or drops it when too much is waiting for it already. */
  send(message: Uint8Array): void {
    if (this.queues(message)) this.ws.send(message, this.messageTaken);
  }

  /** Answers a ping, which no rate limit counts, under the same limit. */
  pong(payload: Uint8Array): void {
    // Copied: `ws` hands over a view that keeps the whole network chunk it arrived in.
    if (this.queues(payload)) this.ws.pong(new Uint8Array(payload), false, this.messageTaken);
  }

  signedIn(documentName: string): void {
    this.loading.add(documentName);
    this.socket.off('data', this.countRawBytes);
  }

  /**
   * A refused client keeps its socket open. It must not keep its place too, or
   * enough of them would shut out everyone else at their address.
   */
  refusedSignIn(): void {
    if (this.loading.size > 0 || this.rawBytes > REFUSED_BYTES) return;
    this.rawBytesLimit = REFUSED_BYTES;
    this.uncount.notWaiting();
  }

  documentJoined(connection: Connection): void {
    // Closed again before this hook ran: Hocuspocus queues its frames once more.
    if (!connection.document.hasConnection(connection)) return;
    // The key Hocuspocus routes by. `messageAddress` drops an empty session id,
    // which would name a document whose frames are still queued.
    const { document, sessionId } = connection;
    const address = sessionId === null ? document.name : `${document.name}\0${sessionId}`;
    this.joined.add(address);
    this.loading.delete(document.name);
    this.asked.delete(address);
    connection.onClose(() => {
      this.joined.delete(address);
      // What the client has not read is held for as long as its socket is open.
      if (this.joined.size === 0 && !this.closed) this.expectDocument();
    });
    this.release();
  }

  /** The socket is gone, and its documents close after it. */
  socketClosed(): void {
    this.closed = true;
    this.release();
  }

  private expectDocument(): void {
    clearTimeout(this.noDocumentTimer);
    this.noDocumentTimer = setTimeout(
      () => this.refuse('no document open'),
      NO_DOCUMENT_TIMEOUT_MS
    );
    this.noDocumentTimer.unref();
  }

  /** The socket joined a document or closed: nothing about it is waiting any more. */
  private release(): void {
    clearTimeout(this.noDocumentTimer);
    this.socket.off('data', this.countRawBytes);
    this.uncount.notWaiting();
    this.uncount.joinedOrClosed();
  }

  /** Counts one more message for the client; a dropped client reconnects and syncs what it missed. */
  private queues(message: Uint8Array): boolean {
    const waiting = this.ws.bufferedAmount + this.waitingMessages * WAITING_MESSAGE_BYTES;
    if (waiting > MAX_UNREAD_BYTES + this.largestMessage) {
      // A closing handshake would wait behind everything the client is not reading.
      this.refuse('too much left unread');
      this.ws.terminate();
      return false;
    }
    this.waitingMessages += 1;
    this.largestMessage = Math.max(this.largestMessage, message.byteLength);
    return true;
  }

  private readonly messageTaken = (): void => {
    this.waitingMessages -= 1;
  };

  private readonly countRawBytes = (chunk: Buffer): void => {
    this.rawBytes += chunk.byteLength;
    if (this.rawBytes <= this.rawBytesLimit) return;
    // Mid-frame there is no point in a closing handshake: it would keep reading.
    this.refuse(TOO_MUCH);
    this.ws.terminate();
  };

  private refuse(reason: string): void {
    if (this.closing) return;
    this.closing = true;
    console.warn(`[hocuspocus] closing a socket: ${reason}`);
    this.ws.close(1008, reason);
  }
}

/** What a frame is for; null when it cannot be decoded, which Hocuspocus could not do either. */
function readHeader(frame: Uint8Array): { address: string; isSignIn: boolean } | null {
  try {
    const message = new IncomingMessage(frame);
    const address = message.readVarString();
    return { address, isSignIn: message.readVarUint() === MessageType.Auth };
  } catch {
    return null;
  }
}
