#!/usr/bin/env node

// Freezes `docs/` as the documentation of a stable release:
//
//   npm run version:cut -- <release>
//
// The pages are checked against the trees beside this one, so a snapshot is
// only as true as the commits those trees sit at. This refuses unless every
// product tree the checks read is checked out at the commit the release
// manifest builds it from, then runs every check against them, then cuts the
// snapshot (`docusaurus docs:version`). Commit `versions.json`,
// `versioned_docs/` and `versioned_sidebars/` in one change; the next publish
// serves the release at the root and the main branch under `/next/`.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { componentRefs, manifestHeader } from './lib/release-versions.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const parent = resolve(repoRoot, '..');

// The product trees the checks read, each a component of the release.
const CHECKED_TREES = [
  'ebpfsentinel',
  'ebpfsentinel-enterprise',
  'ebpfsentinel-operator',
  'ebpfsentinel-dashboard',
];

function fail(message) {
  console.error(`cut-doc-version: ${message}`);
  process.exit(1);
}

const release = process.argv[2];
if (!release || !/^[0-9]+(\.[0-9]+)*$/.test(release)) {
  fail('usage: npm run version:cut -- <release>, the release as its manifest names it');
}

const manifestPath = join(parent, 'ebpfsentinel-release', 'releases', `${release}.yaml`);
if (!existsSync(manifestPath)) fail(`${manifestPath} not found; the release is declared there first`);
const manifest = readFileSync(manifestPath, 'utf8');
const header = manifestHeader(manifest);
if (header.release !== release) fail(`${manifestPath} declares release ${header.release}`);
if (header.status !== 'stable') {
  fail(`release ${release} is ${header.status}; only a stable release gets its own documentation`);
}

const existing = existsSync(join(repoRoot, 'versions.json'))
  ? JSON.parse(readFileSync(join(repoRoot, 'versions.json'), 'utf8'))
  : [];
if (existing.includes(release)) fail(`release ${release} already has a snapshot`);

const refs = componentRefs(manifest);
const misplaced = [];
for (const tree of CHECKED_TREES) {
  const ref = refs.get(tree);
  if (ref === undefined) fail(`the manifest of ${release} names no ref for ${tree}`);
  const dir = join(parent, tree);
  if (!existsSync(dir)) {
    misplaced.push(`${tree}: not checked out beside this tree`);
    continue;
  }
  const head = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) fail(`git rev-parse HEAD in ${dir} failed: ${head.stderr.trim()}`);
  if (head.stdout.trim() !== ref) {
    misplaced.push(`${tree}: at ${head.stdout.trim()}, the release builds ${ref} (git -C ../${tree} checkout ${ref})`);
  }
}
if (misplaced.length > 0) {
  fail(`the pages would be checked against other commits than release ${release} ships:\n  ${misplaced.join('\n  ')}`);
}

const scripts = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts;
const checks = Object.keys(scripts).filter(
  (name) => name.startsWith('check:') && name !== 'check:doc-versions',
);
for (const check of checks) {
  const run = spawnSync('npm', ['run', '--silent', check], { cwd: repoRoot, stdio: 'inherit' });
  if (run.status !== 0) fail(`${check} fails against release ${release}; fix the pages before cutting`);
}

const cut = spawnSync('npx', ['docusaurus', 'docs:version', release], {
  cwd: repoRoot,
  stdio: 'inherit',
});
if (cut.status !== 0) fail('docusaurus docs:version failed');

console.log(
  `cut-doc-version: docs frozen as ${release}; commit versions.json, versioned_docs/ and versioned_sidebars/`,
);
