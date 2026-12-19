import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSymbolFacts,
  formatSymbolIndex,
  collectSymbolFacts,
  clearSymbolCache,
  resolveSymbolCacheEnabled,
} from '../src/pipeline/deterministic.js';
import {
  resolveAnchorLabels,
  titleCase,
  anchorNameForPath,
  bestSymbolForPath,
  anchorGraphLabels,
} from '../src/pipeline/anchor.js';

test('extractSymbolFacts catches ESM decls, export lists, TS types, CJS', () => {
  const content = `
export function generateGraph() {}
export default class Server {}
export const MAX = 10;
export interface Repo { path: string }
export type Kind = 'a' | 'b';
export enum Color { Red }
export { helper as h, plain } from './x';
const internal = 1;
exports.named = 2;
module.exports = main;
`;
  const syms = extractSymbolFacts('src/index.js', content);
  for (const s of ['generateGraph', 'Server', 'MAX', 'Repo', 'Kind', 'Color', 'h', 'plain', 'named', 'main']) {
    assert.ok(syms.includes(s), `includes ${s}`);
  }
  assert.ok(!syms.includes('internal'), 'non-exported const excluded');
});

test('extractSymbolFacts dedupes and caps per file', () => {
  const many = Array.from({ length: 30 }, (_, i) => `export const v${i} = ${i};`).join('\n');
  const syms = extractSymbolFacts('a.js', many + '\nexport const dup = 1;\nexport const dup = 2;');
  assert.ok(syms.length <= 12);
  assert.equal(new Set(syms).size, syms.length, 'deduped');
});

test('formatSymbolIndex renders block and omission note', () => {
  const facts = { byPath: new Map([['src/a.js', ['alpha', 'beta']], ['src/b.js', ['main']]]), scannedFiles: 3 };
  const out = formatSymbolIndex(facts, 10);
  assert.match(out, /SYMBOL INDEX/);
  assert.match(out, /src\/a\.js: alpha, beta/);
  const capped = formatSymbolIndex({ byPath: new Map(Array.from({ length: 5 }, (_, i) => [`f${i}.js`, ['x']])) }, 2);
  assert.match(capped, /3 more files omitted/);
});

test('titleCase normalizes kebab/snake/camel/paths', () => {
  assert.equal(titleCase('extract-repository.js'), 'Extract Repository');
  assert.equal(titleCase('generateGraph'), 'Generate Graph');
  assert.equal(titleCase('server/src/index.js'), 'Index');
  assert.equal(titleCase('API'), 'API');
});

test('anchorNameForPath prefers basename-similar symbol, else falls back to basename', () => {
  const facts = { byPath: new Map([
    ['src/pipeline/planner.js', ['generateExplanation', 'generatePlanner', 'chat']],
    ['ui/lib/api/core.ts', ['API_URL', 'buildUrl', 'Tag']],
    ['src/no-symbols.js', []],
  ]) };
  assert.equal(anchorNameForPath('src/pipeline/planner.js', facts), 'Generate Planner', 'planner token matches generatePlanner');
  assert.equal(anchorNameForPath('ui/lib/api/core.ts', facts), 'Core', 'no api/core token in symbols => basename fallback Core');
  assert.equal(anchorNameForPath('src/no-symbols.js', facts), 'No Symbols');
  assert.equal(anchorNameForPath(null, facts), null);
});

test('bestSymbolForPath returns basename-matching symbol or null', () => {
  assert.equal(bestSymbolForPath('ui/lib/api/core.ts', ['API_URL', 'buildUrl', 'Tag']), null, 'core.ts: no symbol shares core/api token');
  assert.equal(bestSymbolForPath('ui/lib/api/urls.ts', ['API_URL', 'buildUrl', 'Tag']), 'API_URL', 'urls.ts: API_URL shares url token');
  assert.equal(bestSymbolForPath('src/cache.js', ['stmt', 'cache', 'createCache']), 'cache');
  assert.equal(bestSymbolForPath('src/pipeline/planner.js', ['generateExplanation', 'generatePlanner', 'chat']), 'generatePlanner');
  assert.equal(bestSymbolForPath('src/pipeline/planner.js', ['generateExplanation', 'chat']), null, 'no planner token -> null');
  assert.equal(bestSymbolForPath('ui/components/aql-view.tsx', ['AqlView', 'useAql', 'Tag']), 'useAql', 'both match aql token; shorter wins');
});

test('anchorGraphLabels rewrites pathed nodes, keeps external (path:null) labels', () => {
  const facts = { byPath: new Map([['src/planner.js', ['generateGraph', 'runPlanner']]]) };
  const graph = {
    nodes: [
      { id: 'a', label: 'Graph Planner Service', path: 'src/planner.js' },
      { id: 'b', label: 'Docling Service', path: 'src/docling.js' },
      { id: 'c', label: 'Hindsight Memory', path: null },
    ],
    edges: [{ from: 'a', to: 'c' }],
  };
  const counts = anchorGraphLabels(graph, facts);
  assert.equal(graph.nodes[0].label, 'Run Planner', 'planner token matches runPlanner');
  assert.equal(graph.nodes[1].label, 'Docling');
  assert.equal(graph.nodes[2].label, 'Hindsight Memory');
  assert.deepEqual(counts, { anchored: 2, kept: 1, collisions: 0 });
});

test('anchorGraphLabels escalates on collisions: symbol -> basename -> parent/basename', () => {
  const facts = { byPath: new Map([
    ['src/a/execute.js', ['execute']],
    ['src/b/execute.js', ['execute']],
    ['x/execute.js', []],
  ]) };
  const graph = {
    nodes: [
      { id: 'a', label: 'Stage A', path: 'src/a/execute.js' },
      { id: 'b', label: 'Stage B', path: 'src/b/execute.js' },
      { id: 'x', label: 'Other', path: 'x/execute.js' },
      { id: 'e', label: 'Execute External', path: null },
    ],
    edges: [],
  };
  const counts = anchorGraphLabels(graph, facts);
  const labels = graph.nodes.map((n) => n.label);
  // All three pathed nodes want "Execute": first keeps it, the rest escalate.
  // Basename is also "Execute" for all, so they hit the id-suffix last resort.
  assert.deepEqual(labels.slice(0, 3), ['Execute', 'Execute-b', 'Execute-x']);
  assert.equal(labels[3], 'Execute External', 'external untouched');
  assert.equal(counts.collisions, 2);
});

test('resolveAnchorLabels defaults on, request override wins', () => {
  assert.equal(resolveAnchorLabels(undefined), true);
  assert.equal(resolveAnchorLabels(true), true);
  assert.equal(resolveAnchorLabels(false), false);
});

test('collectSymbolFacts caches per path@head and serves hits without re-reading', async () => {
  clearSymbolCache();
  const reads = [];
  const repo = {
    path: '/fake/repo',
    head: 'abc123',
    files: ['a.js', 'README.md'],
  };
  // readSourceFile hits the filesystem; simulate by pointing at this test file's dir
  // is unreliable, so instead verify cache semantics via a stubbed repo whose
  // files don't exist (reads return null) — the second call must report a hit.
  const miss = await collectSymbolFacts(repo);
  assert.equal(miss.cache, 'miss');
  const hit = await collectSymbolFacts(repo);
  assert.equal(hit.cache, 'hit');
  assert.equal(hit.byPath, miss.byPath, 'hit returns the same cached map');
  // Different head = different key = miss.
  const other = await collectSymbolFacts({ ...repo, head: 'def456' });
  assert.equal(other.cache, 'miss');
  // Cache disabled via env-equivalent option bypasses.
  const noCache = await collectSymbolFacts(repo, { cache: false });
  assert.equal(noCache.cache, 'miss');
  // Repo without head -> no caching.
  const noHead = await collectSymbolFacts({ path: '/fake/repo', files: [] });
  assert.equal(noHead.cache, 'miss');
  assert.equal(resolveSymbolCacheEnabled(undefined), true);
  assert.equal(resolveSymbolCacheEnabled(false), false);
  clearSymbolCache();
});
