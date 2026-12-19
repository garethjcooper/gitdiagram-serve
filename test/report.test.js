import test from 'node:test';
import assert from 'node:assert/strict';
import { compileStructuredReport } from '../src/pipeline/report.js';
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
const FILES = ['src/index.js', 'src/pipeline/planner.js', 'src/pipeline/prompts.js', 'src/env.js'];

test('report: pure function of skeleton — identical across repeated compiles', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: FILES });
  const r1 = compileStructuredReport(graph);
  const r2 = compileStructuredReport(JSON.parse(JSON.stringify(graph)));
  assert.equal(r1, r2);
});

test('report: contains Components grouped by subsystem and Relationships with evidence', () => {
  const externals = buildExternalNodes(detFacts, []);
  // level 0 = file-level graph: every source file is its own component
  const { graph } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: FILES, level: 0 });
  const md = compileStructuredReport(graph);
  assert.match(md, /## Components/);
  assert.match(md, /\| Subsystem \| Component \| Representative path \|/);
  assert.match(md, /\| src\/pipeline\/planner\.js \| \*\*.*\*\* \| `src\/pipeline\/planner\.js` \|/);
  assert.match(md, /## Relationships/);
  assert.match(md, /\| \*\*.*\*\* \| depends-on \| \*\*.*\*\* \| `src\/index\.js` \|/);
  assert.match(md, /\| From \| Relationship \| To \| Evidence \|/);
  // external node appears as an (external) row in the single table
  assert.match(md, /\| \(external\) \| \*\*Redis\*\* \| — \|/);
});

test('report: ignores LLM annotation fields (description/prose edge labels)', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: FILES });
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

test('report: single Components table with Subsystem column, no per-group headings', () => {
  const externals = buildExternalNodes(detFacts, []);
  const { graph } = composeGraph(detFacts, symbolFacts, externals, [], null, { allFiles: FILES, level: 0 });
  const md = compileStructuredReport(graph);
  assert.match(md, /## Components\n\n\| Subsystem \| Component \| Representative path \|\n\|---\|---\|---\|/);
  assert.match(md, /\| src\/pipeline\/planner\.js \| \*\*Planner\*\* \| `src\/pipeline\/planner\.js` \|/);
  assert.match(md, /\| \(external\) \| \*\*Redis\*\* \| — \|/);
  // no per-group ### headings or bullet rows remain under Components
  const componentsSection = md.split('## Components')[1].split('## Relationships')[0];
  assert.ok(!componentsSection.includes('### '), 'no per-group headings');
  assert.ok(!componentsSection.includes('- **'), 'no bullet rows');
});
