import { createServer, type AddressInfo } from 'node:net';
import { MessageType } from '@hocuspocus/server';
import * as encoding from 'lib0/encoding';
import type WebSocket from 'ws';

/** TEST-ONLY: a bare collab socket, and the messages a client without the provider would send. */

/** A sync frame for `documentName` carrying `bytes` of payload. */
export function syncFrame(documentName: string, bytes: number): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, documentName);
  encoding.writeVarUint(encoder, MessageType.Sync);
  encoding.writeVarUint8Array(encoder, new Uint8Array(bytes));
  return encoding.toUint8Array(encoder);
}

export function authFrame(documentName: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, documentName);
  encoding.writeVarUint(encoder, MessageType.Auth);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarString(encoder, 'dev');
  return encoding.toUint8Array(encoder);
}

/** The first sync step of a client that has nothing yet: an empty state vector. */
export function syncRequestFrame(documentName: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, documentName);
  encoding.writeVarUint(encoder, MessageType.Sync);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarUint8Array(encoder, new Uint8Array([0]));
  return encoding.toUint8Array(encoder);
}

export function queryFrame(documentName: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, documentName);
  encoding.writeVarUint(encoder, MessageType.QueryAwareness);
  return encoding.toUint8Array(encoder);
}

export async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** 'open', or the HTTP status the upgrade was refused with. */
export function upgradeOutcome(socket: WebSocket): Promise<'open' | number> {
  return new Promise((resolve) => {
    socket.on('open', () => resolve('open'));
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
  });
}

export function closed(socket: WebSocket): Promise<void> {
  return new Promise((resolve) => socket.on('close', () => resolve()));
}
