#!/usr/bin/env node

// Every screen the dashboard's navigation lists is named by a page under
// `docs/dashboard/`. The paths are read off the console's own navigation
// model (`web/src/app/layout/nav-model.ts` in the sibling dashboard tree):
// every `path:` written inside `NAV`, the tabs of an entry included, since a
// tab is a screen of its own with its own gate. A path counts as named when a
// page prints it as inline code, exactly as the address bar shows it
// (`/rules/ips/default`), so a screen added to the sidebar and to no page
// fails here, and so does a page naming a screen the console no longer has.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pagesDir = join(repoRoot, 'docs', 'dashboard');
const navModel = resolve(repoRoot, '..', 'ebpfsentinel-dashboard', 'web', 'src', 'app', 'layout', 'nav-model.ts');

// The sidebar listed 103 screens when this check was written; far fewer read
// means the scanner no longer matches the model, not that screens went away.
const FLOOR = 90;

const errors = [];

if (!existsSync(navModel)) {
  console.error(`${relative(resolve(repoRoot, '..'), navModel)} is not beside this tree: check the dashboard out to run this check`);
  process.exit(1);
}

const source = readFileSync(navModel, 'utf8');
const start = source.indexOf('export const NAV');
if (start < 0) {
  console.error(`${navModel}: no \`export const NAV\`, the navigation model moved`);
  process.exit(1);
}
const nav = [...new Set([...source.slice(start).matchAll(/\bpath:\s*'([^']+)'/g)].map(([, path]) => path))].sort();
if (nav.length < FLOOR) errors.push(`only ${nav.length} paths were read off the navigation model: the scanner no longer matches it`);

const named = new Map();
const pages = existsSync(pagesDir) ? readdirSync(pagesDir).filter((name) => /\.mdx?$/.test(name)) : [];
if (pages.length === 0) errors.push('docs/dashboard/ holds no page');
for (const name of pages) {
  const text = readFileSync(join(pagesDir, name), 'utf8');
  for (const [, path] of text.matchAll(/`(\/[^`\s]*)`/g)) {
    if (!named.has(path)) named.set(path, `docs/dashboard/${name}`);
  }
}

const listed = new Set(nav);
for (const path of nav) {
  if (!named.has(path)) errors.push(`${path}: listed by the console's navigation, named by no page under docs/dashboard/`);
}
// A page naming a console path the navigation does not list is either a
// screen that was removed or an editor reached from a listed one; only the
// former is drift, and an editor is always the listed path plus `/edit`
// or a sub-screen of it, so a named path with no listed path above it fails.
for (const [path, page] of named) {
  if (listed.has(path)) continue;
  const above = nav.some((screen) => screen !== '/' && path.startsWith(`${screen}/`));
  if (!above) errors.push(`${path}: named by ${page}, the console's navigation lists no such screen nor one above it`);
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} dashboard screen path(s) out of step with docs/dashboard/.`);
  process.exit(1);
}
console.log(`Dashboard screens OK (${nav.length} listed by the navigation, each named by a page under docs/dashboard/).`);
console.log(`docs/dashboard-screens: ${nav.length} surfaces, ${nav.length} by scan, 0 by suite, 0 by reason, 0 gaps (ceiling 0)`);
