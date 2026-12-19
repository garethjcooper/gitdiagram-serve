import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSurfaceFacts } from '../src/pipeline/surface.js';

/** Hindsight-style repo with the common gaps: aliased router import, router= kwarg,
 * same var name in two files, and routes declared past the head-bytes cap. */
function makeGapRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'gds-gaps-'));
  mkdirSync(join(dir, 'api'), { recursive: true });
  writeFileSync(join(dir, 'api', '__init__.py'), '');
  // router var named `router` here, no own prefix; routes at the end of a long file
  const padding = 'x = 1\n'.repeat(9000); // push decorators past any 32KB head cap
  writeFileSync(join(dir, 'api', 'routers.py'), `
from fastapi import APIRouter
router = APIRouter()
${padding}
@router.get("/banks/{bank_id}")
def get_bank(): pass
@router.get("/banks/{bank_id}/config")
def cfg(): pass
@router.post("/banks/{bank_id}/files/ingest")
def ingest(): pass
@router.get("/banks/{bank_id}/stats/timeseries")
def stats(): pass
`);
  // second file reusing the var name `router` — must not clobber the first
  writeFileSync(join(dir, 'api', 'misc.py'), `
from fastapi import APIRouter
router = APIRouter()
@router.get("/{bank_id}")
def short(): pass
`);
  writeFileSync(join(dir, 'main.py'), `
from fastapi import FastAPI
from api.routers import router as banks_router
app = FastAPI()
app.include_router(banks_router, prefix="/v1/default")      # alias + prefix
app.include_router(router=banks_router, prefix="/v1/custom")  # router= kwarg
@app.get("/health")
def health(): pass
@app.get("/")
def root(): pass
`);
  return { path: dir, head: 'h1', files: ['main.py', 'api/__init__.py', 'api/routers.py', 'api/misc.py'] };
}

test('surface coverage: aliased include_router mounts compose full paths', async () => {
  const surface = await collectSurfaceFacts(makeGapRepo(), {});
  const routes = surface.exposed.map((e) => e.detail);
  assert.ok(routes.includes('/v1/default/banks/{bank_id}'), `missing in ${routes}`);
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/config'));
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/files/ingest'));
  assert.ok(routes.includes('/v1/default/banks/{bank_id}/stats/timeseries'));
  assert.ok(routes.includes('/v1/custom/banks/{bank_id}'), 'router= kwarg mount composed');
  assert.ok(routes.includes('/health') && routes.includes('/'));
});

test('surface coverage: routes past the head-bytes cap are still found (full-file scan)', async () => {
  const surface = await collectSurfaceFacts(makeGapRepo(), { maxBytes: 1024 });
  const routes = surface.exposed.map((e) => e.detail);
  assert.ok(routes.some((r) => r.includes('/banks/{bank_id}/stats/timeseries')), `deep route missing in ${routes}`);
});

test('surface coverage: same var name in multiple files does not clobber mounts', async () => {
  const surface = await collectSurfaceFacts(makeGapRepo(), {});
  const routes = surface.exposed.map((e) => e.detail);
  // both files' routes must be mountable — the misc.py fragment composes too
  assert.ok(routes.includes('/v1/default/{bank_id}') || routes.includes('/{bank_id}'), `misc route missing in ${routes}`);
});

test('surface coverage: include_router mount prefix must NOT prefix app-level routes', async () => {
  // Repro: routers.py declares api = APIRouter(prefix="/v1"); main.py mounts it
  // under /ext and also has @app.get("/health"). The bare prefix="..." regex
  // used to pick up "/ext" as a file-local prefix, emitting phantom /ext/health.
  const dir = mkdtempSync(join(tmpdir(), 'gds-dupe-'));
  mkdirSync(join(dir, 'api'), { recursive: true });
  writeFileSync(join(dir, 'api', '__init__.py'), '');
  writeFileSync(join(dir, 'api', 'routers.py'),
    'from fastapi import APIRouter\napi = APIRouter(prefix="/v1")\n@api.get("/banks")\ndef g(): pass\n');
  writeFileSync(join(dir, 'main.py'),
    'from fastapi import FastAPI\nfrom api.routers import api\napp = FastAPI()\napp.include_router(api.router, prefix="/ext")\n@app.get("/health")\ndef h(): pass\n');
  const surface = await collectSurfaceFacts({ path: dir, head: 'h', files: ['main.py', 'api/__init__.py', 'api/routers.py'] }, {});
  const routes = surface.exposed.map((e) => e.detail);
  assert.ok(!routes.includes('/ext/health'), `mount prefix leaked onto app route: ${routes}`);
  assert.ok(routes.includes('/health'));
  assert.ok(routes.includes('/ext/v1/banks'), 'composed mount path present');
  assert.ok(routes.includes('/v1/banks'), 'router-local prefix path present');
});
