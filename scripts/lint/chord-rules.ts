import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ESLint, Rule } from 'eslint';

/**
 * Chord's own lint rules, the `chord` plugin of eslint.config.ts. Each is a rule of its own, not a
 * `no-restricted-syntax` entry: eslint-suppressions.json counts recorded violations per file and
 * rule, so two bans under one rule would hide each other's new violations.
 */

const TSCONFIG = path.join(import.meta.dirname, '..', '..', 'tsconfig.json');
// ESLint lists a file's recorded violations with a new one, and all of them after a rename.
const RECORDED =
  'Any violation recorded for this file in eslint-suppressions.json is listed too; for a renamed file, move its entry there to the new path.';

/** tsconfig's `paths` as [prefix, folder], e.g. ['@main/', './src/main/']. */
const aliases = Object.entries<string[]>(
  JSON.parse(readFileSync(TSCONFIG, 'utf8')).compilerOptions.paths
).map(([alias, [target]]) => [alias.replace(/\*$/, ''), target.replace(/\*$/, '')]);

// The Electron process boundary. The project's quality scorecard measures the same directions: change
// both together.
const BOUNDARIES = [
  {
    from: /^src\/(renderer|preload)\//,
    to: /^src\/main(\/|$)/,
    message:
      'The renderer and preload must not import from src/main/, types included: move shared types to src/shared/, call main through RPC.',
  },
  {
    from: /^src\/main\//,
    to: /^src\/renderer(\/|$)/,
    message: 'src/main/ must not import from src/renderer/: move shared code to src/shared/.',
  },
  {
    from: /^src\/shared\//,
    to: /^src\/(main|renderer|preload)(\/|$)/,
    message:
      'src/shared/ must not import from src/main/, src/renderer/ or src/preload/, since every process loads it: move what it needs into src/shared/.',
  },
];

type Node = { type: string; [key: string]: unknown };

/** The text of a string or the fixed start of a template, which is where a path names its process. */
function specifierOf(source: Node | null | undefined): string | null {
  if (source?.type === 'Literal' && typeof source.value === 'string') return source.value;
  if (source?.type === 'TemplateLiteral') {
    const [start] = source.quasis as { value: { cooked: string } }[];
    return start.value.cooked;
  }
  return null;
}

/** The imported path from the repository root, or null for a package. */
function resolveImport(specifier: string, folder: string): string | null {
  if (specifier.startsWith('.')) return path.posix.join(folder, specifier);
  const alias = aliases.find(([prefix]) => specifier.startsWith(prefix));
  return alias ? path.posix.join(alias[1], specifier.slice(alias[0].length)) : null;
}

const processBoundary: Rule.RuleModule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const file = path.relative(context.cwd, context.filename).split(path.sep).join('/');
    const boundaries = BOUNDARIES.filter(({ from }) => from.test(file));

    function check(node: unknown) {
      const specifier = specifierOf((node as Node).source as Node | null);
      const target = specifier && resolveImport(specifier, path.posix.dirname(file));
      const crossed = target && boundaries.find(({ to }) => to.test(target));
      if (crossed)
        context.report({ node: node as Rule.Node, message: `${crossed.message} ${RECORDED}` });
    }

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      TSImportType: check,
    };
  },
};

/** A value written out in the code, so it carries nothing of the error. */
function isLiteral(node: Node): boolean {
  switch (node.type) {
    case 'Literal':
      return true;
    case 'Identifier':
      return node.name === 'undefined';
    case 'TemplateLiteral':
      return (node.expressions as Node[]).length === 0;
    case 'UnaryExpression':
      return isLiteral(node.argument as Node);
    case 'ArrayExpression':
      return (node.elements as (Node | null)[]).every((e) => e === null || isLiteral(e));
    case 'ObjectExpression':
      return (node.properties as Node[]).every(
        (p) => p.type === 'Property' && isLiteral(p.value as Node)
      );
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSTypeAssertion':
    case 'TSNonNullExpression':
      return isLiteral(node.expression as Node);
    default:
      return false;
  }
}

/** A block that does nothing, only skips on in a loop, or only returns nothing or a literal. */
function isSilent(block: Node): boolean {
  const statements = (block.body as Node[]).filter((s) => s.type !== 'EmptyStatement');
  if (statements.length === 0) return true;
  const [only] = statements;
  if (statements.length > 1) return false;
  if (only.type === 'ContinueStatement' || only.type === 'BreakStatement') return true;
  if (only.type !== 'ReturnStatement') return false;
  return only.argument === null || isLiteral(only.argument as Node);
}

const noSilentCatch: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      silent: `This catch hides every error: handle the expected error and rethrow the rest, or log or return it. ${RECORDED}`,
    },
  },
  create(context) {
    return {
      CatchClause(node) {
        if (isSilent(node.body as unknown as Node)) context.report({ node, messageId: 'silent' });
      },
      "CallExpression[callee.property.name='catch'] > :function.arguments:first-child"(
        node: Rule.Node
      ) {
        const { body } = node as unknown as { body: Node };
        if (body.type === 'BlockStatement' ? isSilent(body) : isLiteral(body))
          context.report({ node, messageId: 'silent' });
      },
    };
  },
};

// ESLint's cache knows a plugin by its name and version only. A version made from what the rules
// are read from drops the cached results when a rule or an import alias changes.
const version = createHash('sha256')
  .update(readFileSync(import.meta.filename))
  .update(readFileSync(TSCONFIG))
  .digest('hex');

export const chordRules: ESLint.Plugin = {
  meta: { name: 'chord', version },
  rules: { 'process-boundary': processBoundary, 'no-silent-catch': noSilentCatch },
};
