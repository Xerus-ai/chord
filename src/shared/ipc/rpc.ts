import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ProcedureMap = Record<string, (...args: any[]) => unknown>;

/** One schema per procedure, for the procedure's whole argument list (`z.tuple`). */
export type ArgSchemas<T extends ProcedureMap> = {
  [K in keyof T]: z.ZodType<Parameters<T[K]>>;
};

const argSchemasOf = new WeakMap<ProcedureMap, Record<string, z.ZodType<unknown[]>>>();

/**
 * With `argSchemas`, a call over IPC is parsed before its handler runs, and one
 * whose arguments do not fit is refused, naming the argument: the renderer's
 * TypeScript types are no check in main. A caller inside main has the types.
 *
 * Write object arguments as `z.strictObject`: a key the schema does not name is
 * then an error. `z.object` would drop it, and a schema that forgot an optional
 * property would lose the caller's value without a word.
 */
export function createRPCController<T extends ProcedureMap>(
  handlers: T,
  argSchemas?: ArgSchemas<NoInfer<T>>
): T {
  if (argSchemas) argSchemasOf.set(handlers, argSchemas);
  return handlers;
}

function parseArgs(channel: string, schema: z.ZodType<unknown[]>, args: unknown[]): unknown[] {
  const parsed = schema.safeParse(args);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map(
    (i) => `${i.path.length ? `argument ${i.path.join('.')}` : 'argument list'}: ${i.message}`
  );
  throw new Error(`${channel} was called with invalid arguments: ${issues.join('; ')}`);
}

type RouterMap = Record<string, ProcedureMap>;

export function createRPCRouter<T extends RouterMap>(routers: T): T {
  return routers;
}

/**
 * Serves every procedure on `<namespace>.<procedure>`. `assertSender` runs
 * before each call and throws when the calling frame may not call main.
 */
export function registerRPCRouter(
  router: RouterMap,
  ipcMain: Pick<IpcMain, 'handle'>,
  assertSender: (event: IpcMainInvokeEvent) => void
): void {
  for (const [ns, handlers] of Object.entries(router)) {
    const schemas = argSchemasOf.get(handlers);
    for (const [key, fn] of Object.entries(handlers)) {
      const channel = `${ns}.${key}`;
      ipcMain.handle(channel, (event, ...args: unknown[]) => {
        assertSender(event);
        return fn(...(schemas ? parseArgs(channel, schemas[key]!, args) : args));
      });
    }
  }
}

type IpcClient<R extends RouterMap> = {
  [NS in keyof R]: {
    [P in keyof R[NS]]: R[NS][P] extends (...args: infer A) => infer Ret
      ? (...args: A) => Promise<Awaited<Ret>>
      : never;
  };
};

export function createRPCClient<Router extends RouterMap>(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
): IpcClient<Router> {
  return new Proxy(
    {},
    {
      get(_, ns: string) {
        if (typeof ns !== 'string' || ns === 'then') return undefined;
        return new Proxy(
          {},
          {
            get(_, procedure: string) {
              if (typeof procedure !== 'string' || procedure === 'then') return undefined;
              return (...args: unknown[]) => invoke(`${ns}.${procedure}`, ...args);
            },
          }
        );
      },
    }
  ) as IpcClient<Router>;
}
