/**
 * Pipeline orchestrator — ported from gitdiagram src/server/generate/.
 *
 * analyzeRepository(repoPath, options):
 *   1. read repo (git ls-files, HEAD, README)
 *   2. rank + select sampled source files, build SOURCE INDEX
 *   3. LLM pass 1: prose architecture explanation
 *   4. LLM pass 2: structured graph
 *   5. compile + validate Mermaid
 */

import { resolveRepository } from './repo-read.js';
import { prepareRepositoryContext } from './repository-context.js';
import { fetchSourceContext } from './source-context.js';
import { generateExplanation, generateGraph } from './planner.js';
import { compileMermaid } from './mermaid.js';

export async function analyzeRepository(repoRef, options = {}) {
  const repo = await resolveRepository(repoRef);
  const context = prepareRepositoryContext(repo);
  const sourceContext = await fetchSourceContext(repo, context);
  const explanation = await generateExplanation(sourceContext, options);
  const graph = await generateGraph(explanation, options);
  const mermaid = compileMermaid(graph);
  return {
    repo: { path: repo.path, head: repo.head, branch: repo.branch, source: repo.source, remoteUri: repo.remoteUri ?? null },
    explanation,
    graph,
    mermaid,
    usage: { ...explanation.usage, ...graph.usage },
  };
}
