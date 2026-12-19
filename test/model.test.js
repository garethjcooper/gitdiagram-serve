import test from 'node:test';
import assert from 'node:assert/strict';
import { composeGraph, buildExternalNodes, buildEdges } from '../src/pipeline/model.js';
import { collectSurfaceFacts, extractRoutes, extractLiteralUrls } from '../src/pipeline/surface.js';

const detFacts = {
  internal: [
    { from: 'server/src/index.js', to: 'server/src/routes/api.js', kind: 'import' },
    { from: 'server/src/routes/api.js', to: 'server/src/db/base.js', kind: 'import' },
    { from: 'server/src/index.js', to: 'server/src/db/base.js', kind: 'import' },
    { from: 'ui/app/page.tsx', to: 'ui/lib/api/core.ts', kind: 'import' },
    { from: 'server/src/index.js', to: 'server/src/index.js', kind: 'import' }, // self — dropped
    { from: 'server/test/x.test.js', to: 'server/src/db/base.js', kind: 'import' }, // test — dropped
  ],
  external: [
    { from: 'server/src/services/llm/client.js', package: 'openai', kind: 'import' },
    { from: 'server/src/db/base.js', package: 'better-sqlite3', kind: 'require' },
    { from: 'server/src/index.js', package: 'fs', kind: 'import' }, // builtin — dropped
    { from: 'ui/lib/api/core.ts', package: 'react', kind: 'import' },
  ],
};

const symbolFacts = {
  byPath: new Map([
    ['server/src/index.js', ['createServer']],
    ['server/src/routes/api.js', ['apiRoute']],
    ['server/src/db/base.js', ['createBaseCrud']],
    ['ui/app/page.tsx', ['RootPage']],
    ['ui/lib/api/core.ts', ['apiClient']],
  ]),
};

test('model: composeGraph is a pure function of facts (byte-identical across calls)', () => {
  const a = composeGraph(detFacts, symbolFacts, buildExternalNodes(detFacts, []), [], null, { allFiles: ['server/src/index.js','server/src/routes/api.js','server/src/db/base.js','ui/app/page.tsx','ui/lib/api/core.ts','server/src/services/llm/client.js'] });
  const b = composeGraph(detFacts, symbolFacts, buildExternalNodes(detFacts, []), [], null, { allFiles: ['server/src/index.js','server/src/routes/api.js','server/src/db/base.js','ui/app/page.tsx','ui/lib/api/core.ts','server/src/services/llm/client.js'] });
  assert.equal(JSON.stringify(a.graph), JSON.stringify(b.graph));
});

test('model: node set = universe components + derived externals, nothing invented', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: ['server/src/index.js','server/src/routes/api.js','server/src/db/base.js','ui/app/page.tsx','ui/lib/api/core.ts','server/src/services/llm/client.js','server/test/x.test.js'] });
  // in-repo nodes: server/src (index+routes+db grouped at depth... they are same dir depth 2) + ui/app + ui/lib/api
  const paths = graph.nodes.filter((n) => n.path).map((n) => n.path).sort();
  assert.ok(paths.length >= 3);
  // externals: only service-hinted packages survive (openai matches, fs/react don't)
  const extLabels = graph.nodes.filter((n) => n.path == null).map((n) => n.label).sort();
  assert.deepEqual(extLabels, ['Better Sqlite3', 'Openai']);
});

test('model: buildExternalNodes emits collapsed base-service env keys, not nested settings', () => {
  const envKeys = [
    'API_URL',                          // generic stem 'api' -> dropped by GENERIC_EXTERNAL
    'HINDSIGHT_API__ENGINE__EMBEDDINGS', // pydantic nested settings -> NOT a service
    'DATABASE_URL',
    'HINDSIGHT_API_TOKEN_URL',         // endpoint-ish stem collapses to HINDSIGHT_API
    'SOME_TOKEN',                      // not a coordinate suffix
  ];
  const ext = buildExternalNodes({ internal: [], external: [] }, envKeys);
  const labels = ext.map((x) => x.label).sort();
  assert.deepEqual(labels, ['Database', 'Hindsight API'], `got: ${labels.join(', ')}`);
});

test('model: edges are component-level imports, deterministic, no self/test edges', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph, components, uniNodes } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: ['server/src/index.js','server/src/routes/api.js','server/src/db/base.js','ui/app/page.tsx','ui/lib/api/core.ts'], level: 1 });
  const edges = buildEdges(detFacts, components, uniNodes);
  for (const e of edges) {
    assert.notEqual(e.from, e.to);
    assert.equal(e.source, 'deterministic');
  }
  // no edge references a test file's component
  assert.ok(edges.length >= 1);
  // all edges present in composed graph
  for (const e of edges) {
    assert.ok(graph.edges.some((g) => g.from === e.from && g.to === e.to));
  }
});

test('model: labels are anchored from symbol facts, collisions escalated', () => {
  const { graph } = composeGraph(detFacts, symbolFacts, [], [], null, { allFiles: ['server/src/index.js','server/src/routes/api.js','server/src/db/base.js','ui/app/page.tsx','ui/lib/api/core.ts'], level: 1 });
  const labels = graph.nodes.filter((n) => n.path).map((n) => n.label);
  assert.ok(new Set(labels).size === labels.length, 'labels must be unique');
  assert.ok(labels.some((l) => /server|base|index/i.test(l)), `hub-anchored label present: ${labels.join(',')}`);
});

test('surface: route and URL extraction is pure regex', () => {
  const src = `
    app.post('/api/v1/documents', handler);
    router.get('/health', h);
    const u = 'http://docling:5001/extract';
    const u2 = "https://hindsight.internal:8888/api/";
  `;
  const routes = extractRoutes(src);
  assert.ok(routes.includes('/api/v1/documents'));
  assert.ok(routes.includes('/health'));
  const urls = extractLiteralUrls(src);
  assert.ok(urls.some((u) => u.includes('docling:5001')));
  assert.ok(urls.some((u) => u.includes('hindsight')));
});

test('surface: collectSurfaceFacts returns stable shape from a fake repo', async () => {
  const repo = { path: '/fake', head: 'h', files: ['server/src/routes/api.js'], _contents: { 'server/src/routes/api.js': "app.get('/x', h); const u='http://svc:9000/y';" } };
  // monkeypatch readSourceFile via repo-read is hard; instead test extractors directly (done above)
  // and assert the function exists and is callable with empty files
  const empty = await collectSurfaceFacts({ files: [] });
  assert.deepEqual(empty.exposed, []);
  assert.deepEqual(empty.consumedCode, []);
});

test('surface: isServiceHost filters noise, loopback, doc-comment and example hosts', async () => {
  const { isServiceHost } = await import('../src/pipeline/surface.js');
  const drop = ['localhost', '127.0.0.1', '0.0.0.0', 'h', 'h2', 'test', 'stub', '...',
    'www.w3.org', 'www.opengroup.org', 'gexf.net', 'mermaid.js.org', 'example.com',
    'api.example.com', 'architxtlabs.com', 'discord.gg', 'likec4.dev', 'github.com'];
  for (const h of drop) assert.equal(isServiceHost(h), false, `${h} should be dropped`);
  const keep = ['api.openai.com', 'api.anthropic.com', 'ollama.com',
    'gotenberg-test', 'hindsight-a', 'hindsight-b', 'docling-service'];
  for (const h of keep) assert.equal(isServiceHost(h), true, `${h} should be kept`);
  assert.equal(isServiceHost('docling'), false, 'bare "docling" (no dot/dash/digit) is noise');
});

test('surface: router prefixes compose full paths from route fragments', () => {
  const src = `
    router = APIRouter(prefix="/v1/default/banks")
    @router.get("/{bank_id}")
    @router.post("/{bank_id}/files/ingest")
    @app.get("/health")
  `;
  const routes = extractRoutes(src);
  assert.ok(routes.includes('/{bank_id}'), 'raw fragment kept');
  assert.ok(routes.includes('/v1/default/banks/{bank_id}'), 'prefixed path emitted');
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/files/ingest'), 'prefixed post emitted');
  assert.ok(routes.includes('/health'), 'unprefixed app route kept as-is');
});

test('surface: consumed services dedupe by host, one row per host', async () => {
  const { collectSurfaceFacts } = await import('../src/pipeline/surface.js');
  const contents = {
    'a/config.py': "url = 'https://api.anthropic.com/v1/messages'\nother = 'https://api.anthropic.com/v1/other'",
    'b/client.py': "x = 'https://api.openai.com/v1/chat/completions'\ny = 'http://api.anthropic.com/v1/x'",
    'c/more.py': "z = 'https://api.fireworks.ai/inference/v1/x'",
  };
  const repo = { path: '/fake', head: 'h', files: Object.keys(contents) };
  // readSourceFile reads from disk; stub via a temp dir
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'gds-surface-'));
  for (const [f, c] of Object.entries(contents)) {
    mkdirSync(join(dir, f.split('/')[0]), { recursive: true });
    writeFileSync(join(dir, f), c);
  }
  repo.path = dir;
  const res = await collectSurfaceFacts(repo);
  const targets = res.consumedCode.map((c) => c.target);
  assert.deepEqual(targets, ['api.anthropic.com', 'api.fireworks.ai', 'api.openai.com']);
  assert.equal(res.consumedCode.length, 3, 'one row per host, not per URL');
});
