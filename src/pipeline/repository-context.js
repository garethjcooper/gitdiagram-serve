/**
 * Source ranking/selection — ported from gitdiagram repository-context.ts.
 * Picks the most architecturally significant files to sample within a
 * bounded character budget.
 */

export const MAX_SOURCE_CHARACTERS = Number(process.env.GITDIAGRAM_SERVE_MAX_SOURCE_CHARS || 48_000);
export const MAX_SOURCE_FILES = Number(process.env.GITDIAGRAM_SERVE_MAX_SOURCE_FILES || 12);
export const MAX_SOURCE_FILE_BYTES = Number(process.env.GITDIAGRAM_SERVE_MAX_SOURCE_FILE_BYTES || 512_000);
export const MAX_FILE_TREE_CHARS = Number(process.env.GITDIAGRAM_SERVE_MAX_FILE_TREE_CHARS || 64_000);

/**
 * Truncate the file tree for the prompt: keep the first maxChars of the
 * sorted listing, then append a "… (N more files)" marker so the model knows
 * the listing was truncated. Pure function of (files, maxChars).
 */
export function truncateFileTree(files, maxChars = MAX_FILE_TREE_CHARS) {
  const full = files.join('\n');
  if (full.length <= maxChars) return full;
  const kept = [];
  let used = 0;
  for (const f of files) {
    const line = f + '\n';
    if (used + line.length > maxChars) break;
    kept.push(f);
    used += line.length;
  }
  const omitted = files.length - kept.length;
  return kept.join('\n') + `\n… (${omitted} more files omitted from listing)`;
}

const SKIP_DIRS = /(^|\/)(node_modules|dist|build|out|\.next|coverage|vendor|target|__pycache__|\.git)(\/|$)/;
const ARCH_SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|php|cs|swift|kt|c|cc|cpp|h|hpp|vue|svelte|sql)$/i;
const MANIFEST = /(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig.*\.json|pyproject\.toml|requirements.*\.txt|go\.mod|Cargo\.toml|pom\.xml|build\.gradle|Gemfile|composer\.json|Dockerfile|docker-compose.*\.ya?ml|\.env\.example|Makefile)$/i;
const DOCS = /\.(md|mdx|rst|txt)$/i;

export function isArchitectureSource(p) {
  return ARCH_SOURCE.test(p) && !SKIP_DIRS.test(p);
}

export function isManifestPath(p) {
  return MANIFEST.test(p) && !SKIP_DIRS.test(p);
}

function score(p) {
  let s = 0;
  if (isManifestPath(p)) s += 50;
  if (isArchitectureSource(p)) s += 30;
  if (/\b(index|main|app|server|cli|entry|core|api|routes?|config)\b/i.test(p)) s += 15;
  if (/(^|\/)src\//.test(p)) s += 5;
  s -= Math.min(p.split('/').length, 8); // shallower files are more central
  if (DOCS.test(p)) s -= 10;
  return s;
}

export function rankSourcePaths(files) {
  return files
    .filter((f) => isArchitectureSource(f) || isManifestPath(f))
    .map((f) => ({ path: f, score: score(f) }))
    .sort((a, b) => b.score - a.score);
}

export function selectSourcePaths(files, maxFiles = MAX_SOURCE_FILES) {
  return rankSourcePaths(files).slice(0, maxFiles).map((e) => e.path);
}

export function prepareRepositoryContext(repo, opts = {}) {
  const maxFiles = opts.maxSourceFiles ?? MAX_SOURCE_FILES;
  const maxChars = opts.maxSourceChars ?? MAX_SOURCE_CHARACTERS;
  const maxTreeChars = opts.maxFileTreeChars ?? MAX_FILE_TREE_CHARS;
  return {
    fileTree: truncateFileTree(repo.files, maxTreeChars),
    readme: repo.readme,
    selectedPaths: selectSourcePaths(repo.files, maxFiles),
    maxChars,
  };
}
