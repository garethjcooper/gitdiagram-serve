# gitdiagram-serve

Standalone HTTP service that analyzes a **local git repository** and produces an
architecture diagram (Mermaid) plus an evidence-based explanation, using an LLM.

Ported from the core pipeline of [gitdiagram](https://github.com/ahmedkhaleel2004/gitdiagram)
(`src/server/generate/`), stripped of Cloudflare/Next.js/Redis/R2 plumbing so it
runs anywhere as a plain Node service or Docker container. Designed to plug into
[architxt](https://github.com/garethjcooper/architxt) the same way docling does.

## Prerequisites

- Node.js >= 20
- **git** on the PATH (used for `ls-files`, and for clone/fetch/ls-remote when analyzing remote URIs). Installed automatically in the Docker image; required on the host when running via npm.

## Run with npm

```bash
npm install
cp .env.example .env   # set your LLM endpoint + key
npm start              # serves on GITDIAGRAM_SERVE_PORT (default 5002)
```

`npm start` loads `.env` from the repo root automatically (zero-dependency
loader in `src/env.js`); real environment variables take precedence over
`.env` values. Prerequisite: `git` on PATH (used to read local repos and
clone remote URIs).

## Run with Docker

```bash
docker build -t gitdiagram-serve .
docker run -p 5002:5002 \
  -e GITDIAGRAM_SERVE_LLM_API_KEY=sk-... \
  -v /path/to/repo:/repo:ro \
  gitdiagram-serve
```

## Architecture: deterministic core + LLM annotation

gds is split into two layers with a hard boundary:

**Deterministic core (pure functions of repo HEAD — no LLM, byte-identical across runs):**
- `deterministic.js` — regex import/env/symbol scans
- `universe.js` — node universe from the import graph (union-find + dir grouping)
- `model.js` — composes the full graph skeleton: in-repo nodes + derived external nodes + component-level edges + anchored labels
- `surface.js` — external surface (routes via regex, consumed services via literal URLs/env keys) straight from source + manifests
- `slug.js`, `mermaid.js`, `table.js` — output compilation

**LLM layer (annotation only — `annotator.js`):**
- Pass 1: free-text architecture explanation (prose)
- Pass 2: per-node descriptions / per-edge labels, keyed by node id / edge index. Any structural output (nodes, edges, surface) the model emits is discarded.

The graph's **node set, edge set, external nodes, labels, and surface block are never LLM-decided** — the model annotates a fixed skeleton. Per-HEAD determinism therefore covers the entire structure, not just node identity.

## API

### `GET /health` (alias: `/healthz`)
```json
{ "status": "ok" }
```

### `POST /v1/analyze`
```json
{
  "repo": "https://github.com/org/repo",   // or "/local/path", "file:///local/path", "git@host:org/repo.git"
  "options": {
    "maxSourceFiles": 12,        // override GITDIAGRAM_SERVE_MAX_SOURCE_FILES for this call
    "maxSourceChars": 48000,     // override GITDIAGRAM_SERVE_MAX_SOURCE_CHARS
    "maxSourceFileBytes": 512000, // override GITDIAGRAM_SERVE_MAX_SOURCE_FILE_BYTES
    "maxFactFiles": 2000,        // files scanned by the deterministic import pre-pass
    "maxFactHeadBytes": 8192,    // head bytes read per file in the pre-pass
    "maxTokens": 8192,           // first-attempt completion budget for the graph pass (retried at 16384)
    "model": "gpt-4o-mini",
    "outputFormat": "table",     // 'table' (default) | 'mermaid' | 'both'
    "slugNodes": true,           // override GITDIAGRAM_SERVE_SLUG_NODES for this call (default true)
    "anchorLabels": true          // override GITDIAGRAM_SERVE_ANCHOR_LABELS for this call (default true)
  }
}
```
Local paths are analyzed in place. Remote git URIs are cloned **once** into
`GITDIAGRAM_SERVE_REPOS_CACHE_DIR` (default `~/.cache/gitdiagram-serve/repos`; set to `/repos` in
Docker, a persistent named volume) and reused;
on later requests the cache is checked against upstream via `git ls-remote`
and updated only when new commits exist.

Response:
```json
{
  "ok": true,
  "repo": { "path": "/repos/myrepo-abc123…", "head": "abc123...", "branch": "main", "source": "cache-current", "remoteUri": "https://…" },
  "explanation": "...",           // prose architecture brief
  "graphStats": { "nodes": 0, "edges": 0 },   // counts only — the graph itself is not returned
  "outputFormat": "table",
  "mermaid": "graph TD\n  ...",    // null when outputFormat is 'table'
  "table": "**Systems Inventory:** ...",  // null when outputFormat is 'mermaid'
  "usage": { "promptTokens": 0, "completionTokens": 0 }
}
```
Errors follow `{ "ok": false, "error": "..." }` with HTTP 400/500.

### `POST /v1/cache/clear`
Drops every in-process HEAD-keyed symbol-scan cache entry (see
`GITDIAGRAM_SERVE_SYMBOL_CACHE`). Useful after the underlying repo changed
without a HEAD change being visible, or to force a full re-scan. The process
restart clears the same cache.
```json
{ "ok": true, "cleared": 3, "remaining": 0 }
```

---

## Prompt options

- `GITDIAGRAM_SERVE_LLM_TEMPERATURE` — sampling temperature for both LLM
  planner passes. Default `0.0` (deterministic); invalid values fall back to `0.0`.
- `GITDIAGRAM_SERVE_EDGE_VOCABULARY` — when set to `1`/`true`/`on`, both LLM
  planner prompts get an "Edge/Relationship vocabulary" fragment appended that
  guides relationship labels to the architxt standard vocabulary:
  `calls`, `sends`, `reads`, `writes`, `depends-on` (same wording as architxt's
  `buildEdgeVocabularyFragment`). When unset or `0`/`false`/`off` (default),
  the prompts are used exactly as written.

## Configuration (env)

See [.env.example](.env.example). Sampling caps (also overridable per request via `options`, see above):

- `GITDIAGRAM_SERVE_MAX_SOURCE_FILES` — files sampled for the LLM (default 12)
- `GITDIAGRAM_SERVE_MAX_SOURCE_CHARS` — total character budget across sampled files (default 48000)
- `GITDIAGRAM_SERVE_MAX_SOURCE_FILE_BYTES` — per-file byte cap (default 512000)
- `GITDIAGRAM_SERVE_MAX_FACT_LINES` — deterministic import facts injected into the prompt (default 400)
- `GITDIAGRAM_SERVE_SLUG_NODES` — prefix node labels with a repo-name slug, e.g. `architxt:API Server` (default **on**; set `0`/`false`/`off` to disable; per-request override `options.slugNodes`)
- `GITDIAGRAM_SERVE_ANCHOR_LABELS` — anchor node labels to deterministic facts (top exported symbol of the node's path, path-basename fallback); external nodes keep LLM labels. Combined with the slug this yields stable cross-run identities like `architxt:Planner` (default **on**; set `0`/`false`/`off` to disable; per-request override `options.anchorLabels`)
- `GITDIAGRAM_SERVE_MAX_SYMBOL_LINES` — exported-symbol facts injected into the prompt as the `<symbol_index>` block (default 300)
- `GITDIAGRAM_SERVE_SYMBOL_CACHE` — cache the symbol pre-pass in-process keyed by `<repo path>@<HEAD>` (default **on**; set `0`/`false`/`off` to disable)
- `GITDIAGRAM_SERVE_FIXED_UNIVERSE` — derive the in-repo node set deterministically from the import graph (connected components grouped at directory depth) instead of letting the LLM choose nodes; the LLM only labels/types/edges them and may add external nodes (default **on**; per-request `options.fixedUniverse`, depth via `options.universeDepth`)
- `GITDIAGRAM_SERVE_UNIVERSE_DEPTH` — directory depth for universe grouping, e.g. `server/src/services/trace` at depth 3 (default 3)
