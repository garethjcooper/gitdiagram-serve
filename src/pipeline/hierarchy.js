/**
 * Hierarchical component roll-up — PURE function of the file-level import
 * graph. This is the ONE grouping mechanism: no dir-depth mode, no community
 * mode.
 *
 * Level 0 = every product source file as its own node (the detailed low-level
 * graph). Then greedy agglomerative merging: repeatedly merge the pair of
 * groups with the highest number of crossing import edges; ties break
 * deterministically (lexicographically smallest sorted member pair).
 * Levels are snapshotted at logarithmically spaced group counts so the
 * output is a bounded dendrogram: levels[0] = finest, levels[last] = coarsest.
 *
 * Caller picks a level (default: coarsest level with <= maxBlocks groups) —
 * that slice becomes the node universe. Evidence paths stay file-level, so
 * every rolled-up edge can cite real files.
 */

import { NON_PRODUCT, SOURCE_FILE_RE, dirKey } from './universe.js';

const TARGET_FRACTIONS = [1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12, 0.08, 0.05, 0.03, 0.02, 0.01];

/**
 * Merge order is by cross-group edge weight, and within a shared directory
 * the tie-break picks the lexicographically smallest member first — so
 * src/index.js (not src/pipeline/prompts.js) merges into src/ first.
 * The key is then the longest-common directory prefix of ALL members.
 */
function commonPrefixKey(files) {
  if (!files.length) return '(root)';
  const split = files.map((f) => f.split('/').slice(0, -1));
  const first = split[0];
  let n = 0;
  while (n < first.length && split.every((p) => p.length > n && p[n] === first[n])) n++;
  if (!n) return '(root)';
  return first.slice(0, n).join('/');
}

/**
 * Build the hierarchy. Level 0 MUST be the file-level graph: one group per
 * product source file. Coarser levels are snapshotted at logarithmically
 * spaced merge counts so the output is a bounded dendrogram.
 *
 * Group keys: at fine levels the key is the singleton file itself; once a
 * group has >1 member the key is the group's longest-common directory
 * prefix. Two merged groups can share a prefix (pkgA + pkgB both under
 * 'pkg') — in that case suffix '#2', '#3' ... deterministically.
 * @param {Array<{from:string,to:string}>} internalEdges file-level import edges
 * @param {string[]} allFiles full repo file list
 * @param {{maxLevels?: number}} opts
 * @returns {{levels: Array<{groups: Map<string,string[]>, count: number}>}}
 */
export function buildHierarchy(internalEdges, allFiles, opts = {}) {
  const edges = (internalEdges || []).filter(
    (e) => e.from !== e.to && !NON_PRODUCT.test(e.from) && !NON_PRODUCT.test(e.to),
  );
  const files = (allFiles || []).filter((f) => !NON_PRODUCT.test(f) && SOURCE_FILE_RE.test(f));
  const fileSet = new Set(files);

  // group id -> Set of files
  let groups = new Map();
  let gid = 0;
  for (const f of [...fileSet].sort()) groups.set(gid++, new Set([f]));
  const fileGroup = new Map();
  for (const [g, set] of groups) for (const f of set) fileGroup.set(f, g);
  const edgeList = edges.filter((e) => fileSet.has(e.from) && fileSet.has(e.to));

  const levels = [];
  const recordLevel = () => {
    const g = new Map();
    for (const [, set] of groups) {
      const members = [...set].sort();
      let key = members.length === 1 ? members[0] : commonPrefixKey(members);
      // deterministic collision suffix when two groups share a prefix
      if (g.has(key)) {
        let n = 2;
        while (g.has(`${key}#${n}`)) n++;
        key = `${key}#${n}`;
      }
      g.set(key, members);
    }
    levels.push({ groups: g, count: g.size });
  };
  recordLevel(); // level 0: every product file as its own group

  const targets = TARGET_FRACTIONS.map((f) => Math.max(1, Math.floor(files.length * f)));
  let nextTarget = 1;

  let guard = 0;
  const MAX_MERGES = files.length + 5;
  while (groups.size > 1 && guard++ < MAX_MERGES) {
    const weight = new Map();
    for (const e of edgeList) {
      const a = fileGroup.get(e.from);
      const b = fileGroup.get(e.to);
      if (a === b || a === undefined || b === undefined) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      weight.set(key, (weight.get(key) || 0) + 1);
    }
    let bestKey = null, bestW = -1, bestTie = null;
    for (const [key, w] of weight) {
      const [a, b] = key.split('|').map(Number);
      const ma = [...groups.get(a)][0];
      const mb = [...groups.get(b)][0];
      const tie = ma < mb ? `${ma}\0${mb}` : `${mb}\0${ma}`;
      if (w > bestW || (w === bestW && (bestTie === null || tie < bestTie))) {
        bestW = w; bestKey = key; bestTie = tie;
      }
    }
    if (!bestKey) break;
    const [a, b] = bestKey.split('|').map(Number);
    for (const f of groups.get(b)) {
      groups.get(a).add(f);
      fileGroup.set(f, a);
    }
    groups.delete(b);
    if (nextTarget < targets.length && groups.size <= targets[nextTarget]) {
      recordLevel();
      nextTarget++;
    }
  }
  if (levels[levels.length - 1].count !== groups.size) recordLevel();
  return { levels };
}

/**
 * Pick the display level: the coarsest level with <= maxBlocks groups.
 * levels[] is emitted finest-first (level 0 = file-level graph), so iterate
 * from the END (coarsest) down and take the first that fits the budget.
 * Falls back to level 0 when even the finest level exceeds maxBlocks.
 */
export function selectLevel(levels, maxBlocks = 12, requested = null) {
  if (!levels.length) return { level: null, index: -1 };
  if (Number.isInteger(requested) && requested >= 0 && requested < levels.length) {
    return { level: levels[requested], index: requested };
  }
  // levels[] is finest-first; coarsest = last. Pick the coarsest level that
  // fits the budget. If NONE fits (many disconnected singletons stop merging
  // early), fall back to the COARSEST level (smallest count) — never level 0.
  for (let i = levels.length - 1; i >= 0; i--) {
    if (levels[i].count <= maxBlocks) return { level: levels[i], index: i };
  }
  return { level: levels[levels.length - 1], index: levels.length - 1 };
}

/** Hub representative for a group: most inbound imports; ties: non-__init__, shortest, alpha. */
export function hubOf(members, internalEdges) {
  const inbound = new Map();
  for (const e of internalEdges || []) {
    if (e.from === e.to) continue;
    inbound.set(e.to, (inbound.get(e.to) || 0) + 1);
  }
  return members.slice().sort((a, b) =>
    ((inbound.get(b) || 0) - (inbound.get(a) || 0)) ||
    (/__init__\.[a-z]+$/i.test(a) ? 1 : 0) - (/__init__\.[a-z]+$/i.test(b) ? 1 : 0) ||
    (a.length - b.length) ||
    a.localeCompare(b))[0];
}

export { dirKey };
