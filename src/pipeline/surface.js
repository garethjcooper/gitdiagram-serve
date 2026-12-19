/**
 * Deterministic external-surface extractor — PURE regex scan, no LLM.
 *
 * Produces the surface block (exposed routes + consumed services) straight
 * from source text and deploy manifests, so the External Surface section of
 * the output is a pure function of repo HEAD. The LLM is not consulted.
 */

import { readSourceFile } from './repo-read.js';
import { extractRoutesForPath } from './scanner.js';

const ROUTE_RE = /\b(?:app|router|server|fastify|express)\.(?:get|post|put|patch|delete|all|route)\(\s*['"`]([^'"`]+)['"`]/g;
const BARE_ROUTE_RE = /\b(?:get|post|put|patch|delete)\(\s*['"`](\/[a-zA-Z0-9\-_:/.{}]*)['"`]/g;
// Python FastAPI/Flask decorators: @app.get("/x") / @router.post("/y")
const PY_ROUTE_RE = /@(?:app|router|api|bp)\.(?:get|post|put|patch|delete|websocket)\(\s*['"`]([^'"`]+)['"`]/g;
// Router prefixes: APIRouter(prefix="/v1/x") / include_router(r, prefix="/v1/x")
const PY_PREFIX_RE = /prefix\s*=\s*['"`]([^'"`]+)['"`]/g;
const URL_RE = /\bhttps?:\/\/[a-zA-Z0-9.\-]+(?::\d+)?(?:\/[a-zA-Z0-9\-_./]*)?/g;

/** Test/doc/config files never define a real runtime consumed service. */
const NON_RUNTIME_FILE_RE = /(^|\/)(test|tests|__tests__|spec|e2e|fixtures?|mocks?)(\/|$)|\.(test|spec|mock)\.[a-z]+$|(^|\/)(docs?|documentation)\//i
  || /\.(md|mdx|txt|adoc)$/i
  || /(^|\/)[a-z0-9-]*\.config\.[a-z]+$/i   // docusaurus.config.ts, vite.config.ts, next.config.js, ...
  || /(^|\/)\.env(\.|$)/;

/**
 * Extract HTTP route registrations from one file's content.
 * Also composes file-local router prefixes: if the file declares
 * prefix="/v1/default/banks", routes like "/{bank_id}" are emitted as
 * both the raw fragment and the prefixed full path.
 */
export function extractRoutes(content) {
  const routes = new Set();
  const prefixes = new Set();
  for (const m of content.matchAll(PY_PREFIX_RE)) {
    const p = m[1];
    if (p.startsWith('/')) prefixes.add(p.replace(/\/+$/, ''));
  }
  for (const re of [ROUTE_RE, BARE_ROUTE_RE, PY_ROUTE_RE]) {
    for (const m of content.matchAll(re)) {
      const r = m[1];
      if (!r.startsWith('/')) continue;
      routes.add(r);
      for (const p of prefixes) {
        routes.add(r === '/' ? p || '/' : `${p}${r}`);
      }
    }
  }
  return [...routes].sort();
}

/** Hosts that are never meaningful "consumed services". */
const DROP_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', 'github.com', 'gitlab.com', 'bitbucket.org']);

/** Hosts from doc comments / XML namespaces / examples — not runtime calls. */
const DOC_HOST_RE = /^(www\.)?(w3\.org|opengroup\.org|gexf\.net|graphml\.graphdrawing\.org|mermaid\.js\.org|docs\.structurizr\.com|example\.com|example\.org|api\.example\.com|likec4\.dev|architxtlabs\.com|discord\.gg)$/i;

/** Single-token or garbage hosts from regex noise / test fixtures. */
const NOISE_HOST_RE = /^[a-z0-9]+$/i;

/** TLDs that indicate documentation, never a service. */
const DOC_TLD_RE = /\.(org|net|md|txt)$/i;

/**
 * Decide whether a URL's host is a real consumed service target.
 * Pure function — keeps the surface block stable per HEAD.
 */
export function isServiceHost(host) {
  const h = String(host).toLowerCase();
  if (DROP_HOSTS.has(h)) return false;
  if (/^[.]+$/.test(h)) return false;               // '...', '..' — regex noise
  if (!h.includes('.') && h.length <= 6) return false; // 'h', 'h2', 'test', 'stub', 'docling' noise guard
  if (NOISE_HOST_RE.test(h) && h.length <= 6) return false; // short single-token garbage
  if (DOC_HOST_RE.test(h)) return false;            // w3.org, gexf.net, ...
  if (DOC_TLD_RE.test(h)) return false;
  if (h === 'example' || h.endsWith('.example')) return false;
  // Must look like a real host: contains a dot, or is a docker-style
  // service name with a port (e.g. "docling:5001" -> handled by caller).
  if (!h.includes('.') && !h.includes(':')) {
    // single-label docker service names are OK only if they look like a
    // service (contain a dash or digits), e.g. "gotenberg-test", "hindsight-a"
    if (!/[-]/.test(h) && !/\d/.test(h)) return false;
  }
  return true;
}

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
  const sourceFiles = (repo.files || []).filter((f) => /\.(mjs|cjs|js|ts|tsx|jsx|py|go|rs|java|cs|rb|php|swift|kt)$/i.test(f) && !NON_RUNTIME_FILE_RE.test(f)).slice(0, maxFiles);
  const exposed = new Set();
  // Dedupe consumed by HOST (not full URL): the same service usually appears
  // via many distinct URL paths; one row per host carries one evidence path.
  const consumedByHost = new Map();
  const seenUrls = new Set();
  for (const f of sourceFiles) {
    const content = await readSourceFile(repo, f);
    if (content == null) continue;
    const head = content.slice(0, maxBytes);
    for (const r of await extractRoutesForPath(f, head)) exposed.add(r);
    for (const u of extractLiteralUrls(head)) {
      if (seenUrls.has(u)) continue;
      seenUrls.add(u);
      const host = u.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
      if (!isServiceHost(host)) continue;
      if (!consumedByHost.has(host)) consumedByHost.set(host, { target: host, via: 'code', evidencePath: f });
    }
  }
  return {
    exposed: [...exposed].sort().map((detail) => ({ kind: 'route', detail, confidence: 'candidate' })),
    consumedCode: [...consumedByHost.values()].sort((a, b) => a.target.localeCompare(b.target)),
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
