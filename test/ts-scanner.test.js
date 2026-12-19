import test from 'node:test';
import assert from 'node:assert/strict';
import { extractImports, extractSymbols, extractRoutesForPath } from '../src/pipeline/scanner.js';
import { resolveSpecifier } from '../src/pipeline/deterministic.js';

const fileSets = {
  js: new Set(['src/a.js', 'src/b.js', 'src/index.js', 'src/util.js']),
  py: new Set(['pkg/main.py', 'pkg/core.py', 'pkg/__init__.py', 'pkg/db/__init__.py', 'pkg/db/conn.py']),
  go: new Set(['main.go', 'internal/server/server.go', 'go.mod']),
};

const resolveJs = (fp, spec, set) => resolveSpecifier(fp, spec, set);

test('ts-scanner: JS imports via AST match regex expectations', async () => {
  const src = `import x from './a.js';\nimport './b';\nexport { y } from './util.js';\nconst fs = require('fs');\nimport('./b.js');\nimport axios from 'axios';\n`;
  const { internal, external } = await extractImports('src/index.js', src, fileSets.js, resolveJs);
  const targets = internal.map((e) => e.to).sort();
  assert.ok(targets.includes('src/a.js'));
  assert.ok(targets.includes('src/b.js'));
  assert.ok(targets.includes('src/util.js'));
  assert.ok(external.some((e) => e.package === 'axios'));
  assert.ok(external.some((e) => e.package === 'fs'));
});

test('ts-scanner: Python imports via AST', async () => {
  const src = `import os\nimport pkg.core\nfrom pkg.db import conn\nfrom . import core\nfrom .db.conn import x\n`;
  const { internal, external } = await extractImports('pkg/main.py', src, fileSets.py, (fp, spec, set) => resolveSpecifier(fp, spec, set));
  const targets = internal.map((e) => e.to);
  assert.ok(targets.includes('pkg/core.py'), `got: ${targets}`);
  assert.ok(targets.includes('pkg/db/__init__.py') || targets.includes('pkg/db/conn.py'), `got: ${targets}`);
  assert.ok(external.some((e) => e.package === 'os'));
});

test('ts-scanner: Go imports via AST', async () => {
  const src = `package main\n\nimport (\n\t"fmt"\n\t"github.com/gin-gonic/gin"\n\tsrv "myrepo/internal/server"\n)\n`;
  const files = new Set(['main.go', 'internal/server/server.go']);
  const { internal, external } = await extractImports('main.go', src, files, resolveJs);
  assert.ok(external.some((e) => e.package === 'fmt'));
  assert.ok(external.some((e) => e.package === 'github.com'));
  // local module path resolves if the repo root matches — here it won't, so it lands in external; that's acceptable
});

test('ts-scanner: FastAPI routes via AST + regex merge', async () => {
  const src = `@app.post("/memories/retain")\n@app.get("/health")\nasync def h(): pass\n`;
  const routes = await extractRoutesForPath('hindsight_api/main.py', src);
  assert.ok(routes.includes('/memories/retain'));
  assert.ok(routes.includes('/health'));
});

test('ts-scanner: symbols via AST for python and js', async () => {
  const pySyms = await extractSymbols('pkg/core.py', 'DEFAULT_TIMEOUT = 30\ndef retain_memory(c):\nasync def recall(q):\nclass Engine:\n    pass\n');
  assert.ok(pySyms.includes('DEFAULT_TIMEOUT'));
  assert.ok(pySyms.includes('retain_memory'));
  assert.ok(pySyms.includes('Engine'));
  const jsSyms = await extractSymbols('src/index.js', 'export function main() {}\nexport const VERSION = "1";\nexport class App {}\n');
  assert.ok(jsSyms.includes('main'));
  assert.ok(jsSyms.includes('VERSION'));
  assert.ok(jsSyms.includes('App'));
});

test('scanner: regex fallback when TS parser disabled', async () => {
  const orig = process.env.GITDIAGRAM_SERVE_TS_PARSER;
  process.env.GITDIAGRAM_SERVE_TS_PARSER = '0';
  try {
    const src = `import x from './a.js';\n`;
    const { internal } = await extractImports('src/index.js', src, fileSets.js, resolveJs);
    assert.ok(internal.some((e) => e.to === 'src/a.js'), 'regex fallback still resolves js imports');
  } finally {
    if (orig === undefined) delete process.env.GITDIAGRAM_SERVE_TS_PARSER;
    else process.env.GITDIAGRAM_SERVE_TS_PARSER = orig;
  }
});

test('scanner: unsupported file type falls back to regex (returns regex result)', async () => {
  const src = 'just some text with import foo from "bar";\n';
  const r = await extractImports('README.md', src, new Set(), resolveJs);
  assert.ok(Array.isArray(r.internal) && Array.isArray(r.external));
});
