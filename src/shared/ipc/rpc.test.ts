import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRPCController, registerRPCRouter } from './rpc';

/**
 * What a procedure's handler is given, driven through the registration main
 * uses. The bug this catches: a value the types forbid reaching a handler
 * because it arrived over IPC, or a call the types allow being refused.
 */
type Listener = Parameters<IpcMain['handle']>[1];

function serve() {
  const received: unknown[][] = [];
  const record = (...args: unknown[]) => received.push(args);
  const files = createRPCController(
    {
      list: (id: string, options?: { filter?: string; recursive?: boolean }) => record(id, options),
      refresh: () => record(),
    },
    {
      list: z.tuple([
        z.string(),
        z
          .strictObject({ filter: z.string().optional(), recursive: z.boolean().optional() })
          .optional(),
      ]),
      refresh: z.tuple([]),
    }
  );
  const listeners = new Map<string, Listener>();
  registerRPCRouter(
    { files },
    { handle: (channel, listener) => void listeners.set(channel, listener) },
    () => {}
  );
  const call = async (channel: string, ...args: unknown[]): Promise<unknown> =>
    listeners.get(channel)!({} as IpcMainInvokeEvent, ...args);
  return { call, received };
}

describe('a controller with argument schemas', () => {
  it.each([
    ['a wrong type inside an object', ['w', { filter: { $ne: '' } }], 'argument 1.filter'],
    ['a property the procedure does not take', ['w', { depth: 3 }], 'depth'],
    ['a missing argument', [], 'Too small'],
    ['an argument too many', ['w', {}, 'x'], 'Too big'],
  ])('refuses %s before the handler runs', async (_what, args, named) => {
    const { call, received } = serve();
    await expect(call('files.list', ...args)).rejects.toThrow(named);
    expect(received).toEqual([]);
  });

  it('passes the arguments through when they fit, optional ones left out or undefined', async () => {
    const { call, received } = serve();
    await call('files.list', 'w');
    await call('files.list', 'w', { filter: undefined, recursive: true });
    await call('files.refresh');
    expect(received).toEqual([['w', undefined], ['w', { filter: undefined, recursive: true }], []]);
  });
});
