/**
 * Skill create/install/uninstall must touch only what Chord owns
 * (devstation-tv8n.76, .77, .85). Every test runs against a real temporary
 * HOME: the skills root (~/.agentskills) and the agent dirs
 * (~/.claude/commands, ~/.codex/skills, ...) are read from `os.homedir()` when
 * the modules load, so each test points HOME/USERPROFILE at a fresh directory
 * and loads the modules anew.
 */
import * as fs from 'node:fs';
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

/** Loads the skills service on the temp HOME, and refuses to run against the real one. */
async function loadSkills() {
  if (os.homedir() !== home) throw new Error(`os.homedir() is ${os.homedir()}, not ${home}`);
  vi.resetModules();
  const { skillsService } = await import('./SkillsService');
  return skillsService;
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

async function installedSkill(skills: Awaited<ReturnType<typeof loadSkills>>, id: string) {
  const { skills: listed } = await skills.getCatalogIndex();
  return listed.find((skill) => skill.id === id && skill.installed);
}

/** The catalog Chord cached on disk; no `sourceUrl` means no SKILL.md to download. */
function writeCatalog(id: string): void {
  const skill: CatalogSkill = {
    id,
    displayName: id,
    description: `${id} skill`,
    source: 'openai',
    frontmatter: { name: id, description: `${id} skill` },
    installed: false,
  };
  writeFile(
    path.join('.agentskills', '.chord', 'catalog-index.json'),
    JSON.stringify({ version: 2, lastUpdated: new Date().toISOString(), skills: [skill] })
  );
}

describe('creating or installing a skill never replaces an agent entry Chord did not make', () => {
  it('rejects createSkill when ~/.claude/commands/<name> is the user’s own folder', async () => {
    const userCommand = writeFile(path.join('.claude', 'commands', 'workflows', 'dev.md'), '# dev');
    const skills = await loadSkills();

    await expect(skills.createSkill('workflows', 'test')).rejects.toThrow(
      path.dirname(userCommand)
    );

    expect(fs.readFileSync(userCommand, 'utf-8')).toBe('# dev');
    expect(fs.lstatSync(path.dirname(userCommand)).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(skillsRoot(), 'workflows'))).toBe(false);
  });

  it('rejects installSkill when a later agent has the user’s own folder, and links no agent', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const userFile = writeFile(path.join('.codex', 'skills', 'linear', 'notes.txt'), 'mine');
    writeCatalog('linear');
    const skills = await loadSkills();

    await expect(skills.installSkill('linear')).rejects.toThrow(path.dirname(userFile));

    expect(fs.readFileSync(userFile, 'utf-8')).toBe('mine');
    expect(fs.readdirSync(skillsRoot())).toEqual(['.chord']);
    expect(fs.existsSync(path.join(home, '.claude', 'commands', 'linear'))).toBe(false);
  });

  it('rejects installSkill when ~/.agentskills/<id> already holds files, and keeps them', async () => {
    const kept = writeFile(path.join('.agentskills', 'linear', 'draft.md'), 'mine');
    writeCatalog('linear');
    const skills = await loadSkills();

    await expect(skills.installSkill('linear')).rejects.toThrow(/already exists/);

    expect(fs.readFileSync(kept, 'utf-8')).toBe('mine');
  });

  it('treats a link that points outside ~/.agentskills as a conflict and leaves it', async () => {
    const elsewhere = path.dirname(writeFile(path.join('elsewhere', 'keep.md'), 'keep'));
    const userLink = link(path.join('.claude', 'commands', 'ext'), elsewhere);
    const skills = await loadSkills();

    await expect(skills.createSkill('ext', 'test')).rejects.toThrow(userLink);

    expect(linkTarget(userLink)).toBe(elsewhere);
  });

  it('links a new skill into each installed agent and replaces Chord’s own dangling link', async () => {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    const skillDir = path.join(skillsRoot(), 'again');
    const chordLink = link(path.join('.claude', 'commands', 'again'), skillDir);
    const skills = await loadSkills();

    await skills.createSkill('again', 'test');

    expect(linkTarget(chordLink)).toBe(skillDir);
    expect(linkTarget(path.join(home, '.codex', 'skills', 'again'))).toBe(skillDir);
    expect(fs.readFileSync(path.join(chordLink, 'SKILL.md'), 'utf-8')).toContain('name: "again"');
    expect(fs.existsSync(path.join(home, '.gemini'))).toBe(false);
  });

  it('removes the new skill and its links again when an agent cannot be linked', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    // A file where Codex keeps its skills folder: found only when linking, after Claude's link.
    const blocker = writeFile(path.join('.codex', 'skills'), 'a file');
    const skills = await loadSkills();

    await expect(skills.createSkill('blocked', 'test')).rejects.toThrow();

    expect(fs.existsSync(path.join(skillsRoot(), 'blocked'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.claude', 'commands', 'blocked'))).toBe(false);
    expect(fs.readFileSync(blocker, 'utf-8')).toBe('a file');
  });
});

describe('agent folders the user linked themselves', () => {
  it('creates a skill when an agent’s skills folder is a link to ~/.agentskills', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.mkdirSync(skillsRoot());
    link(path.join('.codex', 'skills'), skillsRoot());
    const skills = await loadSkills();

    await skills.createSkill('shared', 'test');

    const seenByCodex = path.join(home, '.codex', 'skills', 'shared', 'SKILL.md');
    expect(fs.readFileSync(seenByCodex, 'utf-8')).toContain('name: "shared"');
    expect(linkTarget(path.join(home, '.claude', 'commands', 'shared'))).toBe(
      path.join(skillsRoot(), 'shared')
    );
  });

  it('keeps the user’s own alias to another Chord skill', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const skills = await loadSkills();
    await skills.createSkill('my-notes', 'test');
    const alias = link(
      path.join('.claude', 'commands', 'notes'),
      path.join(skillsRoot(), 'my-notes')
    );

    await expect(skills.createSkill('notes', 'test')).rejects.toThrow(alias);

    expect(linkTarget(alias)).toBe(path.join(skillsRoot(), 'my-notes'));
  });
});

describe('the listed managedPath is what uninstall deletes', () => {
  it('is the link in ~/.agentskills, not the folder it points to', async () => {
    const source = writeFile(path.join('dev', 'foo', 'SKILL.md'), '---\nname: foo\n---\n');
    const managed = link(path.join('.agentskills', 'foo'), path.dirname(source));
    const skills = await loadSkills();

    expect(await installedSkill(skills, 'foo')).toMatchObject({
      localPath: path.dirname(source),
      managedPath: managed,
    });
    await skills.uninstallSkill('foo');

    expect(fs.lstatSync(managed, { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.existsSync(source)).toBe(true);
  });

  it('is absent for a skill that lives only in an agent’s folder', async () => {
    const theirs = writeFile(path.join('.claude', 'skills', 'foo', 'SKILL.md'), '# foo');
    const skills = await loadSkills();

    const listed = await installedSkill(skills, 'foo');

    expect(listed?.localPath).toBe(path.dirname(theirs));
    expect(listed?.managedPath).toBeUndefined();
  });
});

describe('a folder in ~/.agentskills that is not a skill', () => {
  it('is not what uninstalling an agent’s own skill of that name deletes', async () => {
    const draft = writeFile(path.join('.agentskills', 'foo', 'draft.md'), 'mine');
    writeFile(path.join('.claude', 'skills', 'foo', 'SKILL.md'), '# foo');
    const skills = await loadSkills();

    expect((await installedSkill(skills, 'foo'))?.managedPath).toBeUndefined();
    await expect(skills.uninstallSkill('foo')).rejects.toThrow(/not installed by Chord/);

    expect(fs.readFileSync(draft, 'utf-8')).toBe('mine');
  });
});

describe('uninstalling a skill deletes only a folder inside ~/.agentskills', () => {
  it.each(['..', '../x', 'a/../..', '..\\Documents', '.chord', '.', ''])(
    'rejects uninstallSkill(%j) and the home directory is intact',
    async (skillId) => {
      const victim = writeFile(path.join('Documents', 'thesis.txt'), 'years of work');
      const sibling = writeFile(path.join('x', 'keep.txt'), 'keep');
      const skills = await loadSkills();
      await skills.initialize();

      await expect(skills.uninstallSkill(skillId)).rejects.toThrow(/Invalid skill id/);

      expect(fs.readFileSync(victim, 'utf-8')).toBe('years of work');
      expect(fs.readFileSync(sibling, 'utf-8')).toBe('keep');
      expect(fs.existsSync(path.join(skillsRoot(), '.chord'))).toBe(true);
    }
  );

  it('rejects installSkill for a catalog entry whose id leaves ~/.agentskills', async () => {
    const victim = writeFile(path.join('Documents', 'thesis.txt'), 'years of work');
    writeCatalog('../Documents');
    const skills = await loadSkills();

    await expect(skills.installSkill('../Documents')).rejects.toThrow(/Invalid skill id/);

    expect(fs.readFileSync(victim, 'utf-8')).toBe('years of work');
  });

  it('uninstalls a valid id: its folder and its agent link go', async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const skills = await loadSkills();
    await skills.createSkill('mine', 'test');
    const agentLink = path.join(home, '.claude', 'commands', 'mine');
    expect(fs.lstatSync(agentLink).isSymbolicLink()).toBe(true);

    await skills.uninstallSkill('mine');

    expect(fs.existsSync(path.join(skillsRoot(), 'mine'))).toBe(false);
    expect(fs.lstatSync(agentLink, { throwIfNoEntry: false })).toBeUndefined();
  });

  // Chord linked skills into ~/.gemini until it stopped supporting Gemini (2026-12).
  it('removes its own old link from Gemini’s folder, nothing else there, and adds none', async () => {
    const settings = writeFile(path.join('.gemini', 'settings.json'), '{"mine":true}');
    const theirs = writeFile(path.join('.gemini', 'skills', 'kept', 'SKILL.md'), '# kept');
    const skills = await loadSkills();
    await skills.createSkill('mine', 'test');
    await skills.createSkill('kept', 'test');
    expect(fs.readdirSync(path.join(home, '.gemini', 'skills'))).toEqual(['kept']);
    const oldLink = link(path.join('.gemini', 'skills', 'mine'), path.join(skillsRoot(), 'mine'));

    await skills.uninstallSkill('mine');
    await skills.uninstallSkill('kept');

    expect(fs.lstatSync(oldLink, { throwIfNoEntry: false })).toBeUndefined();
    expect(fs.readFileSync(theirs, 'utf-8')).toBe('# kept');
    expect(fs.readFileSync(settings, 'utf-8')).toBe('{"mine":true}');
  });

  it('uninstalls a folder the user named outside the create rules', async () => {
    writeFile(path.join('.agentskills', 'My_Skill v2', 'SKILL.md'), '---\nname: x\n---\n');
    const skills = await loadSkills();

    await skills.uninstallSkill('My_Skill v2');

    expect(fs.existsSync(path.join(skillsRoot(), 'My_Skill v2'))).toBe(false);
  });

  it('uninstalls although an agent has a file where its skills folder would be', async () => {
    const skills = await loadSkills();
    await skills.createSkill('mine', 'test');
    writeFile(path.join('.codex', 'skills'), 'a file');

    await skills.uninstallSkill('mine');

    expect(fs.existsSync(path.join(skillsRoot(), 'mine'))).toBe(false);
  });

  it('leaves an agent link into a sibling of ~/.agentskills that shares its prefix', async () => {
    const skills = await loadSkills();
    await skills.createSkill('y', 'test');
    const sibling = path.join(home, '.agentskills-other', 'y');
    fs.mkdirSync(sibling, { recursive: true });
    const foreignLink = link(path.join('.claude', 'commands', 'y'), sibling);

    await skills.uninstallSkill('y');

    expect(fs.existsSync(path.join(skillsRoot(), 'y'))).toBe(false);
    expect(linkTarget(foreignLink)).toBe(sibling);
  });

  it('refuses a skill that lives only in an agent’s own folder', async () => {
    const theirs = writeFile(
      path.join('.claude', 'skills', 'theirs', 'SKILL.md'),
      '---\nname: theirs\ndescription: d\n---\n'
    );
    const skills = await loadSkills();

    await expect(skills.uninstallSkill('theirs')).rejects.toThrow(/not installed by Chord/);

    expect(fs.existsSync(theirs)).toBe(true);
  });
});
