#!/usr/bin/env node

// Every `EBPFSENTINEL_*` variable a page names is read by something we ship.
// A page telling a reader to export a variable no process reads is a setting
// that silently does nothing: the name must appear, as a whole name, in a file
// of a product tree that is not Markdown (the agent, the enterprise agent, the
// operator, the console's server and front, the website's install script).
// That proves the name is spelt somewhere code or a manifest can read it, not
// what it does, which the page beside it says.
//
// A name read by none of them on purpose (a variable the reader sets in their
// own shell for their own commands) carries a `reason` line in `env-vars.toml`
// beside this script, keyed by the name.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, settle, summaryLine } from './lib/surface-manifest.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const parent = resolve(repoRoot, '..');
const docsRoot = join(repoRoot, 'docs');

// The trees, or the parts of them, the docs CI checks out beside this one.
const trees = [
  join(parent, 'ebpfsentinel'),
  join(parent, 'ebpfsentinel-enterprise'),
  join(parent, 'ebpfsentinel-operator'),
  join(parent, 'ebpfsentinel-dashboard', 'crates', 'dashboard-server'),
  join(parent, 'ebpfsentinel-dashboard', 'web', 'src'),
  join(parent, 'ebpfsentinel-website', 'get'),
];

const SKIPPED_DIRS = new Set(['.git', 'target', 'node_modules', 'dist', '.angular']);

function walk(dir, keep, found = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) {
      if (!SKIPPED_DIRS.has(name)) walk(path, keep, found);
    } else if (stat.isFile() && keep(path, stat)) {
      found.push(path);
    }
  }
  return found;
}

const NAME = /EBPFSENTINEL_[A-Z0-9_]*[A-Z0-9]/g;
const errors = [];

// Every name the pages print, with the first page printing it.
const named = new Map();
for (const page of walk(docsRoot, (path) => /\.mdx?$/.test(path))) {
  for (const [name] of readFileSync(page, 'utf8').matchAll(NAME)) {
    if (!named.has(name)) named.set(name, relative(repoRoot, page));
  }
}
// A scanner that stopped matching the pages would pass on an empty list.
if (named.size < 15) errors.push(`only ${named.size} variables were read off the pages: the scanner no longer matches them`);

// Every whole name the product trees spell outside Markdown.
const read = new Set();
for (const tree of trees) {
  if (!existsSync(tree)) {
    errors.push(`${relative(parent, tree)} is not beside this tree: check it out to run this check`);
    continue;
  }
  const files = walk(tree, (path, stat) => !/\.mdx?$/.test(path) && stat.size < 4 * 1024 * 1024);
  for (const file of files) {
    const bytes = readFileSync(file);
    if (bytes.includes(0)) continue;
    for (const [name] of bytes.toString('utf8').matchAll(NAME)) read.add(name);
  }
}

const manifest = readManifest(join(scriptDir, 'env-vars.toml'));
const settled = settle({
  surfaces: [...named.keys()].sort(),
  covered: (name) => read.has(name),
  manifest,
  kind: 'vars',
});
for (const error of settled.errors) {
  const name = error.split(':')[0];
  errors.push(named.has(name) ? `${error} (named by ${named.get(name)}, read by no product tree)` : error);
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} environment variable(s) a page names and nothing reads.`);
  process.exit(1);
}
console.log(`Environment variables OK (${named.size} named by a page, each read by a product tree or written as its reason).`);
for (const gap of settled.gaps) console.log(`gap: ${gap}`);
console.log(summaryLine('docs/env-vars', settled));
