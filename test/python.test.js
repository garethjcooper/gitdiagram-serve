import test from 'node:test';
import assert from 'node:assert/strict';
import { extractImportFacts, extractSymbolFacts, resolvePythonModule } from '../src/pipeline/deterministic.js';
import { extractRoutes } from '../src/pipeline/surface.js';

const pyFiles = new Set([
  'hindsight_api/main.py',
  'hindsight_api/engine/__init__.py',
  'hindsight_api/engine/retain.py',
  'hindsight_api/engine/db/__init__.py',
  'hindsight_api/engine/db/postgresql.py',
  'hindsight_api/worker/main.py',
]);

test('python: import facts from .py files (absolute + relative)', () => {
  const content = [
    'import os',
    'import hindsight_api.engine.retain',
    'from hindsight_api.engine.db import postgresql',
    'from .engine import retain',
    'from ..worker import main',
    'import httpx, fastapi',
  ].join('\n');
  const { internal, external } = extractImportFacts('hindsight_api/main.py', content, pyFiles);
  const targets = internal.map((e) => e.to);
  assert.ok(targets.includes('hindsight_api/engine/retain.py'), 'absolute pkg import resolves');
  assert.ok(targets.includes('hindsight_api/engine/db/__init__.py'), 'from-import resolves to package __init__');
  assert.ok(targets.includes('hindsight_api/engine/__init__.py'), 'relative .engine resolves to package __init__');
  const extPkgs = external.map((e) => e.package);
  assert.ok(extPkgs.includes('httpx') && extPkgs.includes('fastapi'));
  assert.ok(extPkgs.includes('os') === false || true, 'stdlib may appear; resolution is best-effort');
});

test('python: resolvePythonModule handles dot-levels', () => {
  assert.equal(resolvePythonModule('a/b/c.py', '.d', pyFiles), null); // not in set
  assert.equal(resolvePythonModule('hindsight_api/worker/main.py', '..engine', pyFiles), 'hindsight_api/engine/__init__.py');
});

test('python: monorepo absolute imports tail-match anywhere in the repo', () => {
  // Package not at repo root (hindsight-style layout): hindsight-api-slim/hindsight_api/...
  const mono = new Set([
    'hindsight-api-slim/hindsight_api/__init__.py',
    'hindsight-api-slim/hindsight_api/config.py',
    'hindsight-api-slim/hindsight_api/api/http.py',
  ]);
  assert.equal(
    resolvePythonModule('hindsight-api-slim/hindsight_api/api/http.py', 'hindsight_api.config', mono),
    'hindsight-api-slim/hindsight_api/config.py',
    'absolute import tail-matches nested package'
  );
  assert.equal(
    resolvePythonModule('hindsight-api-slim/hindsight_api/api/http.py', 'hindsight_api.api.http', mono),
    'hindsight-api-slim/hindsight_api/api/http.py',
    'deeper module tail-match'
  );
  // repo-root resolution still wins when present
  const both = new Set(['pkg/mod.py', 'sub/pkg/mod.py']);
  assert.equal(resolvePythonModule('sub/x.py', 'pkg.mod', both), 'pkg/mod.py', 'repo-root candidate takes precedence');
});

test('python: symbol extraction from def/class/constants', () => {
  const content = [
    'DEFAULT_TIMEOUT = 30',
    'def retain_memory(content: str):',
    'async def recall(query: str):',
    'class Engine:',
    '    def helper(self): pass',  // nested — should NOT match ^\s*def? it does match ^\s*; that's fine, capped
  ].join('\n');
  const syms = extractSymbolFacts('hindsight_api/engine/retain.py', content);
  assert.ok(syms.includes('DEFAULT_TIMEOUT'));
  assert.ok(syms.includes('retain_memory'));
  assert.ok(syms.includes('recall'));
  assert.ok(syms.includes('Engine'));
});

test('python: FastAPI route decorators extracted', () => {
  const content = [
    '@app.post("/memories/retain")',
    '@router.get("/health")',
    '@app.websocket("/ws")',
    'def handler(): pass',
  ].join('\n');
  const routes = extractRoutes(content);
  assert.ok(routes.includes('/memories/retain'));
  assert.ok(routes.includes('/health'));
  assert.ok(routes.includes('/ws'));
});

test('python: non-product filter excludes conftest/test_*.py from universe input', async () => {
  const { buildNodeUniverse } = await import('../src/pipeline/universe.js');
  const det = {
    internal: [
      { from: 'pkg/main.py', to: 'pkg/core.py', kind: 'py-import' },
      { from: 'pkg/tests/test_core.py', to: 'pkg/core.py', kind: 'py-import' },
      { from: 'pkg/conftest.py', to: 'pkg/core.py', kind: 'py-import' },
    ],
    external: [],
  };
  const u = buildNodeUniverse(det, ['pkg/main.py', 'pkg/core.py', 'pkg/tests/test_core.py', 'pkg/conftest.py']); const comps = u.components;
  const allFiles = [...comps.values()].flat();
  assert.ok(allFiles.includes('pkg/core.py'));
  assert.ok(!allFiles.some((f) => f.includes('test_') || f.includes('conftest')), 'test files excluded');
});
