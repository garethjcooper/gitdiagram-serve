/**
 * Label anchoring — archify-style deterministic naming.
 *
 * Instead of letting the LLM freely invent component names (which drift
 * between runs even at temperature 0), each graph node's label is anchored
 * to a verified fact from the SYMBOL INDEX / file tree:
 *
 *   1. If the node has a `path` whose file has exported symbols, the label
 *      becomes the shortest exported symbol, title-cased
 *      (e.g. src/pipeline/planner.js -> "Planner").
 *   2. Otherwise fall back to the path's basename without extension,
 *      title-cased (e.g. server/src/index.js -> "Index").
 *   3. Nodes with path: null (external systems) keep the LLM label — there is
 *      no in-repo evidence to anchor them to.
 *
 * The slug prefix (slug.js) is applied afterwards in index.js, so the final
 * identity is e.g. "architxt:Planner" — stable across runs for the same repo
 * state.
 *
 * Config: env GITDIAGRAM_SERVE_ANCHOR_LABELS (default on; any value other
 * than '0'/'false'/'off'/'no' enables it), overridable per request with
 * options.anchorLabels (boolean).
 */

/** True when label anchoring is enabled for this request. */
export function resolveAnchorLabels(requested) {
  if (typeof requested === 'boolean') return requested;
  const raw = String(process.env.GITDIAGRAM_SERVE_ANCHOR_LABELS ?? '1').toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

/** kebab-case / snake_case / camelCase / paths -> "Title Case" basename. */
export function titleCase(name) {
  const base = String(name).split('/').pop() || String(name);
  return base
    .replace(/\.[^.]*$/, '') // strip extension
    .split(/[-_\s]+|(?<=[a-z0-9])(?=[A-Z])/g)
    .filter(Boolean)
    .map((w) => (w.length <= 3 && /^[A-Z]+$/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Pick the anchor name for a path: shortest exported symbol, else basename. */
export function anchorNameForPath(path, symbolFacts) {
  if (!path) return null;
  const symbols = symbolFacts?.byPath?.get(path);
  if (symbols?.length) {
    const shortest = [...symbols].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    return titleCase(shortest);
  }
  return titleCase(path.split('/').pop() || path);
}

/**
 * Rewrite node labels in place to their anchored names.
 *
 * Collision rule: labels must be unique across pathed nodes — several files
 * can export the same symbol name (e.g. `execute`), and files in different
 * directories can share a basename. Anchor candidates escalate until unique:
 * shortest exported symbol -> path basename -> parent-dir/basename.
 * External nodes (path null) are never part of the collision set and keep
 * their LLM label.
 *
 * @returns {{anchored: number, kept: number, collisions: number}}
 */
export function anchorGraphLabels(graph, symbolFacts) {
  let anchored = 0;
  let kept = 0;
  let collisions = 0;
  const nodes = (graph?.nodes || []).filter((n) => typeof n.label === 'string' && n.path);
  // Candidate lists per node, in escalation order.
  const candidatesById = new Map();
  for (const n of nodes) {
    const symbols = symbolFacts?.byPath?.get(n.path);
    const cands = [];
    if (symbols?.length) {
      const shortest = [...symbols].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
      cands.push(titleCase(shortest));
    }
    cands.push(titleCase(n.path));
    const parts = n.path.split('/');
    if (parts.length > 1) cands.push(titleCase(parts[parts.length - 2] + '/' + parts[parts.length - 1]));
    candidatesById.set(n.id, cands);
  }
  // Greedy assignment: each node takes its first candidate not already taken.
  const taken = new Set();
  for (const n of nodes) {
    const cands = candidatesById.get(n.id);
    let anchor = cands.find((c) => !taken.has(c));
    if (anchor !== cands[0]) collisions++;
    if (!anchor) anchor = cands[cands.length - 1] + '-' + n.id; // id suffix as last resort
    taken.add(anchor);
    if (anchor !== n.label) { n.label = anchor; anchored++; } else { kept++; }
  }
  const external = (graph?.nodes || []).filter((n) => typeof n.label === 'string' && !n.path).length;
  return { anchored, kept: kept + external, collisions };
}
