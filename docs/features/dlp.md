# Data Loss Prevention (DLP)

> **Edition: OSS (core) + Professional and above (advanced)** | **eBPF Program: uprobe-dlp**

## Overview

DLP scans decrypted network traffic for sensitive data patterns - card numbers, national identifiers from nine countries, email addresses, AWS keys, GitHub tokens, password assignments and Bearer tokens. The `uprobe-dlp` eBPF program attaches to SSL/TLS library functions to capture plaintext before encryption, forwarding it to the userspace DLP engine for pattern matching.

## How It Works

1. **Per-container discovery** - TLS plaintext only exists inside a userspace
   `libssl` / BoringSSL, and a uprobe fires only for processes mapping that exact
   inode. So the agent parses `/proc/<pid>/maps` for every process on the host,
   finds each SSL library, and deduplicates by `(device, inode)` - pods of the
   same image share one overlayfs lower layer, so a single probe covers them all.
   A library whose file was unlinked while still mapped (an in-place package
   upgrade, or an image layer replaced under a running container) is covered too:
   the agent reaches such a mapping through the process's `/proc/<pid>/map_files`
   entry, which points at the inode the process actually mapped rather than at
   whatever now carries the old name. That lookup needs `CAP_SYS_ADMIN`, which the
   warden and the privileged posture both already hold.
2. **uprobe attachment** - the `uprobe-dlp` program is attached to `SSL_write` /
   `SSL_read` (entry + return), and to OpenSSL's `SSL_write_ex` / `SSL_read_ex`
   where the library exports them, once per unique library inode, so the agent sees
   **every container's** TLS, not only its own.
3. **Lifecycle tracking** - a watcher re-scans periodically, attaching to
   libraries newly mapped by appearing containers and detaching a library's
   probes once no process maps it any more.
4. **Plaintext capture** - decrypted payload bytes are emitted via RingBuf to
   userspace.
5. **Pattern matching** - the DLP engine evaluates the payload against the
   configured regex patterns.
6. **Source attribution** - the captured event's `cgroup_id` is resolved to the
   originating container / pod, so the alert names the workload that leaked.
7. **Alert generation** - matches produce alerts with the pattern ID, severity,
   redacted context, and container provenance.

DLP is **userspace-only** for pattern matching - there is no eBPF map synchronization needed (unlike IDS/IPS where rules are pushed to kernel maps).

In the rootless deployment the agent runs `cap-drop: ALL`, so the privileged
uprobe attach (reading a neighbouring container's `/proc/<pid>/root` and creating
the BPF link) is brokered to the **warden** sidecar, which returns the link
descriptor over the control socket. See the
[security model](../architecture/security-model.md#container-dlp-and-host-procfs-visibility)
for the `/host/proc` mount this entails.

All regex patterns (built-in and enterprise custom) are **pre-compiled at config load** with safety limits to prevent ReDoS:

- **10 MiB** maximum compiled regex size
- **200** maximum nesting depth
- **4 KiB** maximum regex source length per pattern

## OSS vs paid tiers

The DLP module is in the open source core. The advanced capabilities ride the
`advanced-dlp` licence feature, which every paid tier carries from
Professional upwards and which the enterprise binary enforces:

| Capability | OSS | Professional and above |
|------------|:---:|:----------:|
| Built-in patterns (PCI, PII, credentials) | Yes | Yes |
| Custom regex patterns | No | Yes |
| Alert mode (detect & report) | Yes | Yes |
| Block mode (detect & close the connection, on traffic through the TLS inspection proxy) | No | Yes |
| Per-pattern mode override | No | Yes |
| Hot-reload of custom patterns | No | Yes |
| Enable/disable toggle | Yes | Yes |

### Built-in Patterns (OSS)

The OSS edition ships with **17 built-in patterns** across 3 categories, covering the most common data loss scenarios:

| Category | Rule id | Matches |
|----------|---------|---------|
| **PCI** (Payment Card) | `dlp-pci-visa` | Visa card number, 13 or 16 digits starting with 4 |
| | `dlp-pci-mastercard` | Mastercard number, 16 digits starting with 51-55 |
| | `dlp-pci-amex` | American Express number, 15 digits starting with 34 or 37 |
| **PII** (Personal Info) | `dlp-pii-email` | Email address |
| | `dlp-pii-ssn` | US Social Security Number, `XXX-XX-XXXX`, unissued ranges (area 000, 666, 900-999, group 00, serial 0000) excluded |
| | `dlp-pii-fr-nir` | French NIR (numéro de sécurité sociale), 15 characters, confirmed by its mod-97 key, Corsican `2A` / `2B` accepted |
| | `dlp-pii-uk-nino` | UK National Insurance number, `AB 12 34 56 C`, unissued prefixes excluded |
| | `dlp-pii-es-dni` | Spanish DNI or NIE, confirmed by its mod-23 check letter |
| | `dlp-pii-it-cf` | Italian codice fiscale, confirmed by its check letter |
| | `dlp-pii-be-nrn` | Belgian national register number, `YY.MM.DD-XXX.CC`, confirmed by its mod-97 key |
| | `dlp-pii-ca-sin` | Canadian Social Insurance Number, `XXX XXX XXX`, confirmed by Luhn |
| | `dlp-pii-br-cpf` | Brazilian CPF, `XXX.XXX.XXX-XX`, confirmed by its two check digits |
| | `dlp-pii-in-aadhaar` | Indian Aadhaar number, `XXXX XXXX XXXX`, confirmed by Verhoeff |
| **Credentials** | `dlp-cred-aws-key` | AWS access key id, `AKIA` followed by 16 characters |
| | `dlp-cred-github-token` | GitHub personal access token, `ghp_` followed by 36 characters |
| | `dlp-cred-password` | Password assignment: `password`, `passwd` or `pwd` followed by `:` or `=` and 8 or more non-space characters |
| | `dlp-cred-bearer` | HTTP `Bearer` authentication token |

A national identifier is reported only when the matched text passes its own
numbering scheme: the regex finds the shape, then the check digit or the
issuance rule decides. A nine-digit order number laid out like a SIN, or a
fifteen-digit reference shaped like a NIR, is dropped unless its key is right.
The confirmation sits in the domain and runs on both scanners, the open source
regex engine and the Vectorscan engine of the paid tiers.

There is no phone-number pattern and no JWT pattern. A JWT presented in an
`Authorization` header is caught by `dlp-cred-bearer`, which matches the header
value rather than the token's own shape; a bare JWT in a body is not matched.

These patterns are always loaded at startup and cannot be removed. They operate in **alert mode only**.

### Advanced Patterns (Professional and above)

With the `advanced-dlp` licence feature, organizations can:

- Define **custom regex patterns** with arbitrary IDs
- Use **block mode** to close a connection leaking sensitive data, on traffic through the [TLS inspection proxy](enterprise/dlp.md#block-mode); what the probes capture is alerted only, because the application has already handed it to its TLS library
- Override the global mode on a **per-pattern basis** (e.g., alert for emails, block for credit cards)
- **Hot-reload** pattern changes without restarting the agent

See [Enterprise DLP](enterprise/dlp.md) for details.

## Container-Aware DLP

The agent inspects TLS across **every container on the host**, not only its own
process. It resolves each workload's `libssl` / BoringSSL through the host
`/proc`, attaches a uprobe per unique library inode (deduplicated so same-image
pods share one probe set), and tracks containers as they appear and disappear.

When the container resolver is enabled (see
[Container Awareness](container-awareness.md)), every DLP alert is
automatically enriched with the workload that produced the leak:

- `container` - runtime (`docker`/`containerd`/`crio`/`podman`/`lxc`) and
  canonical container id resolved from the event's `cgroup_id`
- `container_metadata` - Docker image + labels (Docker enricher) or
  pod name, namespace, labels, service account, and owner reference
  (Kubernetes enricher)

For Kubernetes deployments this means DLP alerts carry the pod and
namespace that leaked the data - no manual IP-to-workload correlation
required downstream. SIEM exports, the gRPC alert stream, the REST API,
and the audit trail all carry the enrichment.

## What the alert says about the leak

Beyond the workload, a DLP alert names the binary that wrote and the
destination the write was going to, and each of them says how it was
obtained:

| Field | Meaning |
|-------|---------|
| `executable_path` | the binary the writing process was running, in the agent's mount view |
| `executable_dev`, `executable_inode` | the identity that survives a rename or a replacement of that path |
| `executable_source` | `process_at_alert_time`: the agent read `/proc` when the alert was raised |
| `flow_source` | `kernel_socket` if the addresses came off a socket the kernel vouches for, either the socket of this write or the one established socket [socket attribution](../configuration/attribution.md) joined to this thread, `task_socket_correlation` if they are the same task's most recent socket, or the last of several connections the thread holds (an event loop, a pool) |

Absence is the point. A process that exited before the alert was raised
leaves the executable fields off the record rather than carrying a guessed
name, and an alert with no `flow_source` carries zero addresses and zero
ports, which reads as "the agent resolved no socket" rather than as traffic
to `0.0.0.0:0`. A correlated destination is the right answer in almost every
case and is still a correlation: it is where that task wrote last, not proof
that these bytes went there, which is why the field names the method rather
than leaving the reader to assume.

None of this widens what leaves the machine. The matched data is still
represented only by its `data_type` and the redacted excerpt; no field added
here carries a byte of what was matched.

### Coverage and limits

The OSS agent covers **dynamically-linked OpenSSL and BoringSSL** (`libssl.so`,
`libboringssl.so`) across all containers. The deployment must mount the host
`/proc` read-only so the agent can resolve neighbouring containers' libraries;
it does not need the host pid namespace, because the uprobe is placed on a
path and an offset rather than on a pid - see the
[security model](../architecture/security-model.md#container-dlp-and-host-procfs-visibility).

Out of scope for OSS:

- **Statically-linked TLS runtimes** - Go (`crypto/tls`), Rust (rustls), Java
  (JSSE), or proxies that link OpenSSL or BoringSSL statically - export no
  `libssl` symbol to probe. Per-runtime symbol resolution is an **Enterprise**
  extension covering Go, statically linked OpenSSL and BoringSSL, GnuTLS,
  wolfSSL, mbedTLS and s2n-tls; Java JSSE is detected there without being
  probed, and rustls is not covered. A static build stripped of its symbol
  table is not covered there either, and Enterprise says so per workload
  rather than claiming it: see
  [what a host actually reads](enterprise/dlp.md#what-this-host-actually-reads). A rustls or JSSE workload that puts its socket into kernel TLS is
  read by the kernel-side hook below, whatever its library.
- **NSS** (`libssl3` over `libnspr4`, Firefox, Thunderbird, some RHEL tooling)
  is not hooked in any edition. The Enterprise scan detects and reports it:
  NSPR's `PR_Write` carries file and plaintext-socket writes as well as TLS, so
  probing it would report an ordinary file write as a TLS payload.
- **kTLS sockets** - plaintext lives kernel-side, so there is no userspace
  call to probe. Enterprise reads them through kprobes on the kernel's own
  software send and receive path, which covers every process on the host at
  once regardless of language. A socket whose crypto was offloaded to the
  network card never enters that path: those are detected and reported, not
  read.
- **`SSL_write_ex` and `SSL_read_ex` in a stripped static build** - the
  shared `libssl` gets these two calls probed, whether the agent reads the
  library itself or the warden resolves it from another container's mount
  namespace, and so does a binary that links OpenSSL in and kept its symbol
  table, found by the Enterprise scan. A stripped build read at the offset
  catalogue's offsets is probed on `SSL_write` and `SSL_read` alone, since the
  catalogue publishes those two, so a process that sends or receives through
  the `_ex` calls there is not read. That is our gap.

## Configuration

### OSS Configuration

In OSS mode, DLP configuration is limited to enabling/disabling the module:

```yaml
dlp:
  enabled: true    # default: true
  mode: alert      # only alert is supported in OSS
```

Built-in patterns are loaded automatically and do not need to be listed in the configuration file. A built-in may be restated to rename it, change its severity or switch it off, with its regex as shipped. Any attempt to add a custom pattern, change a built-in's regex or set `mode: block` in OSS will be rejected at startup with a validation error.

### Professional and above: configuration

```yaml
dlp:
  enabled: true            # the built-in patterns

enterprise:
  advanced_dlp:
    enabled: true
    mode: alert            # alert or block (global default)
    custom_patterns:
      - id: internal-project-code
        name: Internal Project Code
        regex: "PRJ-[A-Z]{3}-\\d{6}"
        severity: high
        data_type: custom
        mode: block        # per-pattern override
        description: "Internal project code leak"
```

See [Configuration: DLP](../configuration/dlp.md) for the full reference.

## CLI Usage

```bash
# Service state, mode and how many patterns are loaded
ebpfsentinel-agent dlp status

# List the patterns, each with the mode it is enforced at
ebpfsentinel-agent dlp patterns

# View DLP alerts
ebpfsentinel-agent alerts list --component dlp --severity critical

# Mark a false positive
ebpfsentinel-agent alerts mark-fp alert-dlp-001
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/dlp/status` | Service state, mode and pattern count |
| GET | `/api/v1/dlp/patterns` | List the loaded patterns |
| GET | `/api/v1/alerts` | List alerts (filter by `component=dlp`) |
| POST | `/api/v1/alerts/{id}/false-positive` | Mark alert as false positive |

Both DLP routes answer `404 API-009` on an agent started with
no `dlp` section. Neither writes: patterns are configuration, so they are
changed in the file and reloaded, never posted.

### Status Fields

| Field | Meaning |
|-------|---------|
| `enabled` | Whether the service is running at all |
| `mode` | `alert` or `block`, the service default a pattern may depart from |
| `pattern_count` | How many patterns the service holds, which is what the listing returns |

### Pattern Fields

| Field | Meaning |
|-------|---------|
| `id` | Rule id, `dlp-pci-*`, `dlp-pii-*` and `dlp-cred-*` for the built-ins |
| `name` | Pattern name as configured |
| `description` | What the pattern is for, as the configuration file wrote it; empty where none was written |
| `regex` | The expression the matcher runs |
| `severity` | `low`, `medium`, `high` or `critical` |
| `data_type` | `pci`, `pii`, `credentials` or `custom`, and what `[REDACTED:{data_type}]` names in the alert |
| `mode` | `alert` or `block`, this pattern's own |
| `enabled` | Whether the pattern is switched on; a switched-off pattern enforces nothing whatever its mode says |

`mode` is the pattern's own rather than the service's: with the `enterprise`
feature a pattern may block while the service default alerts, so reading the
service mode alone reports such a host as letting everything through. In OSS
every pattern reads back `alert`, since block mode is refused at startup.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-programs` | `crates/ebpf-programs/uprobe-dlp/` | uprobe kernel program |
| `domain` | `crates/domain/src/dlp/` | DLP engine (entity, engine, error) |
| `ports` | `crates/ports/src/secondary/dlp_matcher_port.rs` | Pattern matcher port the engine calls |
| `application` | `crates/application/src/dlp_service_impl.rs` | App service |

### Feature Gating

The paid DLP capabilities run in the enterprise binary, which builds its own boot sequence on the OSS crates and checks the `advanced-dlp` licence feature; the OSS agent carries no switch that turns them on. The OSS codebase enforces limits at every layer:

- **Domain layer** (`DlpEngine`): `add_pattern()` and `reload()` reject any pattern that is not a built-in with its own expression in OSS
- **Application layer** (`DlpAppService`): `set_mode()` rejects `Block` mode in OSS
- **Infrastructure layer** (config validation): rejects custom IDs, changed built-in expressions, block mode, and per-pattern block overrides in OSS
- **Agent layer** (startup + reload): OSS always loads built-in defaults in alert mode; hot-reload only toggles enabled/disabled

## Metrics

- `ebpfsentinel_alerts_total{component="dlp", severity}` - DLP alerts generated
- `ebpfsentinel_dlp_scans_total` - data scans performed
- `ebpfsentinel_dlp_matches_total{rule_id}` - pattern matches, by pattern
- `ebpfsentinel_dlp_scan_duration_seconds` - pattern matching latency
- `ebpfsentinel_packet_processing_duration_seconds{program="dlp"}` - time spent dispatching one DLP event
- `ebpfsentinel_packets_total{interface="DLP_METRICS", action}` - kernel-side counters (`write_events`, `read_events`, `errors` (an argument the probe could not extract, or a user buffer it could not read: that event is discarded rather than sent empty), `events_dropped`, `total_seen`, `out_of_scope` for events `dlp.scope` discarded, `over_budget` for events cut because their process spent its [budget per second](../configuration/dlp.md#process-budget), plus `ktls_events`, `ktls_suppressed` and `ktls_unreadable` from the kernel TLS probes, which Enterprise attaches)

The kernel-side counters belong to the open-source registry, which the
enterprise binary serves on its own single listener (`8444`) beside the
enterprise registry, so these slots read the same on either edition's
`/metrics`. They are polled out of their maps every ten seconds: a
`PerCpuArray` wakes nobody when the kernel writes to it, so a reading is as
fresh as the last tick and never fresher.
