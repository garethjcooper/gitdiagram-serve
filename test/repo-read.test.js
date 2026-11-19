import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

// Point the cache at a temp dir BEFORE importing the module under test.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gds-cache-'));
process.env.GITDIAGRAM_SERVE_REPOS_CACHE_DIR = tmp;
process.env.GITDIAGRAM_SERVE_REPOS_FETCH_INTERVAL_MS = '0'; // check upstream on every request

const { resolveRepository } = await import('../src/pipeline/repo-read.js');

function git(dir, args) {
  execFileSync('git', ['-C', dir, ...args]);
}

function makeOriginRepo(name, fileContent) {
  const dir = path.join(tmp, name);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  fsSync.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  fsSync.writeFileSync(path.join(dir, 'index.js'), fileContent);
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'one']);
  return dir;
}

test('local path is used in place (source: local), cache untouched', async () => {
  const origin = makeOriginRepo('local-src', 'console.log(1)\n');
  const repo = await resolveRepository(origin);
  assert.equal(repo.source, 'local');
  assert.equal(repo.path, origin);
  assert.ok(repo.files.includes('index.js'));
  assert.match(repo.readme, /# local-src/);
  const entries = await fs.readdir(tmp);
  assert.deepEqual(entries.filter((e) => e !== 'local-src'), []);
});

test('file:// URI resolves to the same directory as local', async () => {
  const origin = makeOriginRepo('file-uri-src', 'console.log(1)\n');
  const repo = await resolveRepository(`file://${origin}`);
  assert.equal(repo.source, 'local');
  assert.equal(repo.path, origin);
});

test('remote git:// URI is cloned into cache, reused, and updated on new commits', async (t) => {
  const origin = makeOriginRepo('remote-src', 'console.log("v1")\n');
  // Serve the origin over git:// on a fixed localhost port
  const port = 19418;
  const daemon = spawn('git', ['daemon', '--reuseaddr', '--listen=127.0.0.1', `--port=${port}`, '--base-path=' + tmp, '--export-all', tmp], { stdio: 'ignore' });
  t.after(() => daemon.kill('SIGTERM'));
  // Wait for the port to accept connections
  const net = await import('node:net');
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    const tryConnect = () => {
      const s = net.createConnection(port, '127.0.0.1');
      s.on('connect', () => { s.end(); resolve(); });
      s.on('error', () => {
        s.destroy();
        if (Date.now() > deadline) reject(new Error('git daemon did not start'));
        else setTimeout(tryConnect, 100);
      });
    };
    tryConnect();
  });
  const uri = `git://127.0.0.1:${port}/remote-src`;

  // First request — clone
  const first = await resolveRepository(uri);
  assert.equal(first.source, 'cache-fresh');
  assert.equal(first.remoteUri, uri);
  assert.ok(first.path.startsWith(tmp), 'clone lives in the cache dir');
  assert.match(await fs.readFile(path.join(first.path, 'index.js'), 'utf8'), /v1/);

  // Second request, no upstream change — reuse
  const second = await resolveRepository(uri);
  assert.equal(second.source, 'cache-current');
  assert.equal(second.path, first.path, 'same cache entry reused');
  assert.equal(second.head, first.head);

  // New commit upstream — cache updated
  fsSync.writeFileSync(path.join(origin, 'index.js'), 'console.log("v2")\n');
  git(origin, ['add', '-A']);
  git(origin, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'two']);

  const third = await resolveRepository(uri);
  assert.equal(third.source, 'cache-updated');
  assert.equal(third.path, first.path, 'same cache entry updated in place');
  assert.notEqual(third.head, first.head, 'head moved to the new commit');
  assert.match(await fs.readFile(path.join(third.path, 'index.js'), 'utf8'), /v2/);
});

test('invalid local path gives a 400-style error', async () => {
  await assert.rejects(
    () => resolveRepository(path.join(tmp, 'does-not-exist')),
    (err) => err.status === 400 && /not found/.test(err.message),
  );
});
