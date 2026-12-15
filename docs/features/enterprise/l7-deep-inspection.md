# Application Attack Detection

> **Edition: Professional and above** | **License Feature: `advanced-dlp`**

## Overview

Application attack detection: the agent finds an injection, a
cross-site script or a traversal in what an application received, and
can then block the attacker in the kernel for a bounded time. It is not
a web application firewall and sits in no request path. The first
request is seen and may reach the application, the source is then
blocked in the kernel. A WAF in front, if you run one, can read the
same blocks: see
[handing the blocks to the proxy in front](#handing-the-blocks-to-the-proxy-in-front).

The enterprise L7 deep content inspection engine runs compiled
Vectorscan pattern databases against HTTP, gRPC, database, and
messaging payloads to catch **SQL injection**, **XSS**, **path
traversal**, **command injection**, and **data exfiltration** attempts.
Those five categories are the whole classification vocabulary: they are
how a match is labelled, not stages that can be switched off
individually.

Unlike the existing DLP engine (which focuses on SSL/TLS plaintext),
the L7 inspector targets structured L7 traffic: URIs, headers, request
bodies, SQL statements, JSON payloads, and Redis/MySQL/PostgreSQL wire
protocols. The two engines run on independent Vectorscan databases so
neither workload starves the other of scratch space.

## What Triggers a Scan

A scan runs in two places, each fenced on its own.

### A submitted payload

A payload submitted to `POST /api/v1/enterprise/l7/analyze` is scanned,
optionally carrying the id of the L7 rule it was matched under. That id
is what `deep_inspect_rule_ids` filters on: leave the list empty and
every submitted payload is scanned, name one id and only payloads
submitted under a listed id are.

The submitted payload is base64 in `payload_b64` and is held to 64 KiB
once decoded, which is the whole of the bound on one scan. A larger
submission is refused with `400` and a message naming the limit:

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/API-011",
  "title": "Malformed request",
  "status": 400,
  "detail": "payload is 131072 bytes decoded, over the 65536 byte limit",
  "code": "API-011"
}
```

### What an HTTPS server received

The DLP probes read the cleartext a process gets back from its TLS
library once decrypted. In the workloads listed under
`tls_plaintext_workloads`, that buffer is scanned by the same patterns
and the same normalisation as a submitted payload, so an injection sent
over HTTPS is seen without the agent terminating TLS. Nothing is
scanned until a workload is listed.

A match raises an alert under the rule id `l7-tls-plaintext`, component
`l7-inspect`. Its source is the peer that sent the bytes and its
destination the server's own socket, where the probe could read the
socket; the process, the executable and the container are those of the
server that read the request. The alert carries the severity of the
pattern that matched.

What this covers, and what it does not:

- **Only what a server read.** Requests are inspected; what the server
  wrote back is not.
- **Only where the library is probed.** The buffer exists only where the
  agent hooks the TLS library the workload links. Which workloads that
  is, and why the others are not, is the per-workload verdict in
  [what this host actually reads](dlp.md#what-this-host-actually-reads).
- **Only inside the DLP scope.** The DLP probes must be loaded and the
  DLP scope must include the workload, since the scope decides whether
  the probes copy a byte at all; this list can only narrow it.
- **Only the excerpt of one library call.** Each read is scanned on its
  own, at most its first 4096 bytes, with nothing carried between reads:
  a request split across two reads, or an injection deep in a larger
  body, is not seen. See
  [what block mode means for detection](dlp.md#what-block-mode-means-for-detection).
- **After the fact.** The scan runs on a copy, after the library handed
  the bytes to the server, so the request is seen and has already
  reached the application. What can follow is a block of its source,
  below.

### Blocking the source

With `block_source` set, a match at or above its `min_severity` puts the
address that sent the payload in the kernel's block list for
`duration_secs`. **The first request is seen and may reach the
application, the source is then blocked in the kernel**: its next packets
are dropped by the XDP firewall at the interface, whatever state the
connection is in, and the connection's conntrack entry is deleted so the
kernel stops treating it as established. No reset is sent to the server;
its socket closes on its own timeout once the client's packets stop.

Three fences sit in front of every block:

- **An allow-list.** An address inside an `allow` entry is never blocked,
  checked before anything else, so a load balancer, a health check or
  your own network cannot be locked out by a payload it relayed. A
  server behind a proxy sees the proxy as its peer: list it here, or the
  block lands on the proxy.
- **A ceiling.** At most `max_active` sources are blocked at once; a match
  past it is reported and blocks nothing, so a spray of rotating
  addresses cannot fill the kernel table.
- **An expiry.** Each block lapses after `duration_secs`, and a second
  match from a source already blocked does not extend it.

A source is blocked only when the probe read the socket of the library
call itself. An address the agent correlated from another write of the
same task is not proof of who sent these bytes, and is never blocked.

The outcome is written on the alert that caused it, in
`mitigation_status`, with one sentence appended to its message:

| `mitigation_status` | Meaning |
|---------------------|---------|
| `blocked` | The source is in the block list until the duration lapses |
| `already_blocked` | The source was blocked by an earlier match; unchanged |
| `allow_listed` | An `allow` entry covers the source; nothing blocked |
| `ceiling_reached` | `max_active` sources are blocked already; nothing blocked |
| `no_source` | The socket the payload arrived on is not known; nothing blocked |
| `failed` | Writing the block failed; the reason is in the message |

A match below `min_severity` carries no `mitigation_status`. Blocking
needs the eBPF datapath: an agent started without it logs that blocking
is off and raises the alerts alone.

### Handing the blocks to the proxy in front

A WAF, an ingress or a reverse proxy in front of the application can
refuse the same sources before their requests cross the network. The
blocks in force are served three ways, each listing only what is blocked
at the moment of the request, so a proxy that re-reads the list on a
schedule lifts a block when the agent does:

| Route | Shape | Read by |
|-------|-------|---------|
| `GET /api/v1/enterprise/l7/blocks/ips` | `text/plain`, one address per line, nothing else | An HAProxy ACL file, a ModSecurity `ipMatchFromFile`, an ingress deny list |
| `GET /api/v1/enterprise/l7/blocks/stix` | STIX 2.1 bundle, one `indicator` per source, `valid_until` set to when the block lapses | A threat intelligence platform or a WAF reading STIX |
| `GET /api/v1/enterprise/l7/blocks` | JSON with the reason, the alert, the severity and both times | A person or a script |

An indicator keeps the same identifier for the life of its block, so a
consumer that deduplicates on it sees one object per block rather than
one per poll. The routes answer even when blocking is off, with an
empty list and, on the JSON route, `enabled: false`, so a poller reads
"nothing blocked" rather than an error. They take the same credentials
as the rest of the API: give the fetcher an API key with the `viewer`
role.

```bash
curl -s -H "X-API-Key: $EBPFSENTINEL_API_KEY" \
  https://agent.example:8444/api/v1/enterprise/l7/blocks/ips \
  > /etc/haproxy/blocked.lst
```

## Pattern Categories

| Category | Example signatures | Severity range |
|----------|-------------------|----------------|
| `sql_injection` | `UNION SELECT`, `OR 1=1`, `SLEEP(…)`, `BENCHMARK(…)`, `LOAD_FILE(…)`, `INTO OUTFILE`, `DROP TABLE`, `information_schema`, `pg_sleep`, `WAITFOR DELAY`, `xp_cmdshell` | Medium → Critical |
| `xss` | `<script>`, `<iframe src=…>`, `<img onerror=…>`, `<svg onload=…>`, `javascript:`, `document.cookie`, `eval(`, `alert(` | Low → High |
| `path_traversal` | `../`, `..\\`, `/etc/passwd`, `/etc/shadow`, `/proc/self/`, `C:\\Windows\\System32`, `php://filter` | High → Critical |
| `command_injection` | `; cat`, backtick substitution, `$(...)`, `nc -e`, `wget\|sh`, `bash -i`, Python reverse shell | High → Critical |
| `data_exfil` | AWS access key id, Google API key, Slack token, Stripe secret, private key header, JWT token, Visa PAN | Medium → Critical |

The built-in catalogue ships 42 curated patterns - 13 SQL injection, 8
XSS, 7 path traversal, 7 command injection and 7 data exfiltration - and
is extensible: every additional signature is a one-line `InspectPattern`
literal in `enterprise-domain::l7_inspect::builtin`.

## Architecture

```
L7 payload (up to 64 KiB decoded, refused above)
  └── L7InspectEngine
        └── CompiledState
              ├── BlockDatabase (Vectorscan - replaced on reload)
              └── ScratchPool (4 pre-allocated, cloned when all are out)
        └── Vec<InspectPattern>  // parallel metadata array
              │
              └── InspectMatch per hit
                    ├── pattern_id      (e.g. "sqli-union-select")
                    ├── category        (SqlInjection / Xss / …)
                    ├── name            (human-readable label)
                    ├── severity        (Low | Medium | High | Critical)
                    ├── origin          (BuiltIn | Custom)
                    ├── byte_offset     (match start in the payload)
                    ├── byte_length     (match length)
                    ├── decoded         (matched only once normalised)
                    └── confidence()    (derived from severity: 40..95)
```

All pattern changes (load / add / remove / enable / disable) force a
full recompile of the Vectorscan database. The engine sits behind a
single reader-writer lock: a scan holds it as a reader, a recompile
holds it as a writer, so a reload waits for the scans already running
and the scans arriving during it wait for the reload. Nothing is kept
alive for an in-flight scanner - the old `BlockDatabase` and its
scratch pool are dropped as the new ones are installed - and the whole
recompile, the compile included, happens with that writer lock held.

Scratch space is a pool of four, acquired per scan and returned after
it. A fifth concurrent scan clones from the template rather than
waiting, and the clone is returned to the pool, so the pool grows to
the concurrency the agent actually saw and stays there.

The pattern list and the database are installed together or not at all.
A match is resolved by using the database's own pattern id as an index
into the list, so the two must always come from the same compile. A
pattern the compiler refuses is an error the caller sees, and the engine
is left exactly as it was: the refused pattern is not in the set, the
previous patterns keep matching, and the next unrelated change still
takes effect.

## Matching

Every scan returns zero or more `InspectMatch` records. The engine
maps Vectorscan IDs back to the pattern metadata in a single pass, so
the full-text pattern identifier (`"sqli-union-select"`) travels with
the match for alert enrichment.

Matches are also kept for reading back: the last 500 of that agent
process, oldest first, the oldest dropped as newer ones arrive and the
whole of it gone at restart. It is a recent-activity window rather than
a match store, so a console counting what `/l7/matches` returns is
counting the window and not the estate.

The `confidence()` helper turns severity into a 0-100 score ready for
SIEM export. It is the only source of the figure: confidence is not
measured per hit, so a match only ever carries one of the four values
below.

| Severity | Confidence |
|----------|-----------:|
| `Low` | 40 |
| `Medium` | 60 |
| `High` | 80 |
| `Critical` | 95 |

### Normalisation before matching

An attack the patterns know walks past them once it is encoded:
`%27%20UNION%20SELECT`, `&lt;script&gt;`, `..%252f..%252f`,
`UNION/**/SELECT`. Every payload is therefore scanned twice, as it arrived
and once normalised, and a pattern only the normalised form matched is
reported with `decoded: true`. Its `byte_offset` and `byte_length` then point
into the normalised form, not into the bytes that were sent. A pattern both
forms match is reported once, from the payload as it arrived, and a payload
the normalisation leaves unchanged is scanned once.

The transforms, in the order they run:

| Transform | What it undoes |
|---|---|
| Percent decoding | `%2f`, `%u002f` and `+` as a space, repeated with entity decoding until the payload stops changing and at most four times, so a double or triple encoding is undone and a payload cannot keep the agent decoding |
| HTML entities | Every numeric entity, decimal or hexadecimal, with or without its `;`, and the named ones that carry markup or a path: `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&amp;`, `&sol;`, `&bsol;`, `&colon;`, `&lpar;`, `&rpar;`, `&period;`, `&tab;`, `&newline;`, `&nbsp;` |
| Overlong UTF-8 | The two-byte form of an ASCII character, `0xc0 0xae` for `.`, read as that character |
| Null bytes | Dropped |
| SQL inline comments | A closed `/* ... */` becomes one space |
| Paths | A backslash is a slash, a run of slashes is one, a `/./` segment is removed; `..` is kept, being what the traversal patterns look for |
| Case | ASCII letters folded to lower case, which also reaches a custom pattern written without `(?i)` |

No transform makes the payload longer, so normalisation costs at most one copy
of it per decoding round. An encoding left after four rounds stays encoded.
The tests carry the evasion corpus each transform was added for: encoded,
double-encoded and comment-split SQL injection, percent- and entity-encoded
script tags, and double-encoded, overlong and backslash path traversal.

## Custom Patterns

`L7InspectEngine::add_pattern` lets operators load organisation-specific
signatures at runtime. Patterns use the same `InspectPattern` structure
as the built-ins and are tagged with `origin: Custom`. That tag stays
inside the process: no route, metric or log publishes it, so a pattern
read back over the API is told apart from a built-in by its id and not
by its origin. Everything the API and the configuration file load is
`Custom`, including a pattern that carries a built-in's own regex.

```rust
use enterprise_domain::l7_inspect::*;

let mut engine = L7InspectEngine::new();
engine.load(builtin_patterns())?;

engine.add_pattern(InspectPattern {
    id: "acme-internal-code".into(),
    regex: r"ACME-[A-Z]{3}-[0-9]{6}".into(),
    category: InspectCategory::DataExfil,
    name: "Acme internal tracking code".into(),
    severity: InspectSeverity::Medium,
    origin: PatternOrigin::Custom,
    enabled: true,
})?;

for m in engine.scan(request_body)? {
    println!("{} hit {} ({})", m.pattern_id, m.name, m.category.as_str());
}
```

## Configuration

Custom patterns can also be declared in the agent YAML, which loads them
on top of the built-in catalogue at startup. The catalogue stays active:
these are additions, not a replacement.

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  advanced_dlp:
    l7_advanced:
      # Empty = every submitted payload is scanned. Populate to opt in
      # rule by rule; anything not named is then no longer scanned.
      deep_inspect_rule_ids: []
      # Empty = no received TLS plaintext is scanned. Same selector
      # shape as the DLP scope, limited to container, cgroup and exe.
      tls_plaintext_workloads:
        - name: storefront
          exe: /usr/sbin/nginx
        - container: 0123456789ab
          action: exclude
      # Absent = a match raises an alert and blocks nothing.
      block_source:
        min_severity: high
        duration_secs: 600
        max_active: 1024
        allow:
          - 10.0.0.0/8
      custom_inspect_patterns:
        - id: acme-internal-code
          name: Acme internal tracking code
          regex: "ACME-[A-Z]{3}-[0-9]{6}"
          category: data_exfil
          severity: medium
          enabled: true
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `deep_inspect_rule_ids` | `[string]` | `[]` | Rule ids allowed to trigger a scan. Empty means every submitted payload is scanned |
| `tls_plaintext_workloads` | `[Selector]` | `[]` | Workloads whose received TLS plaintext is scanned. Empty means none |
| `block_source` | `BlockSource` | absent | Block the source of a match in the kernel. Absent means no block |
| `custom_inspect_patterns` | `[Pattern]` | `[]` | Patterns loaded on top of the built-in catalogue |

### TLS plaintext workload selector

A selector is decided against each buffer the probes read, on what the
agent resolved for the task that read it. Every matcher that is set has
to match, an absent fact never matches, and an exclusion wins over an
inclusion whatever the order.

| Field | Type | Description |
|-------|------|-------------|
| `name` | `string` | What to call the rule in a log. Optional |
| `action` | `string` | `include` (default) or `exclude` |
| `container` | `string` | Container id, or an id prefix of at least twelve characters |
| `cgroup` | `string` | Absolute cgroup v2 path, matching it and everything under it |
| `exe` | `string` | Absolute path of the executable, compared exactly. A path names the binary and not the bytes behind it |

A selector naming nothing, or naming a tenant, a namespace, a pod or a
systemd unit, stops the agent at startup: those are resolved per cgroup
by the DLP scope report and never per buffer, so a selector on one would
read as active and match nothing.

### Source block

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `min_severity` | `string` | `high` | Lowest pattern severity that blocks: `low`, `medium`, `high`, `critical` |
| `duration_secs` | `integer` | `600` | How long a source stays blocked, from 1 to 86400 |
| `max_active` | `integer` | `1024` | Most sources blocked at once, from 1 to 65536 |
| `allow` | `[string]` | `[]` | Addresses or CIDRs never blocked |

An unknown severity, a bound outside its range or an `allow` entry that
is not an address or a CIDR stops the agent at startup.

### Custom inspect pattern

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique identifier. Must not repeat or match a built-in pattern id |
| `name` | `string` | Yes | Label carried by every match |
| `regex` | `string` | Yes | PCRE-compatible expression compiled by Vectorscan |
| `category` | `string` | Yes | `sql_injection`, `xss`, `path_traversal`, `command_injection`, `data_exfil` |
| `severity` | `string` | Yes | `low`, `medium`, `high`, `critical` |
| `enabled` | `bool` | No | Load the pattern but keep it out of scans when `false` (default: `true`) |

A pattern the agent cannot build stops the agent: it is reported by id
at startup and nothing starts, because an agent running with one of the
signatures an operator wrote silently missing would report itself
healthy while inspecting less than it was asked to. Duplicate rule ids,
an empty rule id, an empty name, an id colliding with a built-in
pattern, an empty or unparseable regex, and an unknown category or
severity are each reported by name and refuse the start.

## REST API

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/l7/patterns` | `l7-inspect patterns` | viewer | advanced-dlp | List loaded patterns. |
| `POST` | `/api/v1/enterprise/l7/patterns` | `l7-inspect add-pattern` | operator | advanced-dlp | Add one pattern. |
| `POST` | `/api/v1/enterprise/l7/patterns/bulk` | `l7-inspect load-patterns` | operator | advanced-dlp | Replace the whole catalogue, built-ins included. |
| `DELETE` | `/api/v1/enterprise/l7/patterns/{id}` | `l7-inspect delete-pattern` | operator | advanced-dlp | Remove a pattern. |
| `GET` | `/api/v1/enterprise/l7/matches` | `l7-inspect matches` | viewer | advanced-dlp | Recent match history. |
| `GET` | `/api/v1/enterprise/l7/rule-toggles` | `l7-inspect rule-toggles` | viewer | advanced-dlp | Rule ids currently allowed to trigger a scan. |
| `PUT` | `/api/v1/enterprise/l7/rule-toggles` | `l7-inspect set-rule-toggles` | operator | advanced-dlp | Replace that set. |
| `PATCH` | `/api/v1/enterprise/l7/rule-toggles/{id}` | `l7-inspect enable`, `l7-inspect disable` | operator | advanced-dlp | Add or remove one rule id. |
| `POST` | `/api/v1/enterprise/l7/analyze` | `l7-inspect analyze` | operator | advanced-dlp | Scan a payload and return matches, policy decision and enrichment. |
| `GET` | `/api/v1/enterprise/l7/blocks` | `l7-inspect blocks` | viewer | advanced-dlp | Sources blocked after a match, with the reason and when each lapses. |
| `GET` | `/api/v1/enterprise/l7/blocks/ips` | `l7-inspect blocks-ips` | viewer | advanced-dlp | The same sources, one address per line. |
| `GET` | `/api/v1/enterprise/l7/blocks/stix` | `l7-inspect blocks-stix` | viewer | advanced-dlp | The same sources as a STIX 2.1 bundle. |

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `enterprise-domain` | `crates/enterprise-domain/src/l7_inspect/entity.rs` | `InspectPattern`, `InspectMatch`, `InspectCategory`, `InspectSeverity`, `PatternOrigin` |
| `enterprise-domain` | `crates/enterprise-domain/src/l7_inspect/error.rs` | `L7InspectError` (`InvalidPattern`, `DuplicateId`, `NotFound`, `CompileFailed`, `ScanFailed`) |
| `enterprise-domain` | `crates/enterprise-domain/src/l7_inspect/builtin.rs` | Built-in pattern catalogue |
| `enterprise-domain` | `crates/enterprise-domain/src/l7_inspect/engine.rs` | `L7InspectEngine` (Vectorscan `BlockDatabase` + `ScratchPool`) |
| `enterprise-domain` | `crates/enterprise-domain/src/l7_inspect/source_block.rs` | `SourceBlockRules`, `SourceBlockLedger`, `SourceVerdict` |
| `enterprise-application` | `crates/enterprise-application/src/l7_source_blocker.rs` | `L7SourceBlocker`: block list write, conntrack delete, outcome on the alert |
| `enterprise-vectorscan` | `crates/enterprise-vectorscan/` | Safe Rust wrapper around Vectorscan (shared with DLP) |

## Feature Gating

The L7 inspect engine requires a valid enterprise license with the
`advanced-dlp` feature flag (same gate as the existing Vectorscan DLP
engine, since it shares the underlying wrapper). Without a license the
engine stays idle and the OSS L7 firewall operates unchanged.
