#!/usr/bin/env node
// Every page under `docs/features/` names the suites that stand behind it, and
// so does every page outside it that the website's feature matrix links as the
// page of a capability it sells (`SELLING_PAGES` below).
//
// A feature page sells a capability. What makes the sentence true is a suite
// that drives the product and reads its answer, and that suite lives in
// another tree, where a page cannot point at it. So the pairing is written
// here, in `feature-suites.toml` beside this script: one line per page,
// exactly one of
//
//   suites = ["oss/11-ebpf-firewall-scenarios", ...]  the suites behind it
//   reason = "..."                                    a page that sells nothing
//   gap    = "..."                                    sells something no suite runs
//
// A suite is named by its tree and its file, without the extension:
//
//   oss/<name>                ebpfsentinel/tests/integration/suites/<name>.bats
//   agent/<path>              ebpfsentinel/<path>.rs
//   enterprise/<name>         ebpfsentinel-enterprise/tests/integration/suites/<name>.bats
//   enterprise-test/<path>    ebpfsentinel-enterprise/<path>.rs
//   operator/<lane>/<name>    ebpfsentinel-operator/tests/<lane>/suites/<name>.bats
//   dashboard/<path>          ebpfsentinel-dashboard/crates/dashboard-server/<path>.rs
//   console/<path>            ebpfsentinel-dashboard/web/src/<path>.spec.ts
//
// `agent/` names a test of the agent tree that is not a bats suite, for a
// claim a suite on a host cannot drive: a hidden process is one, since the
// positive case needs a procfs listing that disagrees with the kernel, which
// a test supplies as an argument and a suite would need a rootkit for.
// `enterprise-test/` is the same for the enterprise tree: the API limiter's
// promise covers every route the agent mounts, which a test enumerates from
// the router's source and a suite could only sample.
//
// `console/` names a front specification because some of what the product
// sells is a reading the front computes and no back end holds: the console
// folding every node's answer into the estate's one question is the whole
// capability, and the only place it can be driven is beside the domain file
// that performs it.
//
// and it must exist and hold at least one test, one of which touches what the
// page names (below). Where the page names nothing a test can be matched on,
// or the suite reaches it another way, the entry names the one test that
// carries the page, `<suite>#<test title>`: that test must exist, and the
// pairing is printed (`pinned: ...`) for a reader to judge, since no script
// can. A page added without a line,
// a line naming a page that is gone, or a suite renamed away from its line
// fails here. Prints the surface summary line `scripts/audit-surfaces.sh`
// collects (meta `docs/COVERAGE.md`).

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, settle, summaryLine } from './lib/surface-manifest.mjs';
import { SUITE_FORMS, splitPin, suiteFile, testsOf } from './lib/suite-tests.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const parent = resolve(repoRoot, '..');
const featuresRoot = join(repoRoot, 'docs', 'features');

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.mdx?$/.test(entry) ? [path] : [];
  });
}

// What a page names that a test can be matched on: the routes it prints, the
// metrics, the agent subcommands it runs, the configuration keys of its YAML
// examples, the custom resource kinds it applies. A suite named for a page
// counts only where one of its tests requests one of those routes, reads one
// of those metrics, runs one of those subcommands, configures one of those
// keys or applies one of those kinds: a suite that exists and holds a test
// about something else proves nothing about the page. A route, metric or
// command every capability shares (the alert list, the status, the
// configuration) is no anchor, since a test of any page reads it.
const GENERIC_ROUTES = new Set([
  '/api/v1/alerts',
  '/api/v1/alerts/stream',
  '/api/v1/status',
  '/api/v1/config',
  '/api/v1/config/reload',
  '/api/v1/agent/status',
  '/api/v1/openapi.json',
]);
const GENERIC_METRICS = new Set(['ebpfsentinel_alerts_total', 'ebpfsentinel_packets_total']);
// Configuration keys every page's example carries: the agent block, the
// listener, the log, a rule's addressing. A page is matched on the keys of its
// own block.
// `enterprise` heads every licensed block and `spec` / `metadata` every custom
// resource, so neither says which capability a test drives.
const GENERIC_SECTIONS = new Set(['agent', 'logging', 'api', 'auth', 'metrics', 'alerting', 'enterprise', 'spec', 'metadata', 'data']);
const GENERIC_KEYS = new Set([
  'bind_address', 'http_port', 'grpc_port', 'log_level', 'log_format', 'rule_id', 'src_ip', 'dst_ip',
  'src_port', 'dst_port', 'default_policy', 'default_action', 'interfaces', 'xdp_mode', 'node_name',
  'data_dir', 'state_dir', 'api_key', 'api_keys', 'timeout_secs', 'interval_secs', 'max_entries',
]);
const GENERIC_COMMANDS = new Set(['config', 'status', 'help', 'version', 'alerts', 'serve', 'run']);
const CORE_KINDS = new Set([
  'ConfigMap', 'DaemonSet', 'Deployment', 'Namespace', 'Pod', 'Secret', 'Service', 'ServiceAccount',
  'ClusterRole', 'ClusterRoleBinding', 'Role', 'RoleBinding', 'CustomResourceDefinition', 'Kustomization',
  'List', 'Config', 'Cluster', 'NetworkPolicy',
]);
const FLAGS_WITH_VALUE = new Set(['--output', '-o', '--config', '-c', '--port', '--host', '--api-key', '--token']);
const BINARY = /(?:\bebpfsentinel(?:-enterprise)?-agent\b|\$\{?(?:AGENT|ENTERPRISE)_BIN\b)/;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bounded = (text) => new RegExp(`(?<![A-Za-z0-9_])${escape(text)}(?![A-Za-z0-9_-])`);

function anchorsOf(page) {
  const text = readFileSync(join(repoRoot, 'docs', `${page}.md`), 'utf8');
  const anchors = [];
  // A route is its literal segments, a `{param}` standing for any one
  // segment; the path ends at the first segment that is neither.
  const routes = new Set();
  for (const match of text.matchAll(/\/(?:api\/v1|federation)\/[A-Za-z0-9_{}<>:.\/-]+/g)) {
    const segments = [];
    for (const segment of match[0].split('?')[0].split('/').slice(1)) {
      if (/^(?:\{[a-z_]+\}|<[a-z_]+>|:[a-z_]+)$/.test(segment)) segments.push('{}');
      else if (/^[A-Za-z0-9_.-]+$/.test(segment)) segments.push(segment.replace(/[.]+$/, ''));
      else break;
    }
    while (segments.at(-1) === '{}' || segments.at(-1) === '') segments.pop();
    const route = `/${segments.join('/')}`;
    const literal = segments.filter((segment) => segment !== '{}').length;
    if (literal >= (segments[0] === 'api' ? 3 : 2) && !GENERIC_ROUTES.has(route)) routes.add(route);
  }
  const ANY = '[^/\\s"\'`]+';
  const pathRx = (segments) => segments.map((segment) => (segment === '{}' ? ANY : escape(segment))).join('/');
  for (const route of routes) {
    const segments = route.split('/');
    const whole = new RegExp(`${pathRx(segments)}(?![A-Za-z0-9_-])`);
    // A test that builds the path from a prefix and the rest it is handed
    // (`/api/v1/ebpf/${1}` called with `hidden-ports`, or
    // `format!("/api/v1/{route}")` with `"ebpf/hidden-ports"`) names both.
    const built = [];
    for (let cut = 3; cut < segments.length; cut += 1) {
      const rest = segments.slice(cut);
      if (rest.includes('{}')) continue;
      built.push([
        new RegExp(`${pathRx(segments.slice(0, cut))}/[$\\{]`),
        new RegExp(`["'\\s/]${escape(rest.join('/'))}["'\\s]`),
      ]);
    }
    anchors.push({
      name: `route ${route.replaceAll('{}', '{param}')}`,
      test: (body) => whole.test(body) || built.some(([prefix, tail]) => prefix.test(body) && tail.test(body)),
    });
  }
  const metrics = new Set([...text.matchAll(/\bebpfsentinel_[a-z0-9_]*[a-z0-9](?![a-z0-9_]*\*)/g)].map((m) => m[0]));
  for (const metric of metrics) {
    if (GENERIC_METRICS.has(metric)) continue;
    const full = bounded(metric);
    const short = bounded(metric.slice('ebpfsentinel_'.length));
    anchors.push({ name: `metric ${metric}`, test: (body) => full.test(body) || short.test(body) });
  }
  const commands = new Set();
  for (const match of text.matchAll(/\bebpfsentinel(?:-enterprise)?-agent((?:[ \t]+[^\s`|;&]+)+)/g)) {
    const words = match[1].trim().split(/\s+/);
    for (let i = 0; i < words.length; i += 1) {
      if (FLAGS_WITH_VALUE.has(words[i])) i += 1;
      else if (words[i].startsWith('-')) continue;
      else {
        const first = words[i];
        const next = words[i + 1];
        if (!/^[a-z][a-z0-9-]*$/.test(first)) break;
        if (first === 'ebpf' && next && /^[a-z][a-z0-9-]*$/.test(next)) commands.add(`${first} ${next}`);
        else if (!GENERIC_COMMANDS.has(first) && first !== 'ebpf') commands.add(first);
        break;
      }
    }
  }
  for (const command of commands) {
    const rx = new RegExp(command.split(' ').map((w) => `(?<![A-Za-z0-9_-])${escape(w)}(?![A-Za-z0-9_-])`).join('.*'));
    anchors.push({
      name: `command ${command}`,
      test: (body) => body.split('\n').some((line) => BINARY.test(line) && rx.test(line)),
    });
  }
  const keys = new Set();
  for (const fence of text.matchAll(/^```ya?ml[^\n]*\n([\s\S]*?)^```/gm)) {
    for (const line of fence[1].split('\n')) {
      const key = line.match(/^(\s*)(?:-\s+)?([a-z][a-z0-9_]*):(?:\s|$)/);
      if (!key) continue;
      const topLevel = key[1] === '' && !line.trimStart().startsWith('-');
      if ((topLevel && !GENERIC_SECTIONS.has(key[2])) || (key[2].includes('_') && !GENERIC_KEYS.has(key[2]))) {
        keys.add(key[2]);
      }
    }
  }
  for (const code of text.matchAll(/`([^`\n]+)`/g)) {
    for (const name of code[1].matchAll(/(?<![A-Za-z0-9_-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![A-Za-z0-9_(-])/g)) {
      if (!GENERIC_KEYS.has(name[0]) && !name[0].startsWith('ebpfsentinel_')) keys.add(name[0]);
    }
  }
  for (const key of keys) {
    const rx = bounded(key);
    anchors.push({ name: `key ${key}`, test: (body) => rx.test(body) });
  }
  const kinds = new Set([...text.matchAll(/^\s*kind:\s*([A-Z][A-Za-z0-9]+)\s*$/gm)].map((m) => m[1]));
  for (const kind of kinds) {
    if (CORE_KINDS.has(kind)) continue;
    const rx = bounded(kind);
    anchors.push({ name: `kind ${kind}`, test: (body) => rx.test(body) });
  }
  return anchors;
}

const SELLING_PAGES = [
  'configuration/flow-export',
  'configuration/workload-firewall',
  'operations/deployment/binary',
  'operations/enforcement-after-exit',
  'security/agent-and-warden',
];

const errors = [];
const present = (page) => existsSync(join(repoRoot, 'docs', `${page}.md`));
for (const page of SELLING_PAGES.filter((page) => !present(page))) {
  errors.push(`${page}.md is gone: drop it from SELLING_PAGES`);
}
const pages = walk(featuresRoot)
  .map((path) => relative(join(repoRoot, 'docs'), path).replace(/\.mdx?$/, ''))
  .concat(SELLING_PAGES.filter(present))
  .sort();
// A scanner that stopped finding the pages would pass on an empty list.
if (pages.length < 80) errors.push(`only ${pages.length} feature pages were read: the walk no longer finds them`);

const manifest = readManifest(join(scriptDir, 'feature-suites.toml'));
const pinned = [];
// `--why` prints, for every entry matched by an anchor, the first test and
// what it touches.
const matched = [];
const settled = settle({
  surfaces: pages,
  covered: () => false,
  manifest,
  kind: 'pages',
  checkSuites: (page, suites) => {
    const anchors = anchorsOf(page);
    const wrong = [];
    for (const entry of suites) {
      const { suite: id, title } = splitPin(entry);
      const file = suiteFile(parent, id);
      if (!file) return `${id} is not a suite name (${SUITE_FORMS})`;
      if (!existsSync(file)) return `${id}: ${relative(parent, file)} does not exist`;
      const tests = testsOf(file);
      if (tests.length === 0) return `${id}: ${relative(parent, file)} holds no test`;
      if (title !== null) {
        if (!tests.some((test) => test.title === title)) return `${entry}: ${relative(parent, file)} holds no test of that title`;
        pinned.push(`pinned: ${page} <- ${entry}`);
      } else {
        const hit = tests
          .map((test) => ({ test, anchor: anchors.find((anchor) => anchor.test(test.text)) }))
          .find(({ anchor }) => anchor);
        if (hit) matched.push(`matched: ${page} <- ${id}#${hit.test.title} (${hit.anchor.name})`);
        else wrong.push(id);
      }
    }
    if (wrong.length === 0) return null;
    if (anchors.length === 0) {
      return `the page names no route, metric, agent subcommand, key or resource kind to match ${wrong.join(', ')} on: name the tests (<suite>#<test title>)`;
    }
    const named = anchors.map((anchor) => anchor.name).join(', ');
    return `no test of ${wrong.join(', ')} touches what the page names (${named}): drop the suite, or name the test that carries the page (<suite>#<test title>)`;
  },
});
errors.push(...settled.errors);

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} feature page(s) not tied to a suite.`);
  process.exit(1);
}
console.log(`Feature pages OK (${pages.length} pages, each named with its suites or its reason).`);
for (const line of pinned) console.log(line);
if (process.argv.includes('--why')) for (const line of matched) console.log(line);
for (const gap of settled.gaps) console.log(`gap: ${gap}`);
console.log(summaryLine('docs/feature-suites', settled));
