# gitdiagram-serve

Standalone HTTP service that analyzes a **local git repository** and produces an
architecture diagram (Mermaid) plus an evidence-based explanation, using an LLM.

Ported from the core pipeline of [gitdiagram](https://github.com/ahmedkhaleel2004/gitdiagram)
(`src/server/generate/`), stripped of Cloudflare/Next.js/Redis/R2 plumbing so it
runs anywhere as a plain Node service or Docker container. Designed to plug into
[architxt](https://github.com/garethjcooper/architxt) the same way docling does.

## Run with npm

```bash
npm install
cp .env.example .env   # set your LLM endpoint + key
npm start              # serves on PORT (default 5002)
```

## Run with Docker

```bash
docker build -t gitdiagram-serve .
docker run -p 5002:5002 \
  -e LLM_API_KEY=sk-... \
  -v /path/to/repo:/repo:ro \
  gitdiagram-serve
```

## API

### `GET /healthz`
```json
{ "status": "ok" }
```

### `POST /v1/analyze`
```json
{
  "repoPath": "/repo",            // local path to a git checkout (required)
  "options": {
    "maxSourceFiles": 12,         // sampled source files fed to the LLM
    "maxSourceChars": 48000,      // total char budget for sampled sources
    "model": "gpt-4o-mini"        // optional override of LLM_MODEL
  }
}
```
Response:
```json
{
  "ok": true,
  "repo": { "path": "/repo", "head": "abc123...", "branch": "main" },
  "explanation": "...",           // prose architecture brief
  "graph": { "nodes": [...], "edges": [...] },
  "mermaid": "graph TD\n  ...",
  "usage": { "promptTokens": 0, "completionTokens": 0 }
}
```
Errors follow `{ "ok": false, "error": "..." }` with HTTP 400/500.

## Configuration (env)

See [.env.example](.env.example).
