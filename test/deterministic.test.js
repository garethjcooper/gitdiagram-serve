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
  assert.match(out, /External packages imported: express/);
});
