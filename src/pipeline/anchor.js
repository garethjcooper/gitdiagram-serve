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
 * @returns {{anchored: number, kept: number}} counts
 */
export function anchorGraphLabels(graph, symbolFacts) {
  let anchored = 0;
  let kept = 0;
  for (const n of graph?.nodes || []) {
    if (typeof n.label !== 'string') continue;
    if (!n.path) { kept++; continue; } // external node: no in-repo evidence
    const anchor = anchorNameForPath(n.path, symbolFacts);
    if (anchor && anchor !== n.label) {
      n.label = anchor;
      anchored++;
    } else {
      kept++;
    }
  }
  return { anchored, kept };
}
