import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractImportFacts,
  resolveSpecifier,
  packageNameOf,
  formatDeterministicFacts,
} from '../src/pipeline/deterministic.js';

const FILES = new Set(['src/index.js', 'src/db.js', 'src/util.js', 'src/exports.js', 'package.json']);

test('resolveSpecifier resolves relative paths, extensions and index files', () => {
  assert.equal(resolveSpecifier('src/index.js', './db', FILES), 'src/db.js');
  assert.equal(resolveSpecifier('src/index.js', './util.js', FILES), 'src/util.js');
  assert.equal(resolveSpecifier('src/index.js', '../package.json', FILES), 'package.json');
  assert.equal(resolveSpecifier('src/index.js', 'express', FILES), null); // bare = external
  assert.equal(resolveSpecifier('src/index.js', './missing', FILES), null);
});

test('packageNameOf handles scoped and plain specifiers', () => {
  assert.equal(packageNameOf('@scope/pkg/sub'), '@scope/pkg');
  assert.equal(packageNameOf('lodash/map'), 'lodash');
});

test('extractImportFacts separates internal, external, dynamic and re-exports', () => {
  const content = `
import express from 'express';
import { helper } from './util';
import './polyfill';
export { helper as h } from './exports';
const db = require('./db');
const lazy = () => import('./lazy');
import('@scope/pkg/mod');
`;
  const { internal, external } = extractImportFacts('src/index.js', content, FILES);
  const internalTos = internal.map((f) => f.to).sort();
  assert.deepEqual(internalTos, ['src/db.js', 'src/exports.js', 'src/util.js']);
  assert.ok(internal.some((f) => f.kind === 're-export'));
  assert.ok(internal.some((f) => f.kind === 'require'));
  assert.deepEqual(external.map((f) => f.package).sort(), ['@scope/pkg', 'express']);
  assert.ok(external.some((f) => f.kind === 'dynamic-import'));
});

test('extractImportFacts ignores self-imports and unknown relative specs', () => {
  const { internal } = extractImportFacts('src/index.js', "import x from './index';import y from './nope';", FILES);
  assert.equal(internal.length, 0);
});

test('formatDeterministicFacts renders a stable prompt block header', () => {
  const out = formatDeterministicFacts({
    internal: [{ from: 'a.js', to: 'b.js', kind: 'import' }],
    external: [{ from: 'a.js', package: 'express', kind: 'import' }],
    scannedFiles: 1,
  });
  assert.match(out, /DETERMINISTIC IMPORTS/);
  assert.match(out, /a\.js imports b\.js/);
  assert.match(out, /External packages imported \(1\): express/);
});

test('extractEnvKeys finds URL/HOST/ENDPOINT-style keys in code and env decls', async () => {
  const { extractEnvKeys, formatEnvKeys } = await import('../src/pipeline/deterministic.js');
  const keys = extractEnvKeys(`
const u = process.env.LLM_BASE_URL;
const h = os.environ['HINDSIGHT_HOST'];
const x = getenv("GOTENBERG_ENDPOINT");
DATABASE_DSN=postgres://localhost/db
SOME_RANDOM_THING=1
`);
  assert.ok(keys.includes('LLM_BASE_URL'));
  assert.ok(keys.includes('HINDSIGHT_HOST'));
  assert.ok(keys.includes('GOTENBERG_ENDPOINT'));
  assert.ok(keys.includes('DATABASE_DSN'));
  assert.ok(!keys.includes('SOME_RANDOM_THING'));
  assert.equal(formatEnvKeys([]), '');
  assert.match(formatEnvKeys(keys), /ENV\/CONFIG KEYS/);
});

test('surface schema appears in graph prompt; surface is optional in output', async () => {
  const { SYSTEM_GRAPH_PROMPT, SYSTEM_FIRST_PROMPT } = await import('../src/pipeline/prompts.js');
  assert.match(SYSTEM_GRAPH_PROMPT, /"surface"\?:/);
  assert.match(SYSTEM_GRAPH_PROMPT, /confirmed\|candidate/);
  assert.match(SYSTEM_GRAPH_PROMPT, /env-config/);
  assert.match(SYSTEM_FIRST_PROMPT, /EXTERNAL SURFACE summary/);
  assert.match(SYSTEM_FIRST_PROMPT, /entrypoint \/ library \/ config \/ test \/ worker/);
});

test('surface interface properties use the architxt canonical vocabulary', async () => {
  const { SYSTEM_GRAPH_PROMPT, SYSTEM_FIRST_PROMPT } = await import('../src/pipeline/prompts.js');
  // Same value vocabularies as architxt's output-format-graph-contextual.md
  for (const v of ['HTTPS', 'gRPC', 'SFTP', 'Kafka', 'RabbitMQ']) {
    assert.ok(SYSTEM_GRAPH_PROMPT.includes(v), `graph prompt protocol vocab includes ${v}`);
  }
  for (const v of ['JSON', 'XML', 'CSV', 'protobuf', 'REST', 'SOAP']) {
    assert.ok(SYSTEM_GRAPH_PROMPT.includes(v), `graph prompt format vocab includes ${v}`);
  }
  for (const v of ['OAuth 2.0', 'mTLS', 'API key', 'JWT', 'IP allowlist']) {
    assert.ok(SYSTEM_GRAPH_PROMPT.includes(v), `graph prompt auth vocab includes ${v}`);
  }
  assert.match(SYSTEM_GRAPH_PROMPT, /TLS 1\.3/);
  assert.match(SYSTEM_GRAPH_PROMPT, /real-time\|on-demand\|hourly\|nightly/);
  // exposed + consumed items both carry the optional property fields
  assert.match(SYSTEM_GRAPH_PROMPT, /"exposed": \[\{[^}]*"protocol"\?:/);
  assert.match(SYSTEM_GRAPH_PROMPT, /"consumed": \[\{[^}]*"protocol"\?,/);
  // omit-when-unsupported rule present in both prompts
  assert.match(SYSTEM_GRAPH_PROMPT, /omit a field entirely when the explanation does not support it/);
  assert.match(SYSTEM_FIRST_PROMPT, /omit any you cannot support/);
});
