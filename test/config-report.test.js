import test from 'node:test';
import assert from 'node:assert/strict';
import { collectConfigReport, formatConfigReport, resolveLogConfigEnabled } from '../src/config-report.js';

test('config-report: lists only GITDIAGRAM_SERVE_* vars, sorted', () => {
  const rows = collectConfigReport({
    GITDIAGRAM_SERVE_PORT: '5002',
    GITDIAGRAM_SERVE_UNIVERSE_DEPTH: '3',
    OTHER_VAR: 'x',
  });
  assert.deepEqual(rows.map((r) => r.key), ['GITDIAGRAM_SERVE_PORT', 'GITDIAGRAM_SERVE_UNIVERSE_DEPTH']);
  assert.equal(rows[0].value, '5002');
  assert.equal(rows[0].sensitive, false);
});

test('config-report: credential-like vars never expose their value', () => {
  const env = {
    GITDIAGRAM_SERVE_LLM_API_KEY: 'sk-secret-123',
    GITDIAGRAM_SERVE_GIT_TOKEN: 'ghp_abc',
    GITDIAGRAM_SERVE_DB_PASSWORD: 'hunter2',
    GITDIAGRAM_SERVE_PORT: '5002',
  };
  const rows = collectConfigReport(env);
  for (const r of rows) {
    if (r.sensitive) {
      assert.equal(r.value, '<set>');
      assert.ok(!JSON.stringify(rows).includes('sk-secret-123'));
      assert.ok(!JSON.stringify(rows).includes('ghp_abc'));
      assert.ok(!JSON.stringify(rows).includes('hunter2'));
    }
  }
  assert.equal(rows.find((r) => r.key === 'GITDIAGRAM_SERVE_LLM_API_KEY').value, '<set>');
  assert.equal(rows.find((r) => r.key === 'GITDIAGRAM_SERVE_PORT').value, '5002');
});

test('config-report: empty/unset values render as <unset>, never blank', () => {
  const rows = collectConfigReport({ GITDIAGRAM_SERVE_LLM_API_KEY: '' });
  assert.equal(rows[0].value, null);
  const text = formatConfigReport({ GITDIAGRAM_SERVE_LLM_API_KEY: '', GITDIAGRAM_SERVE_PORT: '5002' });
  assert.match(text, /GITDIAGRAM_SERVE_LLM_API_KEY=<unset>/);
  assert.match(text, /GITDIAGRAM_SERVE_PORT=5002/);
});

test('config-report: resolveLogConfigEnabled defaults on, opt-outs off', () => {
  assert.equal(resolveLogConfigEnabled(true), true);
  assert.equal(resolveLogConfigEnabled(false), false);
  // env-driven path: only test with explicit env manipulation via monkeypatch
  const orig = process.env.GITDIAGRAM_SERVE_LOG_CONFIG;
  try {
    delete process.env.GITDIAGRAM_SERVE_LOG_CONFIG;
    assert.equal(resolveLogConfigEnabled(), true);
    process.env.GITDIAGRAM_SERVE_LOG_CONFIG = '0';
    assert.equal(resolveLogConfigEnabled(), false);
    process.env.GITDIAGRAM_SERVE_LOG_CONFIG = 'off';
    assert.equal(resolveLogConfigEnabled(), false);
  } finally {
    if (orig === undefined) delete process.env.GITDIAGRAM_SERVE_LOG_CONFIG;
    else process.env.GITDIAGRAM_SERVE_LOG_CONFIG = orig;
  }
});
