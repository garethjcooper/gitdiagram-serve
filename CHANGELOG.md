# Changelog

All notable changes to gitdiagram-serve. Versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- **Surface interface properties** — `surface.exposed`/`surface.consumed` items may now carry optional `protocol`, `format`, `frequency`, `auth`, and `encryption` fields, using the same value vocabularies as architxt's `output-format-graph-contextual.md` prompt fragment (HTTPS/gRPC/SFTP/Kafka…, JSON/REST/SOAP…, OAuth 2.0/mTLS/JWT…, TLS 1.3…). Both planner prompts instruct the LLM to copy these from the explanation and omit any field the source material does not support. The `surface` block in the analyze response passes them through unchanged; the markdown table renderer still emits `-` for unknown cells.

## [0.2.3] — 2026-12-18

### Added
- **Slug-prefixed node labels** — opt-out via `GITDIAGRAM_SERVE_SLUG_NODES` (default **on**;
  `0`/`false`/`off`/`no` disables) or per-request `options.slugNodes`. When enabled, each
  node label is prefixed with a slug derived from the repo URI/path basename
  (`https://…/architxt.git` → `architxt`, `My_Repo` → `my-repo`), e.g. `architxt:API Server`.
  Node **ids are never touched**, so all edges stay valid; slugs are idempotent. The table
  (`From`/`To` cells) and mermaid (labels) outputs pick the slugged labels up
  automatically. Response includes `nodeSlug`; a `nodes-slugged` progress event is
  emitted after the graph pass.

## [0.2.2] — 2026-12-16

### Added
- **Output format option** — `options.outputFormat` on `POST /v1/analyze` (and env default
  `GITDIAGRAM_SERVE_OUTPUT_FORMAT`): `'table'` (**default**), `'mermaid'`, or `'both'`.
  The `table` output is a markdown Systems Inventory + Connection Mappings pair whose
  Connection Mappings columns match the architxt edge-ctx/vision-prompt table
  (`From | To | Type | Label | Detail | Protocol | Format | Frequency | Auth | Encryption`),
  compiled deterministically from the internal graph — no extra LLM call. Response now
  includes `outputFormat`, `table` (null in mermaid-only mode), and `mermaid` (null in
  table-only mode).

## [0.2.1] — 2026-12-16

### Fixed
- Dockerfile: install `ca-certificates` and run `update-ca-certificates` in the final image. The `node:20-slim` base previously shipped git without a public CA bundle, so every HTTPS clone (including public hosts like github.com) failed with `server certificate verification failed. CAfile: none`.

## [0.2.0] — 2026-11-23

First tagged release. Standalone HTTP service that analyzes a git repository and
produces a Mermaid architecture diagram plus an evidence-based explanation via an LLM.

### Added
- `POST /v1/analyze` — accepts a remote git URI (`https://…`, `git@…`, `file:///…`) or a
  local path; remote URIs are cloned once into `GITDIAGRAM_SERVE_REPOS_CACHE_DIR` and
  refreshed via `git ls-remote` only when upstream has new commits.
- `GET /health` (alias `/healthz`).
- **Deterministic import/export pre-pass** — zero-dependency regex scan injects verified
  facts (imports/exports per file) into the LLM planner prompts, cutting hallucinated edges.
- **Edge provenance** — each edge in the internal graph carries `source: deterministic|llm`.
- **Deploy-manifest scanner** — deterministic compose/Dockerfile/k8s manifest scanning
  (matches `prod.Dockerfile` names, sorted merged ports).
- **Paired internal/external surface surfacing.**
- **Mermaid compiler aligned with upstream gitdiagram** — file-hint labels
  (`Name<br/>[file.ext]`), node-type shapes (database cylinder etc.), 7 semantic tone
  classes, rigorous label escaping, dashed edges, `knownPaths` repairs `./`/trailing-slash paths.
- **Prompt hardening** — anti-generic-box rule, implementer-path rule (no index.ts
  re-export targets), 2–4 word node labels / 1–3 word edge labels.
- **Architxt edge vocabulary option** — `GITDIAGRAM_SERVE_EDGE_VOCABULARY=1` appends the
  standard relationship vocabulary (`calls`, `sends`, `reads`, `writes`, `depends-on`) to
  planner prompts; graph edges then carry architxt `type` + `label`.
- **Sampling caps** — env vars `GITDIAGRAM_SERVE_MAX_SOURCE_FILES` (12),
  `GITDIAGRAM_SERVE_MAX_SOURCE_CHARS` (48000), `GITDIAGRAM_SERVE_MAX_SOURCE_FILE_BYTES` (512000),
  `GITDIAGRAM_SERVE_MAX_FACT_LINES` (400), `GITDIAGRAM_SERVE_MAX_FACT_HEAD_BYTES` (8192),
  each overridable per request via `options`.
- **Configurable LLM** — `GITDIAGRAM_SERVE_LLM_BASE_URL` / `GITDIAGRAM_SERVE_LLM_API_KEY` /
  `GITDIAGRAM_SERVE_LLM_MODEL` (default `gpt-4o-mini`) / `GITDIAGRAM_SERVE_LLM_TEMPERATURE` (default `0.0`).
- Response shape: `{ ok, repo: { path, head, branch, source, remoteUri }, explanation, graphStats, mermaid, usage }` — the graph itself is not returned (counts only).
- Repo-read collects **author names only** (no email addresses).
- Docker image + zero-dependency `.env` loader (`src/env.js`); real env vars take precedence.

### Verification
- `npm test` (node --test): 22/22 pass.
