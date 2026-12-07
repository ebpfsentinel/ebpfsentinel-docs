#!/usr/bin/env node

// Fails on a feature page that does not say which edition carries it.
//
// A reader landing on a page from a search engine has not read the overview:
// the first thing under the title must tell them whether the open-source agent
// does this or a licence is needed. Every page under `docs/features/` opens
// with `> **Edition: ...**` right after its title. The tier a licensed page
// names is held by `check:enterprise-tiers`; this check holds that the line is
// there at all, and that a page outside `features/enterprise/` names OSS.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const pages = execFileSync('git', ['ls-files', 'docs/features'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\n')
  .filter((p) => p.endsWith('.md'));

const failures = [];
for (const page of pages) {
  const lines = readFileSync(resolve(repoRoot, page), 'utf8').split('\n');
  const title = lines.findIndex((l) => l.startsWith('# '));
  const header = lines.slice(title + 1).find((l) => l.trim() !== '') ?? '';
  if (title < 0 || !header.startsWith('> **Edition: ')) {
    failures.push(`${page}: the first line under the title is not "> **Edition: ...**"`);
    continue;
  }
  if (!page.startsWith('docs/features/enterprise/') && !header.startsWith('> **Edition: OSS')) {
    failures.push(`${page}: a page outside features/enterprise/ names OSS first, got "${header}"`);
  }
}

if (failures.length > 0) {
  for (const f of failures) console.error(f);
  console.error(`check:feature-editions: ${failures.length} of ${pages.length} feature pages`);
  process.exit(1);
}
console.log(`check:feature-editions: ${pages.length} feature pages state their edition`);
