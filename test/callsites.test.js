import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCallSites } from '../src/pipeline/callsites.js';
import { composeGraph } from '../src/pipeline/model.js';
import { compileStructuredReport } from '../src/pipeline/report.js';

test('callsites: fetch with literal URL and method option', () => {
  const code = `
    const res = await fetch('https://api.stripe.com/v1/charges', { method: 'POST', body: JSON.stringify(data) });
  `;
  const out = extractCallSites(code);
  const hit = out.find((c) => c.target === 'api.stripe.com');
  assert.ok(hit, JSON.stringify(out));
  assert.equal(hit.kind, 'http');
  assert.equal(hit.type, 'calls');
  assert.equal(hit.label, 'POST https://api.stripe.com/v1/charges');
});

test('callsites: axios.get and axios({url, method})', () => {
  const code = `
    import axios from 'axios';
    await axios.get('https://api.example.org/v2/items');
    await axios({ url: 'https://billing.internal.corp/v1/invoices', method: 'get' });
  `;
  const out = extractCallSites(code);
  assert.ok(out.some((c) => c.target === 'api.example.org' && c.label === 'GET https://api.example.org/v2/items'));
  assert.ok(out.some((c) => c.target === 'billing.internal.corp' && c.label.startsWith('GET https://billing.internal.corp')));
});

test('callsites: python requests.post', () => {
  const code = `import requests\nresp = requests.post("https://hooks.slack.example.com/services/T00/B00", json=payload)`;
  const out = extractCallSites(code);
  const hit = out.find((c) => c.target === 'hooks.slack.example.com');
  assert.ok(hit);
  assert.equal(hit.label, 'POST https://hooks.slack.example.com/services/T00/B00');
});

test('callsites: db/redis client verbs map to reads/writes with arg token', () => {
  const code = `
    await db.query('SELECT * FROM invoices WHERE id = 1');
    await redis.set('session:abc', '1');
    await db.insert('INSERT INTO logs VALUES (1)');
  `;
  const out = extractCallSites(code);
  assert.ok(out.some((c) => c.target === 'db' && c.type === 'reads' && c.label === 'reads SELECT'));
  assert.ok(out.some((c) => c.target === 'redis' && c.type === 'writes' && c.label === 'writes session'));
  assert.ok(out.some((c) => c.target === 'db' && c.type === 'writes' && c.label === 'writes INSERT'));
});

test('callsites: generic http client member call with literal URL', () => {
  const code = `await client.post("https://api.external-svc.io/v1/charge", body);`;
  const out = extractCallSites(code);
  assert.ok(out.some((c) => c.target === 'api.external-svc.io' && c.label === 'POST https://api.external-svc.io/v1/charge'));
});

test('callsites: variable-only URLs are not captured (surface.js covers those)', () => {
  assert.deepEqual(extractCallSites('await fetch(url); await fetch(`${base}/v1/x`); client.post(path);'), []);
});

test('callsites: bare map/set receivers are ignored (noise guard)', () => {
  const code = 'internal.set(`a -> b`, x); seen.set("x", 1); const out = []; out.push(1);';
  assert.deepEqual(extractCallSites(code), []);
});

test('callsites: ignores localhost/doc hosts and noise receivers', () => {
  const code = `
    fetch('http://localhost:5002/v1/analyze');
    fetch('https://example.com/x');
    res.json(); console.log('x'); req.body;
    process.env.FOO;
  `;
  const out = extractCallSites(code);
  assert.equal(out.length, 0, JSON.stringify(out));
});

test('graph: call-site edges are deterministic with detLabel and evidence', () => {
  const detFacts = { internal: [
    { from: 'src/api/client.js', to: 'src/api/server.js', kind: 'import' },
  ], external: [] };
  const callSites = [
    { from: 'src/api/client.js', target: 'api.stripe.com', kind: 'http', type: 'calls', label: 'POST https://api.stripe.com/v1/charges' },
    { from: 'src/api/client.js', target: 'db', kind: 'client', type: 'reads', label: 'reads SELECT' },
  ];
  const { graph } = composeGraph(detFacts, { byPath: new Map() }, [], callSites, null, { allFiles: ['src/api/client.js', 'src/api/server.js'] });
  const http = graph.edges.find((e) => e.detLabel === 'POST https://api.stripe.com/v1/charges');
  assert.ok(http, 'http call-site edge present');
  assert.equal(http.source, 'deterministic');
  assert.equal(http.evidencePath, 'src/api/client.js');
  assert.ok(graph.nodes.some((n) => n.path === null && /^api\.stripe\.com$/i.test(n.label.replace(/\./g, '.'))), 'external host node created');
  assert.ok(graph.nodes.some((n) => n.id.startsWith('s') && n.label === 'db'), 'client node created');
  const dbEdge = graph.edges.find((e) => e.detLabel === 'reads SELECT');
  assert.equal(dbEdge.type, 'reads');

  // Determinism: identical across runs; report shows detLabel not LLM label
  const again = composeGraph(detFacts, { byPath: new Map() }, [], JSON.parse(JSON.stringify(callSites)), null, { allFiles: ['src/api/client.js', 'src/api/server.js'] }).graph;
  assert.equal(JSON.stringify(again.edges), JSON.stringify(graph.edges));
  const md = compileStructuredReport(graph);
  assert.match(md, /\| POST https:\/\/api\.stripe\.com\/v1\/charges \| .* \| `src\/api\/client\.js` \|/);
  assert.match(md, /\| reads SELECT \|/);
});

test('graph: LLM label overwrite does not leak into report verb', () => {
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }] };
  const callSites = [{ from: 'src/a.js', target: 'db', kind: 'client', type: 'reads', label: 'reads users' }];
  const { graph } = composeGraph(detFacts, { byPath: new Map() }, [], callSites, null, { allFiles: ['src/a.js', 'src/b.js'] });
  // simulate the annotation merge (LLM rewrites `label` only)
  graph.edges.forEach((e) => { e.label = 'LLM prose label'; });
  const md = compileStructuredReport(graph);
  assert.match(md, /reads users/);
  assert.ok(!md.includes('LLM prose label'));
});
