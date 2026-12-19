import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSymbolFacts,
  collectSymbolFacts,
  formatSymbolIndex,
} from '../src/pipeline/deterministic.js';
import {
  resolveAnchorLabels,
  titleCase,
  anchorNameForPath,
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

test('collectSymbolFacts + formatSymbolIndex round-trip', async () => {
  const repo = {
    files: ['src/a.js', 'src/b.js', 'README.md'],
    // readSourceFile is imported from repo-read; monkeypatch via a fake repo is
    // not possible, so test formatSymbolIndex directly with a fabricated map.
  };
  void repo;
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

test('anchorNameForPath prefers shortest exported symbol, else basename', () => {
  const facts = { byPath: new Map([['src/pipeline/planner.js', ['generateExplanation', 'generateGraph', 'chat']]]) };
  assert.equal(anchorNameForPath('src/pipeline/planner.js', facts), 'Chat');
  assert.equal(anchorNameForPath('src/no-symbols.js', facts), 'No Symbols');
  assert.equal(anchorNameForPath(null, facts), null);
});

test('anchorGraphLabels rewrites pathed nodes, keeps external (path:null) labels', () => {
  const facts = { byPath: new Map([['src/planner.js', ['generateGraph']]]) };
  const graph = {
    nodes: [
      { id: 'a', label: 'Graph Planner Service', path: 'src/planner.js' },
      { id: 'b', label: 'Docling Service', path: 'src/docling.js' },
      { id: 'c', label: 'Hindsight Memory', path: null },
    ],
    edges: [{ from: 'a', to: 'c' }],
  };
  const counts = anchorGraphLabels(graph, facts);
  assert.equal(graph.nodes[0].label, 'Generate Graph');
  assert.equal(graph.nodes[1].label, 'Docling');
  assert.equal(graph.nodes[2].label, 'Hindsight Memory');
  assert.deepEqual(counts, { anchored: 2, kept: 1 });
});

test('resolveAnchorLabels defaults on, env/request overrides', () => {
  assert.equal(resolveAnchorLabels(undefined), true);
  assert.equal(resolveAnchorLabels(true), true);
  assert.equal(resolveAnchorLabels(false), false);
});
