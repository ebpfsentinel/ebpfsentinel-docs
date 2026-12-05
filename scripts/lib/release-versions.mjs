// The documentation versions a reader can pick are the releases the release
// repository declares stable, read from its manifests
// (`ebpfsentinel-release/releases/<release>.yaml`). A snapshot of `docs/` is
// cut for each, and the newest is what the site serves at its root.
//
// Only the top-level `release:` and `status:` keys and each component's `name:`
// and `ref:` are read, so the lines are matched directly rather than through a
// YAML parser: the manifest's own check (`check-release-manifest.py` in the
// release repository) already refuses a manifest whose shape is wrong.

const RELEASE = /^release:\s*["']?([0-9]+(?:\.[0-9]+)*)["']?\s*(?:#.*)?$/;
const STATUS = /^status:\s*["']?([a-z]+)["']?\s*(?:#.*)?$/;
const COMPONENT = /^\s*-\s+name:\s*["']?([A-Za-z0-9._-]+)["']?\s*(?:#.*)?$/;
const REF = /^\s+ref:\s*["']?([0-9a-f]{40})["']?\s*(?:#.*)?$/;

/** The release a manifest declares and its status, or null for a field it lacks. */
export function manifestHeader(text) {
  let release = null;
  let status = null;
  for (const line of text.split(/\r?\n/)) {
    const r = RELEASE.exec(line);
    if (r) release = r[1];
    const s = STATUS.exec(line);
    if (s) status = s[1];
  }
  return { release, status };
}

/** Each component the manifest lists, with the commit it is built from. */
export function componentRefs(text) {
  const refs = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const c = COMPONENT.exec(line);
    if (c) {
      current = c[1];
      continue;
    }
    const r = REF.exec(line);
    if (r && current !== null && !refs.has(current)) refs.set(current, r[1]);
  }
  return refs;
}

/** Orders two releases, newest first: `2026.10.0` comes before `2026.9.3`. */
export function newestFirst(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (right[i] ?? 0) - (left[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The releases a snapshot is owed to: every stable manifest, newest first. */
export function stableReleases(headers) {
  return headers
    .filter((header) => header.status === 'stable' && header.release !== null)
    .map((header) => header.release)
    .sort(newestFirst);
}

/**
 * What stands between the snapshots (`versions.json`) and the stable
 * releases: a snapshot of a release that is not stable, a stable release
 * without a snapshot, or an order the site would serve wrongly (Docusaurus
 * serves the first entry at the root).
 */
export function versionProblems(versions, headers) {
  const problems = [];
  const byRelease = new Map(headers.filter((h) => h.release !== null).map((h) => [h.release, h]));
  const stable = stableReleases(headers);

  for (const version of versions) {
    const header = byRelease.get(version);
    if (header === undefined) {
      problems.push(`${version}: a snapshot exists, but no manifest in ebpfsentinel-release/releases declares this release`);
    } else if (header.status !== 'stable') {
      problems.push(`${version}: a snapshot exists, but its manifest says status ${header.status}; only a stable release is documented on its own`);
    }
  }
  for (const release of stable) {
    if (!versions.includes(release)) {
      problems.push(`${release}: the release is stable and has no snapshot; run npm run version:cut -- ${release} with the siblings at its manifest refs`);
    }
  }
  const ordered = [...versions].sort(newestFirst);
  if (ordered.join(' ') !== versions.join(' ')) {
    problems.push(`versions.json lists ${versions.join(', ')}; the site serves its first entry, so it must read ${ordered.join(', ')}`);
  }
  return problems;
}
