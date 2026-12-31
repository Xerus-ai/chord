import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { ROOT, WITHOUT_TYPES } from './_testing/lint-config';

// The repository's own eslint.config.ts, so a block that replaces or drops a rule fails here.
const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: 'eslint.config.ts',
  overrideConfig: [WITHOUT_TYPES],
});

async function lint(file: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: file });
  const fatal = result.messages.find((m) => m.fatal);
  if (fatal) throw new Error(`${file} does not parse: ${fatal.message}`);
  return result.messages;
}

/** The lines of `code` that `rule` reports as an error. */
async function errorLines(rule: string, file: string, code: string): Promise<number[]> {
  const messages = await lint(file, code);
  return messages.filter((m) => m.ruleId === rule && m.severity === 2).map((m) => m.line);
}

const RENDERER = 'src/renderer/features/lanes/lane-list.ts';

describe('chord/process-boundary', () => {
  const errors = (file: string, code: string) => errorLines('chord/process-boundary', file, code);

  it.each([
    ['static import', "import { a } from '@main/core/git/service';"],
    ['type-only import', "import type { A } from '@main/db/schema';"],
    ['inline type import', "import { type A } from '@main/db/schema';"],
    ['side-effect import', "import '@main/rpc';"],
    ['re-export', "export { a } from '@main/rpc';"],
    ['type re-export', "export type { A } from '@main/rpc';"],
    ['export all', "export * from '@main/rpc';"],
    ['dynamic import', "export const load = () => import('@main/rpc');"],
    ['dynamic template import', 'export const load = (n: string) => import(`@main/core/${n}`);'],
    ['import type expression', "export type A = import('@main/rpc').RpcRouter;"],
    ['relative path', "import { a } from '../../../main/rpc';"],
    ['relative path through the source root', "import { a } from '../../../../src/main/rpc';"],
    ['the folder itself', "import '../../../main';"],
    ['@/ alias', "import { a } from '@/main/rpc';"],
    ['@root/ alias', "import { a } from '@root/src/main/rpc';"],
    ['alias that climbs out of its folder', "import { a } from '@shared/../main/rpc';"],
  ])('refuses src/main in the renderer: %s', async (_form, code) => {
    expect(await errors(RENDERER, code)).toEqual([1]);
  });

  it.each([
    ['a renderer test', 'src/renderer/tests/lane-list.test.ts', '@main/rpc'],
    ['a renderer component', 'src/renderer/features/lanes/lane-list.tsx', '@main/rpc'],
    ['preload', 'src/preload/index.ts', '../main/rpc'],
    ['main -> renderer', 'src/main/core/git/service.ts', '@renderer/lib/ipc'],
    ['shared -> main', 'src/shared/lanes.ts', '@main/rpc'],
    ['shared -> renderer', 'src/shared/lanes.ts', '../renderer/lib/ipc'],
    ['shared -> preload', 'src/shared/lanes.ts', '../preload/index'],
  ])('refuses %s', async (_direction, file, source) => {
    expect(await errors(file, `import { a } from '${source}';`)).toEqual([1]);
  });

  it.each([
    ['the renderer', RENDERER, '@renderer/lib/ipc'],
    ['shared code from the renderer', RENDERER, '@shared/lanes'],
    ['a renderer folder named main', RENDERER, '../main/pane'],
    ['a name that starts with main', RENDERER, '../../../main-window/size'],
    ['a package', RENDERER, 'react'],
    ['main from main', 'src/main/core/git/service.ts', '@main/rpc'],
    ['shared code from main', 'src/main/core/git/service.ts', '@shared/lanes'],
    ['shared from shared', 'src/shared/lanes.ts', './result'],
  ])('allows %s', async (_what, file, source) => {
    expect(await errors(file, `import { a } from '${source}';`)).toEqual([]);
  });

  it('says where the code goes instead', async () => {
    const [message] = await lint(RENDERER, "import '@main/rpc';");
    expect(message.message).toContain('move shared types to src/shared/, call main through RPC');
  });
});

describe('chord/no-silent-catch', () => {
  const errors = (file: string, code: string) => errorLines('chord/no-silent-catch', file, code);
  const inTry = (body: string) => `export function f() {\n  try {\n    g();\n  } ${body}\n}\n`;
  const FILES = [
    'src/main/core/git/service.ts',
    'src/main/core/git/service.test.ts',
    'src/renderer/features/lanes/lane-list.tsx',
    'server/src/routes/lanes.ts',
    'server/src/routes/lanes.test.ts',
    'src/preload/index.ts',
    'src/shared/lanes.ts',
    'src/test/lane-list.test.ts',
    'packages/protocol/src/lanes.ts',
  ];

  it.each(FILES)('covers %s', async (file) => {
    expect(await errors(file, inTry('catch {}'))).toEqual([4]);
    expect(await errors(file, 'p.catch(() => {});')).toEqual([1]);
  });

  it.each([
    'catch {}',
    'catch (e) {}',
    'catch { /* the file may be gone */ }',
    'catch { ; }',
    'catch { return; }',
    'catch { return null; }',
    'catch { return undefined; }',
    'catch { return void 0; }',
    'catch { return false; }',
    'catch { return -1; }',
    "catch { return ''; }",
    'catch { return ``; }',
    'catch { return []; }',
    'catch { return [] as string[]; }',
    'catch { return <string[]>[]; }',
    'catch { return null!; }',
    'catch { return {}; }',
    "catch { return { ok: false, items: [], why: 'none' } satisfies R; }",
    'catch { /* no file yet */ return null; }',
  ])('refuses %s', async (body) => {
    expect(await errors(FILES[0], inTry(body))).toEqual([4]);
  });

  it.each(['continue', 'break'])('refuses a catch that only does %s', async (jump) => {
    const code = `for (const x of xs) {\n  try {\n    g(x);\n  } catch { ${jump}; }\n}`;
    expect(await errors(FILES[0], code)).toEqual([4]);
  });

  it.each([
    'p.catch(() => {});',
    'p.catch(() => { /* best effort */ });',
    'p.catch((e) => null);',
    'p.catch(() => undefined);',
    'p.catch(() => []);',
    'p.catch(() => ({}));',
    'p.catch(() => false);',
    "p.catch(() => { return ''; });",
    'p.catch(function () {});',
    'p.catch(async () => {});',
    'p?.catch(() => {});',
    'void p.then(g).catch(() => {});',
  ])('refuses %s', async (code) => {
    expect(await errors(FILES[0], code)).toEqual([1]);
  });

  it.each([
    inTry('catch (e) { throw new Error("no lane", { cause: e }); }'),
    inTry('catch (e) { if (e.code !== "ENOENT") throw e; return null; }'),
    inTry('catch (e) { log.warn("no lane", e); return null; }'),
    inTry('catch (e) { return err(e); }'),
    inTry('catch (e) { return { ok: false, why: String(e) }; }'),
    inTry('catch (e) { return [e]; }'),
    inTry('catch (e) { return `no lane: ${e}`; }'),
    inTry('catch (e) { return e!; }'),
    inTry('catch (e) { return e as Error; }'),
    inTry('catch (e) { return !isMissing(e); }'),
    inTry('catch (e) { return { ...e }; }'),
    inTry('catch (e) { log.warn("no lane", e); }'),
    // A limit of the rule, not approved code: a default held in a name still hides the error.
    inTry('catch { return fallback; }'),
    inTry('finally {}'),
    'p.catch((e) => log.warn("no lane", e));',
    'p.catch((e) => { if (e.code !== "ENOENT") throw e; return null; });',
    'p.catch((e) => [e]);',
    'p.catch(onError);',
    // A zod default, not an error handler.
    'export const s = z.string().nullable().catch(null);',
    'p.then(() => null);',
  ])('allows %s', async (code) => {
    expect(await errors(FILES[0], code)).toEqual([]);
  });

  it('says what to do instead', async () => {
    const [message] = await lint(FILES[0], 'p.catch(() => {});');
    expect(message.message).toContain('handle the expected error and rethrow the rest');
  });
});

describe('the bans the two rules sit beside', () => {
  // Spelled in two parts: the bans read this file too.
  const rawSize = ['text', 'sm'].join('-');
  const code = [
    'export const A = () => <div className="bg-[#161718]" />;',
    'export const B = () => <div className={`p-2 ${"text-[#abcdef]"}`} />;',
    `export const C = () => <div className="${rawSize}" />;`,
    'export const D = () => <div className="text-list-row" />;',
    'export const E = () => <div className="bg-surface-raised text-body" />;',
  ].join('\n');

  it.each([
    ['src/main/core/git/page.tsx', [1, 2]],
    ['src/renderer/features/lanes/lane-list.tsx', [1, 2, 3, 4]],
    ['src/renderer/features/app-sidebar/row.tsx', [1, 2, 3]],
    ['src/renderer/tests/lane-list.test.tsx', [1, 2, 3]],
  ])('still fire in %s', async (file, lines) => {
    expect([...new Set(await errorLines('no-restricted-syntax', file, code))]).toEqual(lines);
  });
});
