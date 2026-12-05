#!/usr/bin/env node

// A planning reference belongs in the pull request, never in the tree: a
// story, epic or wave number in any case, a requirement identifier (FR or NFR
// and at most three digits, outside quotes, since a quoted value or a longer
// number starting the same way is a French VAT number), an acceptance
// criterion (AC and a number) or a tracker item (a capital D, a number, a dot,
// a number). The patterns are assembled from pieces so this file never names
// what it forbids.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const START = '(?<![A-Za-z0-9_])';
const END = '(?![A-Za-z0-9_])';
const DIGITS = '\\d';

const SHAPES = [
  {
    name: 'tracker item',
    pattern: new RegExp(`${START}D${DIGITS}+\\.${DIGITS}+${END}`),
  },
  {
    name: 'requirement identifier',
    pattern: new RegExp(`(?<![A-Za-z0-9_"'\`])N?F${'R'}${DIGITS}{1,3}${END}`),
  },
  {
    name: 'acceptance criterion',
    pattern: new RegExp(`${START}A${'C'}(?: #|[- ])?${DIGITS}+${END}`),
  },
  {
    name: 'story, epic or wave',
    pattern: new RegExp(`${START}(?:st${'ory'}|ep${'ic'}|wa${'ve'})[ -]?${DIGITS}`, 'i'),
  },
];

const BINARY = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.svgz',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp4',
  '.webm',
  '.wav',
  '.mp3',
  '.zip',
  '.gz',
  '.xz',
  '.tar',
  '.bin',
  '.onnx',
  '.mmdb',
];

const isBinary = (file) => {
  const lower = file.toLowerCase();
  return BINARY.some((extension) => lower.endsWith(extension));
};

const tracked = execFileSync('git', ['ls-files', '-z'], {
  cwd: repoRoot,
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean)
  .filter((file) => !isBinary(file));

const offences = [];

for (const file of tracked) {
  let text;
  try {
    text = readFileSync(resolve(repoRoot, file), 'utf8');
  } catch {
    continue;
  }
  for (const [index, line] of text.split('\n').entries()) {
    const shape = SHAPES.find(({ pattern }) => pattern.test(line));
    if (shape) {
      offences.push({ file, line: index + 1, name: shape.name, text: line.trim() });
    }
  }
}

if (offences.length > 0) {
  console.error(`${offences.length} planning reference(s) in the tracked tree:`);
  for (const offence of offences.slice(0, 40)) {
    console.error(`  ${offence.file}:${offence.line}: ${offence.name}`);
    console.error(`    ${offence.text}`);
  }
  if (offences.length > 40) {
    console.error(`  ... and ${offences.length - 40} more.`);
  }
  console.error('');
  console.error('Say what the code or the page does instead; the identifier goes in the');
  console.error('pull request description.');
  process.exit(1);
}

console.log(`No planning reference in ${tracked.length} tracked files`);
