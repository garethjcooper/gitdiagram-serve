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
import { auditConnectivity } from './connectivity.js';

/** Test/spec/config/type-decl/build-output files are excluded upstream by universe.js; keep the same guard for edges. */
const NON_PRODUCT = new RegExp(
  [
    '(?:^|\\/)(?:test|tests|__tests__|spec|e2e|fixtures?|mocks?)(?:\\/|$)',
    '\\.(?:test|spec|mock)\\.[a-z]+$',
    '(?:^|\\/)conftest\\.py$',
    '(?:^|\\/)test_[^/]*\\.py$',
    '(?:^|\\/)tests?\\/',
    '(?:^|\\/)testing\\/',
    '\\.(?:config|setup)\\.[cm]?[jt]sx?$',
    '\\.d\\.[cm]?ts$',
    '(?:^|\\/)(?:build|dist|out|\.next|\.nuxt|coverage|vendor|node_modules)(?:\\/|$)',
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

/** Stdlib / always-internal module prefixes — never external services. */
const STDLIB_MODULES = new Set([
  'email', 'os', 'sys', 're', 'json', 'io', 'logging', 'pathlib', 'typing', 'dataclasses',
  'collections', 'functools', 'itertools', 'datetime', 'asyncio', 'threading', 'subprocess',
  'urllib', 'http', 'socket', 'base64', 'hashlib', 'secrets', 'uuid', 'copy', 'math',
  'enum', 'abc', 'contextlib', 'warnings', 'inspect', 'importlib', 'ast', 'textwrap',
]);

/** True when a dotted module path is a stdlib/own-code prefix, not a service package. */
function isStdlibModule(name) {
  const first = String(name).split('.')[0].toLowerCase();
  return STDLIB_MODULES.has(first);
}

/** Endpoint-ish env-key stems that name endpoints, not services — never become external nodes. */
const ENV_ENDPOINT_STEMS = new Set([
  'authorize', 'token', 'tokens', 'messages', 'usage', 'discovery', 'cloud', 'env',
  'default', 'base', 'endpoint', 'health', 'status', 'chat', 'completions',
  'embeddings', 'models', 'files', 'login', 'oauth', 'callback', 'refresh',
]);

/** Generic directory basenames that must never be treated as internal package roots. */
const INTERNAL_DIR_STOPLIST = new Set([
  'api', 'lib', 'libs', 'utils', 'util', 'config', 'types', 'models', 'model',
  'common', 'core', 'server', 'client', 'clients', 'test', 'tests', 'scripts',
  'docs', 'examples', 'src', 'app', 'pkg', 'packages', 'python', 'node_modules',
]);

/** Normalize a module/package name for internal-vs-external comparison: lower, dashes/spaces -> underscore. */
function normalizeModuleName(name) {
  return String(name).toLowerCase().replace(/[-\s]/g, '_').replace(/^@[^/]+\//, '');
}

/**
 * Derive the set of in-repo module names (python packages / monorepo packages)
 * from the file list: every directory containing an __init__.py (and its
 * ancestors) counts, minus generic stoplist names. Used to keep own-package
 * imports from being misclassified as external packages.
 */
export function deriveInternalModules(files) {
  const mods = new Set();
  for (const f of files) {
    if (!f.endsWith('__init__.py')) continue;
    const dirs = f.split('/').slice(0, -1);
    for (const d of dirs) {
      const n = normalizeModuleName(d);
      if (n && !INTERNAL_DIR_STOPLIST.has(n)) mods.add(n);
    }
  }
  return mods;
}

/** True when a package specifier refers to an in-repo module (own package), not an external dep. */
export function isInternalModule(pkg, internalModules) {
  if (!internalModules?.size) return false;
  const first = String(pkg).split('.')[0].split('/').pop();
  return internalModules.has(normalizeModuleName(first));
}

/** Map a file-level import kind to a deterministic edge type (architxt vocabulary where it fits). */
export function edgeTypeForKind(kind) {
  switch (kind) {
    case 'dynamic-import': return 'loads';
    case 're-export': return 're-exports';
    case 'require': return 'depends-on';
    case 'py-import': return 'depends-on';
    case 'import': return 'depends-on';
    default: return 'depends-on';
  }
}

/**
 * Build the deterministic node list from scan facts via the hierarchy slice.
 * @returns {{components: Map, nodes: Array<{id,path,group}>, levelIndex, levelCount, totalLevels}}
 */
export function buildNodes(detFacts, allFiles = [], opts = {}) {
  const { components, levelIndex, levelCount, totalLevels } = buildNodeUniverse(detFacts, allFiles, opts);
  // Tooling fold: groups whose members are all non-code (shell scripts, CI
  // workflows) are not components of interest — collapse into one block.
  const TOOLING_RE = /\.(sh|bash|zsh|ps1|bat|cmd|ya?ml|toml|ini|cfg|env)$/i;
  const folded = new Map();
  const toolingFiles = [];
  for (const [key, files] of components) {
    if (files.length && files.every((f) => TOOLING_RE.test(f))) toolingFiles.push(...files);
    else folded.set(key, files);
  }
  if (toolingFiles.length) folded.set('(tooling)', toolingFiles.sort());
  const nodes = universeNodes(folded, detFacts?.internal || []);
  return { components: folded, nodes, levelIndex, levelCount, totalLevels };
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
  const seen = new Map(); // from->to key -> edge object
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
    const existing = seen.get(key);
    const type = edgeTypeForKind(e.kind);
    if (existing) {
      // Keep the most specific kind when a component pair has mixed import kinds.
      const rank = (t) => (t === 'loads' ? 2 : t === 're-exports' ? 1 : 0);
      if (rank(type) > rank(existing.type)) existing.type = type;
      continue;
    }
    const edge = { from, to, type, label: 'imports', evidencePath: e.from, evidenceKind: e.kind ?? null, source: 'deterministic' };
    seen.set(key, edge);
    edges.push(edge);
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

function externalLabelForPackage(pkg, internalModules) {
  const name = String(pkg).replace(/^node:/, '');
  if (BUILTIN.has(name)) return null;
  if (INVALID_PACKAGE_RE.test(name)) return null;       // regex noise, not a package
  if (INTERNAL_ALIAS_RE.test(name)) return null;        // @/lib etc. — internal alias
  if (isInternalModule(name, internalModules)) return null; // own monorepo package
  if (isStdlibModule(name)) return null;                // python stdlib etc.
  if (NON_SERVICE_PACKAGES.has(name)) return null;
  // Only keep packages that look like an external service the app calls.
  if (!SERVICE_HINT.test(name)) return null;
  // Collapse subpaths to the package root: mcp.types -> Mcp, sqlalchemy.dialects.postgresql -> Sqlalchemy
  const root = name.split('/')[0].split('.')[0];
  const label = root.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  if (GENERIC_EXTERNAL.test(label)) return null;
  return label;
}

/**
 * Derive external (path:null) nodes from the facts the scans already
 * collected. The LLM may attach descriptive labels to these, but may not
 * invent new ones.
 *
 * Env keys are collapsed to their base service: only keys whose name ends
 * in a service-stem suffix (URL/URI/HOST/ENDPOINT/BASE_URL) that is NOT an
 * endpoint-ish stem (TOKEN_URL, MESSAGES_URL, ...) produce a node, labelled
 * by the service prefix (HINDSIGHT_API_URL -> "Hindsight Api").
 */
export function buildExternalNodes(detFacts, envKeys = [], internalModules = null) {
  const labels = new Map(); // label -> {label, kind}
  for (const e of detFacts?.external || []) {
    const label = externalLabelForPackage(e.package, internalModules);
    if (label && !labels.has(label)) labels.set(label, { label, kind: 'external service' });
  }
  // Env keys that look like service URLs/hosts become external nodes too,
  // collapsed to the base service name.
  // Only plain top-level coordinate keys (e.g. HINDSIGHT_API_URL) — nested
  // pydantic-settings keys (double underscores) are internal config, not services.
  const ENV_SVC_KEY_RE = /^(?!.*__)[A-Z][A-Z0-9_]*(?:_(?:URL|URI|HOST|ENDPOINT|BASE_URL))$/; // no '__' (pydantic nested settings are internal config)
  for (const k of envKeys) {
    const label = envServiceLabel(k, ENV_SVC_KEY_RE);
    if (label) labels.set(label, { label, kind: 'external service' });
  }
  return [...labels.values()].map((x, i) => ({ id: `x${i}`, label: x.label, path: null, type: 'external service' }));
}

/**
 * Collapse an env key to its base service label (HINDSIGHT_API_URL ->
 * "Hindsight Api"), or null when the key is not a service coordinate.
 * Shared by buildExternalNodes (node creation) and the envRef edges that
 * attach those nodes to the components referencing them.
 */
export function envServiceLabel(k, ENV_SVC_KEY_RE = /^(?!.*__)[A-Z][A-Z0-9_]*(?:_(?:URL|URI|HOST|ENDPOINT|BASE_URL))$/i) {
  if (!ENV_SVC_KEY_RE.test(k)) return null;
  const prefix = k.replace(/_(?:URL|URI|HOST|ENDPOINT|BASE_URL)$/, '');
  const words = prefix.split('_').filter(Boolean);
  // Drop endpoint-ish stems from the END while any of the trailing 1-4 words
  // is endpoint-ish — handles OPENAI_BATCH_ENDPOINT, XAI_OAUTH_DEVICE_CODE_URL,
  // HINDSIGHT_API_TOKEN_URL etc. Loop until stable (not just 2 passes).
  let changed = true;
  while (changed && words.length > 1) {
    changed = false;
    for (let n = 1; n <= 4 && words.length > n; n++) {
      if (ENV_ENDPOINT_STEMS.has(words[words.length - n].toLowerCase())) {
        words.length -= n;
        changed = true;
        break;
      }
    }
  }
  if (!words.length) return null;
  const label = words
    .map((w) => (w.length <= 3 && /^[A-Z]+$/.test(w) ? w.toUpperCase() : w[0] + w.slice(1).toLowerCase()))
    .join(' ');
  if (!label || GENERIC_EXTERNAL.test(label)) return null;
  return label;
}

/**
 * Compose the full deterministic graph skeleton: universe nodes + external
 * nodes + component edges. Labels are anchored from symbol facts.
 *
 * Extra deterministic edge sources beyond import graph + call sites:
 *  - consumedHosts: [{target, evidencePath}] from the surface literal-URL scan
 *  - envRefs: [{key, from}] per-file env-key references — attaches env-derived
 *    external nodes to the components whose files reference them
 *  - allFiles: repo file list (seeds isolated components in the universe)
 *  - connectivity: {fileContentOf} SYNC full-content reader for the degree-0 audit
 */
export function composeGraph(detFacts, symbolFacts, externals = [], callSites = [], internalModules = null, opts = {}) {
  const { consumedHosts = [], envRefs = [], connectivity = null, allFiles = [], level = null, maxBlocks = 12 } = opts;
  const { components, nodes: uniNodes, levelIndex, levelCount, totalLevels } = buildNodes(detFacts, allFiles, { level, maxBlocks });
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
    const label = externalLabelForPackage(e.package, internalModules);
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
  // Call-site edges: component -> external host (http) with verb+URL label,
  // or component -> synthetic service node for client receivers (db/redis/...).
  const extNodeByHost = new Map(); // url host -> external node id (created on demand)
  const hostLabel = (host) => host.split('.').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join('.');
  const ensureHostNode = (host) => {
    host = String(host || '').replace(/\.+$/, '');
    const key = host.toLowerCase().replace(/\.+$/, '');
    if (extNodeByHost.has(key)) return extNodeByHost.get(key);
    // Reuse an existing external node whose label normalizes to the host, if any.
    for (const x of externals) {
      if (x.label.toLowerCase().replace(/[^a-z0-9.]/g, '') === key.replace(/[^a-z0-9.]/g, '')) {
        extNodeByHost.set(key, x.id);
        return x.id;
      }
    }
    const id = `x${extNodeByHost.size + externals.length}`;
    nodes.push({ id, label: hostLabel(host), path: null, type: 'external service' });
    extNodeByHost.set(key, id);
    return id;
  };
  const clientNodeByLabel = new Map(); // receiver name -> synthetic node id
  const ensureClientNode = (label) => {
    if (clientNodeByLabel.has(label)) return clientNodeByLabel.get(label);
    const id = `s${clientNodeByLabel.size}`;
    nodes.push({ id, label, path: null, type: 'service', group: null });
    clientNodeByLabel.set(label, id);
    return id;
  };
  const seenCall = new Set();
  for (const c of callSites || []) {
    const gid = groupOf.get(c.from);
    const from = gid ? nodeIdOfGroup.get(gid) : null;
    if (!from) continue;
    let to;
    if (c.kind === 'http') {
      to = ensureHostNode(c.target);
    } else {
      to = ensureClientNode(c.target);
    }
    const key = `${from}->${to}|${c.label}`;
    if (seenCall.has(key)) continue;
    seenCall.add(key);
    edges.push({ from, to, type: c.type, label: c.label, detLabel: c.label, evidencePath: c.from, source: 'deterministic' });
  }
  // Literal-URL consumed hosts from the surface scan: component -> host node.
  for (const h of consumedHosts) {
    const gid = groupOf.get(h.evidencePath);
    const from = gid ? nodeIdOfGroup.get(gid) : null;
    if (!from) continue;
    const to = ensureHostNode(h.target);
    const key = `${from}->${to}|consumed`;
    if (seenCall.has(key)) continue;
    seenCall.add(key);
    edges.push({ from, to, type: 'calls', label: 'uses', detLabel: `uses ${h.target}`, evidencePath: h.evidencePath, source: 'deterministic' });
  }
  // Env-key references: component -> env-derived external node.
  for (const r of envRefs) {
    const label = envServiceLabel(r.key);
    if (!label) continue;
    const xid = extByLabel.get(label);
    if (!xid) continue;
    const gid = groupOf.get(r.from);
    const from = gid ? nodeIdOfGroup.get(gid) : null;
    if (!from) continue;
    const key = `${from}->${xid}|env`;
    if (seenCall.has(key)) continue;
    seenCall.add(key);
    edges.push({ from, to: xid, type: 'calls', label: 'uses', detLabel: `uses ${label} (${r.key})`, evidencePath: r.from, source: 'deterministic' });
  }
  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const graph = { nodes, edges };
  const anchorCounts = anchorGraphLabels(graph, symbolFacts);
  // Degree-0 connectivity audit: every node should have at least one edge.
  // Nodes with none get a full-file fallback scan; findings become edges.
  const audit = auditConnectivity(graph, components, { fileContentOf: connectivity?.fileContentOf, envLabelOf: envServiceLabel });
  // External hygiene: drop external nodes that ended up with zero edges —
  // they carry no relationship information and only bloat the report.
  const connectedIds = new Set();
  for (const e of graph.edges) { connectedIds.add(e.from); connectedIds.add(e.to); }
  graph.nodes = graph.nodes.filter((n) => n.path != null || connectedIds.has(n.id));
  graph.edges = graph.edges.filter((e) => connectedIds.has(e.from) && connectedIds.has(e.to));
  return { graph, components, uniNodes, anchorCounts, audit, level: { index: levelIndex, count: levelCount, total: totalLevels } };
}
