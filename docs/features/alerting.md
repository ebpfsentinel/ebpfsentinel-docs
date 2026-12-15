# Alerting

> **Edition: OSS** | **Enforcement: Userspace**

## Overview

The alert pipeline processes security events from all domain engines through deduplication, throttling, severity-based routing, and delivery to configurable senders. A circuit breaker protects against cascading failures when downstream senders are unavailable.

The open source agent delivers to the log and to an OpenTelemetry collector (OTLP); the collector routes onward to a pager, a chat channel or a mailbox. Email and webhook senders run on the enterprise agent from the Professional tier (licence feature `alert-notifications`), and the SIEM connectors with at-least-once delivery from the Enterprise tier (licence feature `siem-integration`).

## How It Works

```
Domain Engine → Enrich → Store + Stream + Count → AlertRouter → Destination
                                                  Dedup         ├── Log (stdout)
                                                  Throttle      ├── OTLP (collector)
                                                  Route         ├── Email (SMTP, enterprise agent)
                                                                └── Webhook (HTTP POST, enterprise agent)
```

Recording happens before routing: an alert is persisted, published on the
event stream and counted whatever the router later decides. Dedup and throttle
therefore reduce *notification volume*, never the audit trail.

### Alert Processing

1. **Deduplication** - an alert identical to a recent one (same rule, source IP, destination IP, destination port and protocol; source port ignored) is not delivered again within the window. It is still stored and streamed, and increments `ebpfsentinel_alerts_dropped_total{reason="dedup"}`
2. **Throttling** - per-rule rate limiting prevents alert storms; excess alerts increment `ebpfsentinel_alerts_dropped_total{reason="throttle"}`
3. **Routing** - alerts are matched to routes by severity and/or component
4. **Circuit breaker** - if a sender fails repeatedly, it is temporarily disabled to avoid blocking the pipeline

### Alert Fields

Every alert carries these, whatever raised it:

- `id` - unique alert identifier
- `timestamp_ns` - event time in nanoseconds since the Unix epoch. Kernel events are stamped with `bpf_ktime_get_boot_ns()`, which is suspend-aware but counts from boot; userspace converts that to an epoch stamp as the record leaves the ring buffer, so a kernel alert and a userspace alert raised a second apart are a second apart.
- `component` - the engine that raised it: `firewall`, `ratelimit`, `l7`, `ips`, `ids`, `dlp`, `threatintel`, `ddos`, `dns`, `routing`, `ml-anomaly`, `workload-firewall`
- `severity` - `low`, `medium`, `high` or `critical`. There is no `info` level: a route configured with `min_severity: info` is refused at boot
- `rule_id` - the rule that triggered the alert
- `action` - what was done about it (`alert`, `drop`, `reject`, ...)
- `src_addr`, `dst_addr` - four big-endian `u32` words each. IPv4 sits in the first word and the rest are zero; IPv6 fills all four. `is_ipv6` says which
- `is_ipv6` - `true` when the addresses are IPv6
- `src_port`, `dst_port`, `protocol` - the rest of the flow tuple
- `message` - human-readable alert message
- `false_positive` - whether an operator has marked it as one

The rest of the record is flat and optional: a field a given component has
nothing to say about is absent from the JSON rather than present and null.
There is **no metadata envelope** - context is named, typed and served at the
top level.

Enrichment, on every alert when the enrichers are configured:

- `src_domain`, `dst_domain` - reverse DNS lookups (from passive DNS cache)
- `src_domain_score`, `dst_domain_score` - domain reputation scores (0.0=clean, 1.0=malicious)
- `src_geo`, `dst_geo` - GeoIP location and ASN (e.g. `FR/Paris (ASN: AS3215 Orange S.A.)`)

Per-component context:

| Fields | Raised by |
|--------|-----------|
| `confidence`, `threat_type` | threat intelligence, IDS |
| `data_type` | DLP |
| `executable_path`, `executable_dev`, `executable_inode`, `executable_source` | DLP |
| `flow_source` | DLP |
| `pid`, `tgid`, `container` | anything with a process or container attribution |
| `direction` | packet engines |
| `matched_domain` | DNS |
| `attack_type`, `peak_pps`, `current_pps`, `mitigation_status`, `total_packets` | DDoS; `mitigation_status` also on an application attack whose source was blocked (Enterprise) |
| `ja4_fingerprint` | TLS fingerprinting |
| `mitre_technique_id`, `mitre_technique_name`, `mitre_tactic` | any engine with an ATT&CK mapping |
| `rule_id`, `tgid`, `workload`, `dst_addr`, `dst_port`, `protocol` | the workload firewall |

#### Why a connection was refused

A workload firewall refusal is raised under the component
`workload-firewall`, one alert per refused socket operation, and it is
readable without opening the policy file:

- `rule_id` is the identifier the operator wrote, not the slot the kernel
  decided in. The kernel reports a position in its own rule array and
  userspace names it from the policy currently in force; a record that
  crossed a reload names nothing and is dropped rather than attributed to
  whichever rule inherited the slot.
- `action` is `drop` when the rule enforces and `alert` when it only
  observes, so a policy being tried out before it is turned on reads as a
  stream of `alert` records against the same rules.
- `dst_addr`, `dst_port` and `protocol` are the destination the workload
  asked for. `src_addr` and `src_port` are zero: the decision is taken at
  `connect`, `sendmsg` or `bind`, before a source port exists, so there is
  no five-tuple to report and none is invented.
- `tgid` is the thread group that asked, and `workload` carries the
  attribution the agent already keeps for that task - the executable, the
  unit and the container where it knows them. A task that exited before the
  record was read leaves `workload` absent.
- `message` reads `workload rule <id> refused pid <tgid> connecting to
  <destination>`, or `would refuse` in observe mode.

The counter beside the alert is
`ebpfsentinel_workload_denials_total{rule_id, mode}`, incremented from the
kernel's own per-rule array rather than from the alerts, so a refusal lost to
a full ring buffer is still counted. The difference between the two is
`ebpfsentinel_packets_total{interface="WORKLOAD_METRICS",action="event_lost"}`.

#### Where a leak came from, and how that was learned

A DLP alert answers two questions beyond what was matched: which binary wrote
the data, and where it went. Both are optional, and each says how it was
obtained rather than leaving the reader to assume:

- `executable_path` is the binary the writing process was running, read in
  the agent's own mount view, with `executable_dev` and `executable_inode`
  beside it so a path that was replaced is still identifiable. The three are
  present together or not at all, and `executable_source` is
  `process_at_alert_time`, meaning the agent read `/proc` when the alert was
  raised. A process that exited first leaves all four absent: the agent names
  nothing it could not read.
- `flow_source` says where the addresses on the alert came from.
  `kernel_socket` means they were read off the socket the write went through,
  or off the one connection the writing thread established.
  `task_socket_correlation` means they are the destination of the same task's
  most recent socket operation, inside the datapath's correlation window, or
  the last of several connections the thread holds -
  the right answer in almost every case, and still a correlation rather than
  proof these bytes went there. The field being absent means the agent
  resolved no socket at all, and the addresses and ports on the alert are
  then zero: that is "nowhere known", not an address of `0.0.0.0` and not a
  connection to port 0.

None of these fields carry what was matched. The matched data is represented
only by `data_type` and the redacted excerpt the DLP engine produces, and
widening the attribution has not widened what leaves the machine.

### Alert Enrichment

Before routing, each alert passes through the enrichment pipeline:

```
Raw alert from domain engine
    │
    ▼
DnsAlertEnricher
    ├── DNS reverse lookup (src_ip → src_domain, dst_ip → dst_domain)
    ├── Domain reputation scoring (src_domain_score, dst_domain_score)
    └── GeoIP enrichment (src_geo, dst_geo)
    │
    ▼
Enriched alert → AlertRouter → Senders
```

GeoIP enrichment is optional - enable it via the [`geoip`](../configuration/geoip.md) configuration section. When disabled, `src_geo` and `dst_geo` fields are `null`.

## Configuration

```yaml
alerting:
  enabled: true
  dedup_window_secs: 60        # Seconds to suppress duplicate deliveries (default 60)
  throttle_window_secs: 300    # Throttle window, counted per rule id (default 300)
  throttle_max: 100            # Max alerts per rule id per window (default 100)
  otlp:                        # Required as soon as one route uses destination: otlp
    endpoint: "http://otel-collector:4317"
    protocol: grpc             # grpc (default) or http
    timeout_ms: 10000
  routes:
    - name: high-to-collector
      destination: otlp
      min_severity: high
    - name: all-to-log
      destination: log
      min_severity: low
      event_types: [ids, ips, dlp]
```

`destination` is `log` or `otlp` on the open source agent, and `min_severity`
one of `low`, `medium`, `high`, `critical`. A route naming anything else, or
an `otlp` route with no `alerting.otlp` block, fails validation at boot rather
than silently delivering nothing. The enterprise agent also accepts `email` and
`webhook` (with `alerting.smtp`) when its licence carries `alert-notifications`;
without it the enterprise agent refuses the file at boot. An internal webhook or
mail relay on a private address is named under [`egress.allow_private`](../configuration/egress.md).

See [Configuration: Alerting](../configuration/alerting.md) for the full reference.

## CLI Usage

```bash
# List alerts (--severity is a minimum, not an exact match)
ebpfsentinel-agent alerts list --severity high --limit 50

# Filter by component, by ATT&CK tactic or technique, and page
ebpfsentinel-agent alerts list --component ids --severity critical
ebpfsentinel-agent alerts list --tactic exfiltration --technique T1041 --offset 100

# Read one alert
ebpfsentinel-agent alerts show alert-001

# Top sources, top rules and the severity distribution over the last N alerts
ebpfsentinel-agent alerts stats --limit 500

# Mark as false positive
ebpfsentinel-agent alerts mark-fp alert-001
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/alerts` | List alerts |
| GET | `/api/v1/alerts/stream` | Server-Sent Events stream of alerts as they are raised |
| GET | `/api/v1/alerts/{id}` | Read one alert by identifier |
| POST | `/api/v1/alerts/{id}/false-positive` | Mark alert as false positive |

A false positive or a triage written through these routes is kept in the alert store: a reload and a restart both keep it (`ebpfsentinel-lifetime: stored`, [Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)).

`GET /api/v1/alerts` accepts `component`, `min_severity`, `rule_id`,
`false_positive`, `from`, `to` (both nanoseconds since the epoch, inclusive),
`tactic`, `technique`, `limit` (default 100, max 1000) and `offset`. The
minimum-severity filter is spelled `min_severity` here and `--severity` on the
command line; a query string naming `severity` filters nothing.

`GET /api/v1/alerts/stream` takes a smaller set, and spells the severity
filter differently again: `severity_min`, `component` and `mitre_tactic`. A
severity outside `low|medium|high|critical` is refused with
`API-019` rather than accepted and ignored.

## gRPC Streaming

Real-time alert subscriptions via server-streaming RPC:

```bash
# All alerts
grpcurl -plaintext localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts

# Only critical IDS alerts
grpcurl -plaintext -d '{"min_severity":"critical","component":"ids"}' \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts
```

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `domain` | `crates/domain/src/alert/` | Alert router, dedup, throttle logic |
| `ports` | `crates/ports/src/secondary/alert_sender.rs` | Sender port trait |
| `ports` | `crates/ports/src/secondary/alert_store.rs` | Alert history port |
| `application` | `crates/application/src/alert_pipeline.rs` | Routing, dedup, throttle and concurrent sender dispatch |
| `adapters` | `crates/adapters/src/grpc/` | gRPC alert stream |

## Metrics

- `ebpfsentinel_alerts_total{component, severity, technique_id}` - total alerts generated
- `ebpfsentinel_alerts_by_rule_total{component, rule_id}` - total alerts per rule
- `ebpfsentinel_alerts_dropped_total{reason}` - alerts dropped before delivery (`dedup`, `throttle`)
- `ebpfsentinel_alerts_exported_total{destination}` - alerts handed off to an external sender
- `ebpfsentinel_alert_sender_circuit_state{destination}` - sender circuit breaker state (0=closed, 1=half-open, 2=open)
- `ebpfsentinel_alerts_sse_subscribers` - live SSE subscriber count
- `ebpfsentinel_false_positives_total{component, rule_id}` - alerts marked as false positives
