/**
 * The slash commands Chord offers for an agent are the ones on disk that the
 * agent itself would run (devstation-tv8n). Real files in a temporary HOME:
 * the agent config dirs are read from `os.homedir()` when the module loads, so
 * each test points HOME at a fresh directory and loads the module anew.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let home: string;
let repo: string;
const savedEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chord-commands-')));
  repo = path.join(home, 'work', 'repo');
  process.env.USERPROFILE = home;
  process.env.HOME = home;
});

afterEach(() => {
  for (const key of ['USERPROFILE', 'HOME'] as const) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(home, { recursive: true, force: true });
});

async function load() {
  if (os.homedir() !== home) throw new Error(`os.homedir() is ${os.homedir()}, not ${home}`);
  vi.resetModules();
  return import('./agent-commands');
}

function write(root: string, relative: string, description?: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    description === undefined ? 'no frontmatter\n' : `---\ndescription: ${description}\n---\nbody\n`
  );
}

describe('listProviderCommands', () => {
  it('lists commands, namespaced commands and skills by the name the agent runs them under', async () => {
    write(home, '.claude/commands/zeta.md', 'last one');
    write(home, '.claude/commands/plain.md');
    write(home, '.claude/commands/git/sync.md', 'sync a branch');
    write(home, '.claude/skills/review/SKILL.md', 'review a diff');
    const { listProviderCommands } = await load();

    expect(await listProviderCommands('claude')).toEqual([
      { name: 'git:sync', type: 'command', description: 'sync a branch', scope: 'global' },
      { name: 'plain', type: 'command', description: '', scope: 'global' },
      { name: 'review', type: 'skill', description: 'review a diff', scope: 'global' },
      { name: 'zeta', type: 'command', description: 'last one', scope: 'global' },
    ]);
  });

  it('leaves out what the agent cannot run', async () => {
    write(home, '.claude/commands/.hidden.md', 'hidden');
    write(home, '.claude/commands/notes.txt', 'not markdown');
    write(home, '.claude/commands/git/notes.txt', 'not markdown');
    fs.mkdirSync(path.join(home, '.claude', 'commands', 'git', 'deeper.md'), { recursive: true });
    write(home, '.claude/skills/.system/SKILL.md', 'hidden');
    write(home, '.claude/skills/empty-folder/README.md', 'no SKILL.md, so no skill');
    write(home, '.claude/commands/real.md', 'the one command');
    const { listProviderCommands } = await load();

    expect((await listProviderCommands('claude')).map((c) => c.name)).toEqual(['real']);
  });

  it("puts the repository's command in place of the user's own of the same name", async () => {
    write(home, '.claude/commands/deploy.md', 'the global one');
    write(home, '.claude/commands/only-global.md', 'kept');
    write(repo, '.claude/commands/deploy.md', 'the project one');
    write(repo, '.claude/skills/only-project/SKILL.md', 'a project skill');
    const { listProviderCommands } = await load();

    expect(await listProviderCommands('claude', repo)).toEqual([
      { name: 'deploy', type: 'command', description: 'the project one', scope: 'project' },
      { name: 'only-global', type: 'command', description: 'kept', scope: 'global' },
      { name: 'only-project', type: 'skill', description: 'a project skill', scope: 'project' },
    ]);
    // Without a repository its commands are not offered.
    expect((await listProviderCommands('claude')).map((c) => c.description)).toEqual([
      'the global one',
      'kept',
    ]);
  });

  it("reads only the asked agent's folders, and none for an agent it does not know", async () => {
    write(home, '.claude/commands/for-claude.md', 'claude');
    write(home, '.codex/skills/for-codex/SKILL.md', 'codex');
    const { listProviderCommands } = await load();

    expect((await listProviderCommands('codex')).map((c) => c.name)).toEqual(['for-codex']);
    expect(await listProviderCommands('cursor')).toEqual([]);
    expect(await listProviderCommands('no-such-agent', repo)).toEqual([]);
  });

  it('follows a linked skill folder, as an installed library skill is one', async () => {
    write(home, 'elsewhere/pdf/SKILL.md', 'work with PDFs');
    fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(
      path.join(home, 'elsewhere', 'pdf'),
      path.join(home, '.claude', 'skills', 'pdf'),
      'junction'
    );
    const { listProviderCommands } = await load();

    expect(await listProviderCommands('claude')).toEqual([
      { name: 'pdf', type: 'skill', description: 'work with PDFs', scope: 'global' },
    ]);
  });
});

describe('getDetectedAgents', () => {
  it('reports an agent as installed by its config folder, with the skills and commands in it', async () => {
    write(home, '.claude/commands/deploy.md');
    write(home, '.claude/commands/git/sync.md');
    write(home, '.claude/commands/notes.txt');
    write(home, '.claude/commands/.hidden.md');
    write(home, '.claude/skills/review/SKILL.md');
    fs.mkdirSync(path.join(home, '.codex'));
    const { getDetectedAgents } = await load();

    const agents = await getDetectedAgents();
    const byId = (id: string) => agents.find((agent) => agent.id === id);

    expect(byId('claude')).toEqual({
      id: 'claude',
      name: 'Claude Code',
      configDir: path.join(home, '.claude'),
      installed: true,
      skills: [{ name: 'review', type: 'skill' }],
      commands: [
        { name: 'deploy', type: 'command' },
        { name: 'git', type: 'command' },
      ],
    });
    expect(byId('codex')).toMatchObject({ installed: true, skills: [], commands: [] });
    expect(byId('cursor')).toMatchObject({ installed: false, skills: [], commands: [] });
  });
});
