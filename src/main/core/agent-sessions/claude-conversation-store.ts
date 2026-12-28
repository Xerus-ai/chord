import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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
  let resolved = cwd;
  try {
    resolved = resolve(cwd);
  } catch {
    // Gone: Claude names it as given too.
  }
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
 * SDK's (a fork it wrote), and the spelling given. For a long path, every directory sharing its 200-character prefix — the CLI runs
 * under Bun and hashes the tail with `Bun.hash`, so the SDK looks them up by
 * prefix too (`sdk.mjs` `ir`). Case-insensitive on Windows, as there.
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

/** The transcript of `externalSessionId` for `cwd`, or null when Claude Code has none. */
export function resolveClaudeTranscriptPath(cwd: string, externalSessionId: string): string | null {
  for (const dir of candidateProjectDirs(cwd)) {
    const file = join(dir, `${externalSessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * True when `claude --resume <externalSessionId>` run in `cwd` will find a
 * conversation. The CLI persists one JSONL per session under
 * `~/.claude/projects/<encoded cwd>/` — a session id that was only reserved
 * via `--session-id` (terminal opened, nothing exchanged) has no file, and
 * resuming it dies with "No conversation found with session ID".
 */
export function claudeConversationExists(cwd: string, externalSessionId: string): boolean {
  return resolveClaudeTranscriptPath(cwd, externalSessionId) !== null;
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
  return claudeConversationExists(cwd, externalSessionId) ? externalSessionId : undefined;
}
