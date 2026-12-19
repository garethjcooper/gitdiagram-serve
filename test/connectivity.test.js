import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNodeUniverse, universeNodes } from '../src/pipeline/universe.js';
import { composeGraph, buildExternalNodes, envServiceLabel } from '../src/pipeline/model.js';
import { auditConnectivity, isolatedNodes } from '../src/pipeline/connectivity.js';
import { collectEnvKeyRefs, collectEnvKeys } from '../src/pipeline/deterministic.js';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const symbolFacts = { byPath: new Map() };

// --- 1. Universe seeding: isolated product files become singleton nodes ---

test('universe: isolated source files seed singleton components from allFiles', () => {
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }], external: [] };
  const allFiles = ['src/a.js', 'src/b.js', 'scripts/seed.py', 'README.md', 'src/util.test.js'];
  const comps = buildNodeUniverse(detFacts, 2, 'dir', allFiles);
  assert.ok(comps.has('src'), 'imported dir present');
  assert.ok(comps.has('scripts'), 'isolated scripts/seed.py becomes its own group');
  assert.ok(comps.get('scripts').includes('scripts/seed.py'));
  const all = [...comps.values()].flat();
  assert.ok(!all.includes('README.md'), 'non-source file excluded');
  assert.ok(!all.includes('src/util.test.js'), 'test file excluded');
});

test('universe: without allFiles, no-imports still yields no nodes (backward compat)', () => {
  const comps = buildNodeUniverse({ internal: [], external: [] }, 2);
  assert.equal(comps.size, 0);
});

// --- 2. Consumed hosts + env refs become edges in composeGraph ---

test('composeGraph: consumedHosts create component -> host edges', () => {
  const detFacts = { internal: [{ from: 'server/src/index.js', to: 'server/src/api.js', kind: 'import' }], external: [] };
  const allFiles = ['server/src/index.js', 'server/src/api.js'];
  const { graph } = composeGraph(detFacts, symbolFacts, 2, [], 'dir', [], null, {
    allFiles,
    consumedHosts: [{ target: 'api.stripe.com', evidencePath: 'server/src/api.js' }],
  });
  const edge = graph.edges.find((e) => e.detLabel === 'uses api.stripe.com');
  assert.ok(edge, 'consumed host edge exists');
  assert.equal(edge.type, 'calls');
  assert.equal(edge.source, 'deterministic');
  const hostNode = graph.nodes.find((n) => n.id === edge.to);
  assert.equal(hostNode.path, null, 'host node is external');
  assert.match(hostNode.label, /Stripe/);
});

test('composeGraph: envRefs attach env-derived external nodes to referencing components', () => {
  const detFacts = { internal: [{ from: 'svc/main.py', to: 'svc/util.py', kind: 'py-import' }], external: [] };
  const envKeys = ['HINDSIGHT_API_URL'];
  const externals = buildExternalNodes(detFacts, envKeys);
  assert.equal(externals.length, 1);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals, 'dir', [], null, {
    allFiles: ['svc/main.py', 'svc/util.py'],
    envRefs: [{ key: 'HINDSIGHT_API_URL', from: 'svc/main.py' }],
  });
  const edge = graph.edges.find((e) => e.detLabel?.includes('HINDSIGHT_API_URL'));
  assert.ok(edge, 'env ref edge exists');
  assert.equal(edge.to, externals[0].id, 'edge points at the env-derived external node');
});

test('envServiceLabel: collapses endpoint-ish stems, rejects non-coordinate keys', () => {
  assert.equal(envServiceLabel('HINDSIGHT_API_URL'), 'Hindsight API');
  assert.equal(envServiceLabel('HINDSIGHT_API_TOKEN_URL'), 'Hindsight API');
  assert.equal(envServiceLabel('DATABASE_URL'), 'Database');
  assert.equal(envServiceLabel('OPENAI_API_KEY'), null);
  assert.equal(envServiceLabel('DATABASE__URL'), null);
});

// --- 3. Degree-0 connectivity audit ---

test('audit: degree-0 node gets a full-file fallback edge to a literal host', () => {
  const detFacts = { internal: [], external: [] };
  // worker/alone.py has no imports (isolated) and a literal URL past the head cap
  const longPad = 'x'.repeat(60_000);
  const contents = {
    'worker/alone.py': `${longPad}\nURL = "https://api.fireworks.ai/inference/v1/x"\n`,
  };
  const allFiles = ['worker/alone.py'];
  const { graph, audit } = composeGraph(detFacts, symbolFacts, 2, [], 'dir', [], null, {
    allFiles,
    connectivity: { fileContentOf: (p) => contents[p] ?? null },
  });
  assert.ok(audit.addedEdges >= 1, 'audit added an edge');
  assert.ok(audit.resolved.includes(graph.nodes[0].id), 'node marked resolved');
  assert.equal(audit.unconnected.length, 0);
  const edge = graph.edges.find((e) => e.detLabel === 'uses api.fireworks.ai');
  assert.ok(edge, 'edge to fireworks host exists');
  assert.equal(edge.evidencePath, 'worker/alone.py');
});

test('audit: truly standalone node stays unconnected and is reported', () => {
  const detFacts = { internal: [], external: [] };
  const contents = { 'tools/lonely.py': 'print("hello")\n' };
  const { graph, audit } = composeGraph(detFacts, symbolFacts, 2, [], 'dir', [], null, {
    allFiles: ['tools/lonely.py'],
    connectivity: { fileContentOf: (p) => contents[p] ?? null },
  });
  assert.equal(audit.addedEdges, 0);
  assert.equal(audit.unconnected.length, 1, 'one node remains unconnected');
  assert.equal(audit.resolved.length, 0);
  assert.equal(graph.edges.length, 0);
});

test('audit: env key in full file content creates edge to env-derived external', () => {
  const detFacts = { internal: [], external: [] };
  const externals = buildExternalNodes(detFacts, ['DOCLING_URL']);
  const contents = { 'worker/alone.py': 'import os\nX = os.environ["DOCLING_URL"]\n' };
  const r = composeGraph(detFacts, symbolFacts, 2, externals, 'dir', [], null, {
    allFiles: ['worker/alone.py'],
    connectivity: { fileContentOf: (p) => contents[p] ?? null },
  });
  const edge = r.graph.edges.find((e) => e.detLabel?.includes('DOCLING_URL'));
  assert.ok(edge, `env-key audit edge exists; got edges: ${JSON.stringify(r.graph.edges.map(e=>e.detLabel))}`);
  assert.equal(edge.to, externals[0].id);
});

test('isolatedNodes: returns nodes with zero incident edges', () => {
  const g = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }] };
  assert.deepEqual(isolatedNodes(g).map((n) => n.id), ['c']);
});

test('regression: trailing/double-dot hosts never crash hostLabel (hindsight run failure)', async () => {
  const { extractLiteralUrls } = await import('../src/pipeline/surface.js');
  // prose-style URLs with a trailing dot must not produce an empty host segment
  const urls = extractLiteralUrls('see https://api.stripe.com. for docs, or https://a..b.com/x');
  assert.ok(urls.some((u) => u.includes('api.stripe.com')), 'trailing dot host still captured');
  assert.ok(!urls.some((u) => /\.$/.test(u.replace(/^https?:\/\//, '').split('/')[0])), 'no host with trailing dot');
  // and composeGraph must not throw on such a host
  const detFacts = { internal: [], external: [] };
  const r = composeGraph(detFacts, symbolFacts, 2, [], 'dir', [], null, {
    allFiles: ['worker/alone.py'],
    consumedHosts: [{ target: 'api.stripe.com.', evidencePath: 'worker/alone.py' }],
    connectivity: { fileContentOf: () => 'const u = "https://api.stripe.com./v1";\n' },
  });
  assert.ok(r.graph.nodes.length >= 1);
  const hostNode = r.graph.nodes.find((n) => n.path == null);
  assert.ok(hostNode && !hostNode.label.endsWith('.'), `label clean: ${hostNode?.label}`);
});

// --- 4. collectEnvKeyRefs / collectEnvKeys per-file ---

test('universe: config and .d.ts files are not product components', () => {
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }], external: [] };
  const allFiles = ['src/a.js', 'src/b.js', 'server/eslint.config.mjs', 'ui/next.config.ts', 'ui/types/x.d.ts', 'vite.config.js'];
  const comps = buildNodeUniverse(detFacts, 2, 'dir', allFiles);
  const all = [...comps.values()].flat();
  assert.ok(!all.some((f) => /\.(?:config|setup)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/.test(f)), `config/decl files excluded: ${all.join(',')}`);
});

test('universeNodes: representative is the hub (most inbound imports), not shortest path', () => {
  const comps = new Map([['server/src', ['server/src/cache.js', 'server/src/index.js', 'server/src/routes/api.js']]]);
  const edges = [
    { from: 'server/src/routes/api.js', to: 'server/src/index.js', kind: 'import' },
    { from: 'server/scripts/init-db.js', to: 'server/src/index.js', kind: 'import' },
    { from: 'server/src/index.js', to: 'server/src/cache.js', kind: 'import' },
  ];
  const [n] = universeNodes(comps, edges);
  assert.equal(n.path, 'server/src/index.js', 'hub with 2 inbound imports wins over shortest cache.js');
});

test('env key extraction: getEnv( helper form is captured (ARCHITXT_GOTENBERG_URL case)', async () => {
  const { extractEnvKeys } = await import('../src/pipeline/deterministic.js');
  const src = `const url = getEnv('ARCHITXT_GOTENBERG_URL', 'http://localhost:3031');\nconst other = process.env.DOCLING_SERVICE_URL || 'x';`;
  const keys = extractEnvKeys(src);
  assert.ok(keys.includes('ARCHITXT_GOTENBERG_URL'), `got: ${keys.join(',')}`);
  assert.ok(keys.includes('DOCLING_SERVICE_URL'));
});

test('callsites: searchParams.get(...) is NOT a service client call', async () => {
  const { extractCallSites } = await import('../src/pipeline/callsites.js');
  const src = `const searchParams = useSearchParams();\nif (searchParams.get('upload') === 'true') {}\nconst real = db.query('SELECT 1');`;
  const sites = extractCallSites(src);
  assert.ok(!sites.some((s) => s.target === 'searchparams'), `no phantom searchparams: ${JSON.stringify(sites)}`);
  assert.ok(sites.some((s) => s.target === 'db'), 'real db call still found');
});

test('composeGraph: env ref via getEnv() helper attaches external node to referencing component', () => {
  const detFacts = { internal: [{ from: 'server/src/index.js', to: 'server/src/api.js', kind: 'import' }], external: [] };
  const externals = buildExternalNodes(detFacts, ['ARCHITXT_GOTENBERG_URL']);
  assert.equal(externals.length, 1);
  assert.match(externals[0].label, /Gotenberg/);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals, 'dir', [], null, {
    allFiles: ['server/src/index.js', 'server/src/api.js'],
    envRefs: [{ key: 'ARCHITXT_GOTENBERG_URL', from: 'server/src/index.js' }],
  });
  const edge = graph.edges.find((e) => e.detLabel?.includes('ARCHITXT_GOTENBERG_URL'));
  assert.ok(edge, 'gotenberg env edge exists');
  assert.equal(edge.to, externals[0].id);
});

test('collectEnvKeyRefs returns per-file refs; collectEnvKeys still returns sorted unique keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gds-env-'));
  mkdirSync(join(dir, 'a'), { recursive: true });
  mkdirSync(join(dir, 'b'), { recursive: true });
  writeFileSync(join(dir, 'a', 'x.py'), 'import os\nU = os.environ["HINDSIGHT_API_URL"]\n');
  writeFileSync(join(dir, 'b', 'y.py'), 'import os\nV = os.environ["HINDSIGHT_API_TOKEN_URL"]\nW = os.environ["HINDSIGHT_API_URL"]\n');
  const repo = { path: dir, head: 'h', files: ['a/x.py', 'b/y.py'] };
  const refs = await collectEnvKeyRefs(repo);
  const keys = refs.map((r) => r.key).sort();
  assert.deepEqual(keys, ['HINDSIGHT_API_TOKEN_URL', 'HINDSIGHT_API_URL', 'HINDSIGHT_API_URL']);
  assert.ok(refs.some((r) => r.key === 'HINDSIGHT_API_URL' && r.from === 'a/x.py'));
  assert.ok(refs.some((r) => r.key === 'HINDSIGHT_API_URL' && r.from === 'b/y.py'));
  const plain = await collectEnvKeys(repo);
  assert.deepEqual(plain, ['HINDSIGHT_API_TOKEN_URL', 'HINDSIGHT_API_URL']);
});
