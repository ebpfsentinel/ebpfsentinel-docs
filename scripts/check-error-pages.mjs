#!/usr/bin/env node

// One page per error code. The inventory is the two catalogues the agents
// publish, `errors.json` at the root of the agent and enterprise trees; the
// evidence is `docs/errors/<code>.md` carrying `slug: /errors/<code>`. A page
// naming no code of either catalogue fails, as does a code the index does not
// list, a retired code whose page does not say so, an agent code whose page
// names an edition, and an enterprise code whose page opens without one.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, settle, summaryLine } from './lib/surface-manifest.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const parent = resolve(repoRoot, '..');
const pagesDir = join(repoRoot, 'docs', 'errors');

const sources = [
  { edition: 'agent', path: process.env.EBPFSENTINEL_ERRORS ?? join(parent, 'ebpfsentinel', 'errors.json') },
  {
    edition: 'enterprise',
    path: process.env.EBPFSENTINEL_ENTERPRISE_ERRORS ?? join(parent, 'ebpfsentinel-enterprise', 'errors.json'),
  },
];

const errors = [];
const codes = new Map();
for (const { edition, path } of sources) {
  if (!existsSync(path)) {
    errors.push(`${path} is not there: check the tree out beside this one to run this check`);
    continue;
  }
  for (const entry of JSON.parse(readFileSync(path, 'utf8')).errors ?? []) {
    if (codes.has(entry.code)) errors.push(`${entry.code}: in both catalogues`);
    codes.set(entry.code, { ...entry, edition });
  }
}
if (codes.size < 100) errors.push(`only ${codes.size} codes were read: the catalogues no longer parse as expected`);

const pages = new Map();
if (existsSync(pagesDir)) {
  for (const name of readdirSync(pagesDir)) {
    if (!name.endsWith('.md') || name === 'index.md') continue;
    const code = name.slice(0, -3);
    pages.set(code, readFileSync(join(pagesDir, name), 'utf8'));
  }
}

function pageFor(code) {
  const text = pages.get(code);
  return text !== undefined && text.includes(`\nslug: /errors/${code}\n`) ? text : undefined;
}

for (const code of pages.keys()) {
  if (!codes.has(code)) errors.push(`docs/errors/${code}.md: no catalogue holds ${code}`);
}

const index = existsSync(join(pagesDir, 'index.md')) ? readFileSync(join(pagesDir, 'index.md'), 'utf8') : '';
if (index === '') errors.push('docs/errors/index.md is missing');

for (const [code, entry] of codes) {
  const text = pageFor(code);
  if (text === undefined) continue;
  if (!text.includes(`# ${code}: ${entry.title}\n`)) errors.push(`${code}: the page title is not "${code}: ${entry.title}"`);
  for (const heading of ['## What happened', '## Why', '## How to fix', '## Check the fix']) {
    if (!text.includes(`\n${heading}\n`)) errors.push(`${code}: the page has no "${heading}" section`);
  }
  if (entry.retired && !/\n> \*\*Retired\*\*/.test(text)) errors.push(`${code}: retired, and its page does not open by saying so`);
  const edition = /\n> \*\*Edition: /.test(text);
  if (entry.edition === 'enterprise' && !edition) errors.push(`${code}: an enterprise code whose page names no edition`);
  if (entry.edition === 'agent' && (edition || /Enterprise/.test(text))) errors.push(`${code}: an agent code whose page names an edition`);
  if (index !== '' && !index.includes(`(./${code}.md)`)) errors.push(`${code}: the index does not list it`);
}

const manifest = readManifest(join(scriptDir, 'error-pages.toml'));
const settled = settle({
  surfaces: [...codes.keys()].sort(),
  covered: (code) => pageFor(code) !== undefined,
  manifest,
  kind: 'codes',
});
errors.push(...settled.errors);

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} problem(s) between the error catalogues and their pages.`);
  process.exit(1);
}
console.log(`Error pages OK (${codes.size} codes, each with its page).`);
for (const gap of settled.gaps) console.log(`gap: ${gap}`);
console.log(summaryLine('docs/error-codes', settled));
