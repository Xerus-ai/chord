import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { GIT_EXECUTABLE } from '@main/core/utils/exec';
import { removeDirSync } from '@main/lib/remove-dir-sync';
import { copyFilesToCheckout } from './copy-files-to-checkout';

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await new LocalExecutionContext({ root: cwd }).exec(GIT_EXECUTABLE, args);
  return stdout.trim();
}

describe('copyFilesToCheckout', () => {
  let root: string;
  let repoDir: string;
  let checkoutDir: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-files-'));
    repoDir = path.join(root, 'repo');
    checkoutDir = path.join(root, 'checkout');
    fs.mkdirSync(repoDir);
    await git(['init'], repoDir);
    await git(['config', 'user.email', 'test@test.com'], repoDir);
    await git(['config', 'user.name', 'Test'], repoDir);
    fs.writeFileSync(path.join(repoDir, '.gitignore'), '.env\n.env.local\n');
    fs.writeFileSync(path.join(repoDir, '.env.example'), 'TRACKED=1');
    await git(['add', '.'], repoDir);
    await git(['commit', '-m', 'init'], repoDir);
    await git(['worktree', 'add', '-b', 'lane', checkoutDir], repoDir);
    fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=abc');
    fs.writeFileSync(path.join(repoDir, '.env.local'), 'LOCAL=1');
  });

  afterEach(() => {
    removeDirSync(root);
  });

  it('copies gitignored matches into the checkout', async () => {
    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env*'],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.copied.sort()).toEqual(['.env', '.env.local']);
    expect(fs.readFileSync(path.join(checkoutDir, '.env'), 'utf8')).toBe('SECRET=abc');
  });

  it('never overwrites a tracked file, even when the pattern matches it', async () => {
    fs.writeFileSync(path.join(repoDir, '.env.example'), 'LOCAL EDIT IN ROOT');

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env*'],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.copied).not.toContain('.env.example');
    expect(fs.readFileSync(path.join(checkoutDir, '.env.example'), 'utf8')).toBe('TRACKED=1');
  });

  it('copies a file whose name starts with two dots', async () => {
    fs.appendFileSync(path.join(repoDir, '.gitignore'), '..local.env\n');
    fs.writeFileSync(path.join(repoDir, '..local.env'), 'DOTS=1');

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['..local.env'],
    });

    expect(result).toEqual({ success: true, data: { copied: ['..local.env'], kept: [] } });
    expect(fs.readFileSync(path.join(checkoutDir, '..local.env'), 'utf8')).toBe('DOTS=1');
  });

  it('never copies from outside the repository', async () => {
    fs.writeFileSync(path.join(root, 'outside.txt'), 'private');

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['../outside.txt'],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.copied).toEqual([]);
    expect(fs.existsSync(path.join(root, 'outside.txt'))).toBe(true);
    expect(fs.existsSync(path.join(checkoutDir, '..', 'outside.txt'))).toBe(true);
    expect(fs.readdirSync(checkoutDir)).not.toContain('outside.txt');
  });

  it('copies nothing when a link in the checkout leads the copy elsewhere', async () => {
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.appendFileSync(path.join(repoDir, '.gitignore'), 'config/.env\n');
    fs.mkdirSync(path.join(repoDir, 'config'));
    fs.writeFileSync(path.join(repoDir, 'config', '.env'), 'SECRET=abc');
    fs.symlinkSync(outside, path.join(checkoutDir, 'config'), 'junction');

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env', 'config/.env'],
    });

    expect(result).toMatchObject({
      success: false,
      error: { type: 'destination_linked', path: 'config/.env' },
    });
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(checkoutDir, '.env'))).toBe(false);
  });

  it('never writes a copied file into another file of the checkout', async () => {
    fs.symlinkSync('.env.example', path.join(checkoutDir, '.env'));

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env'],
    });

    expect(result).toMatchObject({ success: false, error: { type: 'destination_linked' } });
    expect(fs.readFileSync(path.join(checkoutDir, '.env.example'), 'utf8')).toBe('TRACKED=1');
  });

  it('keeps a file that setup linked to the main checkout, so setup can run again', async () => {
    fs.symlinkSync(path.join(repoDir, '.env'), path.join(checkoutDir, '.env'));

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env*'],
    });

    expect(result).toEqual({ success: true, data: { copied: ['.env.local'], kept: ['.env'] } });
    expect(fs.readFileSync(path.join(repoDir, '.env'), 'utf8')).toBe('SECRET=abc');
  });

  it('copies a file with a non-ASCII name', async () => {
    fs.appendFileSync(path.join(repoDir, '.gitignore'), '*.key\n');
    fs.writeFileSync(path.join(repoDir, 'clé.key'), 'k');

    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['*.key'],
    });

    expect(result).toEqual({ success: true, data: { copied: ['clé.key'], kept: [] } });
  });

  it('refuses the whole copy when the matches exceed the file limit', async () => {
    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env*'],
      limits: { maxFiles: 1, maxBytes: 1024 },
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.type).toBe('limit_exceeded');
    expect(fs.existsSync(path.join(checkoutDir, '.env'))).toBe(false);
  });

  it('refuses the whole copy when the matches exceed the size limit', async () => {
    const result = await copyFilesToCheckout({
      repoPath: repoDir,
      checkoutPath: checkoutDir,
      patterns: ['.env*'],
      limits: { maxFiles: 100, maxBytes: 5 },
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.type).toBe('limit_exceeded');
  });
});
