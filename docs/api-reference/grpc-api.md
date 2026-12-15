# gRPC API Reference

Two services speak gRPC across this product, and they exist for opposite
reasons. `AlertStreamService` is a client-facing read stream served by both
agents. `HaPeerService` is a peer-to-peer control channel between the nodes of
one enterprise HA cluster, and nothing outside that cluster has any business
calling it.

## Services at a glance

| Service | Agent | Port | Called by | Licence feature |
|---------|-------|------|-----------|-----------------|
| `ebpfsentinel.v1.AlertStreamService` | open source and enterprise | `50051` | clients, SIEMs, dashboards | none |
| `ebpfsentinel.enterprise.v1.HaPeerService` | enterprise | `9443` | the other nodes of the same HA cluster | `high-availability` |

## Alert streaming

Port: `50051` (configurable via `agent.grpc_port`). Served whatever the licence
carries, and by the enterprise agent as well as the open-source one.

The section below is generated from `proto/ebpfsentinel/v1/alerts.proto` in the
agent repository. Edit the proto, not this page.

<!-- BEGIN GENERATED MESSAGES -->

### AlertStreamService

Real-time alert streaming service.

```protobuf
rpc StreamAlerts(StreamAlertsRequest) returns (stream AlertEvent);
```

`StreamAlerts`: Server-streaming RPC: client subscribes and receives alerts in real time. A client that reads slower than alerts arrive misses the ones it fell behind on, and its stream ends with DATA_LOSS naming how many: subscribe again and backfill from GET /api/v1/alerts.

### StreamAlertsRequest

Request to subscribe to the alert stream with optional filters.

4 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `min_severity` | `string` | Optional severity filter (e.g. "high", "critical"). Empty = all severities. |
| 2 | `component` | `string` | Optional component filter (e.g. "ids", "dlp", "threatintel"). Empty = all components. |
| 3 | `mitre_tactic` | `string` | Optional MITRE ATT&CK tactic filter (e.g. "exfiltration"). Empty = all tactics. |
| 4 | `mitre_technique_id` | `string` | Optional MITRE ATT&CK technique ID filter (e.g. "T1041"). Empty = all techniques. |

### AlertEvent

A single alert event streamed to the client.

38 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `id` | `string` | Unique alert identifier. |
| 2 | `timestamp_ns` | `uint64` | Wall-clock timestamp in nanoseconds since UNIX epoch. |
| 3 | `component` | `string` | Originating component (e.g. "ids", "dlp", "threatintel"). |
| 4 | `severity` | `string` | Alert severity: "low", "medium", "high", "critical". |
| 5 | `rule_id` | `string` | Matched rule ID. |
| 6 | `action` | `string` | Action taken: "alert" or "block". |
| 7 | `src_addr` | `repeated uint32` | Source IP address as four big-endian uint32 words. IPv4: [v4, 0, 0, 0]. IPv6: full 128-bit address. |
| 8 | `dst_addr` | `repeated uint32` | Destination IP address (same encoding as src_addr). |
| 9 | `src_port` | `uint32` | Source port. |
| 10 | `dst_port` | `uint32` | Destination port. |
| 11 | `protocol` | `uint32` | IP protocol number (6=TCP, 17=UDP, etc.). |
| 12 | `message` | `string` | Human-readable alert message. |
| 13 | `is_ipv6` | `bool` | True if the addresses are IPv6. |
| 14 | `false_positive` | `bool` | Whether this alert has been marked as a false positive. |
| 15 | `src_domain` | `string` | Reverse-DNS domain for source IP (empty if not resolved). |
| 16 | `dst_domain` | `string` | Reverse-DNS domain for destination IP (empty if not resolved). |
| 17 | `src_domain_score` | `double` | Reputation score for source domain (0.0=clean, 1.0=malicious, -1 if absent). |
| 18 | `dst_domain_score` | `double` | Reputation score for destination domain (-1 if absent). |
| 31 | `src_geo` | `string` | GeoIP location for source IP (empty if not resolved). |
| 32 | `dst_geo` | `string` | GeoIP location for destination IP (empty if not resolved). |
| 19 | `confidence` | `int32` | ThreatIntel: IOC confidence score (0-100, -1 if absent). |
| 20 | `threat_type` | `string` | ThreatIntel: threat category (malware, c2, scanner, spam, other). Empty if absent. |
| 21 | `data_type` | `string` | DLP: data category (pci, pii, credentials, custom). Empty if absent. |
| 22 | `pid` | `uint32` | DLP: process ID that triggered the alert (0 if absent). |
| 23 | `tgid` | `uint32` | DLP: thread group ID (0 if absent). |
| 24 | `direction` | `int32` | DLP: direction (0=write, 1=read, -1 if absent). |
| 25 | `matched_domain` | `string` | IDS: matched domain name for domain-aware rules. Empty if absent. |
| 26 | `attack_type` | `string` | DDoS: attack type (SynFlood, UdpAmplification, etc.). Empty if absent. |
| 27 | `peak_pps` | `uint64` | DDoS: peak packets per second observed (0 if absent). |
| 28 | `current_pps` | `uint64` | DDoS: current smoothed packets per second / EWMA (0 if absent). |
| 29 | `mitigation_status` | `string` | What was done about the source: a DDoS mitigation state (Detecting, Active, Mitigated, Expired), or the outcome of blocking the source of an application attack (blocked, already_blocked, allow_listed, ceiling_reached, no_source, failed). Empty if absent. |
| 30 | `total_packets` | `uint64` | DDoS: total packets in attack (0 if absent). |
| 33 | `mitre_technique_id` | `string` | MITRE ATT&CK technique ID (e.g. "T1071", "T1499.001"). Empty if absent. |
| 34 | `mitre_technique_name` | `string` | MITRE ATT&CK technique name (e.g. "Application Layer Protocol"). Empty if absent. |
| 35 | `mitre_tactic` | `string` | MITRE ATT&CK tactic in kebab-case (e.g. "command-and-control"). Empty if absent. |
| 36 | `ja4_fingerprint` | `string` | JA4 TLS ClientHello fingerprint (e.g. "t13d1516h2_8daaf6152771_02713d6af862"). Empty if absent. |
| 37 | `container` | [`ContainerIdentity`](#containeridentity) | Container / Kubernetes provenance resolved from the event's cgroup_id. Unset for host-namespace processes (nothing to attribute). |
| 38 | `workload` | [`Workload`](#workload) | The process behind the flow, where the node could name one. Unset for a flow this node only forwarded, for a socket opened before the attribution hooks attached, and on a host whose kernel refused them. |

### Workload

The process a flow belongs to, as the agent resolved it. Mirrors the HTTP workload block field for field, so a console reading one and a SIEM reading the other describe the same process in the same words. A field is empty or zero where the node could not add it: a process table that has not seen the exec gives a pid and nothing more.

17 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `pid` | `uint32` | The process that owns the socket. Never zero in a message that exists. |
| 2 | `source` | `string` | How the process was reached: "socket" when the kernel's own handle on the socket answered, "flow" when the five-tuple was matched against the index of established connections, "process" when the event already named the task. The first and the third are read, the second is correlated. |
| 3 | `exe` | `string` | The executable path the process table recorded. Empty if absent. |
| 4 | `uid` | `uint32` | The real uid of the task when the socket was opened. Unset as 0 only where the table holds no uid, root being a legitimate 0. |
| 5 | `cgroup` | `uint64` | cgroup v2 id, as the kernel numbers it (0 if absent). |
| 6 | `container` | `string` | Container id, where the process runs in one. Empty if absent. |
| 7 | `image` | `string` | Container image. Empty if absent. |
| 8 | `pod` | `string` | Pod name, on a Kubernetes node. Empty if absent. |
| 9 | `namespace` | `string` | Namespace, on a Kubernetes node. Empty if absent. |
| 10 | `service_account` | `string` | Service account the pod runs as. Empty if absent. |
| 11 | `unit` | `string` | systemd unit, for a host process placed in one. Empty if absent. |
| 12 | `ancestors` | [`repeated WorkloadAncestor`](#workloadancestor) | The processes above this one, parent first, at most eight. Empty where the process table holds no parent for it. |
| 13 | `ancestry_truncated` | `bool` | The chain goes on past the last ancestor listed. |
| 14 | `ancestry_incomplete` | `bool` | The chain stops at an ancestor that was named and that the table does not hold, rather than at the root. |
| 15 | `peer` | [`PeerWorkload`](#peerworkload) | The workload at the other end of the flow, where its address is on another node of the fleet. Absent otherwise. |
| 16 | `command_line` | `string` | The command line, where the operator turned its capture on, with the secret-bearing shapes removed where argv was read. Empty if absent. |
| 17 | `exe_hash` | `string` | Digest of the executable, `fsverity-sha256:<hex>` where the kernel measured a file with fs-verity on, `sha256:<hex>` where the agent read its contents. Empty where the agent could not open the file. |

### PeerWorkload

The other end of a flow, as the node holding its address published it. Named from the list of remote identities the console hands this node, never read off the wire: a corroboration rather than a kernel reading.

11 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `address` | `string` | The remote address the name belongs to. |
| 2 | `source` | `string` | Always "remote_list" today, written out so a reader never has to know. |
| 3 | `node` | `string` | The node holding the address, as the console knows it. |
| 4 | `kind` | `string` | What sits behind the address: host, container, pod or guest. |
| 5 | `list_version` | `string` | The version of the list the name was read from. |
| 6 | `container` | `string` | Container name or id. Empty if absent. |
| 7 | `image` | `string` | Container image. Empty if absent. |
| 8 | `pod` | `string` | Pod name. Empty if absent. |
| 9 | `namespace` | `string` | Namespace. Empty if absent. |
| 10 | `service_account` | `string` | Service account. Empty if absent. |
| 11 | `guest` | `string` | Guest name, as its hypervisor gives it. Empty if absent. |

### WorkloadAncestor

One process above the one behind a flow.

6 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `pid` | `uint32` |  |
| 2 | `exe` | `string` | The executable path, where the table read one. Empty if absent. |
| 3 | `name` | `string` | The kernel's 16-byte command name. |
| 4 | `uid` | `uint32` | The uid it execed as. |
| 5 | `start_ns` | `uint64` | Kernel monotonic start time in nanoseconds, 0 where it was not read. |
| 6 | `exited` | `bool` | It has exited and is kept because this process descends from it. |

### ContainerIdentity

Container and Kubernetes provenance for an alert, resolved from the originating process's cgroup_id. Mirrors the HTTP alert DTO's container block. The Kubernetes fields are populated only when a k8s enricher attached pod metadata.

8 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `runtime` | `string` | Detected runtime (docker, containerd, crio, podman, lxc, unknown). |
| 2 | `id` | `string` | Container ID. |
| 3 | `cgroup_path` | `string` | cgroup path the resolver matched. |
| 4 | `namespace` | `string` | Kubernetes namespace (empty unless a k8s enricher attached metadata). |
| 5 | `pod` | `string` | Kubernetes pod name (empty unless a k8s enricher attached metadata). |
| 6 | `container_name` | `string` | Kubernetes container name (empty unless a k8s enricher attached metadata). |
| 7 | `name` | `string` | Container name (empty unless the Docker enricher attached metadata). |
| 8 | `image` | `string` | Image tag (empty unless the Docker enricher attached metadata). |

<!-- END GENERATED MESSAGES -->
### Slow consumers

Every subscriber reads from one in-memory broadcast channel holding the last
1000 alerts (`ALERT_CHANNEL_CAPACITY` in the agent's
`crates/infrastructure/src/constants.rs`). A subscriber that falls more than
that far behind loses the alerts it missed, and its stream ends with
`DATA_LOSS`, code [`API-063`](../errors/API-063.md), whose message names how
many; `ebpfsentinel_alerts_grpc_missed_total` counts them. A SIEM or any
reader that must hold every alert subscribes again and backfills from
[`GET /api/v1/alerts`](rest-api.md#get-apiv1alerts), with `from` set to the
timestamp of the last alert it received.

### Usage

```bash
# All alerts
grpcurl -plaintext localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts

# Only critical IDS alerts
grpcurl -plaintext -d '{"min_severity":"critical","component":"ids"}' \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts

# Filter by MITRE ATT&CK tactic
grpcurl -plaintext -d '{"mitre_tactic":"exfiltration"}' \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts

# Filter by MITRE ATT&CK technique ID
grpcurl -plaintext -d '{"mitre_technique_id":"T1041"}' \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts

# With TLS
grpcurl -cacert server.crt localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts
```

### Authentication

gRPC supports the same authentication methods as the REST API.

**Bearer token (JWT):** Pass via the `authorization` metadata header:

```bash
grpcurl -plaintext -H "authorization: Bearer <JWT>" \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts
```

**API key:** Pass via the `x-api-key` metadata header:

```bash
grpcurl -plaintext -H "x-api-key: sk-admin-key" \
  localhost:50051 ebpfsentinel.v1.AlertStreamService/StreamAlerts
```

The server checks `authorization` metadata first. If absent, it falls back to `x-api-key`. A `Bearer` value need not be a JWT: an API key is accepted there too, including the key the agent drew for itself at first start, so `-H "authorization: Bearer $EBPFSENTINEL_TOKEN"` works as it does on the REST API. An empty `Bearer` is refused without falling back.

### Refusals

A refused call carries a catalogue code, the same as the REST API's, in the
status details as a `google.rpc.ErrorInfo`: `reason` is the code, `domain` is
`docs.ebpfsentinel.io` and the `doc` metadata is the page that explains it.
A call without a valid credential ends `UNAUTHENTICATED` with
[`API-001`](../errors/API-001.md); a subscriber that fell behind the stream
ends `DATA_LOSS` with [`API-063`](../errors/API-063.md). Any client decoding
the `grpc-status-details-bin` trailer reads them; `grpcurl` prints them
under the error.

### Health Check

Standard gRPC health checking protocol:

```bash
grpcurl -plaintext localhost:50051 grpc.health.v1.Health/Check
```

### Reflection

gRPC server reflection is **disabled by default**. To enable it, set `agent.grpc_reflection` in your configuration:

```yaml
agent:
  grpc_reflection: true
```

Once enabled:

```bash
# List available services
grpcurl -plaintext localhost:50051 list

# Describe a service
grpcurl -plaintext localhost:50051 describe ebpfsentinel.v1.AlertStreamService
```

When reflection is disabled, `grpcurl list` will return an error. Use the proto file directly with `-proto` instead.

## HA peer service

Port: `9443` (configurable via `enterprise.ha.listen_addr`). Mounted by the
enterprise agent only, when the licence carries `high-availability` and
`enterprise.ha.enabled` is set. Neither condition met means nothing listens on
the port at all.

This is **not a client API**. The only legitimate caller is another node of the
same HA cluster: the RPCs carry leader elections and state replication between
peers, and the addresses that may call them are exactly the ones listed in
`enterprise.ha.peers` on each node.

### What each call does to the node that receives it

| RPC | Effect on the receiving node |
|-----|------------------------------|
| `RequestVote` | Grants or refuses a vote; a vote granted for a term ahead of its own makes it a follower and clears the leader it knew |
| `Heartbeat` | Accepts the caller as leader for that term, reverts to follower, resets the failover timer and answers with its own role |
| `ReplicateDelta` | Applies an incremental change to one category of runtime state - firewall rules, IPS rules, blocklists, NAT and QoS among them |
| `ReplicateSnapshot` | Replaces one whole category of runtime state with the payload |
| `RequestSnapshot` | Reads out a full snapshot of one category of its own state |

`ReplicateDelta`, `ReplicateSnapshot` and `RequestSnapshot` answer
`UNIMPLEMENTED` when replication is not configured.

### Trust boundary

The peer channel is mutual TLS 1.3. Each node holds one leaf signed by the
cluster's CA and presents it both as the listener's certificate and as its
client certificate when it dials a peer, so a connection completes only when
both ends verify against that CA. With `enterprise.ha.tls.peer_fingerprints`
set, each end also checks after the handshake that the other's leaf is one of
those SHA-256 fingerprints, so a certificate the same CA signed for something
else does not join the cluster. Key exchange follows `agent.tls.pq_mode`: with
`require`, both ends negotiate the hybrid `X25519MLKEM768` group or nothing,
and `ebpfsentinel_tls_handshakes_total` counts the group under the link
`ha-peer`.

The agent refuses to start replication when `enterprise.ha.enabled` is set and
there is no `tls` block, unless `enterprise.ha.insecure_plaintext: true` is
written out instead; the two together are refused as a contradiction. A node
running plaintext says so in a warning at every start. Plaintext is for a link
already inside a tunnel you terminate (a mesh sidecar, WireGuard): there,
whatever can open a TCP connection to the port can force a leadership change
with `RequestVote`, install firewall or IPS rules with `ReplicateSnapshot`, or
read a node's rule set out with `RequestSnapshot`.

Whatever the transport, treat `9443` the way you would treat a database
replication port:

- Bind it to the interface that carries peer traffic rather than to `0.0.0.0`,
  by setting `enterprise.ha.listen_addr` to that address.
- Allow it from the HA peer addresses and from nothing else, at the host
  firewall or the network policy.
- Never expose it to a client network, an ingress or the internet.

The HTTP API that *reports* on HA - `/api/v1/ha/status`, `/api/v1/ha/peers`,
`/api/v1/ha/failover` and the rest - is a different surface on port `8444` with
authentication and RBAC in front of it. See
[Enterprise REST API](rest-api-enterprise.md).

### Messages

The section below is generated from
`proto/ebpfsentinel/enterprise/v1/ha.proto` in the enterprise repository. Edit
the proto, not this page.

<!-- BEGIN GENERATED ENTERPRISE MESSAGES -->

### HaPeerService

Peer-to-peer control channel between the nodes of one HA cluster. Never a client API: the only caller is another node of the same cluster.

```protobuf
rpc RequestVote(VoteRequest) returns (VoteResponse);
rpc Heartbeat(HeartbeatRequest) returns (HeartbeatResponse);
rpc ReplicateDelta(ReplicateDeltaRequest) returns (ReplicationAckResponse);
rpc ReplicateSnapshot(ReplicateSnapshotRequest) returns (ReplicationAckResponse);
rpc RequestSnapshot(SnapshotRequest) returns (ReplicateSnapshotRequest);
```

`RequestVote`: A candidate asks this node for its vote in the term it names.

`Heartbeat`: The leader tells this node it is still alive, and learns this node's role.

`ReplicateDelta`: The leader pushes an incremental state update for one category.

`ReplicateSnapshot`: The leader pushes a full state snapshot for one category.

`RequestSnapshot`: A follower asks for a full snapshot of one category to catch up with.

### VoteRequest

A candidate's request for one node's vote.

2 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `candidate_id` | `string` | The candidate's node ID, a UUID. A value that does not parse is rejected. |
| 2 | `term` | `uint64` | The term the candidate is standing in. |

### VoteResponse

One node's answer to a candidate.

3 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `voter_id` | `string` | The answering node's ID. |
| 2 | `term` | `uint64` | The term the answering node is on, which may be ahead of the candidate's. |
| 3 | `granted` | `bool` | Whether the vote was granted. |

### HeartbeatRequest

The leader's periodic liveness message.

3 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `leader_id` | `string` | The leader's node ID, a UUID. A value that does not parse is rejected. |
| 2 | `term` | `uint64` | The term the leader is serving. |
| 3 | `tamper` | [`optional TamperNotice`](#tampernotice) | The leader agent's tamper notice. Absent where tamper protection is off. |

### HeartbeatResponse

One node's acknowledgement of a heartbeat.

4 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `node_id` | `string` | The answering node's ID. |
| 2 | `term` | `uint64` | The term the answering node is on. |
| 3 | `role` | `string` | The answering node's role: `leader`, `follower` or `candidate`. |
| 4 | `tamper` | [`optional TamperNotice`](#tampernotice) | The answering agent's tamper notice. Absent where tamper protection is off. |

### TamperNotice

What an agent says about its own tamper protection, so a peer that stops hearing from it tells a signed stop from one nobody authorised.

3 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `protected` | `bool` | Whether the kernel refuses a stop on the node. |
| 2 | `stop` | [`optional TamperStop`](#tamperstop) | The signed stop this run admitted, if any. |
| 3 | `last_denial` | [`optional TamperDenial`](#tamperdenial) | The last refusal the kernel raised on the agent's behalf, if any. |

### TamperStop

An admitted signed stop.

4 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `at_ms` | `uint64` | When it was admitted, in milliseconds since the epoch. |
| 2 | `issuer` | `string` | `dashboard` or `break-glass`; empty when not known. |
| 3 | `requested_by` | `string` | Who asked for it; empty when not stated. |
| 4 | `reason` | `string` | Why, as the one who asked wrote it; empty when not stated. |

### TamperDenial

One refusal by the kernel.

3 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `rule_id` | `string` | The alert rule it was raised under. |
| 2 | `message` | `string` |  |
| 3 | `at_ms` | `uint64` | When it was refused, in milliseconds since the epoch. |

### ReplicateDeltaRequest

An incremental state update pushed by the leader.

6 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `leader_id` | `string` | The leader's node ID, a UUID. |
| 2 | `term` | `uint64` | The term the leader is serving. A stale term is refused. |
| 3 | `category` | [`StateCategory`](#statecategory) | Which slice of state this update belongs to. |
| 4 | `seq` | `uint64` | Position in the per-category sequence. Gaps make the follower ask for a snapshot rather than apply the update. |
| 5 | `timestamp_ms` | `uint64` | When the leader produced the update, in milliseconds since UNIX epoch. |
| 6 | `payload` | `bytes` | The encoded update. Opaque on the wire and decoded by the category's own applier. |

### ReplicateSnapshotRequest

A full state snapshot for one category. Also the reply to RequestSnapshot.

7 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `leader_id` | `string` | The sending node's ID, a UUID. |
| 2 | `term` | `uint64` | The term the snapshot was taken in. |
| 3 | `category` | [`StateCategory`](#statecategory) | Which slice of state the snapshot covers. |
| 4 | `seq` | `uint64` | The sequence number the snapshot is current as of. |
| 5 | `timestamp_ms` | `uint64` | When the snapshot was taken, in milliseconds since UNIX epoch. |
| 6 | `payload` | `bytes` | The encoded snapshot. |
| 7 | `compressed` | `bool` | Whether the payload is compressed. |

### ReplicationAckResponse

A follower's acknowledgement of a delta or a snapshot.

4 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `node_id` | `string` | The acknowledging node's ID. |
| 2 | `term` | `uint64` | The term the acknowledging node is on. |
| 3 | `category` | [`StateCategory`](#statecategory) | Which slice of state was applied. |
| 4 | `applied_seq` | `uint64` | The highest sequence number now applied for that category. |

### SnapshotRequest

A follower's request for a full snapshot of one category.

2 fields, in declaration order. The number is the wire tag and never changes.

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `node_id` | `string` | The asking node's ID. |
| 2 | `category` | [`StateCategory`](#statecategory) | Which slice of state to snapshot. |

### StateCategory

The slice of runtime state a replication message carries. One category is replicated independently of the others, with its own sequence numbers.

15 values. The number is the wire value and never changes.

| # | Value | Description |
|---|-------|-------------|
| 0 | `STATE_CATEGORY_UNSPECIFIED` | Never sent. A message carrying it is rejected. |
| 1 | `STATE_CATEGORY_DNS_BLOCKLIST` |  |
| 2 | `STATE_CATEGORY_IDS_THRESHOLDS` |  |
| 3 | `STATE_CATEGORY_THREAT_INTEL_IP_SETS` |  |
| 4 | `STATE_CATEGORY_FIREWALL_RULES` |  |
| 5 | `STATE_CATEGORY_RATE_LIMIT_POLICIES` |  |
| 6 | `STATE_CATEGORY_IPS_RULES` |  |
| 7 | `STATE_CATEGORY_L7_RULES` |  |
| 8 | `STATE_CATEGORY_DDOS_POLICIES` |  |
| 9 | `STATE_CATEGORY_DLP_PATTERNS` |  |
| 10 | `STATE_CATEGORY_NAT_RULES` |  |
| 11 | `STATE_CATEGORY_LB_SERVICES` |  |
| 12 | `STATE_CATEGORY_QOS_CONFIG` |  |
| 13 | `STATE_CATEGORY_ROUTING_GATEWAYS` |  |
| 14 | `STATE_CATEGORY_FLOW_STATE` | Established TCP entries and NAT reverse records of the active node. |

### SplitBrainPolicyProto

How a node resolves a split brain. Declared for a future peer exchange of the policy and carried by no message today, so a node learns it from its own `split_brain_policy` configuration key rather than from a peer.

4 values. The number is the wire value and never changes.

| # | Value | Description |
|---|-------|-------------|
| 0 | `SPLIT_BRAIN_POLICY_UNSPECIFIED` | Never sent. |
| 1 | `SPLIT_BRAIN_POLICY_PREFER_ACTIVE` | The node that was already active keeps the lead. |
| 2 | `SPLIT_BRAIN_POLICY_PREFER_STANDBY` | The standby takes the lead. |
| 3 | `SPLIT_BRAIN_POLICY_FENCE` | Neither node leads until the partition heals. |

<!-- END GENERATED ENTERPRISE MESSAGES -->

## Scope

eBPFsentinel is **REST-first**: all CRUD operations (firewall rules, rate limit
policies, NAT rules, LB services, etc.) are managed via the
[REST API](rest-api.md). Client-facing gRPC is used exclusively for
**real-time alert streaming** (`AlertStreamService`), providing server-push
event delivery for SIEM integrations and monitoring dashboards. The enterprise
`HaPeerService` is not part of that surface: it is machinery between cluster
nodes, and no integration should call it.

## Proto Files

| Proto | Repository | Package |
|-------|------------|---------|
| `proto/ebpfsentinel/v1/alerts.proto` | agent | `ebpfsentinel.v1` |
| `proto/ebpfsentinel/enterprise/v1/ha.proto` | enterprise agent | `ebpfsentinel.enterprise.v1` |
