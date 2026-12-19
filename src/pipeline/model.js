/**
 * Deterministic architecture model — PURE functions of repo facts.
 *
 * This module owns everything that must be identical across runs for the
 * same repo HEAD: the node set, the edge set, the external (path:null)
 * nodes, and the external surface block. It never calls the LLM; it only
 * consumes the regex-scan facts (detFacts, symbolFacts, manifests, envKeys).
 *
 * The LLM's job is reduced to prose (explanation) and per-node/per-edge
 * annotations (human labels, types, descriptions) on top of this skeleton.
 */

import { buildNodeUniverse, universeNodes, dirKey } from './universe.js';
import { anchorGraphLabels } from './anchor.js';

/** Test/spec files are excluded upstream by universe.js; keep the same guard for edges. */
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

/** Candidate external node labels that carry no information — never emit. */
const GENERIC_EXTERNAL = /^(backend|frontend|api|server|service|services|integrations?|external|app|application|system|systems|lib|library|utils?|helpers?|common|shared|core|index|config|types?|constants?)$/i;

/** Packages that are infrastructure for the app's own runtime, not external systems. */
const NON_SERVICE_PACKAGES = new Set([
  'react', 'react-dom', 'next', 'swr', 'zustand', 'tailwindcss', 'clsx', 'classnames',
  'lodash', 'lodash-es', 'axios', 'node-fetch', 'undici', 'zod', 'valibot', 'yup',
  'winston', 'pino', 'morgan', 'debug', 'dotenv', 'chalk', 'commander', 'yargs',
  'typescript', 'eslint', 'prettier', 'vitest', 'jest', 'tsx', 'ts-node', 'nodemon',
]);

/** Substrings that mark a package as a real external service dependency. */
const SERVICE_HINT = /(sqlite|postgres|mysql|mongo|redis|kafka|amqp|rabbit|smtp|mail|openai|anthropic|ollama|gemini|docling|gotenberg|hindsight|weaviate|qdrant|pinecone|elastic|stripe|twilio|modelcontextprotocol|mcp)/i;

/** Regex scan noise: fragments of source text misparsed as bare specifiers. Reject anything with whitespace/brackets. */
const INVALID_PACKAGE_RE = /[\s{}()\[\];,=+*|&^%$#@!~<>?]/;

/** Well-known internal path aliases that are not packages at all. */
const INTERNAL_ALIAS_RE = /^@\//;

/**
 * Build the deterministic node list from scan facts.
 * In-repo nodes come from the universe; external nodes are derived from
 * external packages + consumed literal URLs + env keys (see surface.js).
 * @returns {{components: Map, nodes: Array<{id,path,group}>}}
 */
export function buildNodes(detFacts, depth) {
  const components = buildNodeUniverse(detFacts, depth);
  const nodes = universeNodes(components);
  return { components, nodes };
}

/**
 * Aggregate file-level import edges to component-level edges.
 * Both endpoints must be non-test files; direction preserved; self-edges
 * (same component) dropped; duplicates merged. Each edge records an
 * evidencePath (a real file-level import) for the table compiler.
 */
export function buildEdges(detFacts, components, uniNodes) {
  const groupOf = new Map(); // file -> group key
  for (const [key, files] of components) for (const f of files) groupOf.set(f, key);
  const nodeIdOfGroup = new Map(uniNodes.map((n) => [n.group, n.id]));
  const seen = new Set();
  const edges = [];
  for (const e of detFacts?.internal || []) {
    if (NON_PRODUCT.test(e.from) || NON_PRODUCT.test(e.to)) continue;
    const gFrom = groupOf.get(e.from);
    const gTo = groupOf.get(e.to);
    if (!gFrom || !gTo) continue;
    const from = nodeIdOfGroup.get(gFrom);
    const to = nodeIdOfGroup.get(gTo);
    if (!from || !to || from === to) continue;
    const key = `${from}->${to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ from, to, type: 'depends-on', label: 'imports', evidencePath: e.from, source: 'deterministic' });
  }
  // Deterministic ordering: by from, then to.
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return edges;
}

/**
 * Resolve an external package name to a normalized external node label.
 * Keeps only packages that look like a real service dependency
 * (http client, db driver, queue, etc.) — drops node builtins and
 * obviously generic names.
 */
const BUILTIN = new Set(['fs', 'path', 'http', 'https', 'url', 'util', 'crypto', 'os', 'fs/promises', 'path/posix', 'node:fs', 'node:path', 'node:http', 'node:https', 'node:util', 'node:crypto', 'node:os']);

function externalLabelForPackage(pkg) {
  const name = String(pkg).replace(/^node:/, '');
  if (BUILTIN.has(name)) return null;
  if (INVALID_PACKAGE_RE.test(name)) return null;       // regex noise, not a package
  if (INTERNAL_ALIAS_RE.test(name)) return null;        // @/lib etc. — internal alias
  if (NON_SERVICE_PACKAGES.has(name)) return null;
  // Only keep packages that look like an external service the app calls.
  if (!SERVICE_HINT.test(name)) return null;
  // Title-case-ish: @scope/name -> Name
  const base = name.split('/').pop();
  const label = base.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  if (GENERIC_EXTERNAL.test(label)) return null;
  return label;
}

/**
 * Derive external (path:null) nodes from the facts the scans already
 * collected. The LLM may attach descriptive labels to these, but may not
 * invent new ones.
 */
export function buildExternalNodes(detFacts, envKeys = []) {
  const labels = new Map(); // label -> {label, kind}
  for (const e of detFacts?.external || []) {
    const label = externalLabelForPackage(e.package);
    if (label && !labels.has(label)) labels.set(label, { label, kind: 'external service' });
  }
  // Env keys that look like service URLs/hosts become external nodes too.
  // Only plain top-level coordinate keys (e.g. HINDSIGHT_API_URL) — nested
  // pydantic-settings keys (double underscores) are internal config, not services.
  const ENV_SVC_KEY_RE = /^[A-Z][A-Z0-9]*(?:_(?:URL|URI|HOST|ENDPOINT|BASE_URL))$/;
  for (const k of envKeys) {
    if (!ENV_SVC_KEY_RE.test(k)) continue;
    const label = k.replace(/^GITDIAGRAM_SERVE_|^ARCHITXT_/, '').replace(/_/g, ' ')
      .split(' ').filter(Boolean).map((w) => w[0] + w.slice(1).toLowerCase()).join(' ');
    if (label && !GENERIC_EXTERNAL.test(label) && !labels.has(label)) {
      labels.set(label, { label, kind: 'external service' });
    }
  }
  return [...labels.values()].map((x, i) => ({ id: `x${i}`, label: x.label, path: null, type: 'external service' }));
}

/**
 * Compose the full deterministic graph skeleton: universe nodes + external
 * nodes + component edges. Labels are anchored from symbol facts.
 */
export function composeGraph(detFacts, symbolFacts, depth, externals = []) {
  const { components, nodes: uniNodes } = buildNodes(detFacts, depth);
  const nodes = uniNodes.map((n) => ({ id: n.id, label: n.path, path: n.path, group: n.group, type: null }));
  nodes.push(...externals);
  const edges = buildEdges(detFacts, components, uniNodes);
  // Attach external nodes to the components that reference them, using
  // file-level external-package facts as evidence.
  const groupOf = new Map();
  for (const [key, files] of components) for (const f of files) groupOf.set(f, key);
  const nodeIdOfGroup = new Map(uniNodes.map((n) => [n.group, n.id]));
  const extByLabel = new Map(externals.map((x) => [x.label, x.id]));
  const seenExt = new Set();
  for (const e of detFacts?.external || []) {
    const label = externalLabelForPackage(e.package);
    if (!label) continue;
    const xid = extByLabel.get(label);
    const gid = groupOf.get(e.from);
    if (!xid || !gid) continue;
    const from = nodeIdOfGroup.get(gid);
    if (!from) continue;
    const key = `${from}->${xid}`;
    if (seenExt.has(key)) continue;
    seenExt.add(key);
    edges.push({ from, to: xid, type: 'calls', label: 'uses', evidencePath: e.from, source: 'deterministic' });
  }
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const graph = { nodes, edges };
  const anchorCounts = anchorGraphLabels(graph, symbolFacts);
  return { graph, components, uniNodes, anchorCounts };
}
