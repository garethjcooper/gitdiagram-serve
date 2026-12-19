/**
 * Deterministic node universe — the hierarchy slice selected by
 * hierarchy.buildHierarchy/selectLevel. This is the ONLY grouping mechanism
 * (no dir-depth, no community modes).
 *
 * Nodes = groups at the selected level of the agglomerative merge over the
 * file-level import graph; the representative path is the group hub (most
 * inbound imports, never __init__.py on ties). The node SET at level 0 is
 * every product source file; at coarser levels it is the merged blocks.
 * The LLM only labels/types/annotates these nodes and external (path:null)
 * nodes.
 */

/** Test/spec/mock/config/type-decl and build-output files are not product components. */
export const NON_PRODUCT = new RegExp(
  [
    '(?:^|\\/)(?:test|tests|__tests__|spec|e2e|fixtures?|mocks?)(?:\\/|$)',
    '\\.(?:test|spec|mock)\\.[a-z]+$',
    '(?:^|\\/)conftest\\.py$',
    '(?:^|\\/)test_[^/]*\\.py$',
    '(?:^|\\/)tests?\\/',
    '(?:^|\\/)testing\\/',
    '\\.(?:config|setup)\\.[cm]?[jt]sx?$',  // eslint.config.mjs, next.config.ts, ...
    '\\.d\\.[cm]?ts$',                        // *.d.ts
    '(?:^|\\/)(?:build|dist|out|\.next|\.nuxt|coverage|vendor|node_modules)(?:\\/|$)', // generated/bundled output
  ].join('|'),
  'i',
);

/** Product source files count as universe members even with zero imports. */
export const SOURCE_FILE_RE = /\.(mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|c|h|cpp|hpp|cs|rb|php|swift|kt|scala)$/i;

/** Directory key for a path at the given depth: src/pipeline/planner.js @2 = "src/pipeline"; index.js = "(root)". */
export function dirKey(p, depth = 2) {
  const dirParts = String(p).split('/').filter(Boolean).slice(0, -1);
  if (!dirParts.length) return '(root)';
  return dirParts.slice(0, depth).join('/');
}

/** True when the deterministic node universe is enforced for this request. */
export function resolveFixedUniverse(requested) {
  if (typeof requested === 'boolean') return requested;
  const raw = String(process.env.GITDIAGRAM_SERVE_FIXED_UNIVERSE ?? '1').toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(raw);
}

/**
 * Build the universe at the selected hierarchy level.
 * @param {{internal: Array<{from,to}>}} detFacts
 * @param {string[]} allFiles full repo file list
 * @param {{level?: number, maxBlocks?: number}} opts
 * @returns {{components: Map<string,string[]>, levelIndex: number, levelCount: number, totalLevels: number}}
 */
export function buildNodeUniverse(detFacts, allFiles = [], opts = {}) {
  const { buildHierarchy, selectLevel } = hierarchyRef;
  const { levels } = buildHierarchy(detFacts?.internal || [], allFiles);
  const { level, index } = selectLevel(levels, opts.maxBlocks ?? 12, opts.level ?? null);
  return {
    components: level ? level.groups : new Map(),
    levelIndex: index,
    levelCount: level ? level.count : 0,
    totalLevels: levels.length,
  };
}

// Late binding to avoid a circular import at module load (hierarchy.js
// imports NON_PRODUCT/SOURCE_FILE_RE from here).
import * as hierarchyRef from './hierarchy.js';

/**
 * Build the deterministic node list from a component map at a hierarchy level.
 * Representative = hub file (hierarchy.hubOf).
 * @returns {Array<{id: string, path: string, group: string}>}
 */
export function universeNodes(components, internalEdges = []) {
  const { hubOf } = hierarchyRef;
  const nodes = [];
  let i = 0;
  for (const [key, files] of components) {
    nodes.push({ id: `n${i++}`, path: hubOf(files, internalEdges), group: key });
  }
  return nodes;
}
