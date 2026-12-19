/**
 * Pipeline orchestrator — clean separation of concerns:
 *
 *   DETERMINISTIC (pure functions of repo HEAD, no LLM):
 *     repo-read -> deterministic facts -> symbol facts -> manifests/env
 *     -> surface facts -> model.composeGraph()   [nodes + edges + labels]
 *
 *   LLM (annotation only):
 *     annotator.generateExplanation()  — free-text prose
 *     annotator.generateAnnotations()  — per-node/per-edge descriptions,
 *                                        keyed by id; structural output ignored
 *
 *   COMPILE (pure):
 *     slug -> mermaid/table, with the surface block attached verbatim
 *
 * analyzeRepository(repoRef, options):
 *   1. read repo (git ls-files, HEAD, README)
 *   2. rank + select sampled source files, build SOURCE INDEX (for prose only)
 *   3. deterministic pre-passes: imports, symbols, manifests, env, surface
 *   4. compose deterministic graph skeleton (model.js)
 *   5. LLM pass 1: prose explanation
 *   6. LLM pass 2: annotations on the skeleton
 *   7. apply annotations, slug, compile outputs
 */

import { resolveRepository, readSourceFile } from './repo-read.js';
import fs from 'node:fs';
import path from 'node:path';

/** Sync single-file read for the connectivity audit cache (pipeline-local). */
function readSourceFileSync(repo, filePath) {
  try {
    return fs.readFileSync(path.join(repo.path, filePath), 'utf8');
  } catch {
    return null;
  }
}
import { prepareRepositoryContext } from './repository-context.js';
import { fetchSourceContext } from './source-context.js';
import { collectDeterministicFacts, formatDeterministicFacts, collectEnvKeys, collectEnvKeyRefs, formatEnvKeys, collectSymbolFacts, formatSymbolIndex } from './deterministic.js';
import { scanDeployManifests, formatDeployManifests } from './manifests.js';
import { collectSurfaceFacts, formatSurfaceFacts } from './surface.js';
import { collectCallSiteFacts } from './callsites.js';
import { composeGraph, buildExternalNodes, deriveInternalModules } from './model.js';
import { generateExplanation, generateSummary, generateAnnotations } from './annotator.js';
import { compileMermaid } from './mermaid.js';
import { resolveOutputFormat } from './table.js';
import { compileStructuredReport } from './report.js';
import { repoSlug, resolveSlugNodes, applyNodeSlug } from './slug.js';

export async function analyzeRepository(repoRef, options = {}, onProgress = () => {}) {
  const t0 = Date.now();
  onProgress('resolve-repo', { repo: repoRef });
  const repo = await resolveRepository(repoRef);
  onProgress('repo-resolved', { path: repo.path, source: repo.source, head: repo.head, files: repo.files.length });

  // --- Deterministic pre-passes (no LLM) ---
  const context = prepareRepositoryContext(repo, { maxSourceFiles: options.maxSourceFiles, maxSourceChars: options.maxSourceChars, maxFileBytes: options.maxSourceFileBytes });
  onProgress('context-prepared', { sampledFiles: context.selectedPaths?.length ?? context.selected?.length ?? 'n/a', fileTreeChars: context.fileTree.length });
  const sourceContext = await fetchSourceContext(repo, context);
  onProgress('source-fetched', { sourceIndexChars: sourceContext.sourceIndex.length, sourceFilesChars: sourceContext.sourceFiles.length });

  const detFacts = await collectDeterministicFacts(repo, { maxFiles: options.maxFactFiles, headBytes: options.maxFactHeadBytes });
  sourceContext.deterministicFacts = formatDeterministicFacts(detFacts);
  onProgress('deterministic-prepass', { internalEdges: detFacts.internal.length, externalPackages: detFacts.external.length, scannedFiles: detFacts.scannedFiles });

  const manifestScan = await scanDeployManifests(repo);
  sourceContext.deployManifests = formatDeployManifests(manifestScan);
  const envKeyRefs = await collectEnvKeyRefs(repo);
  const envKeys = [...new Set(envKeyRefs.map((r) => r.key))].sort();
  sourceContext.envKeys = formatEnvKeys(envKeys);
  const surface = await collectSurfaceFacts(repo, { maxFiles: options.maxFactFiles, maxBytes: 32_768 });
  sourceContext.surfaceFacts = formatSurfaceFacts(surface, manifestScan.exposedPorts);
  onProgress('surface-prepass', { manifestFiles: manifestScan.files.length, exposedPorts: manifestScan.exposedPorts, routes: surface.exposed.length, consumedCode: surface.consumedCode.length, envKeys: envKeys.length });

  const callSites = await collectCallSiteFacts(repo, { maxFiles: options.maxFactFiles, maxBytes: 32_768 });
  onProgress('callsite-prepass', { callSites: callSites.length });

  const symbolFacts = await collectSymbolFacts(repo, { maxFiles: options.maxFactFiles, headBytes: options.maxFactHeadBytes });
  sourceContext.symbolIndex = formatSymbolIndex(symbolFacts);
  onProgress('symbol-prepass', { filesWithSymbols: symbolFacts.byPath.size, scannedFiles: symbolFacts.scannedFiles, cache: symbolFacts.cache });

  // --- Deterministic graph skeleton (no LLM) ---
  // Hierarchy is the ONLY grouping: level = explicit request level or the
  // coarsest level with <= GITDIAGRAM_SERVE_MAX_BLOCKS (default 12) blocks.
  const maxBlocks = Number(options.maxBlocks ?? (process.env.GITDIAGRAM_SERVE_MAX_BLOCKS || 12));
  const level = options.level != null ? Number(options.level) : null;
  const internalModules = deriveInternalModules(repo.files);
  const externals = buildExternalNodes(detFacts, envKeys, internalModules);
  // Full-content lookup for the degree-0 connectivity audit: the main
  // pre-passes read only a head cap; the audit re-reads isolated nodes'
  // files at full length. Cached per path so each file is read once more.
  const fullContentCache = new Map();
  const fileContentOf = (p) => {
    if (!fullContentCache.has(p)) {
      fullContentCache.set(p, readSourceFileSync(repo, p));
    }
    return fullContentCache.get(p);
  };
  const { graph, components, uniNodes, anchorCounts, audit, level: levelInfo } = composeGraph(
    detFacts, symbolFacts, externals, callSites, internalModules,
    {
      allFiles: repo.files,
      consumedHosts: surface.consumedCode.map((c) => ({ target: c.target, evidencePath: c.evidencePath })),
      envRefs: envKeyRefs,
      connectivity: { fileContentOf },
      level,
      maxBlocks,
    },
  );
  // Tooling fold happens inside buildNodes; progress just reports the result.
  onProgress('graph-composed', { level: levelInfo, components: components.size, nodes: graph.nodes.length, edges: graph.edges.length, anchored: anchorCounts?.anchored, collisions: anchorCounts?.collisions, connectivityAudit: audit });
  const surfaceBlock = {
    exposed: surface.exposed.map((e) => ({ ...e, confidence: manifestScan.exposedPorts.length > 0 ? 'confirmed' : e.confidence })),
    consumed: surface.consumedCode.map((c) => ({ target: c.target, via: c.via })),
  };

  // --- LLM passes: prose + annotations only ---
  // explanationFormat 'summary' (default): LLM writes only the purpose paragraph;
  // components/relationships are compiled deterministically below. 'full' keeps
  // the legacy free-text explanation with LLM-derived sections 2-3.
  const explanationFormat = String(options.explanationFormat ?? process.env.GITDIAGRAM_SERVE_EXPLANATION_FORMAT ?? 'summary').toLowerCase() === 'full'
    ? 'full' : 'summary';
  const explanation = explanationFormat === 'summary'
    ? await generateSummary(sourceContext, options)
    : await generateExplanation(sourceContext, options);
  onProgress('explanation-done', { format: explanationFormat, words: explanation.text.split(/\s+/).length, promptTokens: explanation.usage.promptTokens, completionTokens: explanation.usage.completionTokens });

  const { annotations, usage: annUsage } = await generateAnnotations(
    { nodes: graph.nodes, edges: graph.edges, surface: surfaceBlock },
    explanation,
    options,
  );
  onProgress('annotations-done', { nodeAnnotations: Object.keys(annotations.nodes ?? {}).length, edgeAnnotations: Object.keys(annotations.edges ?? {}).length, promptTokens: annUsage.promptTokens, completionTokens: annUsage.completionTokens });

  // Apply annotations — the ONLY merge point where LLM output touches the graph.
  for (const n of graph.nodes) {
    const a = annotations.nodes?.[n.id];
    if (a) {
      if (a.description) n.description = a.description;
      // Type from LLM only for nodes the deterministic side left null (externals);
      // in-repo node types get a path-based heuristic below if no annotation.
      if (a.type && (n.path == null || n.type == null)) n.type = a.type;
    }
    if (n.type == null) n.type = heuristicType(n);
  }
  graph.edges.forEach((e, i) => {
    const a = annotations.edges?.[String(i)];
    if (a?.label) e.label = a.label;
  });
  graph.surface = surfaceBlock;
  onProgress('annotations-applied', { nodes: graph.nodes.length, edges: graph.edges.length });

  // --- Compile (pure) ---
  const outputFormat = resolveOutputFormat(options.outputFormat);
  const slugOn = resolveSlugNodes(options.slugNodes);
  const slug = slugOn ? repoSlug(repo) : null;
  const outGraph = slug ? applyNodeSlug(graph, slug) : graph;
  if (slug) onProgress('nodes-slugged', { slug, nodes: outGraph.nodes.length });
  const mermaid = outputFormat !== 'table' ? compileMermaid(outGraph, { knownPaths: new Set(repo.files) }) : null;
  // Systems Inventory / Connection Mappings tables removed — superseded by the
  // deterministic Components/Relationships report (structured) plus mermaid.
  const table = null;
  // Deterministic structured report replaces the LLM explanation's sections 2-3
  // in summary mode: subsystems + relationships compiled from the skeleton.
  const structured = explanationFormat === 'summary' ? compileStructuredReport(outGraph) : null;
  if (mermaid) onProgress('mermaid-compiled', { lines: mermaid.split('\n').length });
  onProgress('outputs-compiled', { outputFormat, explanationFormat, totalMs: Date.now() - t0 });

  return {
    repo: { path: repo.path, head: repo.head, branch: repo.branch, commitDate: repo.commitDate ?? null, authors: repo.authors ?? [], source: repo.source, remoteUri: repo.remoteUri ?? null },
    explanation,
    explanationFormat,
    structured,
    graphStats: { nodes: graph.nodes.length, edges: graph.edges.length, deterministicEdges: graph.edges.filter((e) => e.source === 'deterministic').length },
    surface: graph.surface,
    outputFormat,
    nodeSlug: slug,
    anchoredLabels: anchorCounts,
    mermaid,
    table,
    usage: { ...explanation.usage, ...annUsage },
  };
}

/** Path-based type heuristic so even with zero LLM annotations the type column is stable. */
function heuristicType(node) {
  const p = node.path || '';
  if (p.startsWith('ui/') || /\.(tsx|jsx)$/.test(p) || /(^|\/)(app|pages|components|views)\//.test(p)) return 'ui';
  if (p.endsWith('.py') && /(^|\/)(main|app|worker|cli|server)\.py$/.test(p)) return 'server';
  if (/\.py$/i.test(p) && /db|database|migrations|models|storage/.test(p)) return 'database';
  if (/\.(test|spec)\.[a-z]+$/i.test(p) || /(^|\/)(test|tests|__tests__|spec)\//.test(p)) return 'test';
  if (/(^|\/)(db|database|migrations?|models?)\//.test(p) || /\.(sql)$/i.test(p)) return 'database';
  if (/(^|\/)(scripts?|bin|cli)\//.test(p) || /daemon|worker|job|queue/.test(p)) return 'worker';
  if (/(docker-compose|Dockerfile|\.ya?ml|\.toml|\.json)$/i.test(p) || /(^|\/)(config|settings)\//.test(p)) return 'config';
  if (/(^|\/)(routes?|controllers?|handlers?|api)\//.test(p)) return 'server';
  return 'library';
}
