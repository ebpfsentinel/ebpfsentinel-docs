# Multi-Cluster Federation

> **Edition: Enterprise and above**

## Overview

Federated management across multiple eBPFsentinel clusters or standalone agents. A designated management cluster coordinates policy distribution (with dry-run support and per-cluster overrides), health monitoring with configurable thresholds, and alert aggregation with deduplication. State is persisted in redb for crash recovery.

## Architecture

```
Management Cluster
  ├── Federation Registry (redb-backed cluster store)
  │     ├── register / unregister clusters
  │     └── health monitoring (background task)
  ├── Policy Distribution (push to members, dry-run, overrides)
  │     └── Distribution History (last 1,000 results)
  └── Alert Aggregation (deduplication, broadcast, persistent store)
        └── Rolling Buffer (10,000 alerts) + Dedup Set (100,000 event IDs)

Member Cluster 1 ──── heartbeat, alerts ────► Management
Member Cluster 2 ──── heartbeat, alerts ────► Management
Member Cluster N ──── heartbeat, alerts ────► Management
```

## Cluster Registration

Members register with the management cluster:

```json
POST /api/v1/federation/clusters
{
  "name": "production-east",
  "api_endpoint": "https://east.internal:9443",
  "tls_fingerprint": "sha256:abcdef...",
  "agent_version": "v2026.6.1",
  "active_policies": ["default-firewall"]
}
```

A member registers itself on its first heartbeat tick, under the name
`member-<host>:<port>` and the `api_endpoint` the management cluster uses to
reach it for health probes, policy pushes and estate stops. That endpoint is
`advertise_endpoint` when it is written, and otherwise the agent's bind
address with the port serving the federation routes (`mtls.listen_port` over
`https` when mutual TLS is on, the enterprise API port otherwise). A loopback,
`localhost` or unspecified address (`0.0.0.0`, `::`) names the management
cluster's own host, so it is never registered: written in
`advertise_endpoint` it is refused when the configuration is read, and
derived from a bind address such as `0.0.0.0` the member logs why and
registers nothing until `advertise_endpoint` is set.

On Kubernetes the operator writes both keys from a `FederationPolicy`:
`spec.advertiseEndpoint` becomes `advertise_endpoint`, and
`spec.managementApiKeySecretRef` (a Secret `name` and `key`) is mounted into
the agent pod and written as `management_api_key_file`. An agent the operator
deploys binds to `0.0.0.0`, and the operator puts no Service in front of a
member, so it has no address to fill in: a member without `advertiseEndpoint`
registers nothing. Point it at a Service or load balancer address of your own
that reaches the members' enterprise port.

The management cluster's own key toward its members is
`enterprise.multi_cluster.member_api_key_file`, a file holding an API key every
member accepts, sent as `X-API-Key` on health probes, policy pushes and estate
stops. It is needed when members authenticate their API and are not reached
over `mtls`; an empty value is refused, so is the key on an enabled member, and
a file the agent cannot read at start stops it. From a `FederationPolicy`
with `isManagement: true`, `spec.memberApiKeySecretRef` (a Secret `name` and
`key`) is mounted into the agent pod and written as `member_api_key_file`.

Validation:

- Name and endpoint must be non-empty
- No duplicate endpoints across registered clusters
- Cluster assigned a UUIDv7 ID, status set to `Online`

## Cluster Health

Members send periodic heartbeats. Health status is derived from heartbeat freshness:

| State | Condition | Default Threshold |
|-------|-----------|-------------------|
| **Online** | Heartbeat within interval | < 90s since last heartbeat |
| **Degraded** | No heartbeat beyond degraded threshold | 90-180s |
| **Offline** | No heartbeat beyond offline threshold | > 180s |

### Health Monitor

A background task runs every `heartbeat_interval_secs` (default 30s):

1. Calculate elapsed time since each cluster's last heartbeat
2. Evaluate health status using thresholds
3. For unhealthy clusters: probe via `GET {endpoint}/api/v1/federation/status`
4. Update cluster state from probe response (or mark as degraded/offline on failure)
5. Persist updated state to redb

### Heartbeat Payload

```json
POST /api/v1/federation/heartbeat
{
  "cluster_id": "uuid",
  "status": "online",
  "agent_version": "v2026.6.1",
  "active_policies": ["default-firewall", "dlp-pci"]
}
```

## Policy Distribution

Push security policies to member clusters with optional per-cluster overrides and dry-run validation.

### Policy Types

| Type | Description |
|------|-------------|
| `firewall` | Firewall rules |
| `ids` | Intrusion detection rules |
| `ips` | Intrusion prevention rules |
| `ratelimit` | Rate limiting policies |
| `threatintel` | Threat intelligence feeds |
| `l7` | Layer 7 filtering rules |
| `ddos` | Anti-DDoS policies |
| `dlp` | DLP patterns |

### Push Request

`payload` is the rule list the member applies, in the shape its engine reads:
for `firewall`, a list of rules whose addresses are written as a host-order
integer and a prefix length (`167772160` is `10.0.0.0`). `target_clusters`
left empty reaches every cluster, and an override's `override_payload`
replaces the base payload on that cluster alone.

```json
POST /api/v1/federation/policies/push
{
  "policy": {
    "id": "block-known-bad",
    "name": "Block Known Bad IPs",
    "policy_type": "firewall",
    "payload": [
      {
        "id": "deny-scanners",
        "priority": 10,
        "action": "Deny",
        "protocol": "Any",
        "src_ip": { "V4": { "addr": 167772160, "prefix_len": 8 } },
        "dst_ip": null,
        "src_port": null,
        "dst_port": null,
        "scope": "Global",
        "enabled": true
      }
    ],
    "target_clusters": []
  },
  "overrides": [
    {
      "cluster_id": "uuid-of-east",
      "override_payload": []
    }
  ],
  "dry_run": false
}
```

### Distribution Status

| Status | Description |
|--------|-------------|
| `pending` | Not yet processed |
| `applied` | Successfully applied (includes `applied_at_ms`) |
| `failed` | Error during push (includes `error` message) |
| `dry_run_ok` | Dry-run validation passed |
| `dry_run_failed` | Dry-run validation failed |

Distribution history retains the last **1,000** results.

### Transport

`HttpClusterTransport` communicates with member clusters:

- `POST {endpoint}/api/v1/federation/policies/apply` for policy push
- `GET {endpoint}/api/v1/federation/status` for health checks
- Timeouts: 5s connect, 10s request
- Optional CA certificate for mTLS

### Policy Apply (Member Receiver)

Member clusters expose `POST /api/v1/federation/policies/apply`. On receipt the
member maps `policy_type` to the matching local engine
(firewall / ids / ips / ratelimit / threatintel / l7 / ddos / dlp), applies the
policy payload (a JSON array of that engine's rules), and responds:

- **Apply is atomic**: the member snapshots current state before applying and
  rolls back to the snapshot if the apply fails (fail closed), so a bad push
  never leaves the engine half-configured.
- **Dry-run** (`dry_run: true`) validates the payload shape without touching the
  datapath, reporting `DryRunOk` / `DryRunFailed`.
- **Per-cluster overrides** replace the policy payload for that member.
- The member reports its actually-applied policy set in its heartbeat and at
  `GET /api/v1/federation/status`, each entry spelled `"<type>:<name>"` (for
  example `threatintel:ti-1`), so the management can detect drift between
  pushed and enforced policies.

## Alert Aggregation

Alerts from member clusters are collected, deduplicated, and stored at the management level.

### Forwarding from a Member

Every alert a member raises, from the datapath, the L7 analyzer, the AI guard
or a response notice, is posted to the management cluster's
`POST /api/v1/federation/alerts` in the ingest body below, with the alert's
own `event_id`, its `tenant_id` (the default tenant when it has none), and
`rule_id`, `action`, ports and protocol under `metadata`. The member sends
through the same client as its heartbeat, so with `mtls` it presents its
client certificate, and with `management_api_key_file` the same
`X-API-Key`.

- Nothing leaves before the member is registered, because an alert names its
  cluster by the id the management cluster assigned; alerts raised meanwhile
  wait.
- Alerts leave in batches of up to 200, or after 2 seconds when fewer are
  waiting.
- A management cluster that cannot be reached, or that answers 503, 429 or
  another 5xx, gets the same batch again after 1 second, then 2, 4, up to 60
  seconds between attempts; a delivery resets the delay. Resending is safe
  because ingest deduplicates by `event_id`.
- Any other refusal (400, 401, 403) drops that batch with a warning, because
  the same batch would meet the same answer.
- At most 10,000 alerts wait. Past that the oldest is dropped first and the
  count is logged, so an unreachable management cluster costs memory up to
  the bound and no further.
- A heartbeat answered 404 means the management cluster forgot the member: it
  holds its alerts, registers again and forwards under the new id.

### Tenant Scoping

Each `FederatedAlert` carries a `tenant_id` - the **stable tenant string id**
(name), which is consistent across clusters (unlike the per-cluster numeric id).
It is preserved through forwarding, ingest, the rolling buffer, the persistent
store, and the SSE broadcast, so cross-cluster aggregation stays tenant-scoped.
The list (`GET /api/v1/federation/alerts`) and stream
(`GET /api/v1/federation/alerts/stream`) endpoints filter by tenant via the same
RBAC path as local alerts: an **Operator** sees only their own tenant's federated
alerts, an **Admin** sees all. An alert with no resolvable tenant is attributed
to the default tenant (`__default__`), never dropped. Older payloads without a
`tenant_id` deserialize to the default tenant for back-compat.

### Deduplication

- Each alert has a UUIDv7 `event_id` for deduplication
- Deduplication runs against the seen set **and** within the incoming batch, so one request carrying the same id twice is stored, buffered and remembered once
- Seen set capacity: **100,000** event IDs (FIFO eviction when exceeded)
- Rolling alert buffer: **10,000** alerts in memory (FIFO eviction)
- Broadcast channel (capacity 1,024) for real-time subscribers

An id is remembered only once the alert is stored. `POST /api/v1/federation/alerts`
persists the batch first and updates the seen set, the broadcast and the rolling
buffer afterwards, so a store that refused answers **503** with nothing
remembered and the sending cluster resends the same batch rather than having it
deduplicated away against ids recorded for alerts that were never written. With
no persistent store configured there is nothing to fail and the batch is
accepted as before.

### Persistent Alert Store

Optional `RedbFederatedAlertStore` with composite key `{timestamp_ms:020}:{event_id}` for chronological ordering. Supports:

- `save_alerts()` - persist batch
- `load_recent(limit)` - newest first
- `count()` / `count_since(timestamp_ms)` - for overview statistics

### Alert Ingestion

```json
POST /api/v1/federation/alerts
{
  "alerts": [
    {
      "event_id": "uuid",
      "cluster_id": "uuid",
      "cluster_name": "production-east",
      "tenant_id": "__default__",
      "severity": "high",
      "component": "ids",
      "message": "SQL injection detected",
      "source_ip": "10.0.1.50",
      "dest_ip": "10.0.2.100",
      "timestamp_ms": 1709913600000,
      "metadata": { ... }
    }
  ]
}

// Response
{ "ingested": 5, "duplicates": 2 }
```

### Alert Query

`GET /api/v1/federation/alerts?cluster_id=...&severity=high&component=ids&limit=50`

All filters are optional; `limit` defaults to **100**. The persistent store is
preferred when configured and is read for `max(4 × limit, 100)` alerts so the
filters have headroom, falling back to the in-memory buffer otherwise. Tenant
scoping is applied to what the limit already cut, so an Operator can legitimately
receive fewer than `limit` rows when the newest alerts belong to other tenants.

## Federation Overview

`GET /api/v1/federation/overview` returns fleet-wide statistics:

```json
{
  "total_clusters": 5,
  "online": 4,
  "degraded": 1,
  "offline": 0,
  "total_alerts": 12500,
  "alerts_last_hour": 42
}
```

## Encryption Across the Estate

A host whose shares are being encrypted by another host raises its own alert,
naming the remote writer as the actor. Forty file servers each seeing a little
of one writer would be forty alerts; the management cluster folds them into
one **estate verdict** keyed on the writer's address.

- **Origin.** The writer's address is matched against the address each member
  is registered at. A member registered by hostname rather than by IP cannot
  be matched, so a writer on such a host has **no origin**: the verdict names
  the writer by its address and no response is ever made for it. When the
  origin's own agent also reported its outbound writing to file-service ports,
  the origin is marked **corroborated**.
- **Shares and their bound.** Each receiving host is listed with its first and
  last verdict, the alerts raised and `exposure_ms`: how long its shares were
  written to at most, counted from its first verdict until the writer was
  stopped or the verdict went quiet. It is a bound on the exposure, not a
  measurement of what was lost.
- **Quiet.** A verdict with no new alert for an hour is closed; the writer's
  next alert opens another. The 256 newest verdicts are held.
- **What it rests on.** Each side is read on its own host and from the
  network's point of view: volume, server count and timing, so an SMB session
  that encrypts its traffic reads the same and the alert says the reading is
  degraded. A writer with no agent of its own is seen only from the servers it
  reaches. The limits are in
  [what the network cannot tell you](../mass-encryption.md#what-the-network-cannot-tell-you).

### Response on the origin only

The response acts on the origin, never on the hosts written to: stopping the
writer is what stops every share at once, and the receiving hosts are the
victims. The management cluster sends the origin the list of shares; the
origin finds the local processes holding a connection to one of them on a
file-service port (445, 139, 2049) in its own process table and stops them
through its enforcement path. The order names only addresses, so no process
identifier crosses the network.

The response starts in **shadow** unless `multi_cluster.estate_response: enforce` says otherwise: every order is recorded as what it would
have done, with the shares it names, and nothing is sent. A reader who has
seen the orders puts the response in force with
`POST /api/v1/federation/estate/response/promote` and a body
`{"seen_since_ms": <since_ms>}` naming the reading they looked at; when the
reading has restarted since, the promotion is refused with `409` rather than
putting in force a response nobody has read. The dashboard draws each verdict
on the incident graph with the hosts as nodes and offers the promotion there.
A promotion holds until the agent restarts, which starts the response in
the mode `multi_cluster.estate_response` names again; writing `enforce` there
is what keeps it in force across restarts.

This is detection with a bound and a response on the source host, and
nothing is blocked before it: shares written to before the verdict was raised stay written to,
and a writer on a host the estate does not run is named and left alone.

## Persistence

Federation state is stored in **redb** (embedded key-value store):

| Table | Key | Value |
|-------|-----|-------|
| `federation_clusters` | UUID string | JSON-serialized Cluster |
| `federation_alerts` | `{timestamp:020}:{event_id}` | JSON-serialized FederatedAlert |

## Configuration

### Management Cluster

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  multi_cluster:
    enabled: true
    is_management: true
    ca_cert: /etc/ebpfsentinel/cluster-ca.pem
    heartbeat_interval_secs: 30
    degraded_threshold_secs: 90
    offline_threshold_secs: 180
    data_dir: /var/lib/ebpfsentinel/federation
```

### Member Cluster

```yaml
enterprise:
  multi_cluster:
    enabled: true
    is_management: false
    management_endpoint: https://management.internal:9443
    advertise_endpoint: https://east.internal:9443
    ca_cert: /etc/ebpfsentinel/cluster-ca.pem
    heartbeat_interval_secs: 30
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `true` | Enable federation |
| `is_management` | bool | `false` | Whether this node is the management cluster |
| `management_endpoint` | string | - | Management cluster URL. Required on an enabled member (`is_management: false`), which otherwise has nowhere to send its heartbeat. Must start with `https://`; `http://` is refused off loopback unless `insecure_plaintext: true` |
| `advertise_endpoint` | string | - | Base URL the management cluster reaches this member at (member only). Must start with `https://` (`http://` only with `insecure_plaintext: true`), name a host, carry no credentials; a loopback, `localhost` or unspecified host is refused. Absent, the bind address and the federation port are advertised when that address is routable, and nothing is registered otherwise |
| `insecure_plaintext` | bool | `false` | Dial and advertise an `http://` address that is not loopback. Refused otherwise, since every federation call carries an API key, a policy, an estate stop or an alert. Only for a link already carried inside a tunnel you terminate; the agent warns at every start while it is set |
| `management_api_key_file` | string | - | File holding an API key the management cluster accepts, sent as `X-API-Key` on registration, heartbeats and forwarded alerts. Needed when the management cluster authenticates its API and the member presents no client certificate. Must not be empty when set; a file that cannot be read, or holds nothing, stops the agent at startup |
| `member_api_key_file` | string | - | Management cluster only. File holding an API key every member accepts, sent as `X-API-Key` on health probes, policy pushes and estate stops. Needed when members authenticate their API and are not reached over `mtls`; without it every push and stop is refused with 401 and every probe fails, so a member is reported unreachable while its own heartbeats arrive. Must not be empty when set, refused on a member; a file that cannot be read, or holds nothing, stops the agent at startup |
| `ca_cert` | string | - | CA certificate for mTLS between clusters. Must not be empty when set |
| `heartbeat_interval_secs` | u64 | `30` | Heartbeat interval, must be > 0 and strictly below `degraded_threshold_secs` |
| `degraded_threshold_secs` | u64 | `90` | Seconds until degraded status, must be > 0 and strictly below `offline_threshold_secs` |
| `offline_threshold_secs` | u64 | `180` | Seconds until offline status, must be > 0 |
| `data_dir` | string | `/var/lib/ebpfsentinel/federation` | Persistent state directory, must not be empty |
| `mtls` | object | - | Mutual-TLS enforcement (see below). Absent or disabled, federation rides the enterprise API over `enterprise.api.tls` or a terminator in front |
| `estate_response` | string | `shadow` | Mode the [estate response](#encryption-across-the-estate) starts in on the management cluster: `shadow` records each order and sends nothing, `enforce` sends it |

The two thresholds are read against the age of the last heartbeat in the
order above, so they must widen: an interval at or beyond the degraded
window marks a healthy member degraded between two beats, and a degraded
window at or beyond the offline one is a state no cluster can reach. Every
constraint here is checked when the configuration is read, so a bad value
is reported by name at startup rather than surfacing as a stalled or
never-degrading member.

## Mutual TLS (mTLS)

Federation always speaks TLS: without `mtls` its routes ride the enterprise
API, over `enterprise.api.tls` or a terminator in front, and its clients follow
no redirect. Enabling `mtls` moves them to a **dedicated client-cert-required listener**: the TLS
handshake itself authenticates the peer (a cluster without a CA-signed client
certificate cannot connect), and the management cluster **pins** each member's
presented client-cert SHA-256 fingerprint against the value recorded at
registration. The transport presents the node's client certificate on every
inter-cluster call.

A client certificate names a cluster, never an operator, so the views an
operator reads on a management cluster stay on the enterprise API as well,
behind its API key or token, its role check and its tenant fence: the
overview, the cluster registry and one cluster, the distribution history, the
aggregated alerts and their live stream (`/api/v1/federation/alerts/stream`),
the estate verdicts and the estate response mode. Every write (registering or
removing a cluster, pushing a policy, ingesting alerts, promoting the estate
response) and every call a member makes (heartbeat, apply, status, estate
stop) is served on the mTLS listener only.

```yaml
enterprise:
  multi_cluster:
    enabled: true
    is_management: true
    ca_cert: /etc/ebpfsentinel/cluster-ca.pem
    mtls:
      enabled: true
      listen_port: 9444            # dedicated mTLS federation listener
      ca_cert_path: /etc/ebpfsentinel/cluster-ca.pem
      server_cert_path: /etc/ebpfsentinel/node-server.pem
      server_key_path: /etc/ebpfsentinel/node-server.key
      client_cert_path: /etc/ebpfsentinel/node-client.pem
      client_key_path: /etc/ebpfsentinel/node-client.key
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `false` | Turn on mTLS enforcement |
| `listen_port` | u16 | `9444` | Port for the client-cert-required federation listener |
| `ca_cert_path` | string | - | PEM CA that signs all cluster certs (verifies both peers) |
| `server_cert_path` | string | - | PEM server cert chain presented to peers |
| `server_key_path` | string | - | PEM server private key |
| `client_cert_path` | string | - | PEM client cert presented when calling peers |
| `client_key_path` | string | - | PEM client private key |

`listen_port` must be > 0, and with `enabled: true` all five PEM paths must
be non-empty. Both are checked when the configuration is read, because an
mTLS transport that cannot be built aborts the agent at startup rather than
falling back to plain HTTP. The same holds for the client a member registers,
heartbeats and forwards alerts with.

A federation registry that cannot be opened under `data_dir` turns
federation off with an error naming the path; no stand-in registry is opened
elsewhere.

### Moving to mTLS

`mtls` defaults **off**: federation then runs over TLS on the enterprise API.
Without it, each direction is authenticated by an API key: the
member presents `management_api_key_file` to the management cluster, and the
management cluster presents `member_api_key_file` to every member, which must
list that key in its `auth.api_keys`. To migrate without downtime:

1. Issue a server + client certificate per node from a shared CA (the enterprise
   `tls_ca` tooling can generate them).
2. Distribute the CA + per-node certs and add the `mtls` block (`enabled: false`
   initially) to every node.
3. Flip `mtls.enabled: true` on all nodes and restart. Federation traffic moves
   to the `listen_port` listener; the federation routes on the enterprise API are withdrawn.
   Members re-register over mTLS, advertising their real client-cert fingerprint
   (replacing the `auto-registered` placeholder), which the management
   pins on subsequent heartbeats.

## REST API

### Management Endpoints

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/federation/clusters` | `federation register` | operator | multi-cluster | Register member cluster (201, 409 on duplicate endpoint). |
| `GET` | `/api/v1/federation/clusters` | `federation clusters` | viewer | multi-cluster | List member clusters (summaries). |
| `GET` | `/api/v1/federation/clusters/{id}` | `federation cluster` | viewer | multi-cluster | Cluster details (404 if not found). |
| `DELETE` | `/api/v1/federation/clusters/{id}` | `federation unregister` | operator | multi-cluster | Unregister cluster (204). |
| `GET` | `/api/v1/federation/overview` | `federation overview` | viewer | multi-cluster | Federation-wide status. |
| `POST` | `/api/v1/federation/policies/push` | `federation push` | operator | multi-cluster | Distribute policy (with dry_run, overrides). |
| `GET` | `/api/v1/federation/policies/history` | `federation history` | viewer | multi-cluster | Distribution history (last 1,000). |
| `POST` | `/api/v1/federation/alerts` | none | operator | multi-cluster | Ingest alerts from members; 503 when the store refused, so the batch is resendable. |
| `GET` | `/api/v1/federation/alerts` | `federation alerts` | viewer | multi-cluster | Query federated alerts (filters: cluster_id, severity, component, limit). |
| `GET` | `/api/v1/federation/alerts/stream` | `federation follow` | viewer | multi-cluster | Server-Sent Events live federated alert feed, scoped to a federation tenant (cluster). |
| `GET` | `/api/v1/federation/estate/verdicts` | `federation verdicts` | viewer | multi-cluster | Writers encrypting other hosts' shares, each with its origin, the shares written to and the bound on each. |
| `GET` | `/api/v1/federation/estate/response` | `federation estate-response` | viewer | multi-cluster | The estate response's mode, the reading it started at, and the orders it made or would have made. |
| `POST` | `/api/v1/federation/estate/response/promote` | `federation promote-estate-response` | operator | multi-cluster | Put the estate response in force on the reading named by `seen_since_ms` (409 when it has restarted). |

### Member Endpoints

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/federation/heartbeat` | none | operator | multi-cluster | Send heartbeat to management (204). |
| `POST` | `/api/v1/federation/policies/apply` | none | operator | multi-cluster | Apply a pushed policy locally (atomic, dry-run aware; 422 on failure). |
| `GET` | `/api/v1/federation/status` | `federation status` | viewer | multi-cluster | Federation health + applied-policy set (health-probe target). |
| `POST` | `/api/v1/federation/estate/stop` | none | operator | multi-cluster | Stop the local processes writing to the named shares, found in this host's own process table. |

## Feature Gating

Multi-Cluster Federation requires a valid license with the `multi-cluster` feature. Without a license, the agent operates standalone with no federation capabilities.
