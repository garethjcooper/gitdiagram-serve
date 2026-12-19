import test from 'node:test';
import assert from 'node:assert/strict';
import { truncateFileTree, prepareRepositoryContext, MAX_FILE_TREE_CHARS } from '../src/pipeline/repository-context.js';
import { formatDeterministicFacts } from '../src/pipeline/deterministic.js';

test('sizing: truncateFileTree caps the tree and marks omissions', () => {
  const files = Array.from({ length: 5000 }, (_, i) => `src/module-${i}/file-${i}.ts`);
  const tree = truncateFileTree(files, 10_000);
  assert.ok(tree.length <= 10_000 + 60, `tree should be near the cap, got ${tree.length}`);
  assert.match(tree, /more files omitted from listing\)$/);
  assert.ok(tree.includes('src/module-0/file-0.ts'));
  // pure: same input -> same output
  assert.equal(tree, truncateFileTree(files, 10_000));
  // under cap: unchanged
  const small = ['a.js', 'b.js'];
  assert.equal(truncateFileTree(small, 10_000), 'a.js\nb.js');
});

test('sizing: prepareRepositoryContext truncates a 5K-file tree to the cap', () => {
  const files = Array.from({ length: 5965 }, (_, i) => `pkg-${i % 50}/f-${i}.py`);
  const ctx = prepareRepositoryContext({ files, readme: 'x' }, { maxFileTreeChars: 64_000 });
  assert.ok(ctx.fileTree.length <= 64_000 + 60);
  assert.match(ctx.fileTree, /more files omitted/);
});

test('sizing: formatDeterministicFacts caps package list', () => {
  const facts = {
    internal: [{ from: 'a.js', to: 'b.js', kind: 'import' }],
    external: Array.from({ length: 2500 }, (_, i) => ({ from: 'a.js', package: `pkg-${i}`, kind: 'import' })),
  };
  const out = formatDeterministicFacts(facts);
  assert.match(out, /External packages imported \(2500\):/);
  assert.match(out, /more$/);
  assert.ok(!out.includes('pkg-2499'), 'tail packages are omitted');
  assert.ok(out.includes('pkg-0'), 'head packages kept');
});

test('sizing: default MAX_FILE_TREE_CHARS is 64k', () => {
  assert.equal(MAX_FILE_TREE_CHARS, 64_000);
});
