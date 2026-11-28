#!/usr/bin/env node

// Every third-party action a workflow names is pinned to a 40-hex commit with
// its tag in a comment (`owner/repo@<sha> # vX.Y.Z`): a tag can be moved under
// the workflow that names it, a commit cannot. A `./` path resolves to the
// calling commit, and our own reusable workflows are called by their
// `v<major>` tag because the signing identity is that tag.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const githubDir = join(repoRoot, '.github');

const USES = /^\s*-?\s*uses:\s*["']?([^\s"']+)/;
const COMMIT = /^[0-9a-f]{40}$/;
const OUR_TAG = /^v[0-9]+$/;

export function unpinned(line) {
  const match = USES.exec(line);
  if (!match) return null;
  const reference = match[1];
  if (reference.startsWith('./')) return null;
  const at = reference.indexOf('@');
  if (at < 0) return reference;
  const name = reference.slice(0, at);
  const version = reference.slice(at + 1);
  if (COMMIT.test(version)) return null;
  if (name.startsWith('ebpfsentinel/') && OUR_TAG.test(version)) return null;
  return reference;
}

function workflowFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...workflowFiles(path));
    else if (/\.ya?ml$/.test(entry.name)) out.push(path);
  }
  return out;
}

const files = workflowFiles(githubDir);
if (files.length === 0) {
  console.error(`No workflow under ${githubDir}, so the check asserted nothing.`);
  process.exit(1);
}

const failures = [];
for (const path of files) {
  readFileSync(path, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const reference = unpinned(line);
      if (reference !== null) {
        failures.push(`${relative(repoRoot, path)}:${index + 1}: ${reference} is not pinned to a commit`);
      }
    });
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}
console.log(`Every third-party action in ${files.length} workflow files is pinned to a commit.`);
