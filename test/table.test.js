import test from 'node:test';
import assert from 'node:assert/strict';
import { compileTable, resolveOutputFormat } from '../src/pipeline/table.js';

const graph = {
  nodes: [
    { id: 'api', label: 'API', type: 'server', path: 'src/api.js', group: 'Server' },
    { id: 'db', label: 'Database', type: 'database', path: null, shape: 'database' },
  ],
  edges: [
    { from: 'api', to: 'db', type: 'reads', label: 'queries users', evidencePath: 'src/api.js' },
    { from: 'ghost', to: 'db', label: 'dangling' },
    { from: '', to: 'db', label: 'malformed' },
  ],
};

test('compileTable emits Systems Inventory with node rows', () => {
  const md = compileTable(graph);
  assert.ok(md.includes('**Systems Inventory:**'));
  assert.ok(md.includes('| System Name | Subsystem | Type | Description |'));
  assert.ok(md.includes('| API | Server | server | src/api.js |'));
  assert.ok(md.includes('| Database | - | database | - |'));
});

test('compileTable emits Connection Mappings in edge-ctx column order', () => {
  const md = compileTable(graph);
  assert.ok(md.includes('**Connection Mappings:**'));
  assert.ok(md.includes('| From | To | Type | Label | Detail | Protocol | Format | Frequency | Auth | Encryption |'));
  // resolves endpoint ids to labels, no direction symbols
  assert.ok(md.includes('| API | Database | reads | queries users | src/api.js | - | - | - | - | - |'));
  assert.ok(!md.includes('->'));
  // skips dangling/malformed edges
  assert.ok(!md.includes('ghost'));
});

test('compileTable escapes pipes and newlines in cells', () => {
  const md = compileTable({
    nodes: [{ id: 'a', label: 'A | B\nC', path: null }],
    edges: [],
  });
  assert.ok(md.includes('| A \\| B C |'));
});

test('resolveOutputFormat defaults to table and validates enum', () => {
  assert.equal(resolveOutputFormat(undefined), 'table');
  assert.equal(resolveOutputFormat('mermaid'), 'mermaid');
  assert.equal(resolveOutputFormat('BOTH'), 'both');
  assert.equal(resolveOutputFormat('bogus'), 'table');
});
