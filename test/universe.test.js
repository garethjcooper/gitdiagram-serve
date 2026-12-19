import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dirKey,
  buildNodeUniverse,
  universeNodes,
  resolveFixedUniverse,
} from '../src/pipeline/universe.js';

test('dirKey truncates the file directory at depth', () => {
  assert.equal(dirKey('src/pipeline/planner.js', 2), 'src/pipeline');
  assert.equal(dirKey('src/pipeline/planner.js', 1), 'src');
  assert.equal(dirKey('src/index.js', 2), 'src');
  assert.equal(dirKey('index.js', 2), '(root)');
});

test('buildNodeUniverse groups by directory at depth, splitting big components', () => {
  const detFacts = {
    internal: [
      { from: 'src/pipeline/index.js', to: 'src/pipeline/planner.js', kind: 'import' },
      { from: 'src/pipeline/planner.js', to: 'src/pipeline/prompts.js', kind: 'import' },
      { from: 'src/db/connection.js', to: 'src/db/base.js', kind: 'require' },
      { from: 'ui/app/page.tsx', to: 'ui/lib/api/client.ts', kind: 'import' },
      { from: 'ui/lib/api/client.ts', to: 'src/index.js', kind: 'import' }, // cross-tree edge
    ],
    external: [],
  };
  const comps = buildNodeUniverse(detFacts, 2);
  // One connected component spanning several dirs -> one node per dir at depth 2.
  assert.ok(comps.has('src/pipeline'));
  assert.ok(comps.has('src/db'));
  assert.ok(comps.has('ui/app'));
  assert.ok(comps.has('ui/lib'));
  assert.ok(comps.has('src'), 'src/index.js groups at src');
  assert.equal(comps.get('src/pipeline').length, 3);
});

test('buildNodeUniverse with no imports yields no nodes (LLM-only graph)', () => {
  const comps = buildNodeUniverse({ internal: [], external: [] }, 2);
  assert.equal(comps.size, 0);
});

test('buildNodeUniverse is layout-agnostic: flat src/ repo groups at src depth 1', () => {
  const detFacts = { internal: [
    { from: 'src/index.js', to: 'src/env.js', kind: 'import' },
    { from: 'src/index.js', to: 'src/pipeline/index.js', kind: 'import' },
  ], external: [] };
  const atDepth1 = buildNodeUniverse(detFacts, 1);
  assert.equal(atDepth1.size, 1);
  assert.ok(atDepth1.has('src'), 'depth 1 groups all src/* under src');
  const atDepth2 = buildNodeUniverse(detFacts, 2);
  assert.ok(atDepth2.has('src') && atDepth2.has('src/pipeline'), 'depth 2 splits pipeline out');
});

test('universeNodes picks shortest path as representative and assigns ids', () => {
  const comps = new Map([
    ['src/pipeline', ['src/pipeline/index.js', 'src/pipeline/planner.js', 'src/pipeline/prompts.js']],
    ['src/db', ['src/db/connection.js', 'src/db/base.js']],
  ]);
  const nodes = universeNodes(comps);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].path, 'src/pipeline/index.js');
  assert.equal(nodes[0].group, 'src/pipeline');
  assert.equal(nodes[1].path, 'src/db/base.js');
  assert.ok(nodes.every((n) => /^n\d+$/.test(n.id)));
});

test('buildNodeUniverse excludes test/spec files', () => {
  const detFacts = { internal: [
    { from: 'src/index.js', to: 'src/env.js', kind: 'import' },
    { from: 'test/anchor.test.js', to: 'src/pipeline/deterministic.js', kind: 'import' },
    { from: 'src/foo.spec.js', to: 'src/env.js', kind: 'import' },
  ], external: [] };
  const comps = buildNodeUniverse(detFacts, 2);
  const all = [...comps.values()].flat();
  assert.ok(!all.some((f) => /(^|\/)(test|tests)\/|\.spec\.|\.test\./.test(f)), 'no test files in universe');
  assert.ok(all.includes('src/pipeline/deterministic.js') === false, 'only reachable via test file stays out');
  assert.ok(comps.has('src'));
});

test('resolveFixedUniverse defaults on, request override wins', () => {
  assert.equal(resolveFixedUniverse(undefined), true);
  assert.equal(resolveFixedUniverse(false), false);
});
