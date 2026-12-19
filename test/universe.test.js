import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dirKey,
  buildNodeUniverse,
  universeNodes,
  resolveFixedUniverse,
} from '../src/pipeline/universe.js';
import { buildHierarchy, selectLevel, hubOf } from '../src/pipeline/hierarchy.js';

test('dirKey truncates the file directory at depth', () => {
  assert.equal(dirKey('src/pipeline/planner.js', 2), 'src/pipeline');
  assert.equal(dirKey('src/pipeline/planner.js', 1), 'src');
  assert.equal(dirKey('src/index.js', 2), 'src');
  assert.equal(dirKey('index.js', 2), '(root)');
});

test('hierarchy: level 0 is every product source file as a singleton', () => {
  const detFacts = { internal: [
    { from: 'src/a.js', to: 'src/b.js', kind: 'import' },
  ], external: [] };
  const allFiles = ['src/a.js', 'src/b.js', 'scripts/run.sh', 'src/x.test.js'];
  const { levels } = buildHierarchy(detFacts.internal, allFiles);
  assert.ok(levels.length >= 2);
  const l0 = levels[0];
  const all = [...l0.groups.values()].flat();
  assert.ok(all.includes('src/a.js') && all.includes('src/b.js'));
  assert.ok(!all.includes('scripts/run.sh'), 'shell script excluded from product universe');
  assert.ok(!all.includes('src/x.test.js'), 'test file excluded');
});

test('hierarchy: merges by edge weight — tightly-coupled dirs merge first', () => {
  // pkgA files import each other 3x; pkgA<->pkgB only 1 edge
  const detFacts = { internal: [
    { from: 'pkgA/a.js', to: 'pkgA/b.js' },
    { from: 'pkgA/b.js', to: 'pkgA/c.js' },
    { from: 'pkgA/a.js', to: 'pkgA/c.js' },
    { from: 'pkgA/a.js', to: 'pkgB/x.js' },
  ], external: [] };
  const { levels } = buildHierarchy(detFacts.internal, ['pkgA/a.js', 'pkgA/b.js', 'pkgA/c.js', 'pkgB/x.js']);
  // finest level merges a,b,c together before touching pkgB
  const coarse = levels[levels.length - 1];
  assert.ok(coarse.count <= 2, `expected <=2 groups at coarsest level, got ${coarse.count}`);
  const mid = levels[Math.min(1, levels.length - 1)];
  const all = [...mid.groups.values()].flat().sort();
  if (mid.count < 4) {
    // pkgA merged into one group
    const pkgAGroup = [...mid.groups.values()].find((g) => g.includes('pkgA/a.js'));
    assert.ok(pkgAGroup.includes('pkgA/b.js') && pkgAGroup.includes('pkgA/c.js'), 'pkgA fully merged at fine level');
  }
});

test('hierarchy: selectLevel picks coarsest fitting level; falls back to COARSEST (never level 0) when nothing fits', () => {
  // levels[] is finest-first (index 0 = most groups, last = coarsest).
  const levels = [
    { groups: new Map([['a', ['a']], ['b', ['b']], ['c', ['c']], ['d', ['d']], ['e', ['e']]]), count: 5 },
    { groups: new Map([['g', ['a','b']], ['c', ['c']], ['d', ['d']], ['e', ['e']]]), count: 4 },
    { groups: new Map([['g', ['a','b','c','d','e']]]), count: 3 },
  ];
  assert.equal(selectLevel(levels, 12).index, 2, 'coarsest within budget wins');
  assert.equal(selectLevel(levels, 4).index, 2, 'level 2 (count 3) is coarsest with count<=4');
  // Nothing fits budget 2 -> coarsest overall (index 2), never level 0
  assert.equal(selectLevel(levels, 2).index, 2, 'fallback is coarsest, not level 0');
  assert.equal(selectLevel(levels, 12, 0).index, 0, 'explicit level wins');
});

test('universe: build/dist/out/.next output dirs are not product components', () => {
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }], external: [] };
  const allFiles = ['src/a.js', 'src/b.js', 'architxt-docs/build/assets/js/x.js', 'ui/.next/static/chunk.js', 'dist/bundle.js'];
  const u = buildNodeUniverse(detFacts, allFiles, { level: 0 });
  const all = [...u.components.values()].flat();
  assert.ok(!all.some((f) => /(^|\/)(build|dist|\.next)(\/|$)/.test(f)), `build output excluded: ${all.join(',')}`);
});

test('hierarchy: deterministic — identical runs produce identical levels', () => {
  const det = { internal: [
    { from: 'a/x.js', to: 'a/y.js' }, { from: 'b/z.js', to: 'a/x.js' },
  ] };
  const files = ['a/x.js', 'a/y.js', 'b/z.js'];
  const r1 = JSON.stringify(buildHierarchy(det.internal, files).levels.map((l) => [...l.groups.keys()]));
  const r2 = JSON.stringify(buildHierarchy(det.internal, files).levels.map((l) => [...l.groups.keys()]));
  assert.equal(r1, r2);
});

test('hubOf: most inbound imports wins; __init__.py loses ties', () => {
  const members = ['pkg/__init__.py', 'pkg/core.py', 'pkg/util.py'];
  const edges = [
    { from: 'pkg/__init__.py', to: 'pkg/core.py' },
    { from: 'other/x.js', to: 'pkg/core.py' },
    { from: 'pkg/core.py', to: 'pkg/util.py' },
  ];
  assert.equal(hubOf(members, edges), 'pkg/core.py');
  // no edges at all: __init__.py should NOT win the length tie-break over a real module
  assert.equal(hubOf(['pkg/__init__.py', 'pkg/server.py'], []), 'pkg/server.py');
});

test('buildNodeUniverse: hierarchy is the only mode; isolated files seed level 0', () => {
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }], external: [] };
  const allFiles = ['src/a.js', 'src/b.js', 'scripts/seed.py'];
  const u = buildNodeUniverse(detFacts, allFiles, { level: 0 });
  assert.equal(u.totalLevels >= 1, true);
  const all = [...u.components.values()].flat();
  assert.ok(all.includes('scripts/seed.py'), 'isolated file present at level 0');
  assert.ok(all.includes('src/a.js'));
});

test('buildNodeUniverse: no allFiles and no imports yields empty components', () => {
  const u = buildNodeUniverse({ internal: [], external: [] }, []);
  assert.equal(u.components.size, 0);
});

test('universeNodes: assigns sequential ids and hub representative', () => {
  const comps = new Map([
    ['src/pipeline', ['src/pipeline/index.js', 'src/pipeline/planner.js']],
    ['src/db', ['src/db/base.js']],
  ]);
  const edges = [{ from: 'src/pipeline/planner.js', to: 'src/pipeline/index.js' }];
  const nodes = universeNodes(comps, edges);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].path, 'src/pipeline/index.js', 'hub wins');
  assert.equal(nodes[0].group, 'src/pipeline');
  assert.ok(nodes.every((n) => /^n\d+$/.test(n.id)));
});

test('buildNodeUniverse excludes test/spec/config/decl files', () => {
  const detFacts = { internal: [{ from: 'src/index.js', to: 'src/env.js', kind: 'import' }], external: [] };
  const allFiles = ['src/index.js', 'src/env.js', 'test/x.test.js', 'eslint.config.mjs', 'types/x.d.ts'];
  const u = buildNodeUniverse(detFacts, allFiles, { level: 0 });
  const all = [...u.components.values()].flat();
  assert.ok(all.includes('src/index.js'));
  assert.ok(!all.some((f) => /test\/|\.test\.|eslint\.config|\.d\.ts/.test(f)), `filtered: ${all.join(',')}`);
});

test('resolveFixedUniverse defaults on, request override wins', () => {
  assert.equal(resolveFixedUniverse(undefined), true);
  assert.equal(resolveFixedUniverse(false), false);
});
