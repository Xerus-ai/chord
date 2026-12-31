import { existsSync, linkSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { realPathOrNull } from '@main/core/utils/real-path';

/** Encoded cwds longer than this are cut and suffixed with a hash (SDK `Rs`). */
const MAX_ENCODED_LENGTH = 200;

/** The SDK's 31-multiplier string hash (`dT` in `@anthropic-ai/claude-agent-sdk/sdk.mjs`). */
function hashPath(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = ((hash << 5) - hash + value.charCodeAt(i)) | 0;
  return hash;
}

/** `cwd` through `resolve`, composed on macOS; a folder that is gone keeps its spelling (SDK `Ps`). */
function resolvedCwd(cwd: string, resolve: (path: string) => string): string {
  const resolved = realPathOrNull(cwd, resolve) ?? cwd;
  return process.platform === 'darwin' ? resolved.normalize('NFC') : resolved;
}

/**
 * `cwd` as the CLI names the folder it runs in: links followed, a Windows short name
 * (`RUNNER~1`) or `subst` drive kept.
 */
function cliCwd(cwd: string): string {
  return resolvedCwd(cwd, realpathSync);
}

/** `cwd` as the SDK's session functions name it: also the long name and the drive's target. */
function sdkCwd(cwd: string): string {
  return resolvedCwd(cwd, realpathSync.native);
}

/**
 * The project directory name of a path, spelled as given — the SDK 0.3.265
 * rule (`rm`): every character outside [A-Za-z0-9] becomes '-'
 * (`D:\Kami` -> `D--Kami`), and an encoding past 200 characters keeps its
 * first 200 plus `-<base36 hash of cwd>`.
 */
function encodeProjectPath(cwd: string): string {
  const encoded = cwd.replace(/[^A-Za-z0-9]/g, '-');
  if (encoded.length <= MAX_ENCODED_LENGTH) return encoded;
  return `${encoded.slice(0, MAX_ENCODED_LENGTH)}-${Math.abs(hashPath(cwd)).toString(36)}`;
}

/** The project directory the CLI, run in `cwd`, keeps its transcripts in and resumes from. */
export function encodeClaudeProjectDir(cwd: string): string {
  return encodeProjectPath(cliCwd(cwd));
}

export function claudeConfigDir(): string {
  const explicit = process.env.CLAUDE_CONFIG_DIR?.trim();
  return explicit ? explicit : join(homedir(), '.claude');
}

/**
 * Directories that can hold `cwd`'s transcripts: the CLI's name for it, the
 * SDK's (a fork it wrote), and the spelling given. For a long path, every
 * directory sharing its 200-character prefix — the CLI runs under Bun and
 * hashes the tail with `Bun.hash`, so the SDK looks them up by prefix too (`sdk.mjs` `ir`). Case-insensitive on Windows, as there.
 */
function candidateProjectDirs(cwd: string): string[] {
  const names = new Set([cliCwd(cwd), sdkCwd(cwd), cwd].map(encodeProjectPath));
  return [...names].flatMap(projectDirsNamed);
}

function projectDirsNamed(exact: string): string[] {
  const projects = join(claudeConfigDir(), 'projects');
  const dirs = [join(projects, exact)];
  if (exact.length <= MAX_ENCODED_LENGTH || !existsSync(projects)) return dirs;
  const fold = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name);
  const prefix = fold(`${exact.slice(0, MAX_ENCODED_LENGTH)}-`);
  for (const entry of readdirSync(projects, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== exact && fold(entry.name).startsWith(prefix)) {
      dirs.push(join(projects, entry.name));
    }
  }
  return dirs;
}

/**
 * The transcript of `externalSessionId` for `cwd`, or null when Claude Code has
 * none. The id names one file in that folder, so an id that is a path throws.
 */
export function resolveClaudeTranscriptPath(cwd: string, externalSessionId: string): string | null {
  if (!/^[\w-]+$/.test(externalSessionId)) {
    throw new Error(`"${externalSessionId}" is not a Claude session id`);
  }
  for (const dir of candidateProjectDirs(cwd)) {
    const file = join(dir, `${externalSessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/** `file` is where `claude --resume` run in `cwd` looks: under the CLI's own name for it alone. */
export function isWhereClaudeResumes(cwd: string, file: string): boolean {
  return projectDirsNamed(encodeClaudeProjectDir(cwd)).includes(dirname(file));
}

/**
 * Makes a conversation of `cwd` found under the project directory `name` too;
 * false when there is none. A hard link, so it stays one file: a `claude` the
 * user runs under the other name keeps the whole conversation.
 */
function keepUnderName(cwd: string, externalSessionId: string, name: string): boolean {
  const kept = resolveClaudeTranscriptPath(cwd, externalSessionId);
  if (kept === null) return false;
  const file = `${externalSessionId}.jsonl`;
  if (projectDirsNamed(name).some((dir) => existsSync(join(dir, file)))) return true;
  const dir = join(claudeConfigDir(), 'projects', name);
  mkdirSync(dir, { recursive: true });
  linkSync(kept, join(dir, file));
  return true;
}

/**
 * True when `claude --resume <externalSessionId>` run in `cwd` will find a
 * conversation. The CLI persists one JSONL per session under
 * `~/.claude/projects/<encoded cwd>/` — a session id that was only reserved
 * via `--session-id` (terminal opened, nothing exchanged) has no file, and
 * resuming it dies with "No conversation found with session ID". One kept
 * under another name for the folder (an import, an earlier fork) is first
 * linked to where the CLI looks.
 */
export function makeClaudeResumable(cwd: string, externalSessionId: string): boolean {
  return keepUnderName(cwd, externalSessionId, encodeClaudeProjectDir(cwd));
}

/** As `makeClaudeResumable`, for the SDK's `forkSession({ dir: cwd })`, which uses its own name. */
export function makeClaudeForkable(cwd: string, externalSessionId: string): boolean {
  return keepUnderName(cwd, externalSessionId, encodeProjectPath(sdkCwd(cwd)));
}

/**
 * The conversation a Claude launch can resume: the one asked for, if Claude
 * Code still has it. It prunes old transcripts (`cleanupPeriodDays`) and an id
 * only reserved has none; resuming either ends the session with "No
 * conversation found", so such a launch starts a fresh conversation instead.
 */
export function resolveClaudeResumeId(
  cwd: string,
  isResuming: boolean,
  externalSessionId: string | undefined
): string | undefined {
  if (!isResuming || externalSessionId === undefined) return undefined;
  return makeClaudeResumable(cwd, externalSessionId) ? externalSessionId : undefined;
}
