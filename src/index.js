#!/usr/bin/env node
/**
 * gitdiagram-serve — standalone HTTP service.
 *
 * Endpoints:
 *   GET  /health
 *   POST /v1/analyze     { repo, options? } -> { ok, repo, explanation, graphStats, outputFormat, mermaid, table, usage }
 *   POST /v1/cache/clear {} -> { ok, cleared, remaining }  (drops all cached HEAD-keyed symbol scans)
 *
 * options.outputFormat: 'table' (default), 'mermaid', or 'both' — controls which
 * compiled outputs are returned (mermaid is null in table mode, table is null in
 * mermaid mode).
 *
 * `repo` accepts a local path, file:// URI, or remote git URI (https/git/ssh).
 * Remote URIs are cloned once into GITDIAGRAM_SERVE_REPOS_CACHE_DIR and re-checked via git fetch.
 */

import './env.js';
import http from 'node:http';
import { analyzeRepository } from './pipeline/index.js';
import { clearSymbolCache, symbolCacheSize } from './pipeline/deterministic.js';
import { formatConfigReport, resolveLogConfigEnabled } from './config-report.js';

const PORT = Number(process.env.GITDIAGRAM_SERVE_PORT || 5002);
const VERBOSE = process.env.GITDIAGRAM_SERVE_LOG_LEVEL === 'debug';

let reqCounter = 0;
function log(level, msg, extra) {
  if (level === 'debug' && !VERBOSE) return;
  const line = `${new Date().toISOString()} [${level}] ${msg}`;
  if (extra !== undefined) console.log(line, JSON.stringify(extra));
  else console.log(line);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(payload);
}

async function readBody(req, limitBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && (req.url === '/health' || req.url === '/healthz')) {
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'POST' && req.url === '/v1/analyze') {
      const id = ++reqCounter;
      const body = await readBody(req);
      if (!body.repo || typeof body.repo !== 'string') {
        return sendJson(res, 400, { ok: false, error: 'repo (string) is required — local path, file:// URI, or git URI' });
      }
      const outputFormat = String(body.options?.outputFormat ?? process.env.GITDIAGRAM_SERVE_OUTPUT_FORMAT ?? 'table').toLowerCase();
      if (!['table', 'mermaid', 'both'].includes(outputFormat)) {
        return sendJson(res, 400, { ok: false, error: "options.outputFormat must be 'table', 'mermaid', or 'both'" });
      }
      const t0 = Date.now();
      log('info', `analyze #${id} started`, { repo: body.repo });
      const onProgress = (stage, extra) => log('info', `analyze #${id} ${stage}`, extra);
      try {
        const result = await analyzeRepository(body.repo, body.options || {}, onProgress);
        log('info', `analyze #${id} done in ${Date.now() - t0}ms`, { repo: body.repo, source: result.repo.source, nodes: result.graphStats?.nodes, edges: result.graphStats?.edges });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        log('error', `analyze #${id} failed in ${Date.now() - t0}ms`, { repo: body.repo, error: err.message });
        throw err;
      }
    }
    if (req.method === 'POST' && req.url === '/v1/cache/clear') {
      await readBody(req); // drain any body so the socket stays reusable
      const cleared = clearSymbolCache();
      log('info', `cache cleared, ${cleared} entries dropped`);
      return sendJson(res, 200, { ok: true, cleared, remaining: symbolCacheSize() });
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const status = err.status || 500;
    return sendJson(res, status, { ok: false, error: err.message || 'Internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`gitdiagram-serve listening on :${PORT}`);
  if (resolveLogConfigEnabled()) console.log(formatConfigReport());
});
