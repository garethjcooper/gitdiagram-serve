import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExternalNodes, deriveInternalModules, isInternalModule, composeGraph } from '../src/pipeline/model.js';
import { compileStructuredReport } from '../src/pipeline/report.js';

const detFacts = { internal: [], external: [] };

test('deriveInternalModules: dirs with __init__.py become module names, stoplist excluded', () => {
  const files = [
    'hindsight-api-slim/hindsight_api/__init__.py',
    'hindsight-api-slim/hindsight_api/engine/__init__.py',
    'hindsight-api-slim/hindsight_api/engine/db/__init__.py',
    'hindsight-clients/python/hindsight_client/__init__.py',
    'server/src/index.js', // no __init__.py — 'server'/'src' not from this
    'lib/utils.js',
  ];
  const mods = deriveInternalModules(files);
  assert.ok(mods.has('hindsight_api'));
  assert.ok(mods.has('engine'));
  assert.ok(mods.has('db'));
  assert.ok(mods.has('hindsight_client'));
  assert.ok(!mods.has('lib'), 'stoplist dir excluded');
  assert.ok(!mods.has('utils'));
});

test('isInternalModule: own package matches with dash/underscore normalization', () => {
  const mods = new Set(['hindsight_api', 'hindsight_client']);
  assert.ok(isInternalModule('hindsight_api', mods));
  assert.ok(isInternalModule('hindsight-api', mods));
  assert.ok(isInternalModule('hindsight_api.engine.db', mods), 'dotted submodule of own package');
  assert.ok(!isInternalModule('sqlalchemy', mods));
  assert.ok(!isInternalModule('openai', mods));
});

test('buildExternalNodes: own-package imports do not become external nodes', () => {
  const mods = deriveInternalModules(['hindsight-api-slim/hindsight_api/__init__.py']);
  const facts = { external: [
    { from: 'hindsight-api-slim/hindsight_api/api/http.py', package: 'hindsight_api.engine', kind: 'py-import' },
    { from: 'x.py', package: 'openai', kind: 'py-import' },
  ] };
  const nodes = buildExternalNodes(facts, [], mods);
  const labels = nodes.map((n) => n.label);
  assert.ok(labels.includes('Openai'));
  assert.ok(!labels.some((l) => /hindsight/i.test(l)), `own package must not be external: ${labels}`);
});

test('buildExternalNodes: endpoint-ish env keys collapse to base service, not separate nodes', () => {
  const envKeys = [
    'HINDSIGHT_API_URL',
    'HINDSIGHT_API_TOKEN_URL',
    'HINDSIGHT_API_MESSAGES_URL',
    'HINDSIGHT_API_AUTHORIZE_URL',
    'HINDSIGHT_API_USAGE_URL',
    'HINDSIGHT_API_DISCOVERY_URL',
    'HINDSIGHT_EMBED_CLOUD_URL',
    'HINDSIGHT_EMBED_DEFAULT_BASE_URL',
    'OPENAI_API_KEY',          // not a coordinate key — ignored
    'DATABASE__URL',           // nested pydantic key — ignored
  ];
  const nodes = buildExternalNodes(detFacts, envKeys, new Set());
  const labels = nodes.map((n) => n.label);
  assert.deepEqual(labels.sort(), ['Hindsight API', 'Hindsight Embed']);
  assert.ok(!labels.some((l) => /token|messages|authorize|usage|discovery|cloud|default|base/i.test(l)));
});

test('buildExternalNodes: SERVICE_HINT still required for package externals', () => {
  const nodes = buildExternalNodes({ external: [
    { from: 'a.py', package: 'sqlalchemy.dialects.postgresql', kind: 'py-import' },
    { from: 'a.py', package: 'fastmcp', kind: 'py-import' },
    { from: 'a.py', package: 'email.utils', kind: 'py-import' },
  ] }, [], new Set());
  const labels = nodes.map((n) => n.label);
  // sqlalchemy/postgres matches service hint; fastmcp via 'mcp'; email.utils is stdlib -> dropped
  assert.ok(!labels.some((l) => /email/i.test(l)), `stdlib module must not be external: ${labels}`);
});

test('report: external section reflects filtered list', () => {
  const mods = new Set(['hindsight_api']);
  const facts = { internal: [], external: [
    { from: 'a.py', package: 'hindsight_api.models', kind: 'py-import' },
    { from: 'a.py', package: 'openai', kind: 'py-import' },
  ] };
  const externals = buildExternalNodes(facts, ['HINDSIGHT_API_TOKEN_URL'], mods);
  const { graph } = composeGraph({ internal: [], external: facts.external }, { byPath: new Map() }, externals, [], mods, { allFiles: ['a.py'] });
  const md = compileStructuredReport(graph);
  assert.match(md, /\*\*Openai\*\* /);
  assert.ok(!md.includes('Hindsight Api'), 'token-url env key collapsed away');
});
