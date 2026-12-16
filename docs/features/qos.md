# QoS / Traffic Shaping

> **Edition: OSS** | **eBPF Program: tc-qos** | **Domain: qos**

## Overview

eBPFsentinel provides kernel-speed QoS (Quality of Service) and traffic shaping via a TC classifier (`tc-qos`) attached to both the ingress and the egress hook. The architecture follows a three-level hierarchy - **pipes**, **queues**, and **classifiers** - inspired by `dummynet` / `ipfw` semantics. Traffic is matched by 5-tuple + DSCP rules, assigned to a queue, and shaped by the pipe that queue hangs from: a token bucket for bandwidth, EDT pacing for delay, and a random drop for loss emulation.

## How It Works

### Three-Level Hierarchy

```
Classifiers (match traffic → assign to queue)
    │
    ▼
Queues (name the pipe that shapes them)
    │
    ▼
Pipes (bandwidth limit, delay, loss, burst, direction)
    │
    ▼
Wire
```

1. **Classifiers** match packets by 5-tuple (src/dst IP, src/dst port, protocol), DSCP value, and optionally VLAN ID. The lookup is by specificity, not by list order (see below).
2. **Queues** carry a weight: the queues of one pipe split it in proportion to their weights when it is saturated. A queue is also the level that moves a set of classifiers between pipes, or switches them off, in one edit.
3. **Pipes** do the shaping: bandwidth limiting (token bucket), delay (EDT pacing), random packet loss, and burst allowance. Each pipe declares which hook it shapes.

### Pipe Features

Each pipe defines a traffic shaping profile:

| Parameter | Description |
|-----------|-------------|
| `bandwidth` | Rate cap, e.g. `"100mbps"`. Userspace converts it to nanoseconds per byte for the kernel-side token bucket |
| `burst` | Token bucket capacity - the amount that may be sent back to back after an idle period |
| `delay` | Latency added to every packet of the flow, in milliseconds |
| `loss` | Random packet drop probability (0.0-100.0), for link degradation simulation |
| `direction` | Hook the pipe shapes: `egress`, `ingress`, or `both` |
| `mode` | `shape` (the default) makes traffic above the rate wait; `police` drops it |
| `horizon_ms` | Longest a shaped packet may wait before it is dropped instead (default 2000) |

**One cap per pipe.** The token bucket belongs to the pipe, not to the flow: a pipe declaring 100 Mbps caps everything classified into it at 100 Mbps in total, however many flows there are. The bucket entry is shared by every CPU, and every CPU charges it through atomic adds and exchanges, so no charge is lost and no credit is spent twice under a multi-queue NIC.

**A share per queue.** Each enabled queue of a pipe also owns a bucket, refilled at `weight / sum of the pipe's enabled weights` of the pipe's rate and holding the same part of its burst (never less than one 1514-byte frame). A packet the queue's bucket covers passes and is charged to the pipe as well; one it does not cover passes only on credit the pipe has to spare, which is credit the other queues are not using. So a saturated pipe splits by weight, and a queue sending less than its share leaves the rest to whoever is sending: a queue alone on its pipe has all of it. A queue owed its share may run the pipe's bucket into debt by at most one burst, or by one packet when a GSO aggregate is larger than the burst, which the next refills pay back, so a pipe passes its rate plus its burst plus that debt over any interval.

Tokens are refilled from `bpf_ktime_get_boot_ns` timestamps: one byte of credit per `ns_per_byte` elapsed, capped at the burst size; the fraction of a byte a refill did not pay for carries over to the next. A packet is charged for its full length (`skb->len`), a segmentation-offloaded one for every byte it carries. A packet that neither its queue's share nor the pipe's spare credit covers is dropped. That is the `police` mode, and the fallback of the `shape` mode wherever a packet cannot be held (see [Shaping or Policing](#shaping-or-policing)).

**Both hooks, one program.** `tc-qos` is attached to TC ingress and TC egress. A forwarded packet crosses both, so a pipe only accounts for a packet on the hook it declares - without that, a pipe would be charged twice for every forwarded packet and would enforce half its configured rate.

**ECN before drops.** While the bucket a packet is passed on holds less than a quarter of its burst (the queue's for a packet within its share, the pipe's for one passed on spare credit), the packet is marked with ECN Congestion Experienced (`bpf_skb_ecn_set_ce`). An ECN-capable sender slows down before the bucket empties, which avoids the drop entirely.

### Shaping or Policing

A pipe in `shape` mode, the default, makes traffic above its rate wait instead of dropping it. On the egress hook of an interface whose qdisc honours a departure time, each queue of the pipe keeps the time of its next free slot. A packet leaves at the later of that slot and now, and moves the slot on by the time its bytes take at the queue's share of the pipe's rate; `tc-qos` writes that time into the packet (`bpf_skb_set_tstamp`) and the `fq` qdisc holds it until then. A sender above the rate sees its packets spaced out rather than lost, and TCP settles at the rate without the losses a policer causes: one TCP transfer through a 10 Mbit/s pipe received 9.9 Mbit/s paced and 1.6 Mbit/s policed (integration suite 178, two virtual machines).

The wait is bounded. A packet whose departure would fall more than `horizon_ms` ahead is dropped and counted, so a sender far above the rate does not grow an unbounded backlog inside `fq`, and a packet waiting more than half the horizon is marked ECN Congestion Experienced so an ECN-capable sender slows before the drop.

Pacing is at the queue's share: `weight / sum of the pipe's enabled weights` of the pipe's rate. A shaped queue does not borrow what an idle neighbour leaves unused, as a policed one does, because a departure time already given out cannot be taken back. A queue alone on its pipe has all of it.

A `shape` pipe polices instead, with the token buckets above, in two places:

- On the ingress hook, because a received packet has already crossed the link and no qdisc stands between it and the stack.
- On an interface whose qdisc does not honour a departure time: anything but `fq` at the root, or `mq` with `fq` under every queue. A departure time there would be ignored, and the horizon would turn the shaper into a policer dropping what it meant to space out.

Which interfaces pace is decided when the programs load, from each attached interface's qdiscs. `qos.install_fq: true` puts `fq` at the root of an interface that lacks it, replacing what was there; it is off by default because the qdisc it replaces (often `fq_codel`) may be one you chose. Under the rootless split the agent cannot change a qdisc itself, so the warden does it, on the agent's interfaces and nothing else. Without it, run `tc qdisc replace dev <iface> root fq` and restart the agent.

The capability entry `qos_departure_time` answers per host: active where at least one interface paces, inactive with the hint (set `qos.install_fq` or install `fq` by hand) otherwise, and not probed when QoS is off. See it with `ebpfsentinel-agent ebpf kernel-features`. Its fallback is the `police` behaviour.

### DSCP Marking and the Trust Boundary

A classifier with `set_dscp` writes that code point into every packet it matches, on both hooks: the IPv4 TOS byte with its header checksum patched, or the IPv6 traffic class. The two ECN bits are kept, so a mark by the shaper survives it. Equipment downstream (a WAN router, a switch with DSCP-based queues) then sees the class the agent decided rather than the one the sender asked for.

`qos.untrusted_dscp_interfaces` names the interfaces at the edge of your network. A packet arriving on one has its DSCP reset to 0 before the classifiers see it, so a host beyond the boundary cannot place itself in the realtime class by setting EF on its own packets; a classifier's `set_dscp` can still mark it afterwards. The list is read when the programs load.

### Queue Features

| Parameter | Description |
|-----------|-------------|
| `pipe_id` | Pipe this queue is attached to |
| `weight` | Relative share of the pipe once it is saturated, at least 1 (default 1). Two queues weighted 3 and 1 get three quarters and one quarter |
| `enabled` | Whether the queue is active. A disabled queue's weight is left out of the split |

Disabling a queue stops every classifier pointing at it in one move, without editing them. Guaranteeing a class of traffic a part of a link is a weight on its queue; capping it below what the link could give it, whatever else is idle, is a pipe of its own.

### Classifier Features

Classifiers assign packets to queues based on match criteria:

| Field | Description |
|-------|-------------|
| `queue_id` | Target queue for matched traffic |
| `set_dscp` | DSCP code point written into what the classifier matches |
| `priority` | Tie-break between classifiers sharing one lookup key (lower wins) |
| `src_ip` | Source host, exact IPv4 address (omit = wildcard) |
| `dst_ip` | Destination host, exact IPv4 address (omit = wildcard) |
| `src_port` | Source port (0 = wildcard) |
| `dst_port` | Destination port (0 = wildcard) |
| `protocol` | IP protocol number (0 = wildcard) |
| `dscp` | DSCP value (0 = wildcard) |
| `vlan_id` | 802.1Q VLAN ID; omit to match any VLAN, `0` matches untagged traffic only |

**Matching is by specificity, not by list order.** A classifier encodes "any" as a zero in the match tuple, and the data plane finds it by rebuilding the key from the packet with the open fields zeroed out. It walks from the most specific shape to the least: exact 5-tuple, then wildcard source port, then both ports, then a port pair on any host, then destination port alone, and then source port alone. The whole host and port ladder runs first at the packet's own DSCP, and only then a second time with the DSCP left open, because an operator who wrote the DSCP down meant it to take precedence. That is the ladder run twice rather than a DSCP test inside each step, so a rule naming a destination port and a DSCP wins over a rule naming an exact 5-tuple and no DSCP. After both passes come the rules that name neither a host nor a port: a DSCP-only rule, then a protocol-wide rule, then the wildcard (`match: {}`).

`priority` therefore never reorders that walk. It only decides which classifier wins when two of them collapse onto the same lookup key - the lowest number is installed, the others never fire.

**Addresses are matched exactly.** The classifier map is keyed on a 32-bit address, so a prefix shorter than `/32` and an IPv6 address are both rejected at load, with the reason, instead of being accepted and then shaping nothing. Shape IPv6 traffic by port, protocol or DSCP.

**VLAN scoping**: the whole cascade runs twice - first against classifiers bound to the packet's own VLAN, then against classifiers that name no VLAN. A classifier scoped to a VLAN therefore beats a broader one on the same flow.

### Interface Groups

QoS pipes and classifiers can be scoped to specific interface groups using the `interfaces` field. This allows different traffic shaping profiles per network zone - for example, stricter bandwidth limits on guest WiFi interfaces while allowing full throughput on server-facing interfaces. Rules without an `interfaces` field are floating and apply to all interfaces. See [Interface Groups](interface-groups.md).

### EDT Pacing

Delay is applied by Earliest Departure Time pacing: the program sets `skb->tstamp` via `bpf_skb_set_tstamp` to `max(now + delay, previous departure)` on the monotonic clock (`bpf_ktime_get_ns`), per flow, and the kernel queuing discipline holds the packet until then. Every packet leaves `delay` after it was seen and never ahead of the flow's previous packet, so the flow stays in order and the delay does not compound under load. Two consequences follow:

- The interface needs the `fq` qdisc, which is what honours the departure timestamp. Without it the timestamp is set and ignored.
- Departure times only exist on the way out, so `delay` has no effect on a pipe whose direction is `ingress`. Such a pipe still enforces its bandwidth and loss.

### Per-Workload Shaping

`qos.cgroup_shaping` holds the egress of a workload to a rate: a systemd unit, a cgroup subtree, a container or a set of pods, each matched cgroup on its own. The agent resolves every task it sees executing to its cgroup, picks the first rule whose workload matches, and writes the cgroup's rate into the kernel. On the way out, `tc-qos` reads the cgroup behind the packet, stamps it with a departure time `max(now, next)` and advances the cgroup's next departure by the packet's length at the rate. The `fq` qdisc then holds the packet until that time, so the workload is paced rather than dropped, and other traffic on the interface is not slowed by it. A packet whose departure would fall past the rule's horizon is dropped and counted, so a workload sending far above its rate does not grow an unbounded queue.

**Condition: the interface's qdisc must honour a departure time.** That is `fq` as the root qdisc, or `mq` with `fq` under every queue. The agent reads each interface's qdiscs and enables the shaper only on interfaces that meet it; elsewhere the rule is reported as not applied rather than shaping nothing in silence. Answer for your own host with:

```bash
ebpfsentinel-agent qos shaping
```

which lists every interface with its root qdisc and whether shaping acts there, every rule, and every cgroup held to a rate with the rate it achieved over the last read interval. To make an interface eligible:

```bash
tc qdisc replace dev eth0 root fq
```

Per-workload shaping is egress only. Ingress traffic has already crossed the link and there is no departure time to set.

## Configuration

```yaml
qos:
  enabled: true
  pipes:
    - id: wan-uplink
      bandwidth: "100mbps"
      burst: "128kb"
      direction: egress
    - id: voip-reserved
      bandwidth: "10mbps"
      burst: "16kb"
      direction: both
    - id: degraded-link
      bandwidth: "10mbps"
      burst: "32kb"
      delay: 50                # 50 ms added latency (egress only, needs fq)
      loss: 1.0                # 1% random loss
      direction: egress
      enabled: false           # For link-emulation testing

  queues:
    # Realtime traffic gets its own pipe, a hard cap of its own. Interactive
    # and bulk share the uplink, interactive owed three quarters of it when
    # both are sending.
    - id: realtime
      pipe_id: voip-reserved
    - id: interactive
      pipe_id: wan-uplink
      weight: 3
    - id: best-effort
      pipe_id: wan-uplink
      weight: 1

  classifiers:
    - id: sip-signalling
      queue_id: realtime
      match:
        protocol: udp
        dst_port: 5060
    - id: rtp-media
      queue_id: realtime
      match:
        dscp: 46               # EF (Expedited Forwarding)
    - id: ssh
      queue_id: interactive
      match:
        protocol: tcp
        dst_port: 22
    - id: catch-all
      queue_id: best-effort
      match: {}                # Everything not matched above
```

See [QoS Configuration](../configuration/qos.md) for the full field reference.

## CLI Usage

```bash
# View QoS status (enabled, pipe/queue/classifier counts)
ebpfsentinel-agent qos status

# Per-workload shaping: interfaces, rules, shaped cgroups and achieved rates
ebpfsentinel-agent qos shaping

# List all pipes
ebpfsentinel-agent qos pipes

# List all queues
ebpfsentinel-agent qos queues

# List all classifiers
ebpfsentinel-agent qos classifiers

# Add a pipe
ebpfsentinel-agent qos add-pipe --json '{
  "id": "wan-uplink",
  "rate_bps": 100000000,
  "burst_bytes": 131072,
  "direction": "egress",
  "delay_ms": 0,
  "loss_pct": 0.0
}'

# Add a queue
ebpfsentinel-agent qos add-queue --json '{
  "id": "best-effort",
  "pipe_id": "wan-uplink",
  "weight": 1
}'

# Add a classifier
ebpfsentinel-agent qos add-classifier --json '{
  "id": "https",
  "queue_id": "best-effort",
  "priority": 30,
  "match_rule": { "protocol": 6, "dst_port": 443 }
}'

# Delete a pipe / queue / classifier
ebpfsentinel-agent qos delete-pipe wan-uplink
ebpfsentinel-agent qos delete-queue best-effort
ebpfsentinel-agent qos delete-classifier https

# JSON output for scripting
ebpfsentinel-agent --output json qos status
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/qos/status` | QoS status (enabled, pipe/queue/classifier counts) |
| GET | `/api/v1/qos/shaping` | Per-workload shaping: rules, interfaces and whether they honour a departure time, cgroups held to a rate with their achieved rate |
| GET | `/api/v1/qos/pipes` | List all pipes |
| POST | `/api/v1/qos/pipes` | Create a pipe (requires `admin` role) |
| DELETE | `/api/v1/qos/pipes/{id}` | Delete a pipe (requires `admin` role) |
| GET | `/api/v1/qos/queues` | List all queues |
| POST | `/api/v1/qos/queues` | Create a queue (requires `admin` role) |
| DELETE | `/api/v1/qos/queues/{id}` | Delete a queue (requires `admin` role) |
| GET | `/api/v1/qos/classifiers` | List all classifiers |
| POST | `/api/v1/qos/classifiers` | Create a classifier (requires `admin` role) |
| DELETE | `/api/v1/qos/classifiers/{id}` | Delete a classifier (requires `admin` role) |

Pipes, queues and classifiers created or deleted through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

See [REST API Reference](../api-reference/rest-api.md) for details.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-programs` | `crates/ebpf-programs/tc-qos/` | TC ingress + egress kernel-side traffic shaping |
| `ebpf-common` | `crates/ebpf-common/src/qos.rs` | Shared `#[repr(C)]` types (pipe/queue/classifier map entries, pipe and flow state) |
| `domain` | `crates/domain/src/qos/` | QoS engine (entity, engine, error) |
| `ports` | `crates/ports/src/secondary/qos_map_port.rs` | eBPF map port the service syncs through |
| `application` | `crates/application/src/qos_service_impl.rs` | App service (engine + eBPF map sync) |
| `adapters` | `crates/adapters/src/ebpf/qos_map_manager.rs` | eBPF map adapter |
| `agent` | `crates/agent/src/http/qos_handler.rs` | HTTP handler (11 endpoints) |
| `application` | `crates/application/src/qos_cgroup_shaping_service.rs` | Per-workload shaping: cgroup resolution, qdisc check, counters and achieved rate |
| `adapters` | `crates/adapters/src/ebpf/qos_cgroup_shaping.rs` | Per-workload shaping map adapter |
| `infrastructure` | `crates/infrastructure/src/config/qos.rs` | Config parsing |

## eBPF Program

`tc-qos` is attached as a TC classifier on both hooks, through two entry points (`tc_qos` on egress, `tc_qos_ingress` on ingress) because the running hook cannot be read from the packet context. Each packet goes through:

1. **Parse** - Extract L3/L4 headers (IPv4/IPv6, TCP/UDP), VLAN tag, DSCP value; reset the DSCP to 0 if the packet arrived on an interface in `QOS_DSCP_UNTRUSTED`
2. **Classify** - Progressive wildcard lookup in `QOS_CLASSIFIERS`, run first within the packet's VLAN scope and then within the any-VLAN scope
3. **Scope** - Skip the pipe if it does not shape this hook, does not cover this interface group, or belongs to another tenant
4. **Mark** - If the classifier carries `set_dscp`, write it into the packet
5. **Loss** - If `loss > 0`, draw from `bpf_get_prandom_u32` and drop with the configured probability
6. **Shape** - For a `shape` pipe on egress through an interface in `QOS_EDT_INTERFACES`, take the queue's next slot in `QOS_QUEUE_EDT`, drop the packet if it lies past the horizon, otherwise stamp the departure and move the slot on
7. **Token buckets** - For any other pipe, refill the queue's bucket in `QOS_QUEUE_STATE` and the pipe's in `QOS_PIPE_STATE` from the elapsed time; pass the packet on the queue's share or on the pipe's spare credit, mark ECN CE if the bucket it passed on is running low, drop if neither covers it
8. **Delay** - If `delay > 0`, set the packet's departure timestamp in `skb->tstamp` to `now + delay`, held back behind the flow's previous departure in `QOS_FLOW_STATE`
9. **Count** - Add the outcome to the per-CPU `QOS_METRICS` slots. The shaper sends no per-packet event: on a saturated pipe that would be one event per packet, in the channel firewall and IDS alerts travel through, so the counters are its whole report

### Maps

| Map | Type | Max Entries | Description |
|-----|------|-------------|-------------|
| `QOS_PIPE_CONFIG` | Array | 64 | Pipe definitions (rate, burst, delay, loss, direction, scoping) |
| `QOS_QUEUE_CONFIG` | Array | 256 | Queue definitions (pipe_id, enabled, weight, and the share's rate and burst computed from it) |
| `QOS_QUEUE_STATE` | Array | 256 | Per-queue share bucket (tokens, last_refill_ns), shared across CPUs |
| `QOS_CLASSIFIERS` | HashMap | 1024 | Classifier rules (5-tuple + DSCP + VLAN → queue_id) |
| `QOS_PIPE_STATE` | Array | 64 | Per-pipe token bucket (tokens, last_refill_ns), shared across CPUs |
| `QOS_FLOW_STATE` | LruPerCpuHashMap | 65536, 1024 when no pipe sets a `delay` at start (applies at the next start) | Per-flow pacing state (last departure time), keyed by 5-tuple |
| `QOS_METRICS` | PerCpuArray | 6 | Per-CPU shaping counters, the program's only report |
| `QOS_EDT_INTERFACES` | HashMap | 256 | Interfaces whose qdisc honours a departure time, where `shape` pipes and per-workload shaping pace |
| `QOS_QUEUE_EDT` | Array | 256 | Per-queue next departure slot of a `shape` pipe, shared across CPUs |
| `QOS_DSCP_UNTRUSTED` | HashMap | 256 | Interfaces whose arriving DSCP is reset to 0 |
| `QOS_CGROUP_LINKS` | HashMap | 4096 | Container link ifindex to cgroup id, for traffic that leaves through a host-side veth |
| `QOS_CGROUP_SHAPES` | HashMap | 4096 | cgroup id to rate (picoseconds per byte) and horizon |
| `QOS_CGROUP_EDT` | HashMap | 4096 | cgroup id to next departure time |
| `QOS_CGROUP_COUNTERS` | PerCpuHashMap | 4096 | cgroup id to bytes, packets and horizon drops |
| `INTERFACE_GROUPS` | HashMap | 64 | Interface group membership bitmask per ifindex |
| `TENANT_VLAN_MAP` | HashMap | 1024 | VLAN ID → tenant ID resolution |
| `TENANT_SUBNET_V4` / `TENANT_SUBNET_V6` | LpmTrie | - | Subnet → tenant ID resolution |

## Metrics

<!-- ebpf-metric-slots: QOS_METRICS -->

| Index | Metric | Description |
|-------|--------|-------------|
| 0 | `total_seen` | Total packets evaluated by the QoS classifier |
| 1 | `shaped` | Packets successfully shaped (passed through token bucket) |
| 2 | `dropped_loss` | Packets dropped by random loss emulation |
| 3 | `dropped_queue` | Packets dropped because the pipe had no credit left, or a shaped packet would have waited past the horizon |
| 4 | `delayed` | Packets given a departure timestamp, by a `shape` pipe or by `delay` |
| 5 | `errors` | Processing errors (parse failures, map lookup errors) |

Prometheus metrics:

QoS exports no family of its own. Its counters are slots in the per-CPU
`QOS_METRICS` map, folded onto `ebpfsentinel_packets_total` with
`interface="QOS_METRICS"` and `action` naming the slot:

- `action="total_seen"` - total packets evaluated
- `action="shaped"` - packets shaped
- `action="dropped_loss"` - packets dropped by loss emulation
- `action="dropped_queue"` - packets dropped for want of credit
- `action="delayed"` - packets delayed
- `action="errors"` - processing errors

Alongside them, `ebpfsentinel_rules_loaded{component="qos"}` is the loaded
classifier count.

Per-workload shaping has three families of its own, labelled by `rule_id`:

- `ebpfsentinel_cgroup_shaping_bytes_total` - bytes sent by cgroups held to the rule
- `ebpfsentinel_cgroup_shaping_dropped_horizon_total` - packets dropped because their departure fell past the horizon
- `ebpfsentinel_cgroup_shaping_achieved_bps` - bits per second the rule's cgroups sent over the last read interval
