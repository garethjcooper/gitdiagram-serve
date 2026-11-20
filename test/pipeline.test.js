import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMermaid } from '../src/pipeline/mermaid.js';
import { rankSourcePaths, selectSourcePaths, prepareRepositoryContext } from '../src/pipeline/repository-context.js';

test('compileMermaid emits valid structure and drops dangling edges', () => {
  const graph = {
    nodes: [
      { id: 'api', label: 'API', path: 'src/api.js', group: 'Server' },
      { id: 'db', label: 'Database', path: null, group: 'Server' },
      { id: 'ui', label: 'UI', path: 'ui/app.tsx' },
    ],
    edges: [
      { from: 'ui', to: 'api', label: 'calls' },
      { from: 'api', to: 'db', label: 'queries', dashed: true },
      { from: 'api', to: 'ghost', label: 'dropped' },
    ],
  };
  const md = compileMermaid(graph);
  assert.match(md, /^graph TD/);
  assert.match(md, /subgraph n_server\["Server"\]/);
  assert.match(md, /n_ui -->\|"calls"\| n_api/);
  assert.match(md, /n_api -\.->\|"queries"\| n_db/);
  assert.doesNotMatch(md, /ghost/);
  // aligned with upstream: file hints in labels, tone classDefs + assignments
  assert.match(md, /n_api\["API<br\/>\[api\.js\]"\]/);
  assert.match(md, /classDef toneAmber /);
  assert.match(md, /class n_\w+(,n_\w+)* tone\w+/);
});

test('compileMermaid renders database shape and known-path repair', () => {
  const graph = {
    nodes: [
      { id: 'db', label: 'Store', type: 'database', path: './db/store.sql', shape: 'database' },
    ],
    edges: [],
  };
  const md = compileMermaid(graph, { knownPaths: new Set(['db/store.sql']) });
  // node ids come from node.id ('db' here), labels only affect the fallback
  assert.match(md, /n_db\[\("Store<br\/>database"\)\]/);
  assert.match(md, /class n_db toneAmber/);
});

test('prepareRepositoryContext honours per-request maxSourceFiles/maxSourceChars overrides', () => {
  const files = Array.from({ length: 30 }, (_, i) => `src/mod${i}/index.ts`);
  const dflt = prepareRepositoryContext({ files, readme: '' });
  assert.equal(dflt.selectedPaths.length, 12); // env default
  assert.equal(dflt.maxChars, 48000);
  const custom = prepareRepositoryContext({ files, readme: '' }, { maxSourceFiles: 25, maxSourceChars: 120000 });
  assert.equal(custom.selectedPaths.length, 25);
  assert.equal(custom.maxChars, 120000);
});

test('source ranking prefers manifests and entry files, skips node_modules', () => {
  const files = [
    'node_modules/x/index.js',
    'package.json',
    'src/index.js',
    'src/util/helper.js',
    'README.md',
  ];
  const ranked = rankSourcePaths(files).map((r) => r.path);
  assert.ok(!ranked.some((p) => p.includes('node_modules')));
  assert.ok(!ranked.includes('README.md'));
  assert.equal(selectSourcePaths(files, 2).length, 2);
  assert.ok(ranked.indexOf('package.json') < ranked.indexOf('src/util/helper.js'));
});

test('withEdgeVocabulary appends the architxt-style label vocabulary', async () => {
  const { withEdgeVocabulary, EDGE_VOCABULARY_FRAGMENT, SYSTEM_GRAPH_PROMPT } = await import('../src/pipeline/prompts.js');
  const out = withEdgeVocabulary(SYSTEM_GRAPH_PROMPT);
  assert.ok(out.startsWith(SYSTEM_GRAPH_PROMPT));
  assert.ok(out.includes('### Edge/Relationship vocabulary'));
  for (const label of ['`calls`', '`sends`', '`reads`', '`writes`', '`depends-on`']) {
    assert.ok(EDGE_VOCABULARY_FRAGMENT.includes(label), `missing ${label}`);
  }
  // off-mode: prompt unchanged
  assert.equal(SYSTEM_GRAPH_PROMPT.includes('### Edge/Relationship vocabulary'), false);
  assert.ok(EDGE_VOCABULARY_FRAGMENT.includes('`type`') && EDGE_VOCABULARY_FRAGMENT.includes('max 4 words'));
});

test('resolveTemperature defaults to 0.0 and parses numeric env values', async () => {
  const { resolveTemperature } = await import('../src/pipeline/planner.js');
  assert.equal(resolveTemperature(undefined), 0.0);
  assert.equal(resolveTemperature(''), 0.0);
  assert.equal(resolveTemperature('junk'), 0.0);
  assert.equal(resolveTemperature('0'), 0.0);
  assert.equal(resolveTemperature('0.7'), 0.7);
  assert.equal(resolveTemperature(1), 1);
});
