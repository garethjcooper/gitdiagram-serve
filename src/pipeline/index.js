/**
 * Pipeline orchestrator — ported from gitdiagram src/server/generate/.
 *
 * analyzeRepository(repoRef, options):
 *   1. read repo (git ls-files, HEAD, README)
 *   2. rank + select sampled source files, build SOURCE INDEX
 *   3. LLM pass 1: prose architecture explanation
 *   4. LLM pass 2: structured graph
 *   5. compile output(s) per options.outputFormat: 'table' (default), 'mermaid', or 'both'
 */

import { resolveRepository } from './repo-read.js';
import { prepareRepositoryContext } from './repository-context.js';
import { fetchSourceContext } from './source-context.js';
import { collectDeterministicFacts, formatDeterministicFacts, collectEnvKeys, formatEnvKeys, collectSymbolFacts, formatSymbolIndex } from './deterministic.js';
import { scanDeployManifests, formatDeployManifests } from './manifests.js';
import { stampEdgeProvenance } from './provenance.js';
import { resolveAnchorLabels, anchorGraphLabels } from './anchor.js';
import { buildNodeUniverse, universeNodes, resolveFixedUniverse } from './universe.js';
import { generateExplanation, generateGraph } from './planner.js';
import { compileMermaid } from './mermaid.js';
import { compileTable, resolveOutputFormat } from './table.js';
import { repoSlug, resolveSlugNodes, applyNodeSlug } from './slug.js';

export async function analyzeRepository(repoRef, options = {}, onProgress = () => {}) {
  const t0 = Date.now();
  onProgress('resolve-repo', { repo: repoRef });
  const repo = await resolveRepository(repoRef);
  onProgress('repo-resolved', { path: repo.path, source: repo.source, head: repo.head, files: repo.files.length });
  const context = prepareRepositoryContext(repo, { maxSourceFiles: options.maxSourceFiles, maxSourceChars: options.maxSourceChars, maxFileBytes: options.maxSourceFileBytes });
  onProgress('context-prepared', { sampledFiles: context.selectedPaths?.length ?? context.selected?.length ?? 'n/a', fileTreeChars: context.fileTree.length });
  const sourceContext = await fetchSourceContext(repo, context);
  onProgress('source-fetched', { sourceIndexChars: sourceContext.sourceIndex.length, sourceFilesChars: sourceContext.sourceFiles.length });
  const detFacts = await collectDeterministicFacts(repo, { maxFiles: options.maxFactFiles, headBytes: options.maxFactHeadBytes });
  sourceContext.deterministicFacts = formatDeterministicFacts(detFacts);
  onProgress('deterministic-prepass', { internalEdges: detFacts.internal.length, externalPackages: detFacts.external.length, scannedFiles: detFacts.scannedFiles });
  const manifestScan = await scanDeployManifests(repo);
  sourceContext.deployManifests = formatDeployManifests(manifestScan);
  const envKeys = await collectEnvKeys(repo);
  sourceContext.envKeys = formatEnvKeys(envKeys);
  onProgress('surface-prepass', { manifestFiles: manifestScan.files.length, exposedPorts: manifestScan.exposedPorts, envKeys: envKeys.length });
  const symbolFacts = await collectSymbolFacts(repo, { maxFiles: options.maxFactFiles, headBytes: options.maxFactHeadBytes });
  sourceContext.symbolIndex = formatSymbolIndex(symbolFacts);
  onProgress('symbol-prepass', { filesWithSymbols: symbolFacts.byPath.size, scannedFiles: symbolFacts.scannedFiles, cache: symbolFacts.cache });
  const explanation = await generateExplanation(sourceContext, options);
  onProgress('explanation-done', { words: explanation.text.split(/\s+/).length, promptTokens: explanation.usage.promptTokens, completionTokens: explanation.usage.completionTokens });
  explanation.deterministicFacts = sourceContext.deterministicFacts;
  explanation.deployManifests = sourceContext.deployManifests;
  explanation.envKeys = sourceContext.envKeys;
  explanation.symbolIndex = sourceContext.symbolIndex;
  // Deterministic node universe from the import graph (default on;
  // options.fixedUniverse overrides env GITDIAGRAM_SERVE_FIXED_UNIVERSE).
  const depth = Number(options.universeDepth ?? (process.env.GITDIAGRAM_SERVE_UNIVERSE_DEPTH || 2));
  const components = buildNodeUniverse(detFacts, depth);
  const uniNodes = universeNodes(components);
  explanation.nodeUniverse = uniNodes.map((n) => `- ${n.id} path=${n.path} group=${n.group}`).join('\n');
  onProgress('universe-built', { components: components.size, nodes: uniNodes.length });
  const graph = await generateGraph(explanation, options);
  onProgress('graph-done', { nodes: graph.nodes.length, edges: graph.edges.length, promptTokens: graph.usage.promptTokens, completionTokens: graph.usage.completionTokens });
  // Reconcile: keep only LLM nodes, but force in-repo nodes onto the
  // deterministic universe ids/paths (drop LLM-invented in-repo nodes,
  // keep external path:null nodes the LLM added).
  if (resolveFixedUniverse(options.fixedUniverse)) {
    const keptNodes = [];
    const seenPaths = new Set();
    for (const n of graph.nodes || []) {
      if (n.path == null) { keptNodes.push(n); continue; } // external: keep
      // Match LLM node to a universe component by path membership.
      const match = uniNodes.find((u) => u.path === n.path || components.get(u.group)?.includes(n.path));
      if (match && !seenPaths.has(match.id)) {
        seenPaths.add(match.id);
        keptNodes.push({ ...n, id: match.id, path: match.path, group: match.group ?? n.group });
      }
    }
    // Any universe components the LLM didn't mention still get a node.
    for (const u of uniNodes) {
      if (!seenPaths.has(u.id)) keptNodes.push({ id: u.id, label: u.path, path: u.path, group: u.group, type: 'library' });
    }
    graph.nodes = keptNodes;
    // Drop edges referencing removed/renamed node ids.
    const ids = new Set(keptNodes.map((n) => n.id));
    graph.edges = (graph.edges || []).filter((e) => ids.has(e.from) && ids.has(e.to));
    onProgress('universe-reconciled', { nodes: graph.nodes.length, edges: graph.edges.length });
  }
  const detEdges = stampEdgeProvenance(graph, detFacts);
  onProgress('provenance-stamped', { deterministicEdges: detEdges });
  // Archify-style label anchoring (default on; options.anchorLabels overrides
  // env GITDIAGRAM_SERVE_ANCHOR_LABELS): rewrite node labels to symbol/path-
  // derived names so identities are stable across runs for the same repo.
  let anchorCounts = null;
  if (resolveAnchorLabels(options.anchorLabels)) {
    anchorCounts = anchorGraphLabels(graph, symbolFacts);
    onProgress('labels-anchored', anchorCounts);
  }
  const outputFormat = resolveOutputFormat(options.outputFormat);
  // Slug node labels with the repo name (default on; options.slugNodes overrides
  // env GITDIAGRAM_SERVE_SLUG_NODES) so downstream entity extraction gets
  // repo-unique node identities, e.g. "architxt:API Server".
  const slugOn = resolveSlugNodes(options.slugNodes);
  const slug = slugOn ? repoSlug(repo) : null;
  const outGraph = slug ? applyNodeSlug(graph, slug) : graph;
  if (slug) onProgress('nodes-slugged', { slug, nodes: outGraph.nodes.length });
  const mermaid = outputFormat !== 'table' ? compileMermaid(outGraph, { knownPaths: new Set(repo.files) }) : null;
  const table = outputFormat !== 'mermaid' ? compileTable(outGraph) : null;
  if (mermaid) onProgress('mermaid-compiled', { lines: mermaid.split('\n').length });
  if (table) onProgress('table-compiled', { lines: table.split('\n').length });
  onProgress('outputs-compiled', { outputFormat, totalMs: Date.now() - t0 });
  return {
    repo: { path: repo.path, head: repo.head, branch: repo.branch, commitDate: repo.commitDate ?? null, authors: repo.authors ?? [], source: repo.source, remoteUri: repo.remoteUri ?? null },
    explanation,
    // The graph itself is internal only (outputs are compiled from it); the
    // response carries just the counts so callers can log/report size.
    graphStats: { nodes: graph.nodes.length, edges: graph.edges.length, deterministicEdges: graph.edges.filter((e) => e.source === 'deterministic').length },
    surface: graph.surface ?? null,
    outputFormat,
    nodeSlug: slug,
    anchoredLabels: anchorCounts,
    mermaid,
    table,
    usage: { ...explanation.usage, ...graph.usage },
  };
}
