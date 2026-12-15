# L4 Load Balancer

> **Edition: OSS** | **eBPF Program: xdp-loadbalancer** | **Domain: loadbalancer**

## Overview

eBPFsentinel includes a built-in L4 load balancer for TCP, UDP, and TLS passthrough traffic. Incoming connections are distributed across backend pools using XDP for wire-speed packet redirection. Five balancing algorithms are supported, with per-backend health checks and weighted traffic distribution.

## How It Works

### Two-Layer Architecture

1. **Kernel-side (eBPF)** - An XDP program performs fast-path packet rewriting. In DNAT mode, destination IP/port is replaced with the selected backend and L3/L4 checksums are updated inline. In L2 DSR mode, only the Ethernet addresses are rewritten and checksums are left untouched. Either way this happens before the kernel allocates an SKB, achieving maximum throughput.
2. **Userspace (LB Engine)** - Manages service definitions, writes them and their backends into the kernel tables, processes health check results to mark backends healthy or unhealthy, and every 10 seconds rebuilds each backend's open-connection count from the flow table.

### Connection Affinity

Every packet of a connection reaches the same backend. The first packet of a TCP or UDP flow (source and destination address and port, protocol) is balanced by the service's algorithm, and the backend it went to is recorded in the kernel flow table `LB_FLOWS`; the packets after it are sent there without being balanced again. A flow leaves its backend only when that backend is marked unhealthy, is removed, or the service changes, and is then balanced afresh.

The flow table holds `loadbalancer.max_flows` flows (65,536 unset). It is a least-recently-used table: when it is full, the flow idle the longest is forgotten, and if it sends again it is balanced as a new one. With Maglev or IP hash that lands on the same backend; with the other algorithms it may not, so size `max_flows` above the connections the node carries at once.

### Protocols

| Protocol | Behavior |
|----------|----------|
| **TCP** | Balanced per connection; a connection is open from its first packet until its FIN or RST |
| **UDP** | Balanced per flow; a UDP flow has no close, so it lasts until the flow table forgets it |
| **TLS Passthrough** | Forwards encrypted TLS traffic without termination - backends handle TLS |

### Balancing Algorithms

| Algorithm | Description |
|-----------|-------------|
| **Round Robin** | Per-service index cycles through healthy backends sequentially |
| **Weighted** | Each new connection goes to a healthy backend drawn at random in proportion to its `weight`: weights 3 and 1 send three connections in four to the first |
| **IP Hash** | FNV-1a hash of the client address alone, never the NIC's RSS hash: every connection of a client reaches the same backend, and every node picks the same one |
| **Least Connections** | Each new connection goes to the healthy backend holding the fewest open TCP connections, counted in the kernel as connections open and close; ties go round robin. A UDP flow is never counted as open, so on a UDP service this spreads like round robin |
| **Maglev** | Consistent hashing via a precomputed permutation ring (prime size 65537). O(1) lookup with no per-packet state; only ~1/N flows are remapped when the backend set changes. Deterministic across nodes - required for L2 DSR / multi-node ECMP. |

### Forwarding Modes

The selected backend is reached using one of two forwarding modes, set per service via the `mode` field. The forwarding mode is orthogonal to the balancing algorithm - backend selection is identical in both modes; only the L2/L3 rewrite differs.

| Mode | Value | Behavior |
|------|-------|----------|
| **DNAT** | `dnat` (default) | Destination IP/port are rewritten to the selected backend and L3/L4 checksums are recomputed inline. The next hop towards the backend is resolved in the kernel FIB and both Ethernet addresses are rewritten from it, so a backend on a local segment or behind a router is reached directly. Until the kernel has resolved the next hop's neighbour, packets go through the host stack (which resolves it); the node must forward IP (`net.ipv4.ip_forward` / `net.ipv6.conf.all.forwarding`) for those. Backend replies must route back through this node, on an interface the agent is attached to: the backend answers from its own address and port, and the reply's source is put back to the service address and port before it is routed to the client (`LB_REVERSE`, one entry per flow, sized by `max_flows`). A reply that takes another path reaches the client from an address it never called, and the connection fails. |
| **L2 DSR** | `l2dsr` | Direct Server Return (LVS-DR style). The destination MAC is rewritten to the backend's resolved MAC and the source to this node's interface MAC; the destination IP stays the VIP and **no L3/L4 checksum recompute** occurs. The backend (with the VIP bound on loopback) replies directly to the client, bypassing the load balancer on the return path. |

L2 DSR requirements:

- Every backend in an `l2dsr` service must be on the **same L2 segment** as the load balancer and flagged with `same_segment: true`. Configuration is rejected with a clear error otherwise.
- Backend MACs are resolved by userspace (neighbor / ARP for IPv4, ND for IPv6) and pushed into the `LB_BACKEND_MAC` eBPF map. If a backend MAC cannot be resolved, that packet **falls back to the DNAT path** automatically - no traffic is dropped due to an unresolved MAC.
- The backend must have the VIP configured (typically on a loopback alias) and must suppress ARP for the VIP.

### Backend Health Checks

Optional per-service health probes monitor backend availability:

- **Protocols**: TCP connect or ICMP ping
- **Target**: the check carries no target of its own. Every enabled backend of the service is probed on the `addr` and `port` it serves on, which is why a TCP probe needs no port setting.
- **Configurable intervals**: probe frequency, timeout, failure/recovery thresholds
- **State transitions**: backends transition between `healthy` and `unhealthy` based on consecutive probe results
- **Scope**: every enabled service carrying a health check, whether it came from YAML or from `POST /api/v1/lb/services` (`health_check` object, see [configuration](../configuration/loadbalancer.md)). The service list is read again every second, so a service added or removed at run time is probed or dropped without a restart.

```mermaid
stateDiagram-v2
    [*] --> Healthy
    Healthy --> Unhealthy : Consecutive failures >= failure_threshold
    Unhealthy --> Healthy : Consecutive successes >= recovery_threshold

    note right of Healthy : In selection pool
    note right of Unhealthy : Removed from selection pool
```

### Engine Limits

- Maximum 64 services
- Maximum 256 backends per service, and 65,536 backends across every service
  (the most the shared `LB_BACKENDS` map can hold). The tables reserve what
  `loadbalancer.max_backends` and `loadbalancer.max_maglev_services` ask for,
  or what the file lists, when the agent starts; a service added later that
  does not fit is refused with the key to raise. See
  [Load balancer configuration](../configuration/loadbalancer.md#top-level)
- Backend IDs and service IDs: max 256 characters

A service configured above either backend limit is refused at load, with the
count it carried and the maximum in the error, rather than being accepted and
balanced over the first 256.

### Fragments

Only the first fragment of a datagram carries its ports. The load balancer remembers the ports and protocol of each first fragment, in an LRU table of 8192 datagrams keyed by source, destination, identification and protocol, and steers every later fragment of that datagram to the backend its first went to, so the backend receives the whole datagram. A later fragment whose first was not seen is left to the host's own stack.

## Configuration

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-https
      name: web-https
      protocol: tls_passthrough
      listen_port: 443
      algorithm: round_robin
      mode: dnat                # dnat (default) or l2dsr
      enabled: true
      backends:
        - id: web-1
          addr: "10.0.1.10"
          port: 443
          weight: 1
          enabled: true
          same_segment: false   # must be true for every backend of an l2dsr service
        - id: web-2
          addr: "10.0.1.11"
          port: 443
          weight: 1
          enabled: true
      health_check:
        protocol: tcp           # tcp or icmp; probes each backend's addr:port
        interval_secs: 10
        timeout_secs: 5
        failure_threshold: 3    # alias of unhealthy_threshold
        recovery_threshold: 2   # alias of healthy_threshold
```

An `icmp` check sends one echo request to each backend's address. A rootless agent, in its own user namespace, can open neither a raw socket nor a ping socket over the host network namespace, so it asks its warden to send the echo: the warden sends it out of whichever interface the kernel's route to the backend picks, and only to the backends the configuration it read at start names, which must then be IP addresses. Integration suite `166-podman-deployment.bats` runs it with the agent and the warden as Podman containers: the backend that answers stays healthy, the one that does not goes unhealthy. A `tcp` check is a plain connect and needs nothing from the warden.

See [Configuration: Load Balancer](../configuration/loadbalancer.md) for the full reference.

## CLI Usage

```bash
# View load balancer status (enabled, service count)
ebpfsentinel-agent lb status

# List all services
ebpfsentinel-agent lb services

# View a specific service (backends, health, connections)
ebpfsentinel-agent lb service lb-https

# Add a service from inline JSON
ebpfsentinel-agent lb add --json '{
  "id": "lb-api",
  "name": "api-pool",
  "protocol": "tcp",
  "listen_port": 8080,
  "algorithm": "least_conn",
  "backends": [
    {"id": "api-1", "addr": "10.0.1.20", "port": 8080, "weight": 1},
    {"id": "api-2", "addr": "10.0.1.21", "port": 8080, "weight": 1}
  ]
}'

# Delete a service by ID
ebpfsentinel-agent lb delete lb-api

# JSON output for scripting
ebpfsentinel-agent --output json lb status
ebpfsentinel-agent --output json lb services
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/lb/status` | Load balancer status (enabled, service count) |
| GET | `/api/v1/lb/services` | List all services with summary |
| GET | `/api/v1/lb/services/{id}` | Service detail with backends, health status, connections |
| POST | `/api/v1/lb/services` | Create a service (requires `admin` role) |
| DELETE | `/api/v1/lb/services/{id}` | Delete a service (requires `admin` role) |
| GET | `/api/v1/lb/vips` | VIP announcer status - role, speaker, bindings, per-VIP counters |
| POST | `/api/v1/lb/vips` | Apply a VIP announce configuration (requires `admin` role) |

Services created or deleted and VIPs announced through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing. A grant through `POST /api/v1/lb/vips/grant` is kept by a reload unless the reload changes the elected role, ends when its seconds run out, and does not outlive a restart (`until-restart`).

Each item of `GET /api/v1/lb/services` carries `id`, `name`, `protocol`,
`listen_port`, `algorithm`, `mode`, `backend_count`, `enabled` and
`health_checked`, plus `listen_addr` where the service answers on one
destination address only.

`GET /api/v1/lb/services/{id}` adds the backends and, where the service carries
one, a `health_check` block holding `protocol`, `interval_secs`, `timeout_secs`,
`failure_threshold` and `recovery_threshold`. The block is omitted where there
is none. Each backend carries `id`, `addr`, `port`, `weight`, `enabled`,
`same_segment`, `status`, `active_connections` and `probed`.

`probed` is what separates a measurement from a default. A backend is probed
only where the service is enabled, carries a health check and the backend
itself is enabled; everywhere else the backend keeps the `healthy` it was
created with and nothing ever revisits it. A service created through
`POST /api/v1/lb/services` without a `health_check` object is in that case:
every one of its backends answers `probed: false` and reads `healthy` for as
long as it exists.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-programs` | `crates/ebpf-programs/xdp-loadbalancer/` | XDP kernel-side packet rewriting |
| `ebpf-common` | `crates/ebpf-common/src/loadbalancer.rs` | Shared `#[repr(C)]` types (service/backend map entries) |
| `domain` | `crates/domain/src/loadbalancer/` | LB engine (entity, engine, error) - selection algorithms + health |
| `ports` | `crates/ports/src/secondary/loadbalancer_map_port.rs` | eBPF map port trait |
| `application` | `crates/application/src/lb_service_impl.rs` | App service (engine + eBPF sync) |
| `adapters` | `crates/adapters/src/ebpf/lb_map_manager.rs` | eBPF map adapter |
| `agent` | `crates/agent/src/http/lb_handler.rs` | HTTP handler (5 endpoints) |
| `infrastructure` | `crates/infrastructure/src/config/loadbalancer.rs` | Config parsing |

## Event Pipeline Integration

The load balancer eBPF program emits events via RingBuf, consumed by an `EventReader` in userspace. Events are dispatched through the packet pipeline and recorded as metrics:

| Action | Description |
|--------|-------------|
| `forward` | Packet successfully rewritten and forwarded to a backend |
| `no_backend` | No healthy backend available - packet dropped |

A flow is reported at most once a second per verdict, its first packet raising the event; the forwarded and dropped counts in `LB_METRICS` are not limited and stay exact.

Per-CPU metrics are collected via a `MetricsReader` on the `LB_METRICS` PerCpuArray map.

### IPv6 Support

Full dual-stack support: both IPv4 and IPv6 packets are load-balanced with correct L4 checksum updates. IPv6 DNAT updates the TCP/UDP pseudo-header checksum incrementally (8 × u16 words for the 128-bit address diff + port diff).

## L2 VIP announcer

For a virtual IP (VIP) to be reachable on a flat L2 segment, some node
must answer ARP "who-has" requests for it. The L2 VIP announcer makes the
elected node claim ownership of one or more VIPs by answering ARP, and
re-announces ownership on failover with gratuitous ARP.

### How it works

- A small, **bounded** XDP path (fixed 28-byte ARP rewrite, no loop)
  runs as a separate tail-call target from the LB hot path. The
  `xdp-firewall` entry point dispatches ARP frames to it.
- When an ARP request targets an owned VIP **and** this node is the
  elected speaker, it forges an ARP reply (`sha` = this node's NIC MAC)
  and `XDP_TX`s it back out the receiving interface.
- The node's NIC MAC per interface is resolved in userspace and pushed
  into an `IFACE_MAC` map.
- While speaker, the agent also maintains a per-VIP **self-owned
  binding** (`VIP → MAC`) in a `SELF_OWNED_BINDINGS` map. The responder
  prefers this per-VIP MAC when forging the reply `sha` (multi-homed
  VIPs answer with the right MAC), falling back to `IFACE_MAC` when no
  binding is present. Every binding is removed on speaker loss, so a
  standby node owns nothing - split-brain safe.
- On speaker takeover the userspace agent emits one **gratuitous ARP**
  per owned VIP via a raw socket - a rare event, never done in eBPF.
- The ARP responder exists only behind `xdp-firewall`, so it needs
  `firewall.enabled: true`. With the firewall off the policy still runs:
  the speaker sends gratuitous ARP on takeover and exports its VIPs over
  BGP, but no ARP request is answered; `GET /api/v1/lb/vips` reports
  `arp_responder: false` and the reason.

### Single-speaker election (split-brain safe)

Each node is `primary` (always the speaker), `standby` (silent), or
`elected`: silent until an elector grants it the speaker role for a bounded
time, and silent again on its own when that grant is not renewed. The
userspace agent populates the kernel `VIP_SET` **only** while this node is
the speaker; any other node leaves `VIP_SET` empty, so it never answers ARP
and never emits gratuitous ARP. There is no gossip layer.

Under Kubernetes the operator is the elector: its leader alone grants the
role, renews it every 2 seconds, records the speaker in a `Lease` beside the
policy, and grants nobody else until a lost speaker's grant has lapsed. A
lost speaker is replaced within about 32 seconds, and losing the operator's
leader costs the addresses nothing. The timings and what each failure costs
are on the
[configuration page](../configuration/loadbalancer.md#elected-speaker).

> Only IPv4 VIPs are announced (ARP is IPv4-only). IPv6 VIPs configured
> here are ignored by the announcer (Neighbor Discovery is out of scope).

See [Load Balancer configuration](../configuration/loadbalancer.md#l2-vip-announcer)
for the `announce` block.

## Metrics

- `ebpfsentinel_rules_loaded{component="loadbalancer"}` - number of loaded services
- `ebpfsentinel_packets_total{interface="LB_METRICS", action="forwarded"}` - packets forwarded to backends
- `ebpfsentinel_packets_total{interface="LB_METRICS", action="no_backend"}` - packets with no available backend
- `ebpfsentinel_packets_total{interface="LB_METRICS", action="bytes_forwarded"}` - bytes forwarded, every buffer of a multi-buffer frame counted
- `ebpfsentinel_packets_total{interface="LB_METRICS", action="frags_pulled"}` - frames larger than one buffer whose headers lay past the first and were pulled into it before the service lookup (see [Frames larger than one buffer](firewall.md#frames-larger-than-one-buffer))
- `ebpfsentinel_lb_vip_arp_replies{vip}` - forged ARP replies per VIP (speaker only)
- `ebpfsentinel_lb_vip_takeovers_total{vip}` - gratuitous-ARP takeovers per VIP
- `ebpfsentinel_lb_vip_speaker` - 1 while this node answers ARP for its VIPs, 0 while it stays silent
