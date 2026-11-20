import test from 'node:test';
import assert from 'node:assert/strict';
import { findManifestFiles, formatDeployManifests } from '../src/pipeline/manifests.js';
import { scanDeployManifests } from '../src/pipeline/manifests.js';

test('findManifestFiles matches compose, Dockerfile and k8s manifests', () => {
  const files = ['docker-compose.yml', 'Dockerfile', 'deploy/prod.Dockerfile', 'k8s/deploy.k8s.yaml', 'src/index.js', 'README.md', 'docker-compose.prod.yaml'];
  const found = findManifestFiles(files);
  assert.ok(found.includes('docker-compose.yml'));
  assert.ok(found.includes('Dockerfile'));
  assert.ok(found.includes('deploy/prod.Dockerfile'));
  assert.ok(found.includes('k8s/deploy.k8s.yaml'));
  assert.ok(found.includes('docker-compose.prod.yaml'));
  assert.ok(!found.includes('src/index.js'));
});

test('formatDeployManifests renders header and ports or empty string', () => {
  assert.equal(formatDeployManifests({ files: [], exposedPorts: [] }), '');
  const out = formatDeployManifests({ files: ['Dockerfile'], exposedPorts: [3000, 5002] });
  assert.match(out, /DEPLOY MANIFESTS/);
  assert.match(out, /Dockerfile/);
  assert.match(out, /3000, 5002/);
});

test('scanDeployManifests reads real files from a temp repo', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gds-manifest-'));
  await fs.writeFile(path.join(dir, 'docker-compose.yml'), 'services:\n  app:\n    ports: ["7000:7000", "8080:80"]\n');
  await fs.writeFile(path.join(dir, 'Dockerfile'), 'FROM node\nEXPOSE 5002\n');
  await fs.writeFile(path.join(dir, 'deploy.k8s.yaml'), 'spec:\n  ports:\n    - containerPort: 9000\n    - nodePort: 30123\n');
  const repo = { files: ['docker-compose.yml', 'Dockerfile', 'deploy.k8s.yaml', 'src/index.js'], path: dir };
  const scan = await scanDeployManifests(repo);
  assert.equal(scan.files.length, 3);
  assert.deepEqual(scan.exposedPorts, [7000, 8080, 5002, 9000, 30123].sort((a, b) => a - b));
  await fs.rm(dir, { recursive: true, force: true });
});
