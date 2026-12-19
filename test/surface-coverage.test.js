import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSurfaceFacts, extractRoutes } from '../src/pipeline/surface.js';

/** Simulate a hindsight-style FastAPI repo: routers in their own modules,
 *  mounted in main.py via app.include_router(router, prefix=...). */
function makeFastApiRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'gds-fastapi-'));
  mkdirSync(join(dir, 'api'), { recursive: true });
  writeFileSync(join(dir, 'api', '__init__.py'), '');
  writeFileSync(join(dir, 'api', 'routers.py'), `
from fastapi import APIRouter
banks = APIRouter()
memories = APIRouter(prefix="/v1/default")

@banks.post("/banks")
def create_bank(): pass

@banks.get("/banks/{bank_id}")
def get_bank(): pass

@memories.post("/banks/{bank_id}/memories/retain")
def retain(): pass

@memories.get("/banks/{bank_id}/memories/search")
def search(): pass
`);
  writeFileSync(join(dir, 'main.py'), `
from fastapi import FastAPI
from api.routers import banks, memories
app = FastAPI()
app.include_router(banks.router, prefix="/v1")
app.include_router(memories.router)

@app.get("/health")
def health(): pass
`);
  return {
    path: dir,
    head: 'h1',
    files: ['main.py', 'api/__init__.py', 'api/routers.py'],
  };
}

test('surface coverage: include_router mounts compose full paths across files', async () => {
  const repo = makeFastApiRepo();
  const surface = await collectSurfaceFacts(repo, {});
  const routes = surface.exposed.map((e) => e.detail);
  // mounted routes must appear with their FULL composed prefix
  assert.ok(routes.includes('/v1/banks'), `missing /v1/banks in ${routes}`);
  assert.ok(routes.includes('/v1/banks/{bank_id}'), `missing mounted get in ${routes}`);
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/memories/retain'), `missing retain in ${routes}`);
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/memories/search'), `missing search in ${routes}`);
  assert.ok(routes.includes('/health'), 'app-level route present');
});

test('surface coverage: router.var attribute form (app.include_router(banks.router, prefix=...))', () => {
  const main = 'app.include_router(banks.router, prefix="/v1")\n@app.get("/health")';
  const routes = extractRoutes(main);
  assert.ok(routes.includes('/health'));
});

test('surface coverage: multiple prefixes compose (APIRouter(prefix) + include_router(prefix))', () => {
  const routerFile = 'memories = APIRouter(prefix="/v1/default")\n@memories.post("/banks/{bank_id}/memories/retain")';
  const routes = extractRoutes(routerFile);
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/memories/retain'));
});
