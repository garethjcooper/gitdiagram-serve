#!/usr/bin/env node
/**
 * gitdiagram-serve — standalone HTTP service.
 *
 * Endpoints:
 *   GET  /healthz
 *   POST /v1/analyze   { repoPath, options? } -> { ok, repo, explanation, graph, mermaid, usage }
 *
 * Env: PORT, LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
 */

import http from 'node:http';
import { analyzeRepository } from './pipeline/index.js';

const PORT = Number(process.env.PORT || 5002);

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
    if (req.method === 'GET' && req.url === '/healthz') {
      return sendJson(res, 200, { status: 'ok' });
    }
    if (req.method === 'POST' && req.url === '/v1/analyze') {
      const body = await readBody(req);
      if (!body.repoPath || typeof body.repoPath !== 'string') {
        return sendJson(res, 400, { ok: false, error: 'repoPath (string) is required' });
      }
      const result = await analyzeRepository(body.repoPath, body.options || {});
      return sendJson(res, 200, { ok: true, ...result });
    }
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const status = err.status || 500;
    return sendJson(res, status, { ok: false, error: err.message || 'Internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`gitdiagram-serve listening on :${PORT}`);
});
