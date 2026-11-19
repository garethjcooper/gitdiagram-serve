import test from 'node:test';
import assert from 'node:assert/strict';
import { compileMermaid } from '../src/pipeline/mermaid.js';
import { rankSourcePaths, selectSourcePaths } from '../src/pipeline/repository-context.js';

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
  assert.match(md, /n_ui -->\|calls\| n_api/);
  assert.match(md, /n_api -\.->\|queries\| n_database/);
  assert.doesNotMatch(md, /ghost/);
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
