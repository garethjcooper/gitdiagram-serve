import test from 'node:test';
import assert from 'node:assert/strict';
import { repoSlug, resolveSlugNodes, applyNodeSlug } from '../src/pipeline/slug.js';
import { compileTable } from '../src/pipeline/table.js';
import { compileMermaid } from '../src/pipeline/mermaid.js';

test('repoSlug derives from remoteUri basename', () => {
  assert.equal(repoSlug({ remoteUri: 'https://github.com/team/architxt.git' }), 'architxt');
  assert.equal(repoSlug({ remoteUri: 'git@git.example.com:Org/My_Repo.git' }), 'my-repo');
  assert.equal(repoSlug({ path: '/srv/host-repos/Docling Serve' }), 'docling-serve');
  assert.equal(repoSlug({ path: '/x' }), 'x');
  assert.equal(repoSlug({}), 'repo');
});

test('resolveSlugNodes defaults on, env off, explicit boolean wins', () => {
  const old = process.env.GITDIAGRAM_SERVE_SLUG_NODES;
  try {
    delete process.env.GITDIAGRAM_SERVE_SLUG_NODES;
    assert.equal(resolveSlugNodes(undefined), true);
    process.env.GITDIAGRAM_SERVE_SLUG_NODES = '0';
    assert.equal(resolveSlugNodes(undefined), false);
    process.env.GITDIAGRAM_SERVE_SLUG_NODES = 'false';
    assert.equal(resolveSlugNodes(undefined), false);
    assert.equal(resolveSlugNodes(true), true);
    assert.equal(resolveSlugNodes(false), false);
  } finally {
    if (old === undefined) delete process.env.GITDIAGRAM_SERVE_SLUG_NODES;
    else process.env.GITDIAGRAM_SERVE_SLUG_NODES = old;
  }
});

test('applyNodeSlug prefixes labels, keeps ids for edges, idempotent', () => {
  const graph = {
    nodes: [
      { id: 'api', label: 'API Server', path: 'server/index.js' },
      { id: 'db', label: 'Postgres', shape: 'database' },
    ],
    edges: [{ from: 'api', to: 'db', label: 'queries' }],
  };
  const out = applyNodeSlug(graph, 'architxt');
  assert.equal(out.nodes[0].label, 'architxt:API Server');
  assert.equal(out.nodes[1].label, 'architxt:Postgres');
  assert.equal(out.nodes[0].id, 'api'); // ids unchanged -> edge refs stay valid
  const again = applyNodeSlug(out, 'architxt');
  assert.equal(again.nodes[0].label, 'architxt:API Server'); // no double prefix
});

test('slugged labels flow into table and mermaid outputs', () => {
  const graph = applyNodeSlug(
    { nodes: [{ id: 'api', label: 'API', path: 'index.js' }], edges: [] },
    'docling-serve'
  );
  const table = compileTable(graph);
  assert.match(table, /\| docling-serve:API \|/);
  const mermaid = compileMermaid(graph);
  assert.match(mermaid, /docling-serve:API/);
});

test('applyNodeSlug with empty slug is a no-op', () => {
  const graph = { nodes: [{ id: 'a', label: 'A' }] };
  assert.equal(applyNodeSlug(graph, ''), graph);
  assert.equal(applyNodeSlug(graph, null), graph);
});
