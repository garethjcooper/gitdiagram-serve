/**
 * Source context builder — ported from gitdiagram source-context.ts.
 * Downloads (here: reads) the sampled files and computes a SOURCE INDEX:
 * for each sampled file, the repo files it references by import/path mention.
 */

import { readSourceFile } from './repo-read.js';
import { MAX_SOURCE_FILE_BYTES } from './repository-context.js';
import { MAX_README_PROMPT_BYTES } from './repo-read.js';

function extractReferences(content, allFiles) {
  const refs = new Set();
  for (const f of allFiles) {
    if (f.length > 60) continue;
    const base = f.split('/').pop();
    if (base.length >= 4 && content.includes(base)) refs.add(f);
  }
  return [...refs];
}

export function formatSourceIndex(sampled, allFiles) {
  const lines = sampled.map((s) => {
    const refs = extractReferences(s.content, allFiles).filter((r) => r !== s.path);
    return `${s.path}\n  references: ${refs.length ? refs.join(', ') : '(none found)'}`;
  });
  return `SOURCE INDEX\n${lines.join('\n')}`;
}

export async function fetchSourceContext(repo, context) {
  const sampled = [];
  let budget = context.maxChars;
  for (const p of context.selectedPaths) {
    const content = await readSourceFile(repo, p);
    if (content == null) continue;
    const maxFileBytes = context.maxFileBytes ?? MAX_SOURCE_FILE_BYTES;
    const trimmed = content.slice(0, Math.min(content.length, maxFileBytes, budget));
    if (!trimmed.length) continue;
    sampled.push({ path: p, content: trimmed });
    budget -= trimmed.length;
    if (budget <= 0) break;
  }
  return {
    fileTree: context.fileTree,
    readme: (context.readme || '').slice(0, MAX_README_PROMPT_BYTES),
    sourceIndex: formatSourceIndex(sampled, repo.files),
    sourceFiles: sampled.map((s) => `=== ${s.path} ===\n${s.content}`).join('\n\n'),
  };
}
