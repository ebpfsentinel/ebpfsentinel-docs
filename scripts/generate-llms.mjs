#!/usr/bin/env node
// Writes `build/llms.txt` and `build/llms-full.txt` after `docusaurus build`, from the pages the
// root of the site serves: the newest release's snapshot when `versions.json` names one, the
// `docs/` tree otherwise, in the order of that version's sidebar (`scripts/lib/llms.mjs` says
// what each line holds). The opening sentence is the site's tagline, which is the product
// definition the website holds in `core/positioning` (its `check:definition` compares the two).
//
// Fails, writing nothing, when the sidebar names a page that does not exist, a page has no title,
// or the built sitemap does not list a page the index would.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  absoluteLinks,
  docId,
  docPath,
  frontMatter,
  llmsFull,
  llmsIndex,
  llmsProblems,
  sidebarSections,
  summaryOf,
  titleOf,
} from './lib/llms.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const build = join(root, 'build');
const config = readFileSync(join(root, 'docusaurus.config.ts'), 'utf8');

function configString(key) {
  const match = new RegExp(`^\\s*${key}:\\s*'([^']+)'`, 'm').exec(config);
  if (!match) throw new Error(`docusaurus.config.ts declares no ${key}`);
  return match[1];
}

const origin = configString('url').replace(/\/+$/, '');
const definition = configString('tagline');
const name = configString('title');
// The product's own site: the documentation lives on its `docs.` subdomain.
const site = origin.replace('://docs.', '://');

const versionsFile = join(root, 'versions.json');
const releases = existsSync(versionsFile) ? JSON.parse(readFileSync(versionsFile, 'utf8')) : [];
const newest = releases[0];
const contentDir = newest ? join(root, 'versioned_docs', `version-${newest}`) : join(root, 'docs');
const sidebar = newest
  ? JSON.parse(readFileSync(join(root, 'versioned_sidebars', `version-${newest}-sidebars.json`), 'utf8'))
  : (await import(pathToFileURL(join(root, 'sidebars.ts')).href)).default;

const files = readdirSync(contentDir, { recursive: true })
  .map((file) => String(file).split(sep).join('/'))
  .filter((file) => /\.mdx?$/.test(file));

const pages = new Map();
const pathOfFile = new Map();
for (const file of files) {
  const { data, body } = frontMatter(readFileSync(join(contentDir, file), 'utf8'));
  const id = docId(file, data);
  const path = docPath(id, data);
  pathOfFile.set(file, path);
  pages.set(id, { file, data, body, url: `${origin}${path === '/' ? '/' : path}` });
}
for (const page of pages.values()) {
  page.title = titleOf(page.data, page.body);
  page.summary = summaryOf(page.body);
  page.markdown = absoluteLinks(page.body, page.file, origin, (file) => pathOfFile.get(file) ?? null);
}

const sections = sidebarSections(sidebar.docs ?? Object.values(sidebar)[0]);
const sitemapFile = join(build, 'sitemap.xml');
const sitemap = existsSync(sitemapFile)
  ? new Set([...readFileSync(sitemapFile, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]))
  : null;

const problems = llmsProblems({ sections, pages, sitemap });
if (problems.length > 0) {
  console.error(`llms.txt:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
if (!existsSync(build)) {
  console.error('llms.txt: no build/ directory - run `docusaurus build` first');
  process.exit(1);
}

const index = llmsIndex({ name, definition, site, sections, pages });
writeFileSync(join(build, 'llms.txt'), index);
writeFileSync(join(build, 'llms-full.txt'), llmsFull({ name, definition, sections, pages }));
const listed = sections.reduce((n, s) => n + s.ids.length, 0);
console.log(
  `llms.txt: ${listed} pages in ${sections.length} sections from ${relative(root, contentDir)}${sitemap ? ', all in the sitemap' : ''}`,
);
