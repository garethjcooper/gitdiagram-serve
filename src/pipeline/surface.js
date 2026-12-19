/**
 * Deterministic external-surface extractor — PURE regex scan, no LLM.
 *
 * Produces the surface block (exposed routes + consumed services) straight
 * from source text and deploy manifests, so the External Surface section of
 * the output is a pure function of repo HEAD. The LLM is not consulted.
 */

import { readSourceFile } from './repo-read.js';

const ROUTE_RE = /\b(?:app|router|server|fastify|express)\.(?:get|post|put|patch|delete|all|route)\(\s*['"`]([^'"`]+)['"`]/g;
const BARE_ROUTE_RE = /\b(?:get|post|put|patch|delete)\(\s*['"`](\/[a-zA-Z0-9\-_:/.{}]*)['"`]/g;
const URL_RE = /\bhttps?:\/\/[a-zA-Z0-9.\-]+(?::\d+)?(?:\/[a-zA-Z0-9\-_./]*)?/g;

/** Extract HTTP route registrations from one file's content. */
export function extractRoutes(content) {
  const routes = new Set();
  for (const re of [ROUTE_RE, BARE_ROUTE_RE]) {
    for (const m of content.matchAll(re)) {
      const r = m[1];
      if (r.startsWith('/')) routes.add(r);
    }
  }
  return [...routes].sort();
}

/** Extract literal http(s) URLs from content (for consumed-via-code). */
export function extractLiteralUrls(content) {
  const urls = new Set();
  for (const m of content.matchAll(URL_RE)) urls.add(m[0]);
  return [...urls].sort();
}

/**
 * Scan repo source files for routes and literal URLs. Bounded by maxFiles /
 * maxBytes per file.
 * @returns {{exposed: Array<{kind, detail, confidence}>, consumedCode: Array<{target, via, evidencePath}>}}
 */
export async function collectSurfaceFacts(repo, opts = {}) {
  const maxFiles = opts.maxFiles ?? 2000;
  const maxBytes = opts.maxBytes ?? 32_768;
  const sourceFiles = (repo.files || []).filter((f) => /\.(mjs|cjs|js|ts|tsx|jsx)$/i.test(f)).slice(0, maxFiles);
  const exposed = new Set();
  const consumedCode = [];
  const seenUrls = new Set();
  for (const f of sourceFiles) {
    const content = await readSourceFile(repo, f);
    if (content == null) continue;
    const head = content.slice(0, maxBytes);
    for (const r of extractRoutes(head)) exposed.add(r);
    for (const u of extractLiteralUrls(head)) {
      if (seenUrls.has(u)) continue;
      seenUrls.add(u);
      const host = u.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
      consumedCode.push({ target: host, via: 'code', evidencePath: f });
    }
  }
  return {
    exposed: [...exposed].sort().map((detail) => ({ kind: 'route', detail, confidence: 'candidate' })),
    consumedCode,
  };
}

/** Render the surface block for prompts OR for direct output use. */
export function formatSurfaceFacts(surface, exposedPorts = []) {
  const lines = [];
  lines.push(`EXPOSED (${surface.exposed.length} routes found by regex scan):`);
  for (const e of surface.exposed) {
    const confirmed = exposedPorts.length > 0 ? 'confirmed' : 'candidate';
    lines.push(`- ${e.kind} ${e.detail} (${confirmed})`);
  }
  lines.push(`CONSUMED via code (${surface.consumedCode.length} literal URLs):`);
  for (const c of surface.consumedCode) lines.push(`- ${c.target} via ${c.via} (${c.evidencePath})`);
  return lines.join('\n');
}
