#!/usr/bin/env node

// Every key the agents' and the console's configuration loaders accept is named
// by a page. The keys are read off the loaders' own sources: every field of a
// struct deriving `Deserialize` in the open-source `crates/infrastructure/src/config/`,
// in the enterprise `enterprise-infrastructure/src/config.rs` and in the
// console's `dashboard-server/src/config/mod.rs`, under the name serde gives it
// (`rename` honoured, an `alias` accepted as well, `skip` and `flatten` left
// out, since neither is a key a reader writes). A key counts as named when a page prints it under its
// struct: below the key the struct is read from (a field whose type names the
// struct, a flattened or enum-wrapped struct taking its holder's), in a dotted
// path, a YAML block, a reference table whose headings name that key or the
// struct, or a table of a page that writes that key. A bare word counts for
// nothing: `enabled`, `mode` or `interval_secs` named under one block does not
// document the same word under another.
//
// Open-source keys are looked for under `docs/configuration/`, the reference a
// reader opens to write the file; enterprise keys anywhere under `docs/`, since
// a licensed feature's page carries its own block; console keys on the
// console's configuration reference. A key added to a loader and
// to no page fails here, which is the drift this check exists to catch: the
// loaders refuse unknown keys, so an undocumented one is a setting nobody can
// find out how to write.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, settle, summaryLine } from './lib/surface-manifest.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const docsRoot = join(repoRoot, 'docs');
const ossRoot = process.env.EBPFSENTINEL_OSS_ROOT
  ? resolve(process.env.EBPFSENTINEL_OSS_ROOT)
  : resolve(repoRoot, '..', 'ebpfsentinel');
const entRoot = process.env.EBPFSENTINEL_ENTERPRISE_ROOT
  ? resolve(process.env.EBPFSENTINEL_ENTERPRISE_ROOT)
  : resolve(repoRoot, '..', 'ebpfsentinel-enterprise');
const dashRoot = process.env.EBPFSENTINEL_DASHBOARD_ROOT
  ? resolve(process.env.EBPFSENTINEL_DASHBOARD_ROOT)
  : resolve(repoRoot, '..', 'ebpfsentinel-dashboard');

function walk(dir, suffix, found = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, suffix, found);
    else if (path.endsWith(suffix)) found.push(path);
  }
  return found;
}

// What one page prints as keys, each with the keys it is written under.
// `pairs` holds `parent>key` for every key a page writes below a parent: two
// segments of a dotted path in backticks (`ids.mode`, `rules[].mode`, one map
// entry between them as in `tenants.<name>.mode`), or a YAML key in a fenced
// block below the key that opens its block (the nearest one, or the one above
// it when the nearest is a map entry the reader names). A key written at the
// top of a document or at the head of a dotted path pairs with the empty
// parent.
function pageKeys(file, headed) {
  const text = readFileSync(file, 'utf8');
  const pairs = new Set();
  const rows = new Set();
  const pair = (parent, key) => pairs.add(`${parent}>${key}`);
  for (const [, code] of text.matchAll(/`([^`\n]+)`/g)) {
    const path = code.trim();
    if (!/^[a-z_][a-z0-9_]*(?:(?:\[[^\]]*\])?\.(?:<[^>]+>|[A-Za-z0-9_*-]+))*(?:\[[^\]]*\])?$/.test(path)) continue;
    const segments = path.split('.').map((segment) => segment.replace(/\[[^\]]*\]$/, ''));
    pair('', segments[0]);
    segments.forEach((segment, i) => {
      if (i > 0) pair(segments[i - 1], segment);
      if (i > 1) pair(segments[i - 2], segment);
    });
  }
  // A reference table names its keys bare, in its first column: such a key is
  // written under every section the part of the page holding the table names,
  // that is the words of the headings above it (`Resource Quotas` names
  // `quotas`, `resource_quotas`) and the keys printed between its heading and
  // the table.
  let headings = [];
  let block = new Set();
  let header = null;
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```+|~~~+)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      // A heading names a section by its word, the plural of it (`Rule` heads
      // the `rules` table) or the struct's name (`SmtpConfig` heads `smtp`).
      const words = (heading[2].toLowerCase().match(/[a-z0-9_]+/g) ?? []).map((w) =>
        w.length > 6 && w.endsWith('config') ? w.slice(0, -6) : w,
      );
      const names = new Set(words.flatMap((w) => [w, `${w}s`]));
      words.forEach((w, i) => {
        if (i > 0) for (const joined of [`${words[i - 1]}_${w}`, `${words[i - 1]}${w}`]) names.add(joined);
      });
      headings = headings.filter((h) => h.level < heading[1].length);
      headings.push({ level: heading[1].length, names });
      block = new Set();
      continue;
    }
    if (!line.startsWith('|')) header = null;
    else if (header === null) {
      header = line.split('|').slice(1, -1).map((cell) => cell.trim());
      continue;
    }
    const cells = line.startsWith('|') ? line.split('|').slice(1, -1) : [];
    const first = cells.length > 0 ? cells[0].trim().match(/^`([a-z_][a-z0-9_]*(?:\[\])?(?:\.[^`]*)?)`$/) : null;
    // The keys a row documents: its first cell, and every key a column headed
    // as fields lists (`Protocol | Available Fields`).
    const rowKeys = [];
    if (first) rowKeys.push(first[1].split(/[.[]/)[0]);
    cells.forEach((cell, i) => {
      if (i > 0 && /field|key/i.test(header?.[i] ?? '')) {
        for (const [, code] of cell.matchAll(/`([a-z_][a-z0-9_]*)`/g)) rowKeys.push(code);
      }
    });
    for (const key of rowKeys) {
      rows.add(key);
      if (!headed.has(key)) headed.set(key, []);
      headed.get(key).push(headings.flatMap((h) => [...h.names]));
      for (const h of headings) for (const name of h.names) pair(name, key);
      for (const name of block) pair(name, key);
    }
    // A row's description names the keys written below its own key, bare
    // (`address` and `transport` under `ipfix.targets`) or as an inline map
    // (`{ interface: <name> }` under `scope`).
    if (first) {
      const parent = first[1].replace(/\[[^\]]*\]/g, '').split('.').pop();
      for (const cell of cells.slice(1)) {
        for (const [, code] of cell.matchAll(/`([^`\n]+)`/g)) {
          if (/^[a-z_][a-z0-9_]*$/.test(code)) pair(parent, code);
          for (const [, key] of code.matchAll(/[{,]\s*([a-z_][a-z0-9_]*)\s*:/g)) pair(parent, key);
        }
      }
    }
    if (cells.length > 0) continue;
    for (const [, code] of line.matchAll(/`([^`\n]+)`/g)) {
      const segments = code.split('.').map((segment) => segment.replace(/\[[^\]]*\]$/, ''));
      if (!/^[a-z_][a-z0-9_]*$/.test(segments[0])) continue;
      // Outside a table, a key in prose pairs with the headings above it only.
      for (const h of headings) for (const name of h.names) pair(name, segments[0]);
      for (const name of segments) if (/^[a-z_][a-z0-9_]*$/.test(name)) block.add(name);
    }
  }
  let fence = null;
  let stack = [];
  for (const line of text.split('\n')) {
    const marker = line.match(/^\s*(```+|~~~+)\s*([A-Za-z0-9_-]*)/);
    if (marker) {
      if (fence === null) {
        fence = marker[2] === '' || /^(ya?ml)$/i.test(marker[2]) ? 'yaml' : 'other';
        stack = [];
      } else {
        fence = null;
      }
      continue;
    }
    if (fence !== 'yaml') continue;
    const entry = line.match(/^(\s*#?\s*(?:-\s+)?)([A-Za-z_][A-Za-z0-9_-]*|"[^"]+")\s*:(?:\s|$)/);
    if (!entry) continue;
    const indent = entry[1].replace(/#\s?/, '').length;
    const key = entry[2].replace(/"/g, '');
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const above = stack.slice(-2).map((item) => item.key);
    if (above.length === 0) pair('', key);
    for (const parent of above) pair(parent, key);
    // A flow mapping on the same line (`go_tls: { enabled: true }`) writes its
    // keys under this one.
    const flow = line.slice(entry[0].length).match(/^\s*\{([^}]*)\}/);
    if (flow) for (const [, inner] of flow[1].matchAll(/(?:^|,)\s*([a-z_][a-z0-9_]*)\s*:/g)) pair(key, inner);
    stack.push({ indent, key });
  }
  // The page documents every section it writes as a key: a key in the first
  // column of one of its tables is written under each of them.
  const written = new Set([...pairs].map((p) => p.split('>')[1]));
  for (const section of written) for (const key of rows) pairs.add(`page:${section}>${key}`);
  return pairs;
}

// The section keys a struct is written under: every field of a loader struct
// whose type names it, a flattened struct taking the sections of the struct
// that flattens it, the root taking the section its lane names.
function sectionsOf({ keys, flattened }, root) {
  const structs = new Set([...keys.map((k) => k.struct), ...flattened.map((f) => f.struct)]);
  const sections = new Map([[root.struct, new Set([root.section])]]);
  const add = (struct, section) => {
    if (!sections.has(struct)) sections.set(struct, new Set());
    const before = sections.get(struct).size;
    sections.get(struct).add(section);
    return sections.get(struct).size > before;
  };
  for (const { struct, key, type } of keys) {
    for (const word of type.match(/\w+/g) ?? []) if (structs.has(word) && word !== struct) add(word, key);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const { struct, type } of flattened) {
      for (const word of type.match(/\w+/g) ?? []) {
        if (!structs.has(word)) continue;
        for (const section of sections.get(struct) ?? []) changed = add(word, section) || changed;
      }
    }
  }
  return sections;
}

// Every field serde reads off a configuration document, as `file:Struct.key`.
function loaderKeys(files) {
  const keys = [];
  const flattened = [];
  const struct =
    /#\[derive\(([^)]*)\)\]((?:\s*#\[[^\]]*\]|\s*\/\/\/[^\n]*)*)\s*pub struct (\w+)\s*\{(.*?)\n\}/gs;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [, derives, attrs, name, body] of text.matchAll(struct)) {
      if (!derives.includes('Deserialize')) continue;
      // A struct renamed wholesale to another case is a wire shape, not a
      // configuration section; none exists today and none is checked.
      if (/rename_all\s*=\s*"(?!snake_case)/.test(attrs)) continue;
      let pending = '';
      for (const raw of body.split('\n')) {
        const line = raw.trim();
        if (line.startsWith('#[')) {
          pending += line;
          continue;
        }
        const field = line.match(/^pub(?:\([^)]*\))?\s+(?:r#)?(\w+)\s*:\s*(.*?),?\s*(?:\/\/.*)?$/);
        if (field) {
          const serde = pending;
          pending = '';
          if (/\bflatten\b/.test(serde)) {
            flattened.push({ struct: name, type: field[2] });
            continue;
          }
          if (/\bskip\b(?!_)/.test(serde) || /\bskip_deserializing\b/.test(serde)) continue;
          const renamed = serde.match(/\brename\s*=\s*"([^"]+)"/);
          // A key read under an alias as well is named when a page prints either.
          const aliases = [...serde.matchAll(/\balias\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
          keys.push({ file, struct: name, key: renamed ? renamed[1] : field[1], aliases, type: field[2] });
        } else if (line && !line.startsWith('//')) {
          pending = '';
        }
      }
    }
  }
  // An enum serde reads into one of several structs (`scope` is a bare word or
  // a `ScopeMap`) passes its sections to each struct a variant wraps.
  const enumeration = /#\[derive\(([^)]*)\)\](?:\s*#\[[^\]]*\]|\s*\/\/\/[^\n]*)*\s*pub enum (\w+)\s*\{(.*?)\n\}/gs;
  for (const file of files) {
    for (const [, derives, name, body] of readFileSync(file, 'utf8').matchAll(enumeration)) {
      if (!derives.includes('Deserialize')) continue;
      for (const [, type] of body.matchAll(/^\s*\w+\s*\(\s*([A-Za-z_][\w:<>]*)\s*\)\s*,?\s*$/gm)) {
        flattened.push({ struct: name, type });
      }
    }
  }
  return { keys, flattened };
}

// A table row whose headings name the struct itself: every word of the
// struct's name (`NatRuleConfig` is `nat` and `rule`) begins a word of the
// headings above the row (`NAT Configuration`, `Rule Fields`).
function headedByStruct(headed, struct, key) {
  const words = struct
    .replace(/Config$/, '')
    .split(/(?=[A-Z])/)
    .map((w) => w.toLowerCase())
    .filter((w) => w !== '' && w !== 'section');
  if (words.length === 0) return false;
  return (headed.get(key) ?? []).some((chain) => words.every((w) => chain.some((c) => c.startsWith(w))));
}

const errors = [];
const lanes = [
  {
    label: 'open-source',
    sources: walk(join(ossRoot, 'crates', 'infrastructure', 'src', 'config'), '.rs'),
    pages: walk(join(docsRoot, 'configuration'), '.md'),
    root: { struct: 'AgentConfig', section: '' },
    floor: 700,
  },
  {
    label: 'enterprise',
    sources: [join(entRoot, 'crates', 'enterprise-infrastructure', 'src', 'config.rs')],
    pages: walk(docsRoot, '.md'),
    root: { struct: 'EnterpriseConfig', section: 'enterprise' },
    floor: 400,
  },
  {
    label: 'console',
    sources: [
      join(dashRoot, 'crates', 'dashboard-server', 'src', 'config', 'mod.rs'),
      join(entRoot, 'crates', 'enterprise-key-custody', 'src', 'config.rs'),
    ],
    // The console's `key_custody` block has the agent's shape and its fields
    // are documented once, on the enterprise configuration page.
    pages: [join(docsRoot, 'configuration', 'dashboard.md'), join(docsRoot, 'configuration', 'enterprise.md')],
    root: { struct: 'Config', section: '' },
    floor: 160,
  },
];

// A key no page should name (none today) carries a line in `config-keys.toml`
// beside this script, keyed `<lane> Struct.key`, with its reason or its gap.
const manifest = readManifest(join(scriptDir, 'config-keys.toml'));
const surfaces = new Set();
const named = new Set();

const counts = [];
for (const lane of lanes) {
  const headed = new Map();
  const pairs = new Set(lane.pages.flatMap((page) => [...pageKeys(page, headed)]));
  const read = loaderKeys(lane.sources);
  const { keys } = read;
  const sections = sectionsOf(read, lane.root);
  // A scanner that stopped matching the sources would pass on an empty list.
  if (keys.length < lane.floor) {
    errors.push(
      `only ${keys.length} ${lane.label} configuration keys were read: the scanner no longer matches the loader`,
    );
  }
  for (const { file, struct, key, aliases } of keys) {
    const surface = `${lane.label} ${struct}.${key}`;
    surfaces.add(surface);
    const under = [...(sections.get(struct) ?? [])];
    const spellings = [key, ...aliases];
    if (
      spellings.some(
        (word) =>
          under.some((section) => pairs.has(`${section}>${word}`) || pairs.has(`page:${section}>${word}`)) ||
          headedByStruct(headed, struct, word),
      )
    ) {
      named.add(surface);
    }
    else if (!(manifest.tables.keys ?? {})[surface]) {
      const where = under.length > 0 ? `under ${under.map((u) => (u === '' ? 'the top' : `\`${u}\``)).join(' or ')}` : 'under no section the loader reaches';
      errors.push(
        `${lane.label} key \`${key}\` (${struct}, ${relative(resolve(repoRoot, '..'), file)}) is named by no page ${where}`,
      );
    }
  }
  counts.push(`${keys.length} ${lane.label}`);
}

const settled = settle({
  surfaces: [...surfaces].sort(),
  covered: (surface) => named.has(surface),
  manifest,
  kind: 'keys',
});
errors.push(...settled.errors.filter((e) => !e.endsWith('the manifest does not list it')));

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} configuration key(s) the documentation does not name.`);
  process.exit(1);
}
console.log(`Configuration keys OK (${counts.join(', ')} keys named by a page).`);
for (const gap of settled.gaps) console.log(`gap: ${gap}`);
console.log(summaryLine('docs/config-keys', settled));
