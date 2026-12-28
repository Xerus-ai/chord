/**
 * Skill create/install/uninstall must touch only what Chord owns
 * (devstation-tv8n.76, .77, .85). Every test runs against a real temporary
 * HOME: the skills root (~/.agentskills) and the agent dirs
 * (~/.claude/commands, ~/.codex/skills, ...) are read from `os.homedir()` when
 * the modules load, so each test points HOME/USERPROFILE at a fresh directory
 * and loads the modules anew.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogSkill } from '@shared/skills/types';

let home: string;
const savedEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chord-skills-')));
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

/**
 * Loads the skills modules on the temp HOME, and refuses to go on if any
 * folder they would write or delete resolves outside it: a test must never
 * reach the real home directory.
 */
async function loadSkills() {
  vi.resetModules();
  const skills = await import('./SkillsService');
  const { SKILLS_ROOT } = await import('./skill-paths');
  const { agentTargets, skillScanPaths } = await import('@shared/skills/agentTargets');
  const roots = [
    SKILLS_ROOT,
    ...skillScanPaths,
    ...agentTargets.flatMap((t) => [t.configDir, t.getSkillDir('probe')]),
  ];
  const outside = roots.filter((root) => {
    const relative = path.relative(home, root);
    return relative === '' || relative.startsWith('..') || path.isAbsolute(relative);
  });
  if (outside.length > 0) {
    throw new Error(`skills paths outside the temp HOME ${home}: ${outside.join(', ')}`);
  }
  return skills;
}

const skillsRoot = () => path.join(home, '.agentskills');

function writeFile(relative: string, content: string): string {
  const file = path.join(home, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function link(relativeLink: string, target: string): string {
  const linkPath = path.join(home, relativeLink);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, 'junction');
  return linkPath;
}

function linkTarget(linkPath: string): string {
  return path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
}

function catalogSkill(id: string, sourceUrl?: string): CatalogSkill {
  return {
    id,
    displayName: id,
    description: `${id} skill`,
    source: sourceUrl ? 'anthropic' : 'openai',
    sourceUrl,
    frontmatter: { name: id, description: `${id} skill` },
    installed: false,
  };
}

function writeCatalog(skills: CatalogSkill[]): void {
  writeFile(
    path.join('.agentskills', '.chord', 'catalog-index.json'),
    JSON.stringify({ version: 2, lastUpdated: new Date().toISOString(), skills })
  );
}

describe('creating or installing a skill never replaces an agent entry Chord did not make', () => {
  it('rejects createSkill when ~/.claude/commands/<name> is the user’s own folder', async () => {
    const userCommand = writeFile(path.join('.claude', 'commands', 'workflows', 'dev.md'), '# dev');
    const { skillsService } = await loadSkills();

    await expect(skillsService.createSkill('workflows', 'test')).rejects.toMatchObject({
      name: 'SkillTargetConflictError',
    });

    expect(fs.readFileSync(userCommand, 'utf-8')).toBe('# dev');
    expect(fs.lstatSync(path.dirname(userCommand)).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(skillsRoot(), 'workflows'))).toBe(false);
  });

  it('rejects installSkill when ~/.codex/skills/<id> is the user’s own folder', async () => {
    const userFile = writeFile(path.join('.codex', 'skills', 'linear', 'notes.txt'), 'mine');
    writeCatalog([catalogSkill('linear')]);
    const { skillsService } = await loadSkills();

    await expect(skillsService.installSkill('linear')).rejects.toMatchObject({
      name: 'SkillTargetConflictError',
    });

    expect(fs.readFileSync(userFile, 'utf-8')).toBe('mine');
    expect(fs.existsSync(path.join(skillsRoot(), 'linear'))).toBe(false);
  });

  it('treats a link that points outside ~/.agentskills as a conflict and leaves it', async () => {
    const elsewhere = path.join(home, 'elsewhere');
    writeFile(path.join('elsewhere', 'keep.md'), 'keep');
    const userLink = link(path.join('.claude', 'commands', 'ext'), elsewhere);
    const { skillsService } = await loadSkills();

    await expect(skillsService.createSkill('ext', 'test')).rejects.toMatchObject({
      name: 'SkillTargetConflictError',
    });

    expect(linkTarget(userLink)).toBe(elsewhere);
    expect(fs.readFileSync(path.join(elsewhere, 'keep.md'), 'utf-8')).toBe('keep');
  });

  it('links a new skill into each installed agent and replaces Chord’s own stale link', async () => {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const staleTarget = path.join(skillsRoot(), 'old-name');
    fs.mkdirSync(staleTarget, { recursive: true });
    const chordLink = link(path.join('.claude', 'commands', 'again'), staleTarget);
    const { skillsService } = await loadSkills();

    await skillsService.createSkill('again', 'test');

    expect(linkTarget(chordLink)).toBe(path.join(skillsRoot(), 'again'));
    expect(linkTarget(path.join(home, '.codex', 'skills', 'again'))).toBe(
      path.join(skillsRoot(), 'again')
    );
  });
});

describe('uninstalling a skill deletes only a folder inside ~/.agentskills', () => {
  it.each(['..', '../x', 'a/../..', '..\\Documents', '.chord', ''])(
    'rejects uninstallSkill(%j) and the home directory is intact',
    async (skillId) => {
      const victim = writeFile(path.join('Documents', 'thesis.txt'), 'years of work');
      fs.mkdirSync(path.join(home, 'x'), { recursive: true });
      const { skillsService } = await loadSkills();
      await skillsService.initialize();

      await expect(skillsService.uninstallSkill(skillId)).rejects.toMatchObject({
        name: 'InvalidSkillIdError',
      });

      expect(fs.readFileSync(victim, 'utf-8')).toBe('years of work');
      expect(fs.existsSync(path.join(home, 'x'))).toBe(true);
      expect(fs.existsSync(path.join(skillsRoot(), '.chord'))).toBe(true);
    }
  );

  it('uninstalls a valid id: its folder and its agent link go', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const { skillsService } = await loadSkills();
    await skillsService.createSkill('mine', 'test');
    const agentLink = path.join(home, '.claude', 'commands', 'mine');
    expect(fs.lstatSync(agentLink).isSymbolicLink()).toBe(true);

    await skillsService.uninstallSkill('mine');

    expect(fs.existsSync(path.join(skillsRoot(), 'mine'))).toBe(false);
    expect(fs.existsSync(agentLink)).toBe(false);
  });

  it('leaves an agent link into a sibling of ~/.agentskills that shares its prefix', async () => {
    const { skillsService } = await loadSkills();
    await skillsService.createSkill('y', 'test');
    const sibling = path.join(home, '.agentskills-other', 'y');
    fs.mkdirSync(sibling, { recursive: true });
    const foreignLink = link(path.join('.claude', 'commands', 'y'), sibling);

    await skillsService.uninstallSkill('y');

    expect(fs.existsSync(path.join(skillsRoot(), 'y'))).toBe(false);
    expect(linkTarget(foreignLink)).toBe(sibling);
  });

  it('refuses a skill that lives only in an agent’s own folder', async () => {
    const theirs = writeFile(
      path.join('.claude', 'skills', 'theirs', 'SKILL.md'),
      '---\nname: theirs\ndescription: d\n---\n'
    );
    const { skillsService } = await loadSkills();

    await expect(skillsService.uninstallSkill('theirs')).rejects.toThrow(/not installed by Chord/);

    expect(fs.existsSync(theirs)).toBe(true);
  });
});

describe('a failed SKILL.md download is an error, not a generated stub', () => {
  let server: http.Server;
  let status = 500;

  beforeEach(async () => {
    server = http.createServer((_req, res) => {
      res.statusCode = status;
      res.end(status === 200 ? '---\nname: real\ndescription: real\n---\n\n# Real body\n' : 'boom');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** The real network path, served from loopback instead of GitHub. */
  async function fetchFromLoopback(url: string): Promise<string> {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/SKILL.md`);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.text();
  }

  const githubSkill = () =>
    catalogSkill('pdf', 'https://github.com/anthropics/skills/tree/main/skills/pdf');

  it('rejects the install and leaves no ~/.agentskills/<id> or temp folder', async () => {
    status = 500;
    writeCatalog([githubSkill()]);
    const { SkillsService } = await loadSkills();
    const service = new SkillsService({ fetchText: fetchFromLoopback });

    await expect(service.installSkill('pdf')).rejects.toThrow(/HTTP 500/);

    expect(fs.existsSync(path.join(skillsRoot(), 'pdf'))).toBe(false);
    expect(fs.readdirSync(skillsRoot())).toEqual(['.chord']);
  });

  it('installs the downloaded SKILL.md when the download succeeds', async () => {
    status = 200;
    writeCatalog([githubSkill()]);
    const { SkillsService } = await loadSkills();
    const service = new SkillsService({ fetchText: fetchFromLoopback });

    await service.installSkill('pdf');

    expect(fs.readFileSync(path.join(skillsRoot(), 'pdf', 'SKILL.md'), 'utf-8')).toContain(
      '# Real body'
    );
  });

  it('rejects getSkillDetail for an uninstalled skill whose download fails', async () => {
    status = 500;
    writeCatalog([githubSkill()]);
    const { SkillsService } = await loadSkills();
    const service = new SkillsService({ fetchText: fetchFromLoopback });

    await expect(service.getSkillDetail('pdf')).rejects.toThrow(/HTTP 500/);
  });
});
