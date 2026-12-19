# gitdiagram-serve

Standalone HTTP service that analyzes a **git repository** (local path or remote
URI) and produces an architecture diagram (Mermaid or table) plus an
evidence-based explanation, using an LLM.

 concept borrowed from [graphify](https://github.com/abhigyanpatwari/graphify)
(Python + tree-sitter AST scanning for import graphs) — gds reimplements it in
pure JS/WASM with web-tree-sitter, keeping the service zero-build and
container-friendly. Ported from the core pipeline of
[gitdiagram](https://github.com/ahmedkhaleel2004/gitdiagram)
(`src/server/generate/`), stripped of Cloudflare/Next.js/Redis/R2 plumbing so it
runs anywhere as a plain Node service or Docker container. Designed to plug into
[architxt](https://github.com/garethjcooper/architxt) the same way docling does.

## Prerequisites

- Node.js >= 20
- **git** on the PATH (used for `ls-files`, and for clone/fetch/ls-remote when analyzing remote URIs). Installed automatically in the Docker image; required on the host when running via npm.

## Run with npm

- `npm install` — **required once** (fetches `web-tree-sitter` + `tree-sitter-wasms` grammar packages; the only deps)
- `npm start`              # serves on GITDIAGRAM_SERVE_PORT (default 5002)
- `npm test`               # node --test, no build step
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
- `scanner.js` — facade; **web-tree-sitter WASM AST parsing by default** (36 languages via `tree-sitter-wasms`), regex fallback per file, `GITDIAGRAM_SERVE_TS_PARSER=0` to force regex (`ts-scanner.js` = AST engine, regex impls in `deterministic.js`/`surface.js`)
- `deterministic.js` — import/env/symbol scans + HEAD-keyed symbol cache
- `universe.js` — node universe from the import graph (union-find + dir grouping)
- `model.js` — composes the full graph skeleton: in-repo nodes + derived external nodes + component-level edges + anchored labels
- `surface.js` — external surface: routes (AST + regex, router-prefix composed), consumed services deduped by host, ports/keys from manifests/env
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
    "anchorLabels": true,        // override GITDIAGRAM_SERVE_ANCHOR_LABELS for this call (default true)
    "universeDepth": 2,          // override GITDIAGRAM_SERVE_UNIVERSE_DEPTH for this call (default 2)
    "tsParser": true              // override GITDIAGRAM_SERVE_TS_PARSER for this call (default true)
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
  "structured": "## Components\n...", // deterministic Components/Relationships tables (summary mode)
  "table": null,                  // Systems Inventory removed — see structured + mermaid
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
- `GITDIAGRAM_SERVE_EXPLANATION_FORMAT` — `summary` (default) or `full`. In
  `summary` mode the LLM writes only the "purpose and principal workflow"
  paragraph and the response gains a `structured` field: a deterministic
  `## Components` / `## Relationships` report compiled from the graph skeleton
  (`report.js`), byte-identical across runs at the same HEAD. `full` keeps the
  legacy free-text explanation with LLM-derived sections. Per-request override:
  `options.explanationFormat`.
- `GITDIAGRAM_SERVE_UNIVERSE_GROUPING` — `dir` (default) groups subsystem nodes
  by directory prefix at `universeDepth`; `community` instead runs
  deterministic label-propagation community detection over the import graph
  (edge density, not folder layout) and keys each community by its
  representative directory (`#2`, `#3`… on collisions). Per-request override:
  `options.universeGrouping`. Deterministic edge types derive from the import
  kind: `dynamic-import` → `loads`, `re-export` → `re-exports`, everything else
  → `depends-on`.
- Call-site extraction (`callsites.js`, always on): literal-URL HTTP calls
  (`fetch`, `axios.*`, `axios({url})`, `requests`/`httpx`, and generic
  `client.get/post/...('https://…')`) become deterministic `calls` edges to the
  URL host with a `VERB url` label; whitelisted service-client receivers
  (`db`/`redis`/`prisma`/…) with a quoted first arg become `reads`/`writes`
  edges labelled e.g. `reads SELECT`. Variable-only URLs are not captured here
  — the surface block's literal-URL host scan covers those.
- Route coverage: Python FastAPI/Flask routers are tracked per variable —
  `APIRouter(prefix=...)` / `Blueprint(url_prefix=...)` plus
  `app.include_router(var, prefix=...)` mounts are composed across files, so
  hindsight-style split routers emit full external paths (e.g.
  `/v1/default/banks/{bank_id}/memories/retain`). Decorators bind to any
  receiver var (`@banks.post(...)`), and `websocket`/`head`/`route` are
  recognised alongside the usual verbs.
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
- `GITDIAGRAM_SERVE_UNIVERSE_DEPTH` — directory depth for universe grouping, e.g. `server/src/services/trace` at depth 2 = `server/src` (default 2)
- `GITDIAGRAM_SERVE_TS_PARSER` — use web-tree-sitter WASM AST parsing for imports/symbols/routes (default **on**; set `0`/`false`/`off` to force the regex fallback; per-request `options.tsParser`)
- `GITDIAGRAM_SERVE_MAX_FILE_TREE_CHARS` — cap on the file-tree block injected into the LLM prompt (default 65536; remainder noted as "N more files omitted")
- `GITDIAGRAM_SERVE_MAX_README_PROMPT_BYTES` — cap on README text in the prompt (default 8192)
- `GITDIAGRAM_SERVE_MAX_FACT_PACKAGES` — cap on external packages listed in `<deterministic_imports>` (default 120)
- `GITDIAGRAM_SERVE_LOG_CONFIG` — log a redacted report of all `GITDIAGRAM_SERVE_*` env vars at startup; values of KEY/TOKEN/SECRET/PASSWORD/CREDENTIAL vars are printed as `<set>` (default **on**; set `0` to disable)
