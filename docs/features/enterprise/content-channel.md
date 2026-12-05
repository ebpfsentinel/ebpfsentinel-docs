# Content Channel

> **Edition: Professional and above** | licence feature `content-channel`

## Overview

A subscription does not only unlock code: it delivers content. Detection rules,
data patterns, client fingerprints, provider definitions, trained models,
the offsets of stripped TLS builds and exploit mitigations all change faster than a release does, and an estate that upgrades once a quarter
should still be detecting what appeared last week.

The channel carries nine typed content sets in one versioned bundle, each set
carrying its own version, its own provenance and the oldest agent version that
can read it. Every bundle is signed, and the agent verifies the signature before
a single file is applied, because content that arrives over the wire and changes
what the agent matches on is a remote code path in all but name.

Content is included with every paid plan from Professional upward. It is not an
add-on, there is no per-set price, and there is no metered unit: the only thing
the channel measures is what was fetched and when.

## What the Channel Delivers

| Set | Identifier | What it carries | Read by |
|-----|-----------|-----------------|---------|
| IDS rules | `ids-rules` | Signature patterns the intrusion detection engine matches, with severity and classification | `ids`: the IDS engine, the delivered rules added to every configuration reload and a moved set triggering one |
| DLP patterns | `dlp-patterns` | Regular expressions and validators for structured secrets and personal data | `dlp`: Enterprise DLP, recompiled once under one write and handed to the capture path |
| JA4 fingerprints | `ja4-fingerprints` | Known client TLS fingerprints (JA4), with the software each one belongs to; JA3 and JA3S are matched through IDS keywords rather than delivered here | `tls-intelligence`: the TLS intelligence threat database, the delivered entries replaced in one write |
| AI providers | `ai-providers` | Hostnames, API shapes and model names of AI services, for the AI security module | `ai-security`: the AI security provider list, the delivered entries replaced in one write |
| ML models | `ml-models` | The base anomaly model as an ONNX graph, with the model card that states what it was measured to detect. Explained in [ML Anomaly Detection](ml-detection.md#the-delivered-base-model) | `ml-detection`: adopted as the base model when its set moves |
| TLS offsets | `tls-offsets` | The send and receive offsets of stripped TLS builds, keyed by build id, each one proven on the exact image it names. Explained in [Enterprise DLP](dlp.md#the-offset-catalogue) | `extended-tls-probes`: the offset catalogue, reread on every scan pass |
| Host rule profiles | `host-rules` | The host rule library: rules grouped under the profile names an operator picks, `web-server`, `database` and `kubernetes-node`, each rule in shadow. Explained in [Host rules](../../configuration/host-rules.md#profiles) | `host-rules`: the named profiles, composed with the written rules when the set moves |
| File watch profiles | `file-profiles` | Paths the file watch follows, grouped under `debian`, `rhel`, `alpine`, `talos` and `kubernetes-node`. Explained in [File watch](../../configuration/file-watch.md#profiles) | `file-watch`: the file watch and write refusal, composed with the declared paths when the set moves |
| Exploit mitigations | `mitigations` | Host rules that refuse the one act a public exploit of a flaw on the known exploited list depends on, each offered only on the nodes where a scanner found the flaw. Explained in [Exploit Mitigations](exploit-mitigations.md) | `exploit-mitigations`: held in shadow on the nodes carrying the flaw until you put one in force |

Every kind has exactly one reader, named in the last column as the status
reports it. A set is written to disk first and read by its engine afterwards, and
the two are separate acts: the engine can refuse what was written, in which case
it keeps the version it held, and a set whose engine is not licensed or not
configured on this agent is written and never read. The status says which, per
kind, rather than reporting a version nothing matches on.

### What Is Published Today

Nothing yet. The agent reads all nine kinds, verifies and applies a bundle, and
rolls a set back, but no signed bundle has been published, so an agent today runs
on what ships in its image and on what you load yourself. Five kinds have a
source the first bundles will be cut from: `ids-rules`, `dlp-patterns`,
`ai-providers`, `ml-models` and `mitigations`. The other four have no publisher yet:
`ja4-fingerprints` has no source whose licence allows redistributing it,
`tls-offsets` waits on each image being probed, and `host-rules` and
`file-profiles` ship in the image rather than as content. The outputs further
down this page show what an agent prints once bundles exist; the versions and
counts in them are examples.

A set the licence does not entitle is not served, and a set this build is too
old to read is skipped rather than applied: the agent keeps what it already has
and says so. Nothing in the bundle is executable and nothing in it is a
configuration change: a bundle can never turn a module on, change an
enforcement mode, or name a destination the agent will talk to.

## Bundle Layout

A bundle is a directory, which is also what the tarball expands to:

```text
ebpfsentinel-content-<bundle version>/
├── content-manifest.json
├── content-manifest.sig
├── content-manifest.cosign.bundle
└── content/
    ├── ids-rules/rules.json
    ├── dlp-patterns/patterns.json
    ├── ja4-fingerprints/fingerprints.json
    ├── ai-providers/providers.json
    ├── ml-models/base-model.onnx
    ├── ml-models/model-card.json
    ├── tls-offsets/offsets.json
    ├── host-rules/library.json
    └── file-profiles/library.json
```

Three rules hold the layout together and each one is enforced rather than
documented:

1. Every file under `content/` is listed in the manifest, and every file the
   manifest lists exists under `content/`. A bundle where the two disagree in
   either direction is refused whole.
2. A set's files live under `content/<set identifier>/` and nowhere else. A path
   that is absolute, that climbs with `..`, that carries a backslash or that
   names a different set is refused before anything is read.
3. The signature covers `content-manifest.json` byte for byte, and the manifest
   covers every file by SHA-256. There is no per-file signature to get out of
   step with the manifest, and no file outside the manifest's reach.
4. Both signature files are present or the bundle is refused.
   `content-manifest.sig` is the pair the agent verifies and
   `content-manifest.cosign.bundle` is the one a person verifies; neither is
   optional and neither stands in for the other.

## The Manifest

```json
{
  "schema": "ebpfsentinel.content/v1",
  "bundle_version": 142,
  "published_at": "2026-10-19T09:00:00Z",
  "sets": [
    {
      "kind": "ids-rules",
      "version": 118,
      "published_at": "2026-10-18T22:14:00Z",
      "minimum_agent_version": "1.4.0",
      "entries": 1842,
      "provenance": {
        "origin": "ebpfsentinel-research",
        "licence": "CC-BY-4.0",
        "revision": "9f2c1ab"
      },
      "files": [
        {
          "path": "content/ids-rules/rules.json",
          "sha256": "4f1c8a0e2d7b6594a3c1e8f0b2d4a6c8e0f2a4b6c8d0e2f4a6b8c0d2e4f60718",
          "bytes": 482913
        }
      ]
    }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `schema` | `ebpfsentinel.content/v1`. A build that does not know the schema refuses the bundle rather than guessing which fields it recognises. |
| `bundle_version` | Monotonic counter for the bundle as a whole. An agent holding a higher one refuses a lower one. |
| `published_at` | When the bundle was cut, RFC 3339 in UTC. Shown to an operator, never used as a freshness gate on its own. |
| `sets[].kind` | One of the nine identifiers above. A kind this build does not know is ignored, so adding a tenth set does not break an older agent. A kind appearing twice refuses the bundle. |
| `sets[].version` | Monotonic counter for that set alone. Sets move at their own pace, which is the point of versioning them separately. |
| `sets[].minimum_agent_version` | The oldest agent that can read this set, `major.minor.patch`. An older agent skips the set and keeps the version it has. |
| `sets[].entries` | How many rules, patterns, fingerprints, providers or models the set holds. An operator's number, not a checksum. |
| `sets[].provenance` | Where the content came from: `origin`, `licence`, `revision`, and an optional `note`. Published so a regulated estate can say what it is matching on and under what terms. |
| `sets[].files` | Every file in the set, with its path, its SHA-256 and its length in bytes. |

Unknown fields anywhere in the manifest are refused rather than ignored, so a
field somebody meant to be read cannot be silently dropped by a typo.

## The Signature

`content-manifest.sig` holds three base64 lines and nothing else:

```text
<the manifest bytes>
<Ed25519 signature>
<ML-DSA-65 signature>
```

Both signatures cover the same bytes, and both must verify. Ed25519 is what
verifies today; ML-DSA-65 is a post-quantum signature carried beside it so a
bundle signed now is still verifiable when the first one is no longer trusted.
This is the same envelope the measurements manifest and the offline licence
bundle use, verified by the same code in the same crate, because a second
implementation is a key that verifies in one place and not the other.

The public halves of the content signing pair are published in the release
repository under `policy/keys`, attached to every release and installed into
every Enterprise tarball. They are compiled into the agent at build time, so an
agent with no route to anywhere still verifies, and the keys never travel beside
the document they verify. The portal serves bundles and signs nothing.

### Verifying a Bundle by Hand

The agent's own check is one command and needs no network:

```bash
ebpfsentinel-enterprise-agent content import \
  --bundle /var/lib/ebpfsentinel/content/incoming \
  --verify-only
```

```text
Bundle version 142 verified; nothing was changed
```

Both signatures, the manifest, every digest and every length are checked before
that line is printed, and a refusal names what was wrong rather than saying the
bundle is invalid. Without `--verify-only` the same run applies what it verified
and says what happened to each set:

```text
Bundle version 142 verified
ids-rules: applied version 118
dlp-patterns: applied version 64
ml-models: left alone (agent_too_old)
ai-providers: left alone (already_in_force)
```

The licence tool verifies the same bundle without running an agent, and it is
the same library doing the checking:

```bash
ebpfsentinel-license verify-content \
  --bundle         ./ebpfsentinel-content-142 \
  --public-key     content-signing-ed25519.pub \
  --pq-public-key  content-signing-mldsa.pub
```

To do it with nothing but `openssl`, `base64` and `python3`:

```bash
cd ebpfsentinel-content-142

# 1. The signature file's first line is the manifest that was signed.
head -n 1 content-manifest.sig | base64 -d > signed-manifest.json
cmp signed-manifest.json content-manifest.json   # must be identical

# 2. The published key is a raw Ed25519 public key rather than a PEM file, so
#    wrap it: the twelve-byte prefix is the SPKI header for Ed25519 and is the
#    same for every key of that type.
{
  echo "-----BEGIN PUBLIC KEY-----"
  printf 'MCowBQYDK2VwAyEA%s\n' "$(cat content-signing-ed25519.pub)"
  echo "-----END PUBLIC KEY-----"
} > content-signing-ed25519.pem

# 3. The second line is the Ed25519 signature over those bytes.
sed -n '2p' content-manifest.sig | base64 -d > manifest.ed25519.sig
openssl pkeyutl -verify \
  -pubin -inkey content-signing-ed25519.pem \
  -rawin -in content-manifest.json \
  -sigfile manifest.ed25519.sig

# 4. Every file the manifest lists hashes to what the manifest says.
python3 - <<'PY'
import hashlib, json, pathlib
manifest = json.loads(pathlib.Path("content-manifest.json").read_text())
for content_set in manifest["sets"]:
    for entry in content_set["files"]:
        data = pathlib.Path(entry["path"]).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        state = "OK" if digest == entry["sha256"] and len(data) == entry["bytes"] else "MISMATCH"
        print(f"{state} {entry['path']}")
PY
```

Step 4 is not optional ceremony: the signature covers the manifest, and the
manifest is what covers the files. Checking the signature and not the digests
proves the list was not altered and says nothing about what is beside it. The
agent checks both directions, and so should a hand check - a file listed and
absent, and a file present and unlisted.

The ML-DSA-65 signature has no `openssl` equivalent on most distributions yet,
which is why `verify-content` or the agent's own `--verify-only` run is the
check that covers both, and why a hand check with `openssl` alone is half of
one. Every bundle also carries `content-manifest.cosign.bundle`, a keyless
signature over the same manifest bytes, for an estate that already verifies our
releases with `cosign`:

```bash
VERSION=$(jq -r .bundle_version content-manifest.json)

cosign verify-blob \
  --bundle content-manifest.cosign.bundle \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity "https://github.com/ebpfsentinel/ebpfsentinel-release/.github/workflows/publish-content.yml@refs/tags/content-v${VERSION}" \
  --certificate-github-workflow-repository ebpfsentinel/ebpfsentinel-release \
  content-manifest.json
```

The identity is exact on purpose: one workflow, in the public release
repository, on the protected tag `content-v<N>` that names the bundle's own
version, signs every bundle. A pattern that accepted any repository or any ref
would accept a manifest signed by a workflow of the same name somewhere it was
never reviewed. `policy/verify.sh content <bundle directory>` in
the release repository runs the same check.

That one needs a network, a transparency log and a clock you trust, which is
exactly why it is not what the agent relies on.

### What the Agent Checks and What You Check

The split is worth being precise about, because the two halves answer different
questions and only one of them is checkable without a network.

| | `content-manifest.sig` | `content-manifest.cosign.bundle` |
|---|---|---|
| Answers | was this signed with a key this agent carries | who asked for the signature |
| Checked by | the agent, on every fetch and every import | a person, with `cosign` |
| Needs | nothing - the keys are compiled in | a network, Fulcio, a transparency log, a trusted clock |
| If absent | the bundle is refused | the bundle is refused |

The agent refuses a bundle whose keyless half is missing, empty or not a cosign
bundle, and it does not pretend to verify it: a certificate chain, a signed
certificate timestamp and a transparency-log entry are not things an enclave can
check. What it does instead is keep the pair a person needs. The manifest and
the keyless bundle that were in force are written to
`<content directory>/attestation/`, so the check below runs against what the
machine is actually using rather than against whatever is still in a download
directory:

```bash
cd /var/lib/ebpfsentinel/content/attestation
VERSION=$(jq -r .bundle_version content-manifest.json)

cosign verify-blob \
  --bundle content-manifest.cosign.bundle \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity "https://github.com/ebpfsentinel/ebpfsentinel-release/.github/workflows/publish-content.yml@refs/tags/content-v${VERSION}" \
  --certificate-github-workflow-repository ebpfsentinel/ebpfsentinel-release \
  content-manifest.json
```

The agent also records the digest of the keyless bundle it was handed, and
prints it in `content status` and serves it at `GET /api/v1/content/status`, so
the file in `attestation/` can be matched to the bundle a fleet reports without
opening it.

## The Five Refusals

Verification is a gate, not a report. Each refusal is counted under its own
label and raises an alert, and in every case the content already on disk stays
exactly as it was.

| Refusal | Label | When |
|---------|-------|------|
| Unsigned or unverifiable bundle | `signature_invalid` | `content-manifest.sig` is missing, malformed, or either signature fails against the compiled-in keys |
| Identity outside the allow-list | `unknown_signing_key` | The envelope verifies against no key this build trusts, which is what a bundle signed by somebody else looks like |
| Manifest and contents disagree | `contents_mismatch` | A listed file is missing, a file under `content/` is unlisted, a digest differs, or a length differs |
| A set moving backwards | `version_regression` | The bundle version or any set version is lower than the one already applied |
| No keyless half | `attestation_missing` | `content-manifest.cosign.bundle` is missing, empty, or is not a cosign bundle |

Three more refusals exist for the same reason and are counted the same way:
`unsupported_schema` for a schema this build does not know, `malformed_manifest`
for a manifest that is not the document it claims to be, and `unsafe_path` for a
file path that tries to leave the bundle.

## How the Agent Fetches

The agent fetches from the portal and from nowhere else. There is no
configurable content URL, because a content source somebody can point somewhere
else is the whole attack.

```yaml
enterprise:
  portal:
    enabled: true          # content is fetched from the portal the agent is enrolled with
    base_url: https://portal.ebpfsentinel.io
    join_secret_file: /etc/ebpfsentinel/portal-join-secret
  content:
    enabled: true
    interval_seconds: 21600
    directory: /var/lib/ebpfsentinel/content
```

The portal address and the per-agent credential come from the
`enterprise.portal` section: the content channel is the same relationship as the
heartbeat and does not open a second one. The interval is clamped to the same
floor and ceiling the portal reporting uses, and the first fetch of each cycle
is spread over a share of the interval using a stable hash of the agent's own
identifier, so a cluster restarting in lockstep does not land on one second.

A fetch that fails changes nothing: the current content stays applied, a counter
rises under the reason that failed, an alert fires, and the next attempt waits
on a backoff that grows to fifteen minutes. A refusal that is not worth
retrying, such as a bundle this build cannot read, waits the full backoff rather
than hammering the portal for a document that will not improve.

A verified set is applied atomically and one set at a time. Each set is written
into a new directory beside the live one and swapped in by rename, so there is
no moment when half a rule file is in force. The previous version of each set is
kept, so a rollback is one command and needs no redeploy:

```bash
ebpfsentinel-enterprise-agent content rollback --set ids-rules
```

The agent reports what it holds in its own status, which is also what the portal
shows the customer:

```bash
ebpfsentinel-enterprise-agent content status
```

```text
Content
=======
Directory:      /var/lib/ebpfsentinel/content
Bundle version: 142
Attestation:    9f2c4ab1d0e7...  kept in /var/lib/ebpfsentinel/content/attestation for cosign
ids-rules: version 118 published 2026-10-18T22:14:00Z (1842 entries, rollback to 117)
dlp-patterns: version 64 published 2026-10-17T11:02:00Z (312 entries, rollback to 63)
ai-providers: version 22 published 2026-10-11T08:40:00Z (48 entries, rollback to none kept)
ml-models: version 7 published 2026-10-11T08:40:00Z (3 entries, rollback to 6, pinned)
```

### Holding a Set Where It Is

A rollback steps one set back once; the next bundle carrying a newer version of
that set would put it forward again. To keep a set at the version in force while
somebody looks at a newer one, pin it:

```bash
ebpfsentinel-enterprise-agent content pin --set ml-models
ebpfsentinel-enterprise-agent content unpin --set ml-models
```

A pinned set is left alone by every bundle, fetched or imported, and the import
report names it as skipped with the reason `pinned`; the other sets keep moving.
A rollback of a pinned set moves the pin with it, so the set stays at the version
it was rolled back to. `unpin` releases it, and the next bundle carrying a newer
version applies as usual. Pinning a set that holds nothing is refused, because
there is no version to hold.

The same figures are served over the API at `GET /api/v1/content/status`, which
is what a dashboard reads. Beside the sets on disk, its `kinds` list carries one
entry per kind this agent knows: the `consumer` that reads it, whether that
engine is `reading` on this agent, the `written_version` on disk, the
`in_force_version` the engine holds, and the `last_refusal` with its reason when
the engine turned a set down. `in_force_version` trails `written_version` until
the engine's next pass, and stays behind it when the engine refused the set. The
`ebpfsentinel_ent_content_set_version` gauge reports the version the engine
holds, not the one written, and a refusal is counted under
`ebpfsentinel_ent_content_skipped_total` with the reason `reader_refused`.

The portal shows the customer the other side of the same question: which versions are published, and how much of their own
estate is on them.

## Across an Air Gap

An air-gapped estate gets the same content through the same verification path.
The content channel's outbound purpose is refused in air-gap mode, exactly as
portal reporting is, and the bundle arrives as a file somebody carries:

```bash
# Outside the enclave, signed in by a member of the organisation. The export
# needs a recent authentication, and it is recorded in the audit log.
curl -b portal-session.txt \
  -o ebpfsentinel-content-142.json \
  https://portal.ebpfsentinel.io/api/v1/organisations/$ORG/content/bundle

# Inside the enclave. The same command the online channel runs underneath, and
# it takes either the exported file or an unpacked bundle directory.
ebpfsentinel-enterprise-agent content import \
  --bundle ebpfsentinel-content-142.json
```

The export is the bundle rather than a rendering of it: both signature files
verbatim, and every file of the bundle with its bytes, which is what makes the
import on the other side the same verification rather than a second one. Nothing
is re-signed to cross the gap, and the portal has no key with which it could be.
The keyless half crosses the gap for the same reason everything else does: an
enclave cannot verify it on the day it imports, but somebody who later asks who
published the rules a machine is running needs the file, and after the gap there
is nowhere to go and get it.

The import runs the same verification the online fetch runs, against the same
compiled-in keys, with the same five refusals. There is one verification path
and two transports, which is the only way the offline estate can be told its
content is as trustworthy as anybody else's.

What the gap costs is the lag, and the honest figure is this: content applied
offline is as old as the last bundle somebody carried in. A bundle fetched from
the portal the day it is published and imported the same day is a day behind an
online estate; a bundle carried in monthly is a month behind, and during that
month the agent is matching on content that does not know about anything
published since. The agent does not pretend otherwise: each set's version and
publication date are in `content status`, so the age of what is in force can be
read on the inside at any time. No alert is raised when a set grows old: the
age is read, not watched, and an estate that wants a ceiling alerts on that
date itself.

## The API

The routes are mounted only where the configuration carries an enabled
`content` block, and all of them work on this machine's own content directory. None
of them takes a URL: the address and the credential come from the `portal` block,
and a route that accepted an address would be a way to hand an agent a bundle
from somewhere nobody signed.

| Method | Path | Command | Role | Description |
|--------|------|---------|------|-------------|
| `GET` | `/api/v1/content/status` | `content status` | viewer | The versions in force, with each set's publication date, entry count, rollback target and whether it is pinned; the bundle version, the attestation digest, the last fetch and the last failure, and the number of consecutive fetch failures; and per kind the engine reading it, whether it reads on this agent, the version written, the version it holds and its last refusal. |
| `POST` | `/api/v1/content/import` | `content import` | operator | Verify a bundle in a local directory and put it in force. Takes `{ "bundle_dir": "...", "verify_only": false }`. |
| `POST` | `/api/v1/content/rollback` | `content rollback` | operator | Put one set back to the version it replaced. Takes `{ "set": "ids-rules" }`. A pinned set stays pinned, at the version it went back to. |
| `POST` | `/api/v1/content/pin` | `content pin` | operator | Hold one set at the version in force until it is released. Takes `{ "set": "ml-models" }`. `400` if nothing of that set is applied. |
| `POST` | `/api/v1/content/unpin` | `content unpin` | operator | Release a pinned set. Takes `{ "set": "ml-models" }`. `400` if the set is not pinned. |

A refused bundle answers `400` and changes nothing on the machine. A verified one
answers `200` and says what became of each set, because a bundle is nine
decisions rather than one: sets that were applied, and sets left alone because
this build is too old to read them or because what is in force is already as new.

The same routes are what the command line runs underneath, so an air-gapped
estate that exposes no API still has every one of them.

## What the Portal Shows

A customer with an entitled subscription sees, per environment, which sets their
plan entitles, the version of each one, and when each was last published. Those
numbers come from the bundle manifest the portal serves rather than from a
second table, so a figure on the screen and a figure in a signed manifest cannot
drift apart.

A subscription that is closed is served nothing: not a stale bundle, not a
manifest, not a list of versions. The channel answers a closed subscription the
way it answers an unknown credential.

## Related

- [Air-Gap Mode](./airgap.md) for the enclave workflow and the licence crossing it
- [License Management](./license.md) for how entitlement is read
- [Fleet Management](./fleet-management.md) for the portal relationship the channel shares
