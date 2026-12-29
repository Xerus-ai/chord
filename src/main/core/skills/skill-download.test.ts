/**
 * A skill's SKILL.md that cannot be downloaded is an error the user sees, not
 * a generated placeholder (devstation-tv8n.85). The service runs its real
 * `https` request code against a real HTTP server on loopback: only the
 * socket is redirected there, so no test contacts GitHub.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogSkill } from '@shared/skills/types';

const REAL_BODY = '---\nname: pdf\ndescription: real\n---\n\n# Réal body\n';

let home: string;
let server: http.Server;
let respond: http.RequestListener;
const savedEnv = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
const realCreateConnection = https.globalAgent.createConnection;

beforeEach(async () => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chord-skills-')));
  process.env.USERPROFILE = home;
  process.env.HOME = home;

  server = http.createServer((req, res) => respond(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  https.globalAgent.createConnection = () => net.connect(port, '127.0.0.1');

  const skill: CatalogSkill = {
    id: 'pdf',
    displayName: 'PDF',
    description: 'pdf skill',
    source: 'anthropic',
    sourceUrl: 'https://github.com/anthropics/skills/tree/main/skills/pdf',
    frontmatter: { name: 'pdf', description: 'pdf skill' },
    installed: false,
  };
  const meta = path.join(home, '.agentskills', '.chord');
  fs.mkdirSync(meta, { recursive: true });
  fs.writeFileSync(
    path.join(meta, 'catalog-index.json'),
    JSON.stringify({ version: 2, lastUpdated: new Date().toISOString(), skills: [skill] })
  );
});

afterEach(async () => {
  https.globalAgent.createConnection = realCreateConnection;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const key of ['USERPROFILE', 'HOME'] as const) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(home, { recursive: true, force: true });
});

async function loadSkills() {
  if (os.homedir() !== home) throw new Error(`os.homedir() is ${os.homedir()}, not ${home}`);
  vi.resetModules();
  const { skillsService } = await import('./SkillsService');
  return skillsService;
}

const skillsRoot = () => path.join(home, '.agentskills');

describe('installing a library skill', () => {
  it.each([
    ['500', 500],
    ['404', 404],
    ['304, which has no body', 304],
  ])('rejects on HTTP %s and leaves nothing in ~/.agentskills', async (_label, status) => {
    respond = (_req, res) => {
      res.statusCode = status;
      res.end();
    };
    const skills = await loadSkills();

    await expect(skills.installSkill('pdf')).rejects.toThrow(new RegExp(`HTTP ${status}`));

    expect(fs.readdirSync(skillsRoot())).toEqual(['.chord']);
  });

  it('rejects when the connection drops halfway through the file', async () => {
    respond = (_req, res) => {
      res.setHeader('Content-Length', REAL_BODY.length);
      res.write(REAL_BODY.slice(0, 20), () => res.destroy());
    };
    const skills = await loadSkills();

    await expect(skills.installSkill('pdf')).rejects.toThrow();

    expect(fs.readdirSync(skillsRoot())).toEqual(['.chord']);
  });

  it('keeps a character whose bytes arrive in two chunks', async () => {
    const bytes = Buffer.from(REAL_BODY);
    const middleOfCharacter = bytes.indexOf(Buffer.from('é')) + 1;
    respond = (_req, res) => {
      res.write(bytes.subarray(0, middleOfCharacter));
      setTimeout(() => res.end(bytes.subarray(middleOfCharacter)), 50);
    };
    const skills = await loadSkills();

    await skills.installSkill('pdf');

    expect(fs.readFileSync(path.join(skillsRoot(), 'pdf', 'SKILL.md'), 'utf-8')).toBe(REAL_BODY);
  });

  it('installs the downloaded SKILL.md, following a redirect to it', async () => {
    const requested: string[] = [];
    respond = (req, res) => {
      requested.push(`${req.headers.host}${req.url}`);
      if (req.url === '/moved/SKILL.md') return res.end(REAL_BODY);
      res.writeHead(307, { Location: '/moved/SKILL.md' }).end();
    };
    const skills = await loadSkills();

    await skills.installSkill('pdf');

    expect(requested).toEqual([
      'raw.githubusercontent.com/anthropics/skills/main/skills/pdf/SKILL.md',
      'raw.githubusercontent.com/moved/SKILL.md',
    ]);
    expect(fs.readFileSync(path.join(skillsRoot(), 'pdf', 'SKILL.md'), 'utf-8')).toBe(REAL_BODY);
  });
});

describe('a library skill without a GitHub folder', () => {
  const writeSource = (sourceUrl?: string) => {
    const file = path.join(skillsRoot(), '.chord', 'catalog-index.json');
    const catalog = JSON.parse(fs.readFileSync(file, 'utf-8')) as { skills: CatalogSkill[] };
    catalog.skills[0].sourceUrl = sourceUrl;
    fs.writeFileSync(file, JSON.stringify(catalog));
  };

  it('installs a generated SKILL.md when it names no source', async () => {
    writeSource(undefined);
    const skills = await loadSkills();

    await skills.installSkill('pdf');

    const installed = fs.readFileSync(path.join(skillsRoot(), 'pdf', 'SKILL.md'), 'utf-8');
    expect(installed).toContain('description: "pdf skill"');
  });

  it('rejects when its source is not a folder Chord can download from', async () => {
    writeSource('https://github.com/anthropics/skills/tree/trunk/skills/pdf');
    const skills = await loadSkills();

    await expect(skills.installSkill('pdf')).rejects.toThrow(/unsupported source/);

    expect(fs.readdirSync(skillsRoot())).toEqual(['.chord']);
  });
});

describe('opening a library skill that is not installed', () => {
  it('rejects when its SKILL.md cannot be downloaded', async () => {
    respond = (_req, res) => {
      res.statusCode = 500;
      res.end('boom');
    };
    const skills = await loadSkills();

    await expect(skills.getSkillDetail('pdf')).rejects.toThrow(/HTTP 500/);
  });
});
