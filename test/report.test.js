import test from 'node:test';
import assert from 'node:assert/strict';
import { compileStructuredReport } from '../src/pipeline/report.js';
import { buildNodeUniverse, universeNodes } from '../src/pipeline/universe.js';
import { composeGraph, buildExternalNodes } from '../src/pipeline/model.js';

/** Structured report must be a pure function of the graph skeleton. */
const detFacts = {
  internal: [
    { from: 'src/index.js', to: 'src/pipeline/planner.js' },
    { from: 'src/pipeline/planner.js', to: 'src/pipeline/prompts.js' },
    { from: 'src/index.js', to: 'src/env.js' },
  ],
  external: [{ from: 'src/index.js', package: 'redis' }],
};
const symbolFacts = { byPath: new Map() };

test('report: pure function of skeleton — identical across repeated compiles', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals);
  const r1 = compileStructuredReport(graph);
  const r2 = compileStructuredReport(JSON.parse(JSON.stringify(graph)));
  assert.equal(r1, r2);
});

test('report: contains Components grouped by subsystem and Relationships with evidence', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals);
  const md = compileStructuredReport(graph);
  assert.match(md, /## Components/);
  assert.match(md, /### src\/pipeline/);
  assert.match(md, /## Relationships/);
  assert.match(md, /\| \*\*.*\*\* \| depends-on \| \*\*.*\*\* \| `src\/index\.js` \|/);
  assert.match(md, /\| From \| Relationship \| To \| Evidence \|/);
  // external node section present
  assert.match(md, /### External systems/);
});

test('report: ignores LLM annotation fields (description/prose edge labels)', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals);
  const withAnno = JSON.parse(JSON.stringify(graph));
  for (const n of withAnno.nodes) n.description = 'LLM prose that must not appear';
  for (const e of withAnno.edges) e.label = 'LLM prose label';
  const base = compileStructuredReport(graph);
  const annotated = compileStructuredReport(withAnno);
  assert.equal(annotated, base, 'report must not reflect LLM annotation fields');
  assert.ok(!annotated.includes('LLM prose'));
});

test('report: empty graph renders placeholders, no throw', () => {
  const md = compileStructuredReport({ nodes: [], edges: [] });
  assert.match(md, /## Components/);
  assert.match(md, /## Relationships/);
  assert.match(md, /\| \(none\) \| \| \| \|/);
});

test('report: components render as per-group tables with header rows', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, 2, externals);
  const md = compileStructuredReport(graph);
  assert.match(md, /### src\/pipeline\n\n\| Component \| Representative path \|\n\|---\|---\|/);
  assert.match(md, /### External systems\n\n\| External system \|\n\|---\|/);
  // no bullet-style rows remain
  assert.ok(!md.includes('- **'), 'no legacy bullet rows');
});
