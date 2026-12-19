/**
 * Deterministic connectivity audit — PURE, no LLM, fully synchronous.
 *
 * After composeGraph builds the skeleton, any node with zero incident edges
 * is suspicious: in theory every component connects to something (another
 * component or an external service). This audit gives each degree-0 in-repo
 * node a second chance: its member files are scanned at FULL length (the main
 * pre-passes only read a head byte cap) for literal service URLs and env-key
 * service coordinates. Anything found becomes a deterministic edge to an
 * external host/service node, so relationship coverage is measurable rather
 * than assumed.
 *
 * The audit mutates graph.edges / graph.nodes in place and returns stats:
 *   { unconnected: string[], resolved: string[], addedEdges: number, scannedFiles: number }
 */

import { extractLiteralUrls, isServiceHost } from './surface.js';
import { extractEnvKeys } from './deterministic.js';

const URL_HOST_RE = /^https?:\/\//;

/** Next free external-style node id ("x<n>") that doesn't collide with existing ids. */
function nextExternalId(nodes) {
  let max = -1;
  for (const n of nodes) {
    const m = /^x(\d+)$/.exec(n.id || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `x${max + 1}`;
}

const hostLabel = (host) => host.split('.').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join('.');

function hostOf(url) {
  return url.replace(/^https?:\/\//, '').split('/')[0].split(':')[0].replace(/\.+$/, '');
}

/** Nodes with zero incident edges — candidates for the audit. */
export function isolatedNodes(graph) {
  const connected = new Set();
  for (const e of graph.edges || []) {
    connected.add(e.from);
    connected.add(e.to);
  }
  return (graph.nodes || []).filter((n) => !connected.has(n.id));
}

/**
 * @param {object} graph - { nodes, edges } skeleton (mutated in place)
 * @param {Map<string, string[]>} components - group key -> member files
 * @param {object} opts
 * @param {(p: string) => (string|null)} opts.fileContentOf - SYNC full-content lookup
 * @param {(key: string) => (string|null)} opts.envLabelOf - env key -> external label
 * @returns {{unconnected: string[], resolved: string[], addedEdges: number, scannedFiles: number}}
 */
export function auditConnectivity(graph, components, opts = {}) {
  const { fileContentOf = () => null, envLabelOf = () => null } = opts;
  const nodes = graph.nodes;
  const edges = graph.edges;

  const isolated = isolatedNodes(graph);
  const unconnectedBefore = isolated.map((n) => n.id);
  const resolved = [];

  if (isolated.length === 0) {
    return { unconnected: [], resolved, addedEdges: 0, scannedFiles: 0 };
  }

  // normalized label (lowercased, punctuation stripped) -> existing external node
  const extByNormalized = new Map();
  for (const n of nodes) {
    if (n.path == null) extByNormalized.set(String(n.label).toLowerCase().replace(/[^a-z0-9.]/g, ''), n);
  }
  const ensureExternalNode = (label) => {
    const key = String(label).toLowerCase().replace(/[^a-z0-9.]/g, '');
    if (key && extByNormalized.has(key)) return extByNormalized.get(key);
    const id = nextExternalId(nodes);
    const node = { id, label, path: null, type: 'external service' };
    nodes.push(node);
    if (key) extByNormalized.set(key, node);
    else extByNormalized.set(id, node);
    return node;
  };

  const seenEdge = new Set(edges.map((e) => `${e.from}->${e.to}|${e.detLabel || e.label}`));
  let addedEdges = 0;
  let scannedFiles = 0;

  for (const node of isolated) {
    if (node.path == null) continue; // external nodes get edges from refs, not self-audit
    const files = components.get(node.group) || [node.path];
    for (const f of files) {
      const content = fileContentOf(f);
      if (content == null) continue;
      scannedFiles++;
      const full = String(content); // audit scans the FULL file, not the head cap
      // 1) literal service URLs
      for (const url of extractLiteralUrls(full)) {
        if (!URL_HOST_RE.test(url)) continue;
        const host = hostOf(url);
        if (!isServiceHost(host)) continue;
        const to = ensureExternalNode(hostLabel(host));
        const key = `${node.id}->${to.id}|uses ${host}`;
        if (seenEdge.has(key)) continue;
        seenEdge.add(key);
        edges.push({ from: node.id, to: to.id, type: 'calls', label: 'uses', detLabel: `uses ${host}`, evidencePath: f, source: 'deterministic' });
        addedEdges++;
      }
      // 2) env-key service coordinates
      for (const k of extractEnvKeys(full)) {
        const label = envLabelOf(k);
        if (!label) continue;
        const to = ensureExternalNode(label);
        const key = `${node.id}->${to.id}|uses ${label} (${k})`;
        if (seenEdge.has(key)) continue;
        seenEdge.add(key);
        edges.push({ from: node.id, to: to.id, type: 'calls', label: 'uses', detLabel: `uses ${label} (${k})`, evidencePath: f, source: 'deterministic' });
        addedEdges++;
      }
    }
    const nowConnected = edges.some((e) => e.from === node.id || e.to === node.id);
    if (nowConnected) resolved.push(node.id);
  }

  edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  const stillUnconnected = isolatedNodes(graph)
    .map((n) => n.id)
    .filter((id) => !resolved.includes(id));
  return { unconnected: stillUnconnected.length ? stillUnconnected : unconnectedBefore.filter((id) => !resolved.includes(id)), resolved, addedEdges, scannedFiles };
}
