import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { FileSystemError, FileSystemErrorCodes } from '../types';
import { LocalFileSystem } from './local-fs';

/**
 * A repository can hold links that lead out of it. The provider works on the
 * project's own files only, so it reads, writes and changes nothing through
 * such a link, while links that stay in the project work as before. Real
 * links on a real disk; 'junction' needs no privilege on Windows and is a
 * plain symlink elsewhere.
 */
describe('LocalFileSystem and links', () => {
  const escape = { code: FileSystemErrorCodes.PATH_ESCAPE };
  let root: string;
  let project: string;
  let outside: string;
  let projectFs: LocalFileSystem;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-links-'));
    project = path.join(root, 'project');
    outside = path.join(root, 'outside');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(project, 'src', 'a.txt'), 'inside');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
    fs.writeFileSync(path.join(outside, 'secret.png'), 'outside');
    fs.symlinkSync(outside, path.join(project, 'docs'), 'junction');
    fs.symlinkSync(path.join(project, 'src'), path.join(project, 'alias'), 'junction');
    projectFs = new LocalFileSystem(project);
  });

  afterEach(() => removeDirSync(root));

  const outsideFiles = () => fs.readdirSync(outside).sort();

  it('does not read, list or describe files outside the project', async () => {
    await expect(projectFs.read('docs/secret.txt')).rejects.toMatchObject(escape);
    await expect(projectFs.readImage('docs/secret.png')).rejects.toMatchObject(escape);
    await expect(projectFs.list('docs')).rejects.toMatchObject(escape);
    await expect(projectFs.realPath('docs')).rejects.toMatchObject(escape);
    expect(await projectFs.stat('docs/secret.txt')).toBeNull();
    expect(await projectFs.exists('docs/secret.txt')).toBe(false);
  });

  it('does not write, copy, create or remove files outside the project', async () => {
    await expect(projectFs.write('docs/secret.txt', 'changed')).rejects.toMatchObject(escape);
    await expect(projectFs.write('docs/new/x.txt', 'new')).rejects.toMatchObject(escape);
    await expect(projectFs.mkdir('docs/new')).rejects.toMatchObject(escape);
    await expect(projectFs.copyFile('src/a.txt', 'docs/a.txt')).rejects.toMatchObject(escape);
    await expect(projectFs.copyFile('docs/secret.txt', 'copy.txt')).rejects.toMatchObject(escape);
    await expect(projectFs.remove('docs/secret.txt')).rejects.toMatchObject(escape);

    expect(outsideFiles()).toEqual(['secret.png', 'secret.txt']);
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('outside');
    expect(fs.existsSync(path.join(project, 'copy.txt'))).toBe(false);
  });

  it('does not create a file through a link whose target is not there yet', async () => {
    fs.symlinkSync(path.join(outside, 'later'), path.join(project, 'later'), 'junction');
    await expect(projectFs.write('later', 'x')).rejects.toMatchObject(escape);
    await expect(projectFs.write('later/x.txt', 'x')).rejects.toMatchObject(escape);
    expect(outsideFiles()).toEqual(['secret.png', 'secret.txt']);
  });

  it('removes the link itself and leaves what it points at', async () => {
    expect(await projectFs.exists('docs')).toBe(true);
    expect(await projectFs.remove('docs')).toEqual({ success: true });
    expect(fs.readdirSync(project).sort()).toEqual(['alias', 'src']);
    expect(outsideFiles()).toEqual(['secret.png', 'secret.txt']);
  });

  it('reports a path below a file as not found', async () => {
    await expect(projectFs.read('src/a.txt/x.txt')).rejects.toMatchObject({
      code: FileSystemErrorCodes.NOT_FOUND,
    });
  });

  it('refuses a name no filesystem can hold with its own error, wherever it is', async () => {
    const tooLong = 'x'.repeat(5000);
    await expect(projectFs.read(tooLong)).rejects.toBeInstanceOf(FileSystemError);
    await expect(projectFs.write(tooLong, 'x')).rejects.toBeInstanceOf(FileSystemError);
    await expect(projectFs.write(`docs/${tooLong}`, 'x')).rejects.toMatchObject(escape);
    expect(fs.readdirSync(project).sort()).toEqual(['alias', 'docs', 'src']);
    expect(outsideFiles()).toEqual(['secret.png', 'secret.txt']);
  });

  it('follows a link that stays in the project', async () => {
    expect((await projectFs.read('alias/a.txt')).content).toBe('inside');
    await projectFs.write('alias/new.txt', 'written');
    expect(fs.readFileSync(path.join(project, 'src', 'new.txt'), 'utf8')).toBe('written');
  });

  it('works in a project folder that is itself opened through a link', async () => {
    const link = path.join(root, 'project-link');
    fs.symlinkSync(project, link, 'junction');
    const linked = new LocalFileSystem(link);
    expect((await linked.read('src/a.txt')).content).toBe('inside');
    await expect(linked.read('docs/secret.txt')).rejects.toMatchObject(escape);
  });
});
