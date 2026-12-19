import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNodeUniverse, universeNodes } from '../src/pipeline/universe.js';
import { anchorGraphLabels } from '../src/pipeline/anchor.js';
import { applyNodeSlug, repoSlug } from '../src/pipeline/slug.js';
import { collectSymbolFacts, clearSymbolCache, symbolCacheSize } from '../src/pipeline/deterministic.js';

/**
 * Determinism contract: for a fixed repo HEAD, the composed output of the
 * deterministic stages (universe -> anchor -> slug) must be byte-identical
 * across repeated runs, whether the symbol cache is cold or warm.
 */
function deterministicProjection(detFacts, symbolFacts, slug) {
  const comps = buildNodeUniverse(detFacts, ["a/x.js","a/y.js","b/z.js"]);
  const uni = universeNodes(comps.components ?? comps);
  // Simulate an LLM graph that mentions one universe node + one external.
  const graph = {
    nodes: [
      { id: 'x', label: 'LLM Invented Name', path: uni[0]?.path ?? 'src/index.js', type: 'server' },
      { id: 'e', label: 'External Thing', path: null },
    ],
    edges: [],
  };
  const anchorCounts = anchorGraphLabels(graph, { byPath: symbolFacts.byPath });
  const out = applyNodeSlug(graph, slug);
  return JSON.stringify({ nodes: out.nodes, anchorCounts });
}

test('determinism: universe+anchor+slug projection is identical cold vs warm cache at same HEAD', async () => {
  clearSymbolCache();
  const repo = { path: '/fake/det', head: 'head1', files: [] };
  const detFacts = { internal: [
    { from: 'src/index.js', to: 'src/pipeline/planner.js' },
    { from: 'src/index.js', to: 'src/env.js' },
    { from: 'src/pipeline/planner.js', to: 'src/pipeline/prompts.js' },
  ], external: [] };

  const cold = await collectSymbolFacts(repo); // miss, populates cache
  assert.equal(cold.cache, 'miss');
  const p1 = deterministicProjection(detFacts, cold, 'myrepo');

  const warm = await collectSymbolFacts(repo); // hit
  assert.equal(warm.cache, 'hit');
  const p2 = deterministicProjection(detFacts, warm, 'myrepo');

  assert.equal(p1, p2, 'cold and warm cache produce identical node identities');

  // And a third independent computation (cache cleared) matches too.
  clearSymbolCache();
  const fresh = await collectSymbolFacts(repo);
  const p3 = deterministicProjection(detFacts, fresh, 'myrepo');
  assert.equal(p1, p3);
});

test('determinism: different HEAD => different cache key (no stale serve)', async () => {
  clearSymbolCache();
  const a = await collectSymbolFacts({ path: '/fake/det', head: 'aaa', files: [] });
  const b = await collectSymbolFacts({ path: '/fake/det', head: 'bbb', files: [] });
  assert.equal(a.cache, 'miss');
  assert.equal(b.cache, 'miss', 'new HEAD must not hit the old entry');
  clearSymbolCache();
});

test('determinism: universe composition is a pure function of detFacts', () => {
  const detFacts = { internal: [
    { from: 'a/x.js', to: 'a/y.js' },
    { from: 'b/z.js', to: 'a/x.js' },
  ], external: [] };
  const r1 = JSON.stringify(universeNodes(buildNodeUniverse(detFacts, ["a/x.js","a/y.js","b/z.js"]).components, detFacts.internal));
  const r2 = JSON.stringify(universeNodes(buildNodeUniverse(detFacts, ["a/x.js","a/y.js","b/z.js"]).components, detFacts.internal));
  assert.equal(r1, r2);
});

test('determinism: clearSymbolCache() drops all entries and reports the count', async () => {
  clearSymbolCache();
  assert.equal(symbolCacheSize(), 0);
  await collectSymbolFacts({ path: '/fake/det', head: 'c1', files: [] });
  await collectSymbolFacts({ path: '/fake/det', head: 'c2', files: [] });
  assert.equal(symbolCacheSize(), 2);
  const dropped = clearSymbolCache();
  assert.equal(dropped, 2, 'returns number of entries dropped (POST /v1/cache/clear reports this)');
  assert.equal(symbolCacheSize(), 0);
  const after = await collectSymbolFacts({ path: '/fake/det', head: 'c1', files: [] });
  assert.equal(after.cache, 'miss', 'cleared entry must be re-scanned, not served stale');
  clearSymbolCache();
});
