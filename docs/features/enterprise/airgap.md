# Air-Gap Mode

> **Edition: Critical** | licence feature `air-gap`

## Overview

Offline operation for environments without internet access. Threat intelligence feeds are packaged into signed bundles with per-file SHA-256 checksums, transferred via USB or file copy, and imported into air-gapped agents with dual Ed25519 + ML-DSA-65 signature verification, integrity validation, and path traversal protection.

## What Air-Gap Mode Refuses

Turning air-gap mode on does more than change a status field: the agent decides
once at startup that it is air-gapped and every component that would reach out
for a refused purpose asks that decision before it opens a socket. A refused
attempt never reaches the network layer.

The line the agent draws is between a destination **we** chose and a destination
**you** chose:

| Purpose | Air-gap | Why |
|---------|---------|-----|
| `threat-intel-feed-download` | **Refused** | Reaches a public feed provider. Import a signed bundle instead. |
| `portal-reporting` | **Refused** | Reaches the vendor. Entitlement is measured from the offline licence. |
| `content-channel` | **Refused** | Reaches the vendor. Import a signed content bundle instead. |
| `siem-export` | Permitted | The collector is the one named in your configuration. |
| `compliance-delivery` | Permitted | The webhook or SMTP host is the one named in your configuration. |
| `federation-peer` | Permitted | Another cluster in your own federation. |
| `response-webhook` | Permitted | The endpoint an automated response action names. |
| `threat-intel-platform` | Permitted | The TAXII collection or MISP instance your configuration names. |
| `local-agent` | Permitted | The command line reaching the agent on this machine's loopback address, as `stop` does. |
| `key-custody` | Permitted | The OpenBao or Vault Transit service `key_custody` names, inside your network. |

The loops the agent inherits from the community edition are asked the same way:

- The threat intelligence feeds under `threatintel.feeds` are
  `threat-intel-feed-download`: each download is refused and counted, so the
  feed stays listed and loads nothing. The CrowdSec local API under
  `threatintel.crowdsec` is a host the estate runs and is still read.
- The DNS blocklist feeds under `dns.blocklist.feeds` are
  `threat-intel-feed-download` too: their fetcher is not started, and the
  refusal is counted once.
- The anonymous installation heartbeat posts to our collector, so it is
  `portal-reporting`: it is not started, whatever `telemetry.enabled` says.
- Domain reputation reads the agent's own DNS resolutions and downloads
  nothing.
- The GeoIP database download and URL aliases fetch from the address the
  configuration names and are not refused. In an enclave, give GeoIP a `file`
  source and point aliases at a host inside it.

A permitted purpose is not a promise that the host is reachable: a SIEM
collector sitting outside the enclave fails the way any unreachable host does.
What air-gap guarantees is that the refused purposes are not attempted at
all, whatever URL the configuration carries.

On startup the agent states what it enforces rather than what it hopes:

```text
INFO  Air-gap mode ENABLED - threat-intel feed downloads and vendor portal
      reporting are refused; destinations named in this configuration stay
      reachable
WARN  feature="threat-intel-feed-download (import a signed bundle instead)"
      Air-gap: outbound connections for this purpose are refused
WARN  feature="portal-reporting (entitlement is measured from the offline licence)"
      Air-gap: outbound connections for this purpose are refused
```

Every refusal is counted per purpose and reported on
`GET /api/v1/airgap/status`, so an operator can tell a deployment that never
tried to reach out from one that is trying and being stopped.

## License Activation Across the Gap

Air-gap mode is itself gated on a license carrying the `air-gap` feature, and
that license reaches a host with no route to the vendor the same way the feed
bundles do: as a file somebody carries. Four commands do it, two on each side of
the gap. Nothing in this workflow opens a socket.

**1. On the air-gapped agent, write the request.**

```bash
ebpfsentinel-enterprise-agent generate-request \
  --features advanced-dlp,ml-detection \
  --output-file request.json
```

The file carries the machine fingerprint, the agent version and the features
asked for. `fingerprint --output-file` writes a different file - the fingerprint and
the three values it is computed from, with no features - which is a report for a
support ticket and is refused by step 3.

**2. Carry `request.json` to a connected workstation.**

**3. On the workstation, sign the activation.**

```bash
ebpfsentinel-license activate \
  --signing-key license-signing.key \
  --pq-signing-key license-signing-pq.key \
  --request request.json \
  --org "Acme Corp" \
  --expires 2027-01-01 \
  --max-agents 50 \
  --max-cores-per-agent 32 \
  --output activation.key
```

The features are read out of the request and the terms out of the flags, so the
sale is what the vendor typed and the machine is what the agent asked for. The
activation is bound to that one fingerprint, and it is dual-signed: both the
Ed25519 and the ML-DSA-65 signing keys are required.

**4. Carry `activation.key` back and install it.**

```bash
ebpfsentinel-enterprise-agent import-activation activation.key \
  --install-path /etc/ebpfsentinel/license.key
```

The agent validates before it installs: three lines in the envelope, both
signatures against the public keys built into the binary, the fingerprint bound
to this machine and the size band covering it. A refusal names the four causes
and exits non-zero; nothing is written. Restart the agent, or point it at the
installed path with `--license` or `enterprise.license_path`.

Every flag of the three agent commands is in the
[CLI reference](../../cli-reference/index.md#enterprise-agent-commands), and the
signing side in [Enterprise License System](license.md).

## Bundle Format

A bundle is a directory containing:

| File | Description |
|------|-------------|
| `manifest.json` | Bundle manifest with feed metadata and checksums |
| `manifest.sig` | Three base64 lines: the exact bytes of `manifest.json`, an Ed25519 signature over them, an ML-DSA-65 signature over them - the envelope a licence is delivered in |
| `feeds/` | Directory containing feed data files |

Both signatures are made with the licence signing pair and checked against the
licence public keys built into the agent, so there is no key to configure. An
agent refuses a `manifest.sig` that carries only one signature, either signature
invalid, a single raw Ed25519 signature as older bundles carried, or a
`manifest.json` that differs by one byte from the payload that was signed.

### Manifest

```json
{
  "version": "1.0",
  "created_at_ms": 1709913600000,
  "checksum_algorithm": "sha256",
  "feeds": [
    {
      "id": "abuse-ch-urlhaus",
      "filename": "feeds/abuse-ch.csv",
      "checksum": "a1b2c3...",
      "format": "csv",
      "ioc_count": 5000,
      "last_updated_ms": 1709900000000
    }
  ]
}
```

Supported feed formats: `csv`, `json`, `stix`.

### Manifest Validation

`validate_manifest()` enforces:

- Version is `"1.0"`
- Algorithm is `"sha256"`
- At least one feed
- No empty fields (id, filename, checksum)
- No duplicate feed IDs
- **Path traversal protection**: rejects `".."`, `"/"`, `"\\"` in filenames

## Export Workflow

On a connected workstation, download feeds and package into a signed bundle:

```bash
ebpfsentinel-license feed-export \
  --sources sources.txt \
  --output /path/to/bundle \
  --signing-key license-signing.key \
  --pq-signing-key license-signing-pq.key
```

Both keys are required: a bundle is always dual-signed.

### Export Steps

1. Create output directory and `feeds/` subdirectory
2. For each feed source: download from URL (120s timeout)
3. Compute SHA-256 checksum per file
4. Write feed data to `feeds/{id}.{format}`
5. Count IOCs (format-aware heuristic):
   - JSON/STIX: parse as JSON array, count elements or lines
   - CSV/text: count non-empty, non-comment lines
6. Build and validate manifest
7. Serialize manifest to JSON
8. Sign the manifest bytes with the Ed25519 and the ML-DSA-65 key
9. Write `manifest.sig` (the three-line envelope)

### Signing a Bundle Built Elsewhere

A bundle assembled by other tooling (a mirror of an internal feed, a manifest
written by hand) is signed in place. `feed-sign` validates `<bundle>/manifest.json`
as the importer would, then writes `<bundle>/manifest.sig` over its exact bytes:

```bash
ebpfsentinel-license feed-sign \
  --bundle /path/to/bundle \
  --signing-key license-signing.key \
  --pq-signing-key license-signing-pq.key
```

Edit nothing in `manifest.json` after signing: the agent compares it byte for byte
with the signed payload.

## Import Workflow

On the air-gapped agent, import and verify the bundle. A feed bundle is imported
through the agent's own API or picked up by auto-import; the license half of the
gap is the four commands above, and neither reaches the other's files.

### Import Steps

1. Read `manifest.json` from bundle directory
2. Read `manifest.sig` (the three-line envelope)
3. **Verify both the Ed25519 and the ML-DSA-65 signature** against the built-in
   licence public keys, and that the signed payload is `manifest.json` byte for
   byte; any failure answers 400 and nothing is imported
4. Parse and validate manifest (version, algorithm, feeds, path traversal)
5. **Idempotency check**: reject if bundle `(version, created_at_ms)` already imported
6. Canonicalize bundle directory path
7. For each feed:
   - Verify resolved path is within bundle directory (path traversal protection)
   - Read feed file
   - **Verify SHA-256 checksum** against manifest
   - Warn if `ioc_count == 0`
8. **Load the verified feeds** into the threat intel engine, which answers how many
   indicators it accepted
9. Record bundle as imported, update `last_import_ms`
10. Check feed freshness (optional warnings)

The load happens before the bundle is recorded as imported. A bundle whose contents
the engine refused is therefore still importable: the operator fixes whatever refused
it and carries the same bundle back in, rather than being told it has already been
imported while nothing was ever enforced on.

### API Import

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://127.0.0.1:8444/api/v1/airgap/import \
  -H 'Content-Type: application/json' \
  -d '{"bundle_dir": "/path/to/bundle"}'
```

Response:

```json
{
  "status": "ok",
  "bundle_version": "1.0",
  "feeds_imported": 3,
  "iocs_loaded": 15000,
  "skipped_feeds": 0,
  "warnings": []
}
```

Duplicate bundles return `{"status": "skipped"}` (200, not an error).

### Auto-Import

When `auto_import: true`, the agent scans `bundle_dir` for bundles on startup and imports them automatically.

## Freshness Checking

Bundles have a maximum age to prevent stale threat intelligence:

- Default: **7 days**, counted per feed rather than from the bundle as a whole
- Check per-feed `last_updated_ms` against `max_age_days`
- Returns warnings (not errors) for stale feeds, on import and on the check
  below; nothing re-checks a feed once it is imported
- `max_age_days` on the check is optional and defaults to the configured
  `air_gap.max_age_days`, the ceiling import applies

```json
POST /api/v1/airgap/check-freshness
{ "bundle_dir": "/path/to/bundle", "max_age_days": 7 }

// Response
{ "status": "ok", "fresh": true, "max_age_days": 7, "warnings": [] }
// or
{
  "status": "ok",
  "fresh": false,
  "max_age_days": 7,
  "warnings": ["feed 'abuse-ch' is 12 days old (max allowed: 7)"]
}
```

## Content Across the Gap

Threat intelligence feeds are not the only thing a disconnected estate is owed.
The subscription also delivers detection rules, data patterns, client
fingerprints, AI provider definitions and trained models, and all five cross the
gap the same way: exported from the portal by somebody with a browser, carried
in on a stick, and imported by the agent's own command.

```bash
# Outside the enclave.
curl -b portal-session.txt \
  -o ebpfsentinel-content-142.json \
  https://portal.ebpfsentinel.io/api/v1/organisations/$ORG/content/bundle

# Inside it.
ebpfsentinel-enterprise-agent content import --bundle ebpfsentinel-content-142.json
```

It is deliberately not a second bundle format and not a second signature chain.
The export is the signed bundle itself - the signature file verbatim and every
file with its bytes - so the import runs the same verification an online fetch
runs, against the same keys compiled into the agent, with the same refusals. The
portal re-signs nothing and holds no key with which it could.

The content channel's own outbound fetch is refused in air-gap mode, exactly as
portal reporting is: a mode that refuses to reach the network cannot make an
exception for the thing it would most like to have.

### What the gap costs

The lag, and it is worth stating plainly rather than leaving to be discovered:

- Content applied offline is as old as the last bundle somebody carried in. A
  bundle exported the day it is published and imported the same day is a day
  behind a connected estate. A bundle carried in monthly is a month behind, and
  for that month the agent is matching on content that knows nothing about
  anything published since.
- Nothing about the gap makes the content less trustworthy. The verification is
  the same code, the keys are the same keys, and a bundle that was tampered with
  on the stick is refused on the inside. What the gap costs is freshness, not
  integrity.
- The agent does not pretend otherwise. Each set's version and publication date
  are in `content status` and on the portal's content screen, so the question
  "how far behind is this enclave" has an answer on both sides of the gap.

No alert is raised when a set or a feed grows old. The age of a feed is stated
as a warning when its bundle is imported or checked (see Freshness Checking),
and the age of a content set is read in `content status`; nothing re-reads
either afterwards. An estate whose content stopped moving usually has somebody
who stopped carrying it, so a ceiling worth enforcing is one the estate's own
monitoring watches on those dates.

The format, the six sets and the refusals are in
[Content Channel](content-channel.md).

## Verified Feed Loading

The whole point of an import is what the agent enforces on afterwards. Each feed whose
signature and checksum were verified is handed to the threat intel engine, which parses
it through the same code path a downloaded feed goes through, so an offline bundle and
an online feed of the same format are read identically.

```rust
pub struct VerifiedFeed {
    pub id: String,          // feed identifier
    pub format: String,      // csv, json, stix
    pub data: Vec<u8>,       // raw feed data (checksum-verified)
    pub ioc_count: usize,
}
```

The sink is installed once, on the agent's startup path, before either entry point can
run: the auto-import sweep and `POST /api/v1/airgap/import` both go through the one
service, so there is no second place that could forget to install it. When the threat
intel datapath is not available, an import is **refused** with
`503 Service Unavailable` rather than answered with the count the manifest claimed for
itself. The caller should retry once the datapath is up; there is nothing wrong with
the bundle they sent.

### What `iocs_loaded` counts

`iocs_loaded` is what the engine accepted, not what the manifest declared. The two are
different numbers by design: a manifest counts what a feed was built from on the
connected side, and the engine counts what survived parsing, the feed's own confidence
and count limits, and its capacity. When they disagree, the difference is stated as a
warning on the import response rather than left to be discovered as a silence:

```json
{
  "status": "ok",
  "bundle_version": "1.0",
  "feeds_imported": 3,
  "iocs_loaded": 14832,
  "skipped_feeds": 0,
  "warnings": ["manifest declares 15000 IOCs, 14832 were loaded"]
}
```

A bundle carrying domain indicators (which STIX feeds do, and the IP-keyed threat intel
engine has no place for) needs the DNS blocklist enabled. Without it the import is
refused rather than answered with a count that quietly dropped them.

## Configuration

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  air_gap:
    enabled: true
    bundle_dir: /var/lib/ebpfsentinel/bundles
    max_age_days: 7
    auto_import: true
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `true` | Enable air-gap mode |
| `bundle_dir` | string | `/var/lib/ebpfsentinel/bundles` | Directory for bundle storage |
| `max_age_days` | u64 | `7` | Maximum bundle age before stale warning |
| `auto_import` | bool | `true` | Automatically import bundles from `bundle_dir` on startup |

## REST API

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/airgap/import` | `airgap import` | operator | air-gap | Import a bundle (200 with `status: ok/skipped`, 400 for a bundle that failed verification, 503 when the threat intel datapath is not available). |
| `GET` | `/api/v1/airgap/bundles` | `airgap bundles` | viewer | air-gap | List imported bundles (version + created_at_ms). |
| `POST` | `/api/v1/airgap/check-freshness` | `airgap check-freshness` | operator | air-gap | Validate bundle freshness. |
| `GET` | `/api/v1/airgap/status` | `airgap status` | viewer | air-gap | Air-gap mode status (enabled, features_disabled, bundle_dir, last_import, count). |

### Status Response

| Field | Description |
|-------|-------------|
| `enabled` | Whether air-gap mode is active |
| `features_disabled` | The purposes air-gap refuses, with what to do instead. Derived from the gate itself rather than from a fixed list. |
| `bundle_dir` | Bundle storage directory |
| `last_bundle_import_ms` | Timestamp of last successful import |
| `bundles_imported` | Count of imported bundles |
| `outbound_refusals` | One entry per purpose that has actually been refused, with a count. Empty when nothing has tried. |

```json
{
  "enabled": true,
  "features_disabled": [
    "threat-intel-feed-download (import a signed bundle instead)",
    "portal-reporting (entitlement is measured from the offline licence)"
  ],
  "bundle_dir": "/var/lib/ebpfsentinel/bundles",
  "last_bundle_import_ms": 1709913600000,
  "bundles_imported": 3,
  "outbound_refusals": [
    { "purpose": "threat-intel-feed-download", "refused": 4 }
  ]
}
```

## Feature Gating

Air-Gap Mode requires a valid license with the `air-gap` feature. Without that
feature, or with `air_gap.enabled` left false, no purpose is refused and threat
intelligence feeds are fetched from remote URLs as usual.
