/**
 * Deterministic node universe — derived from the import graph pre-pass, not
 * the LLM.
 *
 * Nodes = connected components of the <deterministic_imports> internal edge
 * set, keyed by directory prefix at a configurable depth (default: first path
 * segment under src/, i.e. the subsystem boundary). This makes the node SET
 * a pure function of the repo tree at HEAD; the LLM only labels, types and
 * groups these components and may add external (path:null) nodes.
 *
 * Standalone files (no internal imports in either direction) become
 * singleton components — an app needs its entrypoint even if nothing in the
 * scanned set imports it.
 */

/** True when the deterministic node universe is enforced for this request. */
export function resolveFixedUniverse(requested) {
  if (typeof requested === 'boolean') return requested;
  const raw = String(process.env.GITDIAGRAM_SERVE_FIXED_UNIVERSE ?? '1').toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

// Test/spec/mock files are not product components — excluded from the universe.
const NON_PRODUCT = new RegExp(
  [
    '(?:^|\\/)(?:test|tests|__tests__|spec|e2e|fixtures?|mocks?)(?:\\/|$)',
    '\\.(?:test|spec|mock)\\.[a-z]+$',
    '(?:^|\\/)conftest\\.py$',
    '(?:^|\\/)test_[^/]*\\.py$',
    '(?:^|\\/)tests?\\/',
    '(?:^|\\/)testing\\/',
  ].join('|'),
  'i',
);


/** Directory key for a path at the given depth: src/pipeline/planner.js @2 = "src/pipeline"; index.js = "(root)". */
export function dirKey(p, depth = 3) {
  const dirParts = String(p).split('/').filter(Boolean).slice(0, -1);
  if (!dirParts.length) return '(root)';
  return dirParts.slice(0, depth).join('/');
}

/**
 * Union-find over internal import edges, then group each component's files by
 * directory at `depth`. Components spanning multiple directories split into
 * one node per directory (a 200-file flat component becomes src/, src/pipeline/,
 * test/ — never one giant node). Layout-agnostic: the key is the file's own
 * directory truncated to depth.
 * @param {{internal: Array<{from: string, to: string}>}} detFacts
 * @param {number} depth directory depth for node granularity
 * @returns {Map<string, string[]>} group key -> member file paths
 */
export function buildNodeUniverse(detFacts, depth = 3) {
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    let cur = x;
    while (parent.get(cur) !== r) { const next = parent.get(cur); parent.set(cur, r); cur = next; }
    return r;
  };
  const union = (a, b) => parent.set(find(a), find(b));

  for (const e of detFacts?.internal || []) {
    if (e.from !== e.to && !NON_PRODUCT.test(e.from) && !NON_PRODUCT.test(e.to)) union(e.from, e.to);
  }
  const membersByRoot = new Map();
  for (const f of parent.keys()) {
    if (NON_PRODUCT.test(f)) continue;
    const r = find(f);
    if (!membersByRoot.has(r)) membersByRoot.set(r, []);
    membersByRoot.get(r).push(f);
  }
  const byKey = new Map();
  for (const files of membersByRoot.values()) {
    // Split the component into one node per directory at `depth`.
    for (const f of files) {
      const key = dirKey(f, depth);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(f);
    }
  }
  for (const [k, files] of byKey) byKey.set(k, [...new Set(files)]);
  return byKey;
}

/**
 * Build the deterministic node list from a component map.
 * @returns {Array<{id: string, path: string, group: string}>}
 */
export function universeNodes(components) {
  const nodes = [];
  let i = 0;
  for (const [key, files] of components) {
    // Representative path: shortest member (most central file of the subsystem).
    const rep = files.slice().sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    nodes.push({ id: `n${i++}`, path: rep, group: key });
  }
  return nodes;
}
