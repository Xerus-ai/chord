/**
 * What the skill library shows for the two catalogs on GitHub
 * (devstation-tv8n). The module runs its real `https` request code against a
 * real HTTP server on loopback: only the socket is redirected there, so no
 * test contacts GitHub. A path the server does not hold answers 404, as GitHub
 * does.
 */
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CatalogSkill } from '@shared/skills/types';
import { fetchAnthropicCatalog, fetchOpenAICatalog, getSkillMdUrl } from './remote-catalogs';

const OPENAI_API = 'api.github.com/repos/openai/skills/contents/skills';
const OPENAI_RAW = 'raw.githubusercontent.com/openai/skills/main/skills';
const ANTHROPIC_API = 'api.github.com/repos/anthropics/skills/contents/skills';
const ANTHROPIC_RAW = 'raw.githubusercontent.com/anthropics/skills/main/skills';

let server: http.Server;
let files: Record<string, string>;
const realCreateConnection = https.globalAgent.createConnection;

beforeEach(async () => {
  files = {};
  server = http.createServer((req, res) => {
    const body = files[`${req.headers.host}${req.url}`];
    // The agent would keep the socket for the next test, whose server is another one.
    res.setHeader('Connection', 'close');
    res.statusCode = body === undefined ? 404 : 200;
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  https.globalAgent.createConnection = () => net.connect(port, '127.0.0.1');
});

afterEach(async () => {
  https.globalAgent.createConnection = realCreateConnection;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const listing = (...entries: Array<{ name: string; type?: string; html_url?: string }>) =>
  JSON.stringify(entries.map((entry) => ({ type: 'dir', ...entry })));

describe('fetchOpenAICatalog', () => {
  it("shows a skill as its openai.yaml describes it, with the icon's full address", async () => {
    files[`${OPENAI_API}/.curated`] = listing({
      name: 'linear-sync',
      html_url: 'https://github.com/openai/skills/tree/main/skills/.curated/linear-sync',
    });
    files[`${OPENAI_API}/.system`] = listing();
    files[`${OPENAI_RAW}/.curated/linear-sync/agents/openai.yaml`] = [
      'interface:',
      '  display_name: "Linear"',
      '  short_description: "Work with Linear issues"',
      '  icon_small: "./assets/linear.svg"',
      '  icon_large: "./assets/linear-large.svg"',
      '  brand_color: "#5E6AD2"',
      '  default_prompt: "List my issues"',
      '',
    ].join('\n');

    expect(await fetchOpenAICatalog()).toEqual([
      {
        id: 'linear-sync',
        displayName: 'Linear',
        description: 'Work with Linear issues',
        source: 'openai',
        sourceUrl: 'https://github.com/openai/skills/tree/main/skills/.curated/linear-sync',
        iconUrl: `https://${OPENAI_RAW}/.curated/linear-sync/assets/linear.svg`,
        brandColor: '#5E6AD2',
        defaultPrompt: 'List my issues',
        frontmatter: { name: 'linear-sync', description: 'Work with Linear issues' },
        installed: false,
      },
    ]);
  });

  it('falls back to the SKILL.md, then to the folder name, for a skill that says less', async () => {
    files[`${OPENAI_API}/.curated`] = listing(
      { name: 'web-game' },
      { name: 'bare-skill-folder' },
      { name: 'big-icon' },
      { name: 'README.md', type: 'file' }
    );
    files[`${OPENAI_API}/.system`] = listing({ name: 'skill-creator' });
    files[`${OPENAI_RAW}/.curated/web-game/SKILL.md`] =
      '---\nname: web-game\ndescription: Build a web game\n---\n';
    files[`${OPENAI_RAW}/.curated/big-icon/agents/openai.yaml`] =
      'interface:\n  short_description: Only a large icon\n  icon_large: assets/large.png\n';
    files[`${OPENAI_RAW}/.system/skill-creator/SKILL.md`] =
      '---\nname: skill-creator\ndescription: Create a skill\n---\n';

    const skills = await fetchOpenAICatalog();

    expect(skills.map((s) => [s.id, s.displayName, s.description, s.iconUrl])).toEqual([
      ['web-game', 'Web Game', 'Build a web game', undefined],
      ['bare-skill-folder', 'Bare Skill Folder', 'bare skill folder', undefined],
      [
        'big-icon',
        'Big Icon',
        'Only a large icon',
        `https://${OPENAI_RAW}/.curated/big-icon/assets/large.png`,
      ],
      ['skill-creator', 'Skill Creator', 'Create a skill', undefined],
    ]);
    // A skill that names no colour still gets one: the library draws its tile in it.
    expect(skills[1].brandColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(skills[1].frontmatter).toEqual({
      name: 'bare-skill-folder',
      description: 'bare skill folder',
    });
  });

  it('keeps the curated skills when the system list cannot be read, and fails without the curated', async () => {
    files[`${OPENAI_API}/.curated`] = listing({ name: 'kept' });
    expect((await fetchOpenAICatalog()).map((s) => s.id)).toEqual(['kept']);

    files = { [`${OPENAI_API}/.system`]: listing({ name: 'system-only' }) };
    await expect(fetchOpenAICatalog()).rejects.toThrow(/HTTP 404 .*\.curated/);
  });
});

describe('fetchAnthropicCatalog', () => {
  it("lists the skill folders with each SKILL.md's description, or the folder name without one", async () => {
    files[ANTHROPIC_API] = listing(
      { name: 'pdf', html_url: 'https://github.com/anthropics/skills/tree/main/skills/pdf' },
      { name: 'LICENSE', type: 'file' },
      { name: 'theme-factory' }
    );
    files[`${ANTHROPIC_RAW}/pdf/SKILL.md`] = '---\nname: pdf\ndescription: Work with PDFs\n---\n';

    const [pdf, theme, ...rest] = await fetchAnthropicCatalog();

    expect(rest).toEqual([]);
    expect(pdf).toMatchObject({
      id: 'pdf',
      displayName: 'Pdf',
      description: 'Work with PDFs',
      source: 'anthropic',
      sourceUrl: 'https://github.com/anthropics/skills/tree/main/skills/pdf',
      frontmatter: { name: 'pdf', description: 'Work with PDFs' },
      installed: false,
    });
    expect(theme).toMatchObject({
      id: 'theme-factory',
      displayName: 'Theme Factory',
      description: 'theme factory',
      frontmatter: { name: 'theme-factory', description: 'theme factory' },
    });
  });

  // Offline, the request reports its error as an event: unheard, the library would load forever.
  it('fails when GitHub cannot be reached', async () => {
    https.globalAgent.createConnection = () => net.connect(1, '127.0.0.1');

    await expect(fetchAnthropicCatalog()).rejects.toThrow(/ECONNREFUSED/);
  });

  it('fails when the list itself cannot be read', async () => {
    await expect(fetchAnthropicCatalog()).rejects.toThrow(/HTTP 404/);
  });
});

describe('getSkillMdUrl', () => {
  const skill = (over: Partial<CatalogSkill>): CatalogSkill => ({
    id: 'linear',
    displayName: 'Linear',
    description: '',
    source: 'openai',
    frontmatter: { name: 'linear', description: '' },
    installed: false,
    ...over,
  });

  it("names the raw file of a skill's folder on GitHub", () => {
    const sourceUrl = 'https://github.com/openai/skills/tree/main/skills/.curated/linear';
    expect(getSkillMdUrl(skill({ sourceUrl }))).toBe(
      'https://raw.githubusercontent.com/openai/skills/main/skills/.curated/linear/SKILL.md'
    );
  });

  it('has nothing to download for a local skill or one without a source, and refuses another host', () => {
    const elsewhere = 'https://example.com/openai/skills/linear';
    expect(getSkillMdUrl(skill({}))).toBeNull();
    expect(getSkillMdUrl(skill({ source: 'local', sourceUrl: elsewhere }))).toBeNull();
    expect(() => getSkillMdUrl(skill({ sourceUrl: elsewhere }))).toThrow(
      `Skill "linear" has an unsupported source: ${elsewhere}`
    );
  });
});
