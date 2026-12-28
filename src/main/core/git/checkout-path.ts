import path from 'node:path';
import type { IExecutionContext } from '@main/core/execution-context/types';
import { isPathInside } from '@main/utils/path-containment';

/** Refuses a path that leaves the checkout `ctx` runs in, by the path rules of its host. */
export function assertInsideCheckout(
  ctx: Pick<IExecutionContext, 'root' | 'supportsLocalSpawn'>,
  filePath: string
): void {
  const rules = ctx.supportsLocalSpawn ? path : path.posix;
  const root = rules.resolve(ctx.root ?? '');
  const platform = ctx.supportsLocalSpawn ? process.platform : 'linux';
  if (!isPathInside(root, rules.resolve(root, filePath), platform)) {
    throw new Error(`path resolves outside the repo: ${filePath}`);
  }
}
