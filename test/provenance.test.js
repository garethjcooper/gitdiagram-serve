import test from 'node:test';
import assert from 'node:assert/strict';
import { stampEdgeProvenance } from '../src/pipeline/provenance.js';

test('stampEdgeProvenance marks matching edges deterministic, others llm', () => {
  const graph = {
    nodes: [
      { id: 'a', path: 'src/a.js' },
      { id: 'b', path: 'src/b.js' },
      { id: 'ext', path: null },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'imports' },
      { from: 'a', to: 'ext', label: 'calls' },
      { from: 'b', to: 'a', label: 'not-in-facts' },
    ],
  };
  const detFacts = { internal: [{ from: 'src/a.js', to: 'src/b.js', kind: 'import' }] };
  const count = stampEdgeProvenance(graph, detFacts);
  assert.equal(count, 1);
  assert.equal(graph.edges[0].source, 'deterministic');
  assert.equal(graph.edges[1].source, 'llm');
  assert.equal(graph.edges[2].source, 'llm');
});

test('stampEdgeProvenance tolerates missing nodes/edges', () => {
  assert.equal(stampEdgeProvenance({}, { internal: [] }), 0);
});
