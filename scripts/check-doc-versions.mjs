#!/usr/bin/env node

// The site serves at its root the newest stable release, frozen in
// `versioned_docs/` when it was cut, and the main branch under `/next/`. This
// holds `versions.json` to the release manifests: a stable release has a
// snapshot, a snapshot is of a stable release, the newest is listed first.
// Before the first stable release there is no snapshot and the root serves the
// main branch.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { manifestHeader, versionProblems } from './lib/release-versions.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releasesDir = join(repoRoot, '..', 'ebpfsentinel-release', 'releases');
const versionsFile = join(repoRoot, 'versions.json');

if (!existsSync(releasesDir)) {
  console.error(
    `check-doc-versions: ${releasesDir} not found; check out ebpfsentinel-release beside this repository`,
  );
  process.exit(1);
}

const versions = existsSync(versionsFile) ? JSON.parse(readFileSync(versionsFile, 'utf8')) : [];
if (!Array.isArray(versions) || versions.some((v) => typeof v !== 'string')) {
  console.error('check-doc-versions: versions.json is not a list of release names');
  process.exit(1);
}

const problems = [];
const headers = [];
for (const name of readdirSync(releasesDir).sort()) {
  if (!name.endsWith('.yaml') || name === 'TEMPLATE.yaml') continue;
  const header = manifestHeader(readFileSync(join(releasesDir, name), 'utf8'));
  if (header.release === null) {
    problems.push(`releases/${name}: no release field`);
    continue;
  }
  if (`${header.release}.yaml` !== name) {
    problems.push(`releases/${name}: declares release ${header.release}`);
  }
  headers.push(header);
}
problems.push(...versionProblems(versions, headers));

for (const version of versions) {
  if (!existsSync(join(repoRoot, 'versioned_docs', `version-${version}`))) {
    problems.push(`${version}: listed in versions.json, but versioned_docs/version-${version} is missing`);
  }
}

if (problems.length > 0) {
  console.error(`check-doc-versions: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  versions.length === 0
    ? 'check-doc-versions: no stable release yet, the site serves the main branch at its root'
    : `check-doc-versions: ${versions.length} release(s) documented, ${versions[0]} served at the root`,
);
