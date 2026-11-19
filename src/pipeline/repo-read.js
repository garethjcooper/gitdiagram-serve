/**
 * Local repository reader. Replaces gitdiagram's GitHub-API fetch (github.ts)
 * with filesystem + git reads, so any local checkout (public, private,
 * non-GitHub) can be analyzed.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);
const MAX_README_BYTES = 750_000;

async function git(repoPath, args) {
  const { stdout } = await exec('git', ['-C', repoPath, ...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export async function readRepository(repoPath) {
  const abs = path.resolve(repoPath);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw Object.assign(new Error(`Repository path not found or not a directory: ${abs}`), { status: 400 });
  }

  let head = null, branch = null, files = [];
  try {
    head = (await git(abs, ['rev-parse', 'HEAD'])).trim();
    branch = (await git(abs, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    files = (await git(abs, ['ls-files'])).split('\n').filter(Boolean);
  } catch {
    throw Object.assign(new Error(`Not a git repository (or git unavailable): ${abs}`), { status: 400 });
  }

  let readme = null;
  const readmePath = files.find((f) => /^readme(\.|$)/i.test(path.basename(f)));
  if (readmePath) {
    const buf = await fs.readFile(path.join(abs, readmePath)).catch(() => null);
    if (buf) readme = buf.subarray(0, MAX_README_BYTES).toString('utf8');
  }

  return { path: abs, head, branch, files, readme };
}

export async function readSourceFile(repo, filePath) {
  return fs.readFile(path.join(repo.path, filePath), 'utf8').catch(() => null);
}
