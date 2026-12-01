// The tests a suite holds, each with its title and the text it runs, read by
// the gates that tie a page or a matrix row to suites. A suite is named the way
// scripts/feature-suites.toml names it (oss/<name>, agent/<path>,
// enterprise/<name>, enterprise-test/<path>, operator/<lane>/<name>,
// dashboard/<path>, console/<path>).
//
// The text of a test is its own body and the body of every function it calls,
// followed transitively: a function of the suite file or of a library the
// suite's tree holds (bats `lib/*.bash`, the same file's `fn` items for Rust,
// the same file's functions for a spec). A bats test also carries what its
// suite's `setup_file` and `setup` run and the fixtures the suite loads, since
// that is the state it asserts on. Full-line comments are dropped first,
// so a comment naming a route proves nothing.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function suiteFile(parent, id) {
  const parts = id.split('/');
  if (parts[0] === 'oss' && parts.length === 2) {
    return join(parent, 'ebpfsentinel', 'tests', 'integration', 'suites', `${parts[1]}.bats`);
  }
  if (parts[0] === 'agent' && parts.length >= 2) {
    return join(parent, 'ebpfsentinel', `${parts.slice(1).join('/')}.rs`);
  }
  if (parts[0] === 'enterprise' && parts.length === 2) {
    return join(parent, 'ebpfsentinel-enterprise', 'tests', 'integration', 'suites', `${parts[1]}.bats`);
  }
  if (parts[0] === 'enterprise-test' && parts.length >= 2) {
    return join(parent, 'ebpfsentinel-enterprise', `${parts.slice(1).join('/')}.rs`);
  }
  if (parts[0] === 'operator' && parts.length === 3) {
    return join(parent, 'ebpfsentinel-operator', 'tests', parts[1], 'suites', `${parts[2]}.bats`);
  }
  if (parts[0] === 'dashboard' && parts.length >= 2) {
    return join(parent, 'ebpfsentinel-dashboard', 'crates', 'dashboard-server', `${parts.slice(1).join('/')}.rs`);
  }
  if (parts[0] === 'console' && parts.length >= 2) {
    return join(parent, 'ebpfsentinel-dashboard', 'web', 'src', `${parts.slice(1).join('/')}.spec.ts`);
  }
  return null;
}

export const SUITE_FORMS = 'oss/, agent/, enterprise/, enterprise-test/, operator/<lane>/, dashboard/, console/';

const uncommented = (text, marker) =>
  text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith(marker))
    .join('\n');

const word = (name) => new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[$]/g, '\\$')}(?![A-Za-z0-9_])`);

function expand(body, functions) {
  const seen = new Set();
  const parts = [body];
  const pending = [body];
  const patterns = [...functions.keys()].map((name) => [name, word(name)]);
  while (pending.length > 0) {
    const chunk = pending.pop();
    for (const [name, rx] of patterns) {
      if (!seen.has(name) && rx.test(chunk)) {
        seen.add(name);
        parts.push(functions.get(name));
        pending.push(functions.get(name));
      }
    }
  }
  return parts.join('\n');
}

const BASH_FUNC = /^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{?\s*$/;
const BATS_TEST = /^@test\s+(["'])(.*)\1\s*\{\s*$/;

function bashBlocks(text) {
  const tests = [];
  const functions = new Map();
  let current = null;
  for (const line of uncommented(text, '#').split('\n')) {
    const test = line.match(BATS_TEST);
    const func = /^\S/.test(line) ? line.match(BASH_FUNC) : null;
    if (test) {
      current = [];
      tests.push({ title: test[2], lines: current });
    } else if (func) {
      if (!functions.has(func[1])) functions.set(func[1], []);
      current = functions.get(func[1]);
    } else if (/^\}/.test(line)) {
      current = null;
    } else if (current) {
      current.push(line);
    }
  }
  const joined = new Map([...functions].map(([name, lines]) => [name, lines.join('\n')]));
  return { tests: tests.map(({ title, lines }) => ({ title, body: lines.join('\n') })), functions: joined };
}

const libraryCache = new Map();

function bashLibrary(suitePath) {
  const libs = new Set([resolve(dirname(suitePath), '..', 'lib')]);
  for (const match of readFileSync(suitePath, 'utf8').matchAll(/^\s*load\s+["']?([^"'\s]+)["']?/gm)) {
    libs.add(dirname(resolve(dirname(suitePath), match[1])));
  }
  const functions = new Map();
  for (const lib of [...libs].sort()) {
    if (!libraryCache.has(lib)) {
      const found = new Map();
      if (existsSync(lib)) {
        for (const entry of readdirSync(lib).filter((name) => name.endsWith('.bash')).sort()) {
          for (const [name, body] of bashBlocks(readFileSync(join(lib, entry), 'utf8')).functions) {
            found.set(name, `${found.get(name) ?? ''}\n${body}`);
          }
        }
      }
      libraryCache.set(lib, found);
    }
    for (const [name, body] of libraryCache.get(lib)) functions.set(name, `${functions.get(name) ?? ''}\n${body}`);
  }
  return functions;
}

// Rust: every `fn` item of the file, cut at the next item; a test is a `fn`
// under a test attribute, titled by its name.
function rustTests(text) {
  const lines = uncommented(text, '//').split('\n');
  const items = [];
  let pendingTest = false;
  for (const [index, line] of lines.entries()) {
    if (/^\s*#\[(?:[a-z_]+::)?(?:test|rstest)\b/.test(line)) pendingTest = true;
    const fn = line.match(/^\s*(?:pub(?:\([a-z]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/);
    if (fn) {
      items.push({ name: fn[1], start: index, test: pendingTest });
      pendingTest = false;
    }
  }
  // A test inside the module that serves a route tests that route's code:
  // the paths the file routes or documents travel with each of its tests.
  const served = [...text.matchAll(/\.route\(\s*"([^"]+)"|\bpath\s*=\s*"([^"]+)"/g)]
    .map((m) => m[1] ?? m[2])
    .join('\n');
  const functions = new Map();
  const tests = [];
  items.forEach((item, i) => {
    const body = lines.slice(item.start, items[i + 1]?.start ?? lines.length).join('\n');
    if (item.test) tests.push({ title: item.name, body: `${body}\n${served}` });
    else functions.set(item.name, `${functions.get(item.name) ?? ''}\n${body}`);
  });
  return { tests, functions };
}

// A spec: every `it(...)` or `test(...)`, cut at the next one, titled by its
// first string argument; the file's named functions are its helpers.
function specTests(text) {
  const lines = uncommented(text, '//').split('\n');
  const starts = [];
  const functions = new Map();
  let fnStart = null;
  for (const [index, line] of lines.entries()) {
    const test = line.match(/^\s*(?:it|test)\(\s*(['"`])((?:(?!\1).)*)\1/);
    if (test) starts.push({ title: test[2], start: index });
    const fn = line.match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/);
    if (fn) fnStart = { name: fn[1] ?? fn[2], start: index };
    if (fnStart && /^\}/.test(line)) {
      functions.set(fnStart.name, lines.slice(fnStart.start, index + 1).join('\n'));
      fnStart = null;
    }
  }
  const tests = starts.map((test, i) => ({
    title: test.title,
    body: lines.slice(test.start, starts[i + 1]?.start ?? lines.length).join('\n'),
  }));
  return { tests, functions };
}

const testCache = new Map();

// Every test of the suite file, as { title, text }, the text carrying the
// helpers it calls. An empty list when the file holds no test.
export function testsOf(path) {
  if (testCache.has(path)) return testCache.get(path);
  const text = readFileSync(path, 'utf8');
  let read;
  if (path.endsWith('.bats')) {
    const own = bashBlocks(text);
    const functions = bashLibrary(path);
    for (const [name, body] of own.functions) functions.set(name, body);
    // What the suite sets up before its tests, the fixtures it loads
    // included, is part of what every one of its tests runs against.
    const setup = ['setup_file', 'setup']
      .filter((name) => own.functions.has(name))
      .map((name) => expand(own.functions.get(name), functions));
    const fixtures = resolve(dirname(path), '..', 'fixtures');
    for (const match of text.matchAll(/FIXTURES?_DIR\}?"?\/([A-Za-z0-9_.\/-]+)/g)) {
      const fixture = join(fixtures, match[1]);
      if (fixture.startsWith(fixtures) && existsSync(fixture) && statSync(fixture).isFile()) {
        setup.push(uncommented(readFileSync(fixture, 'utf8'), '#'));
      }
    }
    read = {
      tests: own.tests.map(({ title, body }) => ({ title, body: [body, ...setup].join('\n') })),
      functions,
    };
  } else if (path.endsWith('.spec.ts')) {
    read = specTests(text);
  } else {
    read = rustTests(text);
  }
  const tests = read.tests.map(({ title, body }) => ({ title, text: expand(body, read.functions) }));
  testCache.set(path, tests);
  return tests;
}

// `<suite>#<test title>` names one test of a suite.
export function splitPin(entry) {
  const at = entry.indexOf('#');
  return at < 0 ? { suite: entry, title: null } : { suite: entry.slice(0, at), title: entry.slice(at + 1) };
}
