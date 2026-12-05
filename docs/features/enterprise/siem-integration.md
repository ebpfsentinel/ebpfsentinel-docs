# SIEM Integration

> **Edition: Enterprise and above**

## Overview

Native connectors for 10 enterprise SIEM and data lake platforms with durable buffering (redb-backed), Elastic Common Schema (ECS) mapping, fan-out to multiple destinations, circuit breaker protection, OTLP at-least-once delivery with retry/backoff, and an on-demand IOC scan of the events still in the buffer, not yet exported.

## Supported Platforms

| Platform | Protocol | Format | Key Features |
|----------|----------|--------|--------------|
| **Splunk** | HTTP Event Collector (HEC) | Splunk envelope | Indexer acknowledgement, channel management, configurable sourcetype/index |
| **Elasticsearch** | Bulk API | ECS (NDJSON) | ApiKey or Basic auth, date-patterned index names |
| **OpenSearch** | Bulk API | ECS (NDJSON) | Basic auth only, API-compatible with Elasticsearch |
| **Wazuh** | REST API | ECS + agent_name | JWT auth (auto-refresh on 401), agent-based integration |
| **Microsoft Sentinel** | CEF over Syslog | CEF | RFC 5424 syslog, TLS/TCP transport, 6 custom extension fields |
| **IBM QRadar** | LEEF over Syslog | LEEF 2.0 | Tab-delimited fields, TLS/TCP transport |
| **Generic Syslog** | JSON or OCSF over Syslog | JSON or OCSF Detection Finding + RFC 5424 | TLS or TCP transport, all optional fields, `format: ocsf` for OCSF collectors |
| **OTLP** | HTTP JSON | OTLP Logs | At-least-once delivery, retry with exponential backoff |
| **S3** | HTTP PUT | NDJSON (gzip) | Date-partitioned keys, S3/MinIO/R2 compatible, optional gzip compression |
| **ClickHouse** | HTTP POST | JSONEachRow | Retry with exponential backoff, basic auth, configurable database/table |

## Architecture

```
Alert (OSS domain)
  └── SiemEvent (enterprise domain: event_id, tenant_id, alert, delivery_attempt)
        └── SiemExportService
              ├── Broadcast Channel (capacity 1024, for analytics bridge)
              └── RedbSiemBuffer (durable, FIFO, configurable max size)
                    └── Batch Assembler (size + time triggers)
                          └── Circuit Breaker (3-state: Closed → Open → HalfOpen)
                                └── Fan-Out (concurrent export to N destinations)
                                      ├── Splunk HEC Exporter
                                      ├── Elasticsearch Bulk Exporter
                                      ├── OpenSearch Bulk Exporter
                                      ├── Wazuh API Exporter
                                      ├── Sentinel CEF Exporter
                                      ├── QRadar LEEF Exporter
                                      ├── Syslog JSON Exporter
                                      ├── OTLP Enterprise Exporter (retry + backoff)
                                      ├── S3 Data Lake Exporter (NDJSON gzip)
                                      └── ClickHouse Exporter (JSONEachRow)
```

## SiemEvent

Each event wraps an OSS alert with enterprise metadata:

| Field | Description |
|-------|-------------|
| `event_id` | UUIDv7 (time-ordered) |
| `tenant_id` | Optional multi-tenancy scope |
| `alert` | Original OSS alert |
| `export_timestamp_ms` | When the export loop read the event off the buffer to send it, in epoch milliseconds, not when it was queued. Set on every delivery, a redelivery included |
| `destination_name` | The connector carrying this copy (`splunk`, `syslog`, ...): each destination of the fan-out receives the event under its own name |
| `delivery_attempt` | How many deliveries of this event already failed: `0` on the first, `1` on the first redelivery. Counted in the buffer beside the event, so a batch replayed after a restart still says it is a redelivery |
| `l7_enrichment` | Enterprise L7 enrichment, when the advanced L7 pipeline produced one. A side channel, so the OSS alert stays as the datapath wrote it |

## ECS Mapping

The Elasticsearch, OpenSearch and Wazuh connectors map each event to
[Elastic Common Schema](https://www.elastic.co/guide/en/ecs/current/index.html).
The other seven do not: Splunk, S3 and ClickHouse carry the `SiemEvent` as it is
stored, and Sentinel, QRadar and generic syslog carry CEF, LEEF and their own
flat JSON. A deployment normalising on ECS therefore reads it off an index, not
off every destination.

| ECS Field | Source |
|-----------|--------|
| `event.id` | UUIDv7 |
| `event.kind` | `"alert"` |
| `event.category` | `["network"]` |
| `event.action` | Alert action |
| `event.severity` | 1 (low) to 4 (critical) |
| `event.module` | `"ebpfsentinel"` |
| `event.dataset` | `"ebpfsentinel.{component}"` |
| `@timestamp` | ISO 8601 |
| `rule.id`, `rule.name` | The rule that raised the alert, under both names. There is one identifier, and a rule name that changed on every row would be a grouping nobody can use |
| `ebpfsentinel.alert_id` | The alert's own identifier, `{timestamp}-{rule}-{sequence}` |
| `source.ip`, `source.port` | Source address. Left off entirely when the agent resolved no socket |
| `destination.ip`, `destination.port` | Destination address. Left off entirely when the agent resolved no socket |
| `network.transport` | tcp/udp/icmp. Left off with the addresses |
| `process.executable`, `process.name` | The binary the writing process was running, and its own name. DLP, when the path was resolved |
| `process.pid` | The process the write came from: the kernel's thread group id, the number `ps` shows |
| `process.thread.id` | The thread inside it that wrote: what the kernel calls the pid. A multi-threaded writer has one `process.pid` and as many of these as it has threads |
| `ebpfsentinel.process.executable_dev`, `ebpfsentinel.process.executable_inode` | The executable's `(dev, ino)` identity. ECS has no attribute for it, so it sits under the custom namespace rather than being dropped |
| `ebpfsentinel.process.executable_source` | How the path was obtained: `process_at_alert_time` |
| `ebpfsentinel.flow_source` | How the five-tuple was obtained: `kernel_socket` or `task_socket_correlation`. Absent means the address fields are absent too |
| `ebpfsentinel.workload.source` | How the workload was reached: `socket`, `flow` or `process`. Present whenever the workload block is |
| `ebpfsentinel.workload.exe_hash` | The digest of the executable, `sha256:<hex>` or `fsverity-sha256:<hex>`, where the agent could open the file |
| `process.hash.sha256` | The same digest as bare hex, written only for `sha256:`: ECS defines it as the SHA-256 of the file, which an fs-verity digest is not |
| `container.id`, `container.image.name` | The container the process runs in, where the node resolved one |
| `orchestrator.type`, `orchestrator.resource.type`, `orchestrator.resource.name`, `orchestrator.namespace` | `kubernetes`, `pod`, the pod and its namespace, on a Kubernetes node |
| `user.id` | The uid that opened the socket, as a string, which is what ECS asks for |
| `ebpfsentinel.workload.cgroup`, `ebpfsentinel.workload.service_account`, `ebpfsentinel.workload.unit` | The cgroup v2 id, the pod's service account and the systemd unit. ECS has no attribute for any of the three |
| `process.parent.pid`, `process.parent.executable`, `process.parent.name`, `process.parent.user.id` | The process that started this one, where the process table holds it |
| `ebpfsentinel.workload.ancestry` | Up to eight ancestors on one line, parent first, since ECS names the parent and stops there; `ebpfsentinel.workload.ancestry_truncated` and `_incomplete` are written only when true |
| `message` | Alert message |
| `threat.indicator.type` | Threat type (if present) |
| `threat.indicator.confidence` | Confidence as the keyword ECS defines (if present): `None` for 0, `Low` for 1-29, `Medium` for 30-69, `High` for 70 and above |
| `ebpfsentinel.confidence` | The same confidence as the 0-100 number, beside the keyword |
| `threat.framework`, `threat.technique.id` | `MITRE ATT&CK` and the technique the alert names (every ML anomaly names one), else the one the L7 enrichment names. The alert's own wins when both are present |
| `threat.technique.name`, `threat.tactic.name` | The technique's name and its tactic, from the same source |
| `ebpfsentinel.ml.engine`, `ebpfsentinel.ml.score` | The ML engine that raised the anomaly (`baseline`, `ewma` or `fused`) and its score. ECS has no attribute for either |
| `ebpfsentinel.tls.client.ja4` | The client JA4 fingerprint the TLS intelligence attached. ECS defines `tls.client.ja3` and nothing for JA4, so it sits under the custom namespace |
| `vulnerability.category` | The OWASP category, as a one-element array, from the L7 enrichment |
| `http.request.method`, `url.path` | The HTTP request the L7 enrichment saw |
| `ebpfsentinel.l7.http_fingerprint` | A stable hash of the HTTP method and path. ECS has no field for a request fingerprint, so it sits under the custom namespace |
| `ebpfsentinel.l7.inspect_category`, `ebpfsentinel.l7.enrichment_source` | The L7 inspection category and which engine produced the enrichment |
| `ebpfsentinel.l7.db_protocol`, `ebpfsentinel.l7.db_command`, `ebpfsentinel.l7.db_target`, `ebpfsentinel.l7.query_fragment` | The database request the L7 enrichment saw |
| `ebpfsentinel.compliance.pci_dss` | The PCI DSS controls the L7 enrichment mapped |
| `ebpfsentinel.tenant_id` | Tenant ID (custom field) |
| `ebpfsentinel.component` | OSS component |

### Attribution fields, and what their absence means

A DLP alert can name the binary that wrote the data and the destination it
went to, and each of the two says how it was obtained. The rule across every
format is the same: what the agent could not resolve is **absent**, never
written out as a zero. An alert the agent could trace to no socket carries no
`source.*`, no `destination.*`, no `network.transport` and no flow provenance -
rather than a connection from `0.0.0.0:0`, which a correlation rule would read
as a real address. An alert whose process was gone before it was raised carries
no process fields.

None of these fields carries matched content: the excerpt stays redacted
exactly as it was before the attribution fields existed, and that is asserted
over every format rather than reviewed.

### The workload block, in every format

An alert the node could attribute carries a workload block naming the process
that opened the flow: the pid, how it was reached, the executable, the uid, the
cgroup, and the container, image, pod, namespace and service account where
there are any. Every format writes it from one predicate, so no document can
claim a process number of zero: a block naming pid 0 is a block that resolved
nothing, and the kernel's swapper opens no connections.

| Format | Where it lands |
|---|---|
| ECS | `process.*`, `container.*`, `orchestrator.*` and `user.id` where ECS has an attribute, `ebpfsentinel.workload.*` for the three it does not |
| OCSF | `process` (file, name, pid, `process.user.uid`), `container` with its `image`, and one `resources[]` entry of type `pod`; the source word, cgroup, service account and systemd unit sit under `unmapped`; the ancestors nest as `process.parent_process`, each holding its own, with the kernel start time and whether it has exited under `xattributes`, and `ancestry_truncated` or `ancestry_incomplete` under `unmapped` when true |
| CEF | `workloadSource`, `spid`, `sproc`, `filePath`, `suid`, then `cgroupId`, `containerId`, `containerImage`, `podName`, `podNamespace`, `serviceAccount`, `systemdUnit`, `parentPid` and `workloadAncestry` as additional extensions, because the six `cs` slots are already spoken for |
| LEEF | `workloadSource`, `processId`, `processName`, `executablePath`, `userId`, `cgroupId`, `containerId`, `containerImage`, `podName`, `podNamespace`, `serviceAccount`, `systemdUnit`, `parentPid`, `workloadAncestry` |
| Syslog JSON | A `workload` object: `source`, `pid`, `exe`, `command_line`, `uid`, `cgroup_id`, `container`, `image`, `pod`, `namespace`, `service_account`, `unit`, `exe_hash`, `ancestry` and `parent_pid`, each only when resolved |
| Splunk HEC | The `workload` object of the event, serialized whole under its own names |

Where the other end of the flow is an address another node of the fleet
holds, the block gains a peer half read from the list of remote identities the
console hands each node. It is a corroboration rather than a reading - the
node holding the address published it, nothing on the wire carried it - so no
format puts it on a standard destination attribute: ECS writes it under
`ebpfsentinel.workload.peer.*`, OCSF under `unmapped.peer_workload`, CEF and
LEEF as `workloadPeerSource`, `workloadPeerAddress`, `workloadPeerNode`,
`workloadPeerKind`, `workloadPeerListVersion` and then `workloadPeerPod` and
its siblings, and Splunk HEC as `workload.peer`. Every one of them leads with
`remote_list` as the source, beside the address, the node, the kind, the list
version and whatever names that node published. A list older than a
pod's move names the pod that left, which is why the version travels with it.

An alert that already named its own process keeps it: the block fills the
process fields only where the alert itself resolved none, so a document never
carries two process numbers that could disagree. A flow the node only
forwarded, which is every transited flow on a router or a NAT, carries no
block at all rather than an empty one.

## Durable Buffer

Events are buffered in a **redb-backed** durable store (not in-memory ring buffer),
`/var/lib/ebpfsentinel/siem_buffer.redb`. The agent creates that directory,
owner-only, when it is missing. Where it cannot, SIEM export does not start and
the startup log names the directory and the reason; the buffer is never moved to
the temporary directory, where it would claim to hold events across a restart
and lose them at the next reboot.

| Setting | Default | Description |
|---------|---------|-------------|
| `buffer_size_bytes` | 1 GB | Maximum buffer size |
| `batch_size` | 1,000 | Events per batch |
| `flush_interval_ms` | 5,000 | Maximum time before flush |

Key properties:

- **Persistence** - events survive agent restart (redb transactions)
- **FIFO eviction** - oldest events dropped when buffer cap exceeded
- **Dropped counter** - `dropped_total` is read from the buffer itself, so it
  counts the events FIFO eviction discarded as well as the ones an enqueue
  refused outright. An eviction is the buffer working as designed and the
  submitting call still succeeds, so a figure counted from failed submissions
  alone would read zero during exactly the condition it exists to report.
- **At-least-once delivery** - a batch is acknowledged by the sequence numbers
  it was read under, and only after a successful export. An eviction that
  happens while a batch is in flight moves the head of the buffer, so an
  acknowledgement by position would retire whatever had arrived at the head
  instead of what was actually sent.
- **Recovery** - on startup, scans stored events to rebuild sequence positions
- **Delivery attempts** - a failed export counts one attempt against every event of the batch, in a table beside the events; the next read hands each event back with `delivery_attempt` raised, and an acknowledgement or an eviction removes the count with the event

Batches are flushed when either the batch size or flush interval is reached, whichever comes first. A submission that fills a batch wakes the export loop immediately rather than leaving the burst to wait out the interval.

## Circuit Breaker

Three-state circuit breaker protects against cascading failures:

| State | Behavior |
|-------|----------|
| `Closed` | Normal operation, exports proceed |
| `Open` | Exports skipped, timer running |
| `HalfOpen` | Single probe attempt, revert to Closed on success |

| Setting | Default | Description |
|---------|---------|-------------|
| `failure_threshold` | 5 | Consecutive failures before circuit opens |
| `reset_timeout_ms` | 30,000 | Time before transitioning Open → HalfOpen |

## Fan-Out

Multiple SIEM destinations can be configured simultaneously. `FanOutExporter` sends every batch to ALL wrapped exporters **concurrently**: the destinations are polled together, so N of them cost the slowest rather than the sum, and one slow endpoint does not delay the others. Every exporter is driven to completion even when one of them fails. Returns `Ok(())` only if all succeed; returns first error on partial failure.

## Connector Details

### Splunk HEC

- **Envelope**: `{"event": <SiemEvent JSON>, "sourcetype": "...", "index": "...", "time": <float>}` - the event as the buffer holds it, alert and enterprise metadata together, rather than an ECS document
- **Attribution fields**: `event.alert.executable_path`, `executable_dev`, `executable_inode`, `executable_source` and `flow_source` ride the alert under their own names, and a field the agent did not resolve is not serialized at all
- **Workload block**: `event.alert.workload` rides the alert whole, under the same names the agent's own API serves, and is absent for a flow with no local process
- **Batch format**: NDJSON (newline-delimited envelopes)
- **Authentication**: `Authorization: Splunk {token}`
- **Channel**: UUIDv7-based channel ID per exporter instance (for ACK correlation)
- **ACK flow** (when `use_ack: true`): send with `X-Splunk-Request-Channel`, poll ACK endpoint 3 times (1s intervals)

### Elasticsearch

- **Endpoint**: `{endpoint}/_bulk`
- **Format**: NDJSON with action line + ECS document per event
- **Authentication priority**: ApiKey > Basic > None
- **Index pattern**: `ebpfsentinel-{yyyy.MM.dd}` (date resolved from event timestamp)
- **Response validation**: checks `{"errors": false}`, counts failed items, extracts first error

### OpenSearch

- API-compatible with Elasticsearch
- **Basic auth only** (no ApiKey support)

Index lifecycle (ILM on Elasticsearch, ISM on OpenSearch) is configured on the cluster, not by the exporter: the connector only writes documents into the date-patterned index.

### Wazuh

- **Auth flow**: `POST /security/user/authenticate` → JWT token → cached in Mutex
- **Token management**: auto-refresh on 401 response (re-authenticate and retry once)
- **Event format**: `{"events": [<ECS doc with agent.name>, ...]}`

### Microsoft Sentinel (CEF)

- **Format**: `CEF:0|eBPFsentinel|Agent|1.0|{rule_id}|{message}|{severity}|{extensions}`
- **CEF severity**: Low→3, Medium→5, High→7, Critical→10
- **Extensions**: `act`, `externalId` (the event id), `rt` (epoch milliseconds, one of the forms the CEF standard accepts), then `src`, `dst`, `spt`, `dpt`, `proto` when a socket was resolved, then the custom fields below
- **Custom fields**, each written beside its label and only when the alert carries the value:

  | Key | Label | Value |
  |---|---|---|
  | `cs1` | `Component` | The OSS component that raised the alert, always written |
  | `cs2` | `TenantId` | The tenant, in multi-tenant mode |
  | `cs3` | `ThreatType` | The threat type |
  | `cn1` | `Confidence` | The threat-intelligence confidence, 0 to 100 |
  | `cs4` | `AttackType` | The DDoS attack type |
  | `cs5` | `MatchedDomain` | The domain a rule matched |
  | `cs6` | `DataType` | The DLP data type |
  | `flexString1` | `ExecutableSource` | How the executable path was obtained |
  | `flexString2` | `FlowSource` | How the five-tuple was obtained |

- **Process attribution**: `sproc` (binary name), `filePath` (full path), `spid` (the process, the kernel's thread group id), `threadId` (the writing thread, the kernel's pid; CEF has no standard key for it), `fileId` (executable inode)
- **Detection**: `mitreTechniqueId`, `mitreTechniqueName`, `mitreTactic` when the alert names an ATT&CK technique, `mlEngine` and `mlAnomalyScore` on an ML anomaly, `ja4` when the TLS intelligence attached a client fingerprint, as additional extensions since the six `cs` slots are spoken for
- **Escaping**: `\\` and `\|` in header fields, where a line break becomes a space; `\\` and `\=` in extension values, where a line break is written `\n` or `\r`
- **Wrapped in RFC 5424 syslog** (facility=1/user, severity mapped to syslog levels)

### IBM QRadar (LEEF)

- **Format**: `LEEF:2.0|eBPFsentinel|Agent|1.0|{event_id}|x09|{tab-delimited key=value pairs}`; `x09` declares the tab as the attribute delimiter
- **Fields**: `devTime` (ISO 8601 UTC with milliseconds, e.g. `2024-03-08T16:00:00.123Z`), `devTimeFormat` (`yyyy-MM-dd'T'HH:mm:ss.SSSX`, the pattern QRadar reads `devTime` with), `sev` (an integer from 1 to 10: Low→3, Medium→5, High→7, Critical→10, the same points as CEF), `action`, `ruleId`, `msg`, `component`, then `src`, `dst`, `srcPort`, `dstPort`, `proto` when a socket was resolved
- **Optional fields**, each only when the alert carries the value: `tenantId`, `threatType`, `confidence` (0 to 100), `attackType`, `matchedDomain`, `dataType`
- **Process attribution**: `processName`, `executablePath`, `processId` (the process, the kernel's thread group id), `threadId` (the writing thread, the kernel's pid), `executableDev`, `executableInode`, `executableSource`, `flowSource`
- **Detection**: `mitreTechniqueId`, `mitreTechniqueName`, `mitreTactic`, `mlEngine`, `mlAnomalyScore` and `ja4`, each only when the alert carries it
- **Escaping**: tabs and line breaks in values become spaces (tab is the attribute delimiter); `\\` and `\|` are escaped in the event id, a header field
- **Wrapped in RFC 5424 syslog**

### Generic Syslog (JSON or OCSF)

- **Format**: chosen by `format`, `json` by default
  - `json`: the agent's own flat JSON document; the syslog message id is the rule id
  - `ocsf`: one OCSF 1.3.0 Detection Finding (class `2004`, category `2`) per alert; the syslog message id is `OCSF`
- **Fields** (`json`):
  - `event_id`, `timestamp`, `severity`, `rule_id`, `rule_name`, `alert_id`, `action`, `component`, `message`, always
  - `src_ip`, `dst_ip`, `src_port`, `dst_port`, `protocol` when a socket was resolved, and all five absent otherwise, as in every other format
  - `executable_path`, `process_name`, `pid` (the process, the kernel's thread group id), `tid` (the writing thread), `executable_dev`, `executable_inode`, `executable_source`, `flow_source`, and the `workload` object above; `pid` and `executable_path` come from the workload block only where the alert named none
  - `tenant_id`, `threat_type`, `confidence`, `attack_type`, `matched_domain`, `data_type`, `mitre_technique_id`, `mitre_technique_name`, `mitre_tactic`, `ml_engine`, `ml_anomaly_score`, `ja4_fingerprint`, each only when the alert carries it
- **Fields** (`ocsf`):
  - `severity_id` 2 to 5 for low to critical
  - `action_id` / `disposition_id`: `Allowed` / `Detected` for an alert-mode rule, `Denied` / `Blocked` for a block-mode rule
  - `finding_info.analytic.uid` is the rule id, `finding_info.attacks` the MITRE ATT&CK technique when the alert carries one
  - `src_endpoint`, `dst_endpoint` and `connection_info` carry the flow, and are all three absent when the agent resolved no socket
  - `process` and `actor.process` carry the writing process: `process.file.path`, `process.file.name`, `process.file.uid` (the executable inode), `process.name`, `process.pid` (the process, the kernel's thread group id) and `process.tid` (the writing thread, the kernel's pid), and the object is absent when nothing about the process was resolved
  - `container` and one `resources[]` entry of type `pod` carry the container, its image, the pod and the namespace, and both are absent for a host process
  - `metadata.tenant_uid` is the tenant in multi-tenant mode
  - `confidence_score` is the threat-intelligence confidence
  - Anything OCSF has no attribute for (threat type, DDoS attack type, DLP data type, JA4, ML engine and score, the executable device number, the two provenance words `executable_source` and `flow_source`, and the workload's source word, cgroup id, service account and systemd unit) sits under `unmapped`

### Shared Syslog Transport

Used by Sentinel, QRadar, and generic Syslog connectors:

- **Persistent connection**: TCP or TLS, lazily established, Tokio Mutex-protected
- **Reconnection**: one retry on I/O error
- **Framing**: octet-counting format (`{len} {message}\n`, per RFC 6587), which
  is what makes a stream transport unambiguous; the message inside the frame is
  RFC 5424
- **Transport**: TCP or TLS only. There is no UDP sender: a datagram carries no
  delivery signal, and the export path retries on write failure, which needs a
  stream
- **TLS**: rustls with configurable CA cert, optional `verify_tls=false`

## OTLP Enterprise Connector

An 8th connector sends events to any OpenTelemetry-compatible collector (Grafana
Alloy, the OpenTelemetry Collector, Datadog Agent, ...) with **at-least-once
delivery** guarantees - unlike the OSS fire-and-forget OTLP sender. It emits the
logs signal only, so the collector behind it routes to a log backend (Loki,
Elasticsearch, OpenSearch, Splunk, ...); there are no traces and no OTLP metrics
for a trace store to receive.

Key features:

- **Exponential backoff retry** - configurable `max_retries` (default 3) with `initial_backoff_ms` (default 500 ms, doubles each retry)
- **Durable buffer integration** - events are persisted in the redb buffer before export; only acked after successful HTTP 2xx response from the collector
- **Circuit breaker protection** - inherits the same 3-state circuit breaker as all other SIEM connectors
- **OTLP/HTTP JSON format** - sends to `{endpoint}/v1/logs` with `resourceLogs` → `scopeLogs` → `logRecords` structure
- **Attributes**: `alert.component`, `alert.rule_id` and, when the alert names one,
  `mitre.technique.id` - the same three the OSS sender writes - plus `event.id`,
  `ebpfsentinel.tenant_id` when the event belongs to a tenant, and the L7 enrichment
  fields under the names the other connectors already use (`threat.technique.id`,
  `http.request.method`, `url.path`, and the rest)
- **Severity**: `severityNumber` follows the OpenTelemetry logs data model (9 INFO,
  13 WARN, 17 ERROR, 21 FATAL) and `severityText` carries the product's own word
  (`low`, `medium`, `high`, `critical`), so a collector can filter on either
- **Resource**: `service.name`, `service.version` and `service.instance.id` - the
  same set the OSS sender writes, so one collector holding a fleet can say which
  deployment a record came from, and `OTEL_RESOURCE_ATTRIBUTES` and
  `OTEL_SERVICE_NAME` override it in the order the OpenTelemetry specification
  states
- **Timestamps**: `timeUnixNano` is when the alert happened and
  `observedTimeUnixNano` is when the exporter picked it up, which is what makes a
  buffered replay after an outage readable as a replay rather than as a burst

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  siem:
    enabled: true
    otlp:
      endpoint: http://otel-collector:4318
      timeout_ms: 5000          # per-request timeout
      max_retries: 3            # retries before failing to circuit breaker
      initial_backoff_ms: 500   # first retry delay (doubles each time)
```

The OTLP connector plugs into the existing fan-out pipeline - it can run alongside Splunk, Elasticsearch, or any other connector simultaneously.

## S3 Data Lake Connector

Exports events as NDJSON (one JSON object per line) to any S3-compatible object store for long-term retention and threat hunting via tools like Athena, Trino, or Spark.

Key features:

- **Date-partitioned keys** - objects stored as `{prefix}/year=YYYY/month=MM/day=DD/hour=HH/{batch_id}-{writer}-{sequence}.ndjson.gz` for efficient partition pruning; `writer` is random per process and `sequence` counts its batches, so two agents or two batches in one millisecond never overwrite each other
- **Gzip compression** - configurable (enabled by default), reduces storage costs by 80-90%. The key follows it: with `compress: false` the object is written as `.ndjson`, so a reader is never handed plain text under a gzip name
- **S3-compatible** - works with AWS S3, MinIO, Cloudflare R2, DigitalOcean Spaces, or any S3 API-compatible store, addressed path-style (`{endpoint}/{bucket}/{key}`)
- **Authentication** - with an access key and its secret, every write is signed with Signature Version 4 for the configured `region`. With either half missing the write leaves unsigned, which only a bucket open to anonymous writes accepts: no instance role or environment variable is looked up

```yaml
enterprise:
  siem:
    s3:
      endpoint: http://minio:9000           # or https://s3.amazonaws.com
      bucket: siem-data-lake
      prefix: ebpfsentinel/siem
      region: us-east-1                      # signature region (default us-east-1; auto for R2)
      access_key_id: AKIAIOSFODNN7EXAMPLE   # with the secret: Signature Version 4
      secret_access_key: wJalrXUtnFEMI...   # without both: unsigned writes
      compress: true                         # gzip (default: true)
      timeout_ms: 10000
```

## ClickHouse Connector

Exports events directly to a ClickHouse table via the HTTP interface for real-time analytics and long-term retention with sub-second query performance.

Key features:

- **HTTP JSONEachRow format** - native ClickHouse ingestion format, no intermediate transform needed
- **Retry with backoff** - configurable `max_retries` and `initial_backoff_ms`
- **Basic auth** - optional username/password
- **Configurable target** - database and table name

```yaml
enterprise:
  siem:
    clickhouse:
      endpoint: http://clickhouse:8123
      database: default
      table: siem_events
      username: default                     # optional
      password: secret                      # optional
      timeout_ms: 5000
      max_retries: 3
      initial_backoff_ms: 500
```

Both data lake connectors plug into the existing fan-out pipeline and can run alongside any other SIEM connector simultaneously.

## Retroactive IOC Matching

The retroactive IOC scan matches a set of IOC addresses you submit against the events **still in the SIEM buffer**: those no connector has exported yet. It catches a connection to C2 infrastructure or a malware address made _before_ the IOC was known, as long as that event is still waiting for export.

What it does not do:

- It does not run on its own when a feed loads new indicators. It runs when `POST /api/v1/siem/retro-ioc-scan` (or `siem retro-scan`) is called, with the indicators in the request.
- It does not reach the events already exported. An event leaves the buffer once a connector has acknowledged it, so on a healthy pipeline the buffer holds seconds of traffic, and hours only while a destination is down. The history is in your SIEM: search it there for an indicator older than what the buffer holds.

### How It Works

1. Submit a set of IOC IPs via `POST /api/v1/siem/retro-ioc-scan`
2. The engine calls `SiemBuffer::scan_all()` to read the events still buffered without removing them
3. `RetroIocEngine::scan_events()` matches each event's `src_addr` and `dst_addr` against the IOC set
4. Returns a `RetroIocScanResult` with match count, scan duration, and detailed per-match alerts

### Retroactive Alert Fields

Each `RetroIocAlert` contains:

| Field | Description |
|-------|-------------|
| `original_event_id` | UUID of the buffered event that matched |
| `original_timestamp_ns` | When the original event occurred |
| `matched_ioc_ip` | The IOC IP that matched |
| `match_direction` | `"src"` or `"dst"` |
| `threat_type` | IOC threat category (malware, c2, scanner...) |
| `confidence` | IOC confidence score (0-100) |
| `feed_id` | Source feed identifier |
| `component` | Original alert's component (ids, firewall...) |
| `detected_at_ms` | When the retroactive match was found |

### Example Request

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://agent:8444/api/v1/siem/retro-ioc-scan \
  -H 'Content-Type: application/json' \
  -d '{
    "iocs": [
      {"ip": "198.51.100.1", "threat_type": "c2", "confidence": 95, "feed_id": "alienvault-otx"},
      {"ip": "203.0.113.42", "threat_type": "malware", "confidence": 80, "feed_id": "abuse-ch"}
    ]
  }'
```

### Example Response

```json
{
  "events_scanned": 12847,
  "matches_found": 3,
  "scan_duration_ms": 42,
  "retroactive_alerts": [
    {
      "original_event_id": "019606a2-...",
      "original_timestamp_ns": 1742000000000,
      "matched_ioc_ip": "198.51.100.1",
      "match_direction": "dst",
      "threat_type": "c2",
      "confidence": 95,
      "feed_id": "alienvault-otx",
      "component": "ids",
      "detected_at_ms": 1742300000000
    }
  ]
}
```

The scan operates on the durable buffer's current contents: the events not yet exported, bounded by `buffer_size_bytes`. `events_scanned` says how many that was.

## Metrics

`SiemExportService` tracks:

| Metric | Type | Description |
|--------|------|-------------|
| `ebpfsentinel_ent_siem_events_exported_total` | Counter | Lifetime exported count |
| `ebpfsentinel_ent_siem_events_dropped_total` | Counter | Buffer overflow drops |
| `ebpfsentinel_ent_siem_export_errors_total` | Counter | Failed export attempts |
| `ebpfsentinel_ent_siem_buffer_size_bytes` | Gauge | Current buffer size |
| `ebpfsentinel_ent_siem_connectors` | Gauge | Configured connectors |
| `ebpfsentinel_ent_siem_circuit_state` | Gauge | Circuit breaker state |

There is no `pending_events` series: what is awaiting delivery is the buffer, read
as `ebpfsentinel_ent_siem_buffer_size_bytes`, in bytes rather than in events.

## Configuration

```yaml
enterprise:
  siem:
    enabled: true
    buffer_size_bytes: 1073741824       # 1 GB
    batch_size: 1000
    flush_interval_ms: 5000
    failure_threshold: 5
    reset_timeout_ms: 30000

    splunk:
      endpoint: https://splunk.internal:8088
      token: <hec-token>
      sourcetype: ebpfsentinel
      index: ebpfsentinel                # optional
      use_ack: false
      verify_tls: true

    elasticsearch:
      endpoint: https://es.internal:9200
      api_key: <api-key>                 # or username/password for Basic auth
      index_pattern: "ebpfsentinel-{yyyy.MM.dd}"
      verify_tls: true

    opensearch:
      endpoint: https://opensearch.internal:9200
      username: admin
      password: <password>
      index_pattern: "ebpfsentinel-{yyyy.MM.dd}"
      verify_tls: true

    wazuh:
      endpoint: https://wazuh.internal:55000
      username: <user>
      password: <pass>
      agent_name: ebpfsentinel
      verify_tls: true

    sentinel:
      endpoint: sentinel.internal:514
      transport: tls                     # tcp or tls
      ca_cert: /etc/ebpfsentinel/ca.pem
      verify_tls: true
      hostname: ebpfsentinel

    qradar:
      endpoint: qradar.internal:514
      transport: tls
      ca_cert: /etc/ebpfsentinel/ca.pem
      verify_tls: true
      hostname: ebpfsentinel

    syslog:
      endpoint: syslog.internal:514
      transport: tls
      ca_cert: /etc/ebpfsentinel/ca.pem
      verify_tls: true
      hostname: ebpfsentinel
      format: json                       # json or ocsf

    otlp:
      endpoint: http://otel-collector:4318
      timeout_ms: 5000
      max_retries: 3
      initial_backoff_ms: 500

    s3:
      endpoint: http://minio:9000
      bucket: siem-data-lake
      prefix: ebpfsentinel/siem
      compress: true
      timeout_ms: 10000

    clickhouse:
      endpoint: http://clickhouse:8123
      database: default
      table: siem_events
      timeout_ms: 5000
      max_retries: 3
      initial_backoff_ms: 500
```

Only configure the connectors you need. Unconfigured connectors are ignored.

A connector that fails to start, a CA file that does not exist or an endpoint the client refuses, is dropped alone: the agent logs the connector and the reason, the others export, and `GET /api/v1/siem/status` lists it under `failed_connectors`. When no connector starts at all, the agent logs it and runs without export; response, forensics and analytics keep working.

Automated response, forensics and analytics do not depend on this block. Every alert is published on an internal event bus that those engines read whether or not a SIEM is configured; the SIEM exporters receive each event from the same bus. The enterprise detectors publish there too: a TLS intelligence detection, beaconing and fingerprint-cluster outliers included, reaches the exporters under the component `tls-intelligence`, exactly as an IDS or firewall alert does.

## REST API

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/siem/status` | `siem status` | viewer | siem-integration | Export pipeline status (connectors started, connectors that failed to start with the reason, buffer size, pending events, exported/dropped/error counts). |
| `POST` | `/api/v1/siem/retro-ioc-scan` | `siem retro-scan` | operator | siem-integration | Match the IOCs in the request against the events still buffered, not yet exported. |

## Feature Gating

SIEM Integration requires a valid license with the `siem-integration` feature. Without a license, SIEM connectors are disabled and events are not exported.
