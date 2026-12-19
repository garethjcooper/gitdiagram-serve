import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNodeUniverse } from '../src/pipeline/universe.js';
import { composeGraph, edgeTypeForKind } from '../src/pipeline/model.js';
import { compileStructuredReport } from '../src/pipeline/report.js';

// Two dense 4-cliques with one sparse bridge edge: dir grouping merges by
// folder, community grouping should respect edge density.
const detFacts = {
  internal: [
    // cluster A: all in src/a — full clique
    { from: 'src/a/a1.js', to: 'src/a/a2.js', kind: 'import' },
    { from: 'src/a/a1.js', to: 'src/a/a3.js', kind: 'import' },
    { from: 'src/a/a1.js', to: 'src/a/a4.js', kind: 'import' },
    { from: 'src/a/a2.js', to: 'src/a/a3.js', kind: 'import' },
    { from: 'src/a/a2.js', to: 'src/a/a4.js', kind: 'import' },
    { from: 'src/a/a3.js', to: 'src/a/a4.js', kind: 'import' },
    // cluster B: all in src/b — full clique
    { from: 'src/b/b1.js', to: 'src/b/b2.js', kind: 'import' },
    { from: 'src/b/b1.js', to: 'src/b/b3.js', kind: 'import' },
    { from: 'src/b/b1.js', to: 'src/b/b4.js', kind: 'import' },
    { from: 'src/b/b2.js', to: 'src/b/b3.js', kind: 'import' },
    { from: 'src/b/b2.js', to: 'src/b/b4.js', kind: 'import' },
    { from: 'src/b/b3.js', to: 'src/b/b4.js', kind: 'import' },
    // sparse bridge between clusters
    { from: 'src/a/a1.js', to: 'src/b/b1.js', kind: 'import' },
  ],
  external: [],
};

test('grouping: dir mode keys by directory (default, unchanged behavior)', () => {
  const g = buildNodeUniverse(detFacts, 2, 'dir');
  assert.ok(g.has('src/a'));
  assert.ok(g.has('src/b'));
});

test('grouping: community mode is deterministic and separates dense clusters', () => {
  const g1 = buildNodeUniverse(detFacts, 2, 'community');
  const g2 = buildNodeUniverse(detFacts, 2, 'community');
  assert.deepEqual([...g1.keys()], [...g2.keys()], 'community grouping must be deterministic');
  // Two dense triangles + one bridge => label propagation should find 2 communities
  assert.equal(g1.size, 2, `expected 2 communities, got ${[...g1.keys()].join(', ')}`);
  const all = [...g1.values()].flat().sort();
  assert.deepEqual(all, ['src/a/a1.js', 'src/a/a2.js', 'src/a/a3.js', 'src/a/a4.js', 'src/b/b1.js', 'src/b/b2.js', 'src/b/b3.js', 'src/b/b4.js'].sort());
});

test('grouping: community mode keys are representative dirs, collisions get #n suffix', () => {
  // Two disconnected triangles both living in src/x => keys src/x and src/x#2
  const facts = { internal: [
    { from: 'src/x/p1.js', to: 'src/x/p2.js', kind: 'import' },
    { from: 'src/x/p2.js', to: 'src/x/p3.js', kind: 'import' },
    { from: 'src/x/p3.js', to: 'src/x/p1.js', kind: 'import' },
    { from: 'src/x/q1.js', to: 'src/x/q2.js', kind: 'import' },
    { from: 'src/x/q2.js', to: 'src/x/q3.js', kind: 'import' },
    { from: 'src/x/q3.js', to: 'src/x/q1.js', kind: 'import' },
  ], external: [] };
  const g = buildNodeUniverse(facts, 2, 'community');
  assert.deepEqual([...g.keys()].sort(), ['src/x', 'src/x#2']);
});

test('edges: import kind maps to deterministic edge type', () => {
  assert.equal(edgeTypeForKind('dynamic-import'), 'loads');
  assert.equal(edgeTypeForKind('re-export'), 're-exports');
  assert.equal(edgeTypeForKind('require'), 'depends-on');
  assert.equal(edgeTypeForKind('import'), 'depends-on');
  assert.equal(edgeTypeForKind(undefined), 'depends-on');
});

test('edges: dynamic import between components surfaces as loads with evidenceKind', () => {
  const facts = { internal: [
    { from: 'src/app/main.js', to: 'src/plugins/lazy.js', kind: 'dynamic-import' },
    { from: 'src/app/main.js', to: 'src/app/util.js', kind: 'import' },
  ], external: [] };
  const { graph } = composeGraph(facts, { byPath: new Map() }, 2, [], 'dir');
  const dyn = graph.edges.find((e) => e.evidenceKind === 'dynamic-import');
  assert.ok(dyn, 'expected a dynamic-import edge');
  assert.equal(dyn.type, 'loads');
  assert.equal(dyn.source, 'deterministic');
});

test('edges: mixed static+dynamic between same pair keeps most specific (loads)', () => {
  const facts = { internal: [
    { from: 'src/a/x.js', to: 'src/b/y.js', kind: 'import' },
    { from: 'src/a/x.js', to: 'src/b/y.js', kind: 'dynamic-import' },
  ], external: [] };
  const { graph } = composeGraph(facts, { byPath: new Map() }, 2, [], 'dir');
  const between = graph.edges.filter((e) => e.from && e.to);
  assert.equal(between.length, 1, 'merged to one edge');
  assert.equal(between[0].type, 'loads');
});

test('report: kind-derived verbs appear in Relationships section', () => {
  const facts = { internal: [
    { from: 'src/app/main.js', to: 'src/plugins/lazy.js', kind: 'dynamic-import' },
  ], external: [] };
  const { graph } = composeGraph(facts, { byPath: new Map() }, 2, [], 'dir');
  const md = compileStructuredReport(graph);
  assert.match(md, /\| loads \|/);
  assert.match(md, /\| From \| Relationship \| To \| Evidence \|/);
});
