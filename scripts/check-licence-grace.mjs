#!/usr/bin/env node

// The grace a licence keeps past its expiry date is a number two pages print
// and two trees compute: the operator's `EXPIRY_GRACE_DAYS` and the enterprise
// agent's. Each page states it in bold under its "Expiry and grace" heading,
// and that number is read here against the constant of the tree it describes,
// so a window changed in code and not on the page fails here.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const parent = resolve(repoRoot, '..');

const PAIRS = [
  {
    source: join(parent, 'ebpfsentinel-operator', 'crates', 'operator', 'src', 'license.rs'),
    page: 'docs/features/enterprise/kubernetes-operator.md',
    heading: '### Expiry and grace',
  },
  {
    source: join(parent, 'ebpfsentinel-enterprise', 'crates', 'enterprise-domain', 'src', 'license', 'entity.rs'),
    page: 'docs/features/enterprise/license.md',
    heading: '## Expiry and grace',
  },
];

const failures = [];
const stated = [];

for (const { source, page, heading } of PAIRS) {
  const where = relative(parent, source);
  if (!existsSync(source)) {
    failures.push(`${where} is not beside this tree: check its repository out to run this check`);
    continue;
  }
  const constant = readFileSync(source, 'utf8').match(/pub const EXPIRY_GRACE_DAYS: i64 = (\d+);/);
  if (!constant) {
    failures.push(`${where}: no \`pub const EXPIRY_GRACE_DAYS: i64\`, the constant moved`);
    continue;
  }
  const days = Number(constant[1]);

  const lines = readFileSync(join(repoRoot, page), 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) {
    failures.push(`${page}: heading "${heading}" not found`);
    continue;
  }
  const level = heading.split(' ')[0];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6} /.test(line) && line.split(' ')[0].length <= level.length);
  const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');
  const printed = [...section.matchAll(/\*\*(\d+) days\*\*/g)].map(([, n]) => Number(n));
  if (printed.length === 0) {
    failures.push(`${page}: "${heading}" prints no window as **N days**`);
  } else if (printed.some((n) => n !== days)) {
    failures.push(`${page}: "${heading}" prints ${printed.join(', ')} days, ${where} grants ${days}`);
  } else {
    stated.push(`${page} ${days}`);
  }
}

if (failures.length > 0) {
  console.error('the licence grace window drifted from the code:');
  for (const failure of failures) {
    console.error(`  ${failure}`);
  }
  process.exit(1);
}
console.log(`licence grace windows agree with the code: ${stated.join(', ')}`);
