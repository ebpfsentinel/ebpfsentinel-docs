import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  componentRefs,
  manifestHeader,
  newestFirst,
  stableReleases,
  versionProblems,
} from './release-versions.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

const MANIFEST = `# Release coordination manifest
schema: ebpfsentinel.release/v1
release: "2026.6.1"
date: "2026-06-30"
status: stable # rc | stable | yanked

components:
  - name: ebpfsentinel
    repo: ebpfsentinel/ebpfsentinel
    version: "2026.6.1"
    ref: "${SHA_A}" # git rev-parse origin/main
    binaries:
      - name: ebpfsentinel-agent
        tarball: "ebpfsentinel-{version}-linux-{arch}.tar.gz"
  - name: ebpfsentinel-operator
    repo: ebpfsentinel/ebpfsentinel-operator
    ref: "${SHA_B}"
`;

describe('reading a release manifest', () => {
  it('reads the release and its status, past a trailing comment', () => {
    assert.deepEqual(manifestHeader(MANIFEST), { release: '2026.6.1', status: 'stable' });
  });

  it('returns null for a field the manifest lacks', () => {
    assert.deepEqual(manifestHeader('schema: x\n'), { release: null, status: null });
  });

  it('ties each component to its ref, ignoring the names of its binaries', () => {
    const refs = componentRefs(MANIFEST);
    assert.deepEqual([...refs.entries()], [
      ['ebpfsentinel', SHA_A],
      ['ebpfsentinel-operator', SHA_B],
    ]);
  });
});

describe('ordering releases', () => {
  it('compares each part as a number, newest first', () => {
    assert.deepEqual(['2026.9.3', '2026.10.0', '2025.12.9'].sort(newestFirst), [
      '2026.10.0',
      '2026.9.3',
      '2025.12.9',
    ]);
  });

  it('keeps only stable releases', () => {
    const headers = [
      { release: '2026.6.1', status: 'stable' },
      { release: '2026.7.0', status: 'rc' },
      { release: '2026.5.0', status: 'yanked' },
      { release: '2026.8.0', status: 'stable' },
    ];
    assert.deepEqual(stableReleases(headers), ['2026.8.0', '2026.6.1']);
  });
});

describe('holding the snapshots to the stable releases', () => {
  const headers = [
    { release: '2026.6.1', status: 'stable' },
    { release: '2026.8.0', status: 'stable' },
    { release: '2026.9.0', status: 'rc' },
  ];

  it('passes when every stable release has a snapshot, newest first', () => {
    assert.deepEqual(versionProblems(['2026.8.0', '2026.6.1'], headers), []);
  });

  it('passes with no snapshot and no stable release', () => {
    assert.deepEqual(versionProblems([], [{ release: '2026.9.0', status: 'rc' }]), []);
  });

  it('names a stable release without a snapshot', () => {
    const problems = versionProblems(['2026.6.1'], headers);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^2026\.8\.0: the release is stable and has no snapshot/);
  });

  it('names a snapshot of a release that is not stable or not declared', () => {
    const problems = versionProblems(['2026.9.0', '2026.8.0', '2026.6.1', '2026.1.0'], [
      ...headers,
    ]);
    assert.ok(problems.some((p) => p.startsWith('2026.9.0: a snapshot exists, but its manifest says status rc')));
    assert.ok(problems.some((p) => p.startsWith('2026.1.0: a snapshot exists, but no manifest')));
  });

  it('names an order that would serve an older release at the root', () => {
    const problems = versionProblems(['2026.6.1', '2026.8.0'], headers);
    assert.deepEqual(problems, [
      'versions.json lists 2026.6.1, 2026.8.0; the site serves its first entry, so it must read 2026.8.0, 2026.6.1',
    ]);
  });
});
