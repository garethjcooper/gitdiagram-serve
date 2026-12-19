/**
 * Deterministic node universe — derived from the import graph pre-pass, not
 * the LLM.
 *
 * Nodes = connected components of the <deterministic_imports> internal edge
 * set, keyed by directory prefix at a configurable depth (default: first two path
 * segments, i.e. the package/subsystem boundary), plus every other product
 * source file as a singleton member. This makes the node SET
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

/** Test/spec/mock/config/type-decl files are not product components — excluded from the universe. */
const NON_PRODUCT = new RegExp(
  [
    '(?:^|\\/)(?:test|tests|__tests__|spec|e2e|fixtures?|mocks?)(?:\\/|$)',
    '\\.(?:test|spec|mock)\\.[a-z]+$',
    '(?:^|\\/)conftest\\.py$',
    '(?:^|\\/)test_[^/]*\\.py$',
    '(?:^|\\/)tests?\\/',
    '(?:^|\\/)testing\\/',
    '\\.(?:config|setup)\\.[cm]?[jt]sx?$',  // eslint.config.mjs, next.config.ts, vite.config.js ...
    '\\.d\\.[cm]?ts$',                        // cytoscape-svg.d.ts ...
  ].join('|'),
  'i',
);


/** Directory key for a path at the given depth: src/pipeline/planner.js @2 = "src/pipeline"; index.js = "(root)". */
export function dirKey(p, depth = 2) {
  const dirParts = String(p).split('/').filter(Boolean).slice(0, -1);
  if (!dirParts.length) return '(root)';
  return dirParts.slice(0, depth).join('/');
}

/** Product source files count as universe members even with zero imports. */
const SOURCE_FILE_RE = /\.(mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|cs|rb|php|swift|kt|scala|sh)$/i;

/**
 * Union-find over internal import edges, then group each component's files by
 * directory at `depth`. Components spanning multiple directories split into
 * one node per directory (a 200-file flat component becomes src/, src/pipeline/,
 * test/ — never one giant node). Layout-agnostic: the key is the file's own
 * directory truncated to depth.
 *
 * Every non-product source file in `allFiles` becomes a member even if it has
 * no internal imports (standalone entrypoints, config scripts) — an app needs
 * its entrypoint even if nothing in the scanned set imports it.
 *
 * grouping='community' instead runs deterministic label-propagation community
 * detection over the import graph and keys nodes by community (labelled with
 * the community's representative directory for readability) — grouping follows
 * edge density, not folder layout.
 *
 * @param {{internal: Array<{from: string, to: string}>}} detFacts
 * @param {number} depth directory depth for node granularity
 * @param {'dir'|'community'} grouping
 * @param {string[]} allFiles full repo file list (seeds isolated components)
 * @returns {Map<string, string[]>} group key -> member file paths
 */
export function buildNodeUniverse(detFacts, depth = 2, grouping = 'dir', allFiles = []) {
  const edges = (detFacts?.internal || []).filter(
    (e) => e.from !== e.to && !NON_PRODUCT.test(e.from) && !NON_PRODUCT.test(e.to),
  );
  if (grouping === 'community') return communityGroups(edges, depth, allFiles);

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

  for (const e of edges) union(e.from, e.to);
  const membersByRoot = new Map();
  for (const f of parent.keys()) {
    if (NON_PRODUCT.test(f)) continue;
    const r = find(f);
    if (!membersByRoot.has(r)) membersByRoot.set(r, []);
    membersByRoot.get(r).push(f);
  }
  const byKey = new Map();
  const covered = new Set();
  for (const files of membersByRoot.values()) {
    // Split the component into one node per directory at `depth`.
    for (const f of files) {
      const key = dirKey(f, depth);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(f);
      covered.add(f);
    }
  }
  // Seed isolated product source files (no internal imports in either
  // direction) as singleton members of their own directory group.
  for (const f of allFiles) {
    if (covered.has(f) || NON_PRODUCT.test(f) || !SOURCE_FILE_RE.test(f)) continue;
    const key = dirKey(f, depth);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(f);
    covered.add(f);
  }
  for (const [k, files] of byKey) byKey.set(k, [...new Set(files)]);
  return byKey;
}

/**
 * Deterministic community detection (label propagation) over the import
 * graph, then key each community by its representative directory at `depth`
 * (collisions get a #2, #3 suffix). Fully deterministic: nodes and neighbor
 * lists are processed in sorted order, ties break to the smallest community
 * id, iteration stops at a fixed point or MAX_ROUNDS.
 */
const COMMUNITY_MAX_ROUNDS = 20;

function communityGroups(edges, depth, allFiles = []) {
  const adj = new Map(); // file -> Set<file>
  const files = new Set();
  for (const e of edges) {
    files.add(e.from); files.add(e.to);
    if (!adj.has(e.from)) adj.set(e.from, new Set());
    if (!adj.has(e.to)) adj.set(e.to, new Set());
    adj.get(e.from).add(e.to);
    adj.get(e.to).add(e.from);
  }
  // Isolated product source files join the graph as singletons so they get a node.
  for (const f of allFiles) {
    if (NON_PRODUCT.test(f) || !SOURCE_FILE_RE.test(f)) continue;
    files.add(f);
    if (!adj.has(f)) adj.set(f, new Set());
  }
  const sorted = [...files].sort();
  let comm = new Map(sorted.map((f, i) => [f, i])); // initial: own community, ids in sorted order
  for (let round = 0; round < COMMUNITY_MAX_ROUNDS; round++) {
    let changed = false;
    const next = new Map();
    for (const f of sorted) {
      const counts = new Map();
      for (const nb of [...(adj.get(f) || [])].sort()) {
        const c = comm.get(nb);
        counts.set(c, (counts.get(c) || 0) + 1);
      }
      // Standard LPA: adopt the neighbor label with the highest count; ties
      // (incl. vs own label) keep the current label. Entries iterated in
      // ascending community id, strict > keeps the first/smallest on ties.
      let best = comm.get(f);
      let bestN = counts.get(best) || 0;
      for (const [c, n] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
        if (n > bestN) { best = c; bestN = n; }
      }
      next.set(f, best);
      if (best !== comm.get(f)) changed = true;
    }
    comm = next;
    if (!changed) break;
  }
  // Renumber communities 0..k in order of first appearance over sorted files.
  const renum = new Map();
  let nextId = 0;
  for (const f of sorted) {
    const c = comm.get(f);
    if (!renum.has(c)) renum.set(c, nextId++);
  }
  const members = new Map(); // community id -> files
  for (const f of sorted) {
    const id = renum.get(comm.get(f));
    if (!members.has(id)) members.set(id, []);
    members.get(id).push(f);
  }
  // Key by representative directory (shortest path, then alpha) at depth.
  const byKey = new Map();
  const used = new Set();
  for (const id of [...members.keys()].sort((a, b) => a - b)) {
    const filesOf = members.get(id);
    const rep = filesOf.slice().sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    let key = dirKey(rep, depth);
    if (used.has(key)) {
      let n = 2;
      while (used.has(`${key}#${n}`)) n++;
      key = `${key}#${n}`;
    }
    used.add(key);
    byKey.set(key, filesOf);
  }
  return byKey;
}

/**
 * Build the deterministic node list from a component map.
 * Representative path = the hub file: the member with the most inbound
 * internal imports (ties: shortest path, then alpha). A subsystem's label
 * should anchor to its most-imported file (index/config/server), never to
 * an arbitrary shortest filename.
 * @returns {Array<{id: string, path: string, group: string}>}
 */
export function universeNodes(components, internalEdges = []) {
  const inbound = new Map(); // file -> inbound import count
  for (const e of internalEdges) {
    if (e.from === e.to) continue;
    inbound.set(e.to, (inbound.get(e.to) || 0) + 1);
  }
  const nodes = [];
  let i = 0;
  for (const [key, files] of components) {
    const rep = files.slice().sort((a, b) =>
      ((inbound.get(b) || 0) - (inbound.get(a) || 0)) ||
      (a.length - b.length) ||
      a.localeCompare(b))[0];
    nodes.push({ id: `n${i++}`, path: rep, group: key });
  }
  return nodes;
}
