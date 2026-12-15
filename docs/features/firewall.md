# Firewall

> **Edition: OSS** | **eBPF Program: xdp-firewall**

## Overview

The eBPFsentinel firewall provides L3/L4 packet filtering at XDP speed - the earliest possible hook point in the Linux network stack, before the kernel allocates an SKB. Packets are matched against rules using a multi-phase lookup combining LPM trie CIDR matching (O(log n)) with priority-based linear evaluation, stateful connection tracking, IP/port aliases, and zone policy.

## How It Works

### Rule Scope

Firewall rules can be scoped to control where they apply:

| Scope | Description |
|-------|-------------|
| **Global** | Rule applies to all interfaces and namespaces (default) |
| **Interface(`name`)** | Rule applies only to traffic on the named interface, enforced in the kernel. The interface must be one of `agent.interfaces`, and it takes one bit of the 31 shared with `interface_groups` (see [Interface Groups](../configuration/interface-groups.md)) |
| **Namespace(`name`)** | Rule is owned by the named eBPFsentinel namespace: an `operator` needs that namespace in its `namespaces` claim to write it. The namespace does not narrow the traffic (one interface carries several namespaces), so restrict it with its own match fields: addresses, ports, protocol, VLAN or `interfaces` groups. An `operator` writing one through the API must keep a source or destination inside the namespace's [`cidrs`](../configuration/namespaces.md) |

Scope values are validated at config load and API ingestion, by one rule
reached from both:

- **Interface names**: 1-15 characters, restricted to alphanumeric characters plus `_`, `-`, `.`, and `:`.
- **Namespace names**: 1-63 characters, restricted to lowercase alphanumeric characters plus `-`.
- **`namespace: None`** in RBAC claims means **deny-all** (not unrestricted) - an operator without an explicit namespace grant cannot modify rules in any namespace.

### Firewall Mode

The firewall operates in one of two modes:

- **alert** (default) - `deny` rules pass the packet and raise a firewall alert for the flows they match (`XDP_PASS` + RingBuf event, action `log`)
- **block** - `deny` rules drop packets (`XDP_DROP`) and raise a firewall alert for the flows they drop

Alert mode shows what a rule would stop before it stops anything: each match reaches the alert pipeline, its routes and the console exactly as a drop does. Set `mode: block` to enforce.

The datapath reports a flow and its verdict at most once a second: the first packet of a flow raises its event, later packets of the same flow within the second are counted and not reported again. A flood of one flow is one event a second, not one per packet, so the audit trail and the alert pipeline cost what the number of flows costs. The packet counters (`FIREWALL_METRICS`) are not limited and stay exact.

### Multi-Phase Pipeline

The XDP firewall processes packets through four phases:

1. **Phase 0 - Conntrack fast-path**: Overload check (`FW_OVERLOAD`), then connection tracking lookup. Established connections, those the other side has answered, are fast-tracked without rule evaluation; a flow seen one way only is judged by the rules and the default policy.
2. **Phase 1 - LPM Trie** (O(log n)): CIDR-only rules (source/destination subnet) in four tries: `FW_LPM_SRC_V4`, `FW_LPM_DST_V4`, `FW_LPM_SRC_V6`, `FW_LPM_DST_V6`.
3. **Phase 2 - Linear scan**: Rules with port ranges, protocol, VLAN, TCP flags, ICMP, MAC, DSCP, aliases, or negation filters are evaluated in priority order (lowest number = highest precedence). First matching rule wins.
4. **Phase 3 - Connection limits**: Per-source and per-rule state limits are checked for new connections. Sources past their connection rate are added to the overload table.

### Rule Matching

Each rule field is optional - omitted fields act as wildcards:

| Field | Wildcard | Match Logic |
|-------|----------|-------------|
| `src_ip` | Omit to match any | CIDR subnet match (`10.0.0.0/8`) |
| `dst_ip` | Omit to match any | CIDR subnet match (`192.168.1.0/24`) |
| `src_port` | Omit to match any | Port range match (`1024-65535`) |
| `dst_port` | Omit to match any | Port range match (`80-443`) or single |
| `protocol` | `any` to match all | Exact match (`tcp`, `udp`, `icmp`) |
| `vlan_id` | Omit to match any | 802.1Q VLAN ID; `0` matches untagged traffic only |
| `flags` | Omit to match any | TCP flags (`S/SA`, `A/A`, `F/F`) |
| `icmp_type` | Omit to match any | ICMP type number or name |
| `icmp_code` | Omit to match any | ICMP code number |
| `src_mac` | Omit to match any | Exact source MAC address |
| `dst_mac` | Omit to match any | Exact destination MAC address |
| `dscp_match` | Omit to match any | DSCP value (0-63) |
| `state` | Omit to match any | Conntrack states (`new`, `established`, `related`, `invalid`) |
| `src_alias` | Omit to match any | Named IP alias, bound to the addresses it holds |
| `dst_alias` | Omit to match any | Named IP alias, bound to the addresses it holds |
| `src_port_alias` | Omit to match any | Named port alias, bound to the ports it holds |
| `dst_port_alias` | Omit to match any | Named port alias, bound to the ports it holds |
| `src_mac_alias` | Omit to match any | Named MAC alias, bound to the addresses it holds |
| `dst_mac_alias` | Omit to match any | Named MAC alias, bound to the addresses it holds |
| `negate_source` | `false` | Invert source IP match (match if NOT in CIDR) |
| `negate_destination` | `false` | Invert destination IP match |

**Default policy** (`pass` or `drop`) applies when no rule matches. Maximum 4096 rules per address family. A rule reload never leaves the datapath between two sets: the new rules, fast-path `HashMap` entries included, are written beside the ones in force and published by a single map write, after which the previous set's entries are removed. If the kernel refuses any write, nothing is published, the previous rules stay enforced, the API keeps listing them, and the change or reload fails with the kernel's error. The same holds when the fast-path tables (65 536 exact five-tuple entries, 16 384 protocol and port entries) cannot hold the new set's entries beside the ones in force: the reload is refused rather than leaving a rule out. The two hash tables serve IPv4 rules; an IPv6 rule is answered by the prefix trie or the rule scan.

### What each rule has decided

`GET /api/v1/firewall/rules` lists beside each rule `hits`, the packets it
decided since the agent started, and `last_hit_ns`, when it last decided one
(nanoseconds since the Unix epoch, to the second). The kernel counts per
loaded entry, in the array and on the hash fast paths, and a reload starts the
new set's counters at zero; the agent adds what the replaced set counted to
each rule before the swap, so a rule keeps its total across reloads and loses
it when it is removed. Packets decided between that read and the swap are not
counted, and none is counted against another rule. A packet traced by
`ebpfsentinel-agent trace` is not counted. Three kinds of rule read zero
whatever they see: a rule held in the prefix tables (an address-only rule the
datapath answers before the scan), a workload rule, decided in the socket
hooks, and a rule in shadow mode, whose counts are under
`GET /api/v1/firewall/shadow`. Where the rules are not in the kernel the two
fields are absent.

### Rules written through the API

Every rule carries its `origin`: `config` for a rule the configuration file
gave, `api` for one written through `POST /api/v1/firewall/rules` (or
`ebpfsentinel-agent firewall add`, which lists the origin in its `ORIGIN`
column). The two are treated differently by a reload and alike by a restart:

- A configuration reload (`SIGHUP` or `POST /api/v1/config/reload`) replaces
  the rules the file gave with what the file says now and keeps the rules the
  API wrote beside them, with their origin.
- When the file names a rule with the same `id` as one the API wrote, the
  reload installs the file's rule and drops the API's, with a warning in the
  log: the file is what the next restart runs, so the reload lands where a
  restart would.
- Deleting a rule the API wrote is final. Deleting a rule the file gave lasts
  until the next reload, which installs it again.
- A restart reads the file alone and starts without the rules the API wrote.
  A rule meant to outlive a restart goes in the file.
- Turning the firewall off by a reload (`enabled: false`) drops every rule,
  the API's included.

The answer to the write says so: `201` with `origin: "api"` and the header
`ebpfsentinel-lifetime: until-restart`. Every write route answers with that
header; see [Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write).
In a high-availability pair, the rule set a peer receives by replication
replaces its rules whole: a rule the peer's API wrote that the set no longer
holds is forgotten, and a replicated rule is a configuration rule on the peer,
whatever its origin on the node that sent it, so the peer's next reload of its
own file replaces it.

### XDP Actions

- **allow** - `XDP_PASS` the packet into the kernel network stack
- **deny** - `XDP_DROP` the packet (never reaches the kernel)
- **reject** - forge and send an active refusal via `XDP_TX`, then drop the original packet:
  - **TCP packets**: sends a TCP RST with correct sequence/acknowledgment numbers per RFC 793
  - **UDP/other IPv4**: sends an ICMP Destination Unreachable (type 3, code 3 - port unreachable)
  - **IPv6 + TCP**: sends a TCP RST with IPv6 headers
  - **IPv6 + UDP**: sends an ICMPv6 Destination Unreachable (type 1, code 4 - port unreachable)
  - Falls back to silent `XDP_DROP` if response packet construction fails (e.g., insufficient headroom)
  - No reply goes to a TCP RST, an ICMP or ICMPv6 error, a frame or packet sent to a broadcast or multicast address, or a source that is not one host ([RFC 1122](https://www.rfc-editor.org/rfc/rfc1122) 3.2.2, [RFC 4443](https://www.rfc-editor.org/rfc/rfc4443) 2.4, [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293) 3.10.7); the packet is dropped and counted as `reject_unanswerable`
  - The reply leaves with the VLAN tags the packet came in on, and an ICMP unreachable quotes the IPv4 header as long as its IHL says, options included, and the 8 bytes after it
  - Forged replies are limited per source (`reject_throttled`) and by one host-wide budget of 200 per 100 ms (`reject_global_throttled`); a packet past either is dropped without a reply
  - Config value: `action: reject` (alias: `reset`)
  - Wire conformance: an integration suite exercises this path on a real network, asserting that the forged RST/ICMP carries valid checksums, has src/dst swapped vs the original SYN, and is suppressed for whitelisted sources.
- **log** - `XDP_PASS` + emit event to RingBuf for userspace logging

### Stateful Inspection (Connection Tracking)

When conntrack is enabled, the firewall maintains a connection state table:

- **TCP**: Full state machine (SYN_SENT → SYN_RECV → ESTABLISHED → FIN_WAIT → TIME_WAIT)
- **UDP**: Bidirectional detection (NEW → ESTABLISHED after reply seen)
- **ICMP**: Simple request/reply state

Rules can match on conntrack state using `state`:

```yaml
- id: allow-established
  priority: 1
  action: allow
  state: [established, related]
```

### Connection Limits & Overload Protection

Per-source connection limits prevent brute-force and state exhaustion attacks:

- `max_src_states`: Maximum concurrent connections per source IP
- `max_src_conn_rate`: Maximum new connections per source within a time window
- Per-rule `max_states`: Limit concurrent states matching a specific rule

Both ceilings count connections that are open: a connection that closes stops counting within about fifteen seconds, when the agent reads the kernel connection table. A source past `max_src_states`, or a rule past `max_states`, has its next connection refused. A source past `max_src_conn_rate`, IPv4 or IPv6, is added to the overload table and all further packets are dropped at the fast-path until `overload_ttl_secs` has passed (`0` keeps it refused until the agent restarts). That table holds 65,536 sources; past that, the oldest refusal is dropped to make room.

The ceilings hold when one source opens many connections at the same instant on several CPUs: each connection takes its place in the count with one locked instruction and is judged on the count it found, so two connections never take the last place. A connection refused by a rule's `max_states` gives back the place it took in its source's count.

These ceilings take effect on a configuration reload as they do at startup: a `max_src_states` or `max_src_conn_rate` added by a reload is enforced from that reload on, its counts are released as connections close the same way, and `conn_rate_window_secs` changed by a reload applies from the agent's next pass. One task does this release, started with the firewall program and stopped with it.

### TCP Flags Matching

Rules can match on specific TCP flag combinations, using the `flags` field with `match/mask` notation:

| Notation | Meaning |
|----------|---------|
| `S/SA` | SYN set, ACK unset (new connections) |
| `A/A` | ACK set |
| `F/F` | FIN set |
| `R/R` | RST set |

### ICMP Type/Code Matching

Rules can match ICMP type and code to allow specific ICMP messages while blocking others:

```yaml
- id: allow-ping
  action: allow
  protocol: icmp
  icmp_type: 8         # echo-request
  icmp_code: 0
```

This is essential for IPv6 NDP to function correctly.

### IP Negation

Source and destination IP matching can be inverted with `negate_source` and `negate_destination`. This enables rules like "allow all except RFC1918 on WAN":

```yaml
- id: block-private-on-wan
  action: deny
  src_ip: "10.0.0.0/8"
  negate_source: true    # Match everything EXCEPT 10.0.0.0/8
  scope: eth0
```

### MAC Address Filtering (L2)

Source and destination MAC addresses can be matched for L2 access control:

```yaml
- id: block-rogue-device
  action: deny
  src_mac: "aa:bb:cc:dd:ee:ff"
```

### DSCP / QoS

Rules can match on DSCP values and mark packets for downstream QoS queuing. The mark is written in XDP by an `allow` or `log` rule, keeping the ECN bits and, on IPv4, patching the header checksum; a rule carrying a mark is always evaluated in the linear scan:

```yaml
- id: voip-priority
  action: allow
  protocol: udp
  dst_port: "5060-5061"
  dscp_match: 46         # Match EF traffic
  dscp_mark: 46          # Mark as EF (Expedited Forwarding)
```

### IP/Port Aliases

Named aliases allow rules to reference IP, port and MAC groups:

```yaml
firewall:
  aliases:
    trusted-networks:
      type: ip_set
      values: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]
    web-ports:
      type: port_set
      values: [80, 443, 8080]

  rules:
    - id: allow-trusted-web
      priority: 10
      action: allow
      src_alias: trusted-networks
      dst_port_alias: web-ports
```

Static aliases like the two above are expanded when the rules are installed: the
rule above becomes one kernel rule per network/port pair. Aliases whose content
is fetched at runtime (URL tables, dynamic DNS, interface addresses, externally
pushed lists) instead back a kernel IP set the rule matches against, IPv4 and
IPv6 prefixes alike, so a
refresh changes what the rule covers without reinstalling it. An alias that
resolves to nothing drops its rule rather than leaving the criterion out. See
[Aliases](aliases.md#how-a-rule-reference-reaches-the-kernel) for the full
binding table and its limits.

### Rule Scheduling

Rules can be activated/deactivated based on time schedules:

```yaml
firewall:
  schedules:
    business_hours:
      entries:
        - days: [mon, tue, wed, thu, fri]
          time: "08:00-18:00"
  rules:
    - id: guest-wifi
      priority: 60
      action: allow
      schedule: business_hours
```

The scheduler evaluates every 60 seconds and reloads eBPF rules on state transitions.

### Shadow Rules

A rule with `mode: shadow` decides nothing. The kernel walks it beside the
rules in force on every packet they decide, and counts what it would have
done: packets and flows it matched, and how many of them the rules in force
decided otherwise. The most recent flows it matched are kept with the live
verdict each one got, so the conversations a new deny would cut are named
before it cuts them. Up to 64 shadow rules per address family are counted;
the counters restart whenever the set of shadow rules changes. Read them with
`ebpfsentinel-agent firewall shadow`. See
[Shadow mode](../configuration/firewall.md#shadow-mode) for what the counters
do and do not cover.

To put a rule in force here, change its `mode` to `enforce` in the
configuration. Every paid tier, from Professional up (licence feature
`fleet-management`), adds a route and a dashboard panel that
put one in force on the reading it was decided on, recorded in the audit log:
see [Putting a shadow rule in force](enterprise/fleet-management.md#putting-a-shadow-rule-in-force).

The rules here form one list. From Professional up (licence feature
`fleet-management`) they can be ordered in tiers evaluated one after the other, a platform team's rules ahead of a node's own
whatever priorities either picks: see
[Firewall policy in tiers](enterprise/fleet-management.md#firewall-policy-in-tiers).

### Interface Groups

Rules can be scoped to specific interface groups using the `interfaces` field. Interface groups are defined at the top level and assign named groups to physical interfaces. Rules reference group names to control where they apply.

```yaml
agent:
  interfaces: [eth0, eth1, eth2, eth3]

interface_groups:
  lan:
    interfaces: [eth0, eth1]
  wan:
    interfaces: [eth2]
  dmz:
    interfaces: [eth3]

firewall:
  rules:
    - id: block-external-ssh
      priority: 10
      action: deny
      protocol: tcp
      dst_port: 22
      interfaces: [wan]           # Only on WAN interfaces
    - id: allow-internal
      priority: 20
      action: allow
      interfaces: ["!wan"]        # All interfaces EXCEPT WAN (inversion)
    - id: global-dns
      priority: 30
      action: allow
      protocol: udp
      dst_port: 53                # No interfaces field = floating (all interfaces)
```

Key properties:

- **Floating rules** (default): Rules without an `interfaces` field apply to all interfaces, preserving backward compatibility.
- **Group scoping**: Rules with `interfaces: [lan, dmz]` apply only on interfaces that belong to those groups.
- **Inversion**: Prefix a group name with `!` to match all interfaces *except* those in the group (`interfaces: ["!wan"]`).
- **Up to 31 groups**: Implemented as a u32 bitmask in eBPF (`group_mask` field on each rule), checked via a single AND + compare per rule. Bit 31 is reserved for the inversion flag.
- **Cross-domain**: Interface groups are shared across firewall, NAT, IDS, rate limiting, and QoS. See [Interface Groups](interface-groups.md) for the full reference.

### Anti-Lockout Protection

The firewall automatically injects anti-lockout rules at priority 0 (highest precedence) to prevent administrators from being locked out of the management interface:

```yaml
firewall:
  anti_lockout:
    enabled: true
    interfaces: ["eth0"]
    ports: [22]
```

The agent's own REST and gRPC ports (`agent.http_port`, `agent.grpc_port`) are always kept open on top of `ports`. Each port is kept open over IPv4 and IPv6, as two rules (`anti-lockout-<port>` and `anti-lockout-<port>-v6`). Anti-lockout rules are marked as `system: true` and cannot be deleted via the API.

### Fragments

Only the first fragment of an IPv4 or IPv6 datagram carries its transport header; the fragments after it hold payload where the ports would sit. The firewall remembers the ports and protocol of each first fragment it sees, keyed by source, destination, identification and protocol, in an LRU table of 8192 datagrams, and decides every later fragment of that datagram on those ports: a datagram denied by a port rule is denied whole, never only its head.

A later fragment whose first was not seen (out of order, or evicted from the table) has no ports to match: no port rule applies to it, and rules without ports, the default policy among them, decide it.

Two shapes are dropped outright, because the host would reassemble them into a packet no rule read (RFC 1858): a first TCP fragment too short to hold the 20-byte TCP header, and a TCP fragment at offset 8 bytes, which overwrites the flags the first fragment carried. Both count on `ebpfsentinel_packets_total{interface="FIREWALL_METRICS", action="dropped"}`. No forged reset or ICMP reply is sent to a later fragment, which carries nothing to answer.

To refuse fragmented traffic altogether, use the scrub's `drop_fragments` below.

### Packet Normalization (Scrub)

A dedicated TC program normalizes packets after XDP processing:

- **TTL normalization**: Raise TTL to a minimum value (IPv4)
- **Hop limit normalization**: Raise hop limit to a minimum value (IPv6, no checksum update needed)
- **MSS clamping**: Clamp TCP MSS option on SYN packets (IPv4/IPv6)
- **DF bit clearing**: Clear the Don't Fragment flag (IPv4 only)
- **IP ID randomization**: Randomize the IP identification field (IPv4 only). A fragment keeps its identification, which is what ties it to the rest of its datagram: rewriting it per fragment would leave the receiver nothing to reassemble.
- **TCP flags scrubbing** (`scrub_tcp_flags`): Clears the TCP reserved and NS bits for anti-fingerprinting. CWR and ECE are ECN signals ([RFC 3168](https://www.rfc-editor.org/rfc/rfc3168)) and are left on every segment, so a connection that negotiated ECN keeps hearing its congestion marks; use `strip_ecn` to refuse ECN.
- **ECN stripping** (`strip_ecn`): Clears ECN bits (CE and ECT) in the IPv4 TOS field and IPv6 Traffic Class.
- **TOS normalization** (`normalize_tos`): Forces the TOS/DSCP byte to a configured value (default 0), useful for sanitizing upstream QoS markings.
- **TCP timestamp stripping** (`strip_tcp_timestamps`): Removes the TCP timestamp option (kind=8) from SYN and SYN+ACK, so it is never negotiated. This is an anti-fingerprinting measure that prevents OS detection via TCP timestamp analysis. Later segments are left alone, since stripping the option from a connection that negotiated it makes the receiver drop the segment ([RFC 7323](https://www.rfc-editor.org/rfc/rfc7323)).
- **Fragment dropping** (`drop_fragments`): Drops every IPv4 fragment, meaning any packet with MF set or a non-zero fragment offset. Refusing fragments closes a classic inspection-evasion vector, since a rule engine reading only the first fragment cannot see what the rest carries. Each drop counts on `ebpfsentinel_packets_total{interface="SCRUB_METRICS", action="fragments_dropped"}`. Off by default: a path with a smaller MTU somewhere along it fragments legitimately, so turn it on only where the traffic is known not to.

> **Note:** The `reassemble_fragments` operation that appeared in earlier designs has been removed. Fragment reassembly is infeasible within eBPF program constraints (bounded stack, no dynamic allocation).

```yaml
firewall:
  scrub:
    enabled: true
    min_ttl: 64
    min_hop_limit: 64
    max_mss: 1440
    clear_df: true
    random_ip_id: true
    scrub_tcp_flags: true
    strip_ecn: false
    normalize_tos: true
    tos_value: 0
    strip_tcp_timestamps: true
    drop_fragments: false
```

### Policy Routing

Multi-WAN and traffic engineering are handled by the dedicated [`routing`](routing.md)
section - gateway selection, health checks, and GeoIP preference. Firewall rules
do not carry per-rule routing actions; the firewall filters and the policy router
picks the egress gateway independently.

```yaml
routing:
  enabled: true
  gateways:
    - id: 1
      name: wan1
      interface: eth1
      gateway_ip: "203.0.113.1"
      priority: 10
      health_check:
        target: "8.8.8.8"
        protocol: icmp
    - id: 2
      name: wan2
      interface: eth2
      gateway_ip: "198.51.100.1"
      priority: 20
```

Gateways are health-checked periodically. When a gateway goes down, traffic fails over to the next healthy gateway.

### Tail-Call Chaining

When the firewall passes a packet, it optionally **tail-calls** into `xdp-ratelimit` via `PROG_ARRAY`. This means only one XDP program needs to be attached per interface.

### Frames Larger Than One Buffer

A jumbo frame, or an aggregate built by hardware GRO, reaches XDP as several
buffers, and a program reads only the first. Every XDP program of the chain
declares that it can see such frames, so the kernel lets it attach to an
interface whose MTU exceeds one buffer. When the headers the firewall needs
lie past the first buffer, the parse fails; the firewall then moves the first
256 bytes of the frame into the first buffer with the `bpf_xdp_pull_data`
kfunc and parses again. Each such frame adds one to
`ebpfsentinel_packets_total{interface="FIREWALL_METRICS", action="frags_pulled"}`.
The load balancer does the same with its own counter.

Whether a host offers the kfunc is asked once at startup, by loading a small
program that calls it, and reported as the `xdp_pull_data` capability on
`/api/v1/ebpf/kernel-features`. Where it is refused, the XDP programs load as
they did before the pull was used, without the multi-buffer declaration; what
happens to a frame spanning several buffers is then the driver's choice. The
veth driver, for one, refuses to attach such a program on a link whose MTU
exceeds one buffer (`veth_xdp_set` in `drivers/net/veth.c`). Where the kfunc is
offered and a frame's headers still cannot be reached, the frame takes the
default policy unparsed.

What we have not measured: whether every driver transmits a multi-buffer
frame the load balancer sends back out with `XDP_TX` or a redirect, since a
driver that cannot may drop it; and the pull itself on real traffic. The
integration suite runs a veth at a 9000-byte MTU, where the firewall attaches
in driver mode and refuses or passes jumbo datagrams, but a veth keeps a
frame's headers in its first buffer, so `frags_pulled` stays at zero there.

### One Parse Per TC Chain

The XDP firewall hands nothing to the programs behind it: it writes no XDP metadata, so each TC classifier starts from the packet. On a TC chain, the first classifier to parse a packet leaves its offsets, ports and tenant in the 20 bytes of `skb->cb`, guarded by a check word over the packet length and interfaces, and the classifiers after it read them back instead of walking the headers again (`ebpf-helpers` `pktmeta`). A packet rewritten by a NAT classifier is parsed again.

### Advanced XDP Features

- **FIB routing enrichment** via `bpf_fib_lookup` for next-hop and routing anomaly detection
- **MTU validation** via `bpf_check_mtu` before pass and redirect operations - drops oversized packets and increments `mtu_exceeded` Prometheus metric

Two capabilities often read as the firewall's belong to other programs:

- **Packet mirroring** is the IDS program's. `tc-ids` clones a matched packet
  to a monitoring interface with `bpf_clone_redirect`, gated by a config map
  the userspace side writes. `DEVMAP` redirect is the load balancer's, used to
  reach a backend interface at wire speed. See [IDS](ids.md) and
  [Load Balancer](loadbalancer.md).
- **Checksum fixups** via `bpf_csum_diff`, `bpf_l3_csum_replace` and
  `bpf_l4_csum_replace` are called by the NAT and scrubbing programs, which
  are the ones that rewrite header fields. See [NAT](nat.md) and the
  [packet normalization](#packet-normalization-scrub) section above.

## Configuration

```yaml
firewall:
  enabled: true
  mode: block
  default_policy: drop
  anti_lockout:
    enabled: true
    interfaces: ["eth0"]
    ports: [22]
  scrub:
    enabled: true
    max_mss: 1440
    min_ttl: 64
    min_hop_limit: 64
  rules:
    - id: allow-established
      priority: 1
      action: allow
      state: [established, related]
    - id: allow-web
      priority: 10
      action: allow
      protocol: tcp
      dst_ip: "10.0.1.0/24"
      dst_port: "80-443"
      flags: "S/SA"
    - id: allow-ssh-mgmt
      priority: 20
      action: allow
      protocol: tcp
      src_ip: "192.168.0.0/16"
      dst_port: 22
      scope: eth0
    - id: allow-dns
      priority: 30
      action: allow
      protocol: udp
      dst_port: 53
    - id: allow-ping
      priority: 40
      action: allow
      protocol: icmp
      icmp_type: 8
    - id: block-rogue
      priority: 50
      action: deny
      src_mac: "aa:bb:cc:dd:ee:ff"
    - id: guest-wifi
      priority: 60
      action: allow
      schedule: business_hours
      max_states: 1000
    - id: log-all
      priority: 1000
      action: log
  schedules:
    business_hours:
      entries:
        - days: [mon, tue, wed, thu, fri]
          time: "08:00-18:00"
```

The REST API accepts `"pass"`/`"allow"` and `"deny"`/`"drop"`/`"block"` as synonyms for the action field. The `"reject"` action also accepts `"reset"` as a synonym.

See [Configuration: Firewall](../configuration/firewall.md) for the full reference.

## CLI Usage

```bash
# List all rules, with the schedule each one carries
ebpfsentinel-agent firewall list

# Add a rule
ebpfsentinel-agent firewall add --json '{
  "id": "block-telnet",
  "priority": 5,
  "action": "deny",
  "protocol": "tcp",
  "dst_port": 23
}'

# Delete a rule
ebpfsentinel-agent firewall delete block-telnet

# What each shadow rule would have done
ebpfsentinel-agent firewall shadow

# Show conntrack status and the tracked connections
ebpfsentinel-agent conntrack status
ebpfsentinel-agent conntrack list
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/firewall/rules` | List all firewall rules |
| POST | `/api/v1/firewall/rules` | Create a firewall rule |
| DELETE | `/api/v1/firewall/rules/{id}` | Delete a firewall rule (403 for system rules) |
| GET | `/api/v1/firewall/shadow` | What each shadow rule would have allowed or denied |
| GET | `/api/v1/conntrack/status` | Conntrack status (enabled, connection count) |
| GET | `/api/v1/conntrack/connections` | List active connections |
| POST | `/api/v1/conntrack/flush` | Flush connection table |

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-common` | `crates/ebpf-common/src/firewall.rs` | Shared rule entry structs (64B V4, 112B V6) |
| `ebpf-common` | `crates/ebpf-common/src/conntrack.rs` | Conntrack shared types |
| `ebpf-common` | `crates/ebpf-common/src/scrub.rs` | Scrub configuration struct |
| `ebpf-programs` | `crates/ebpf-programs/xdp-firewall/` | XDP kernel program |
| `ebpf-programs` | `crates/ebpf-programs/tc-conntrack/` | TC connection tracking |
| `ebpf-programs` | `crates/ebpf-programs/tc-scrub/` | TC packet normalization |
| `domain` | `crates/domain/src/firewall/` | Firewall engine (entity, engine, error) |
| `domain` | `crates/domain/src/routing/` | Gateway and routing entities |
| `ports` | `crates/ports/src/secondary/ebpf_map_port.rs` | Rule array and LPM map writes |
| `ports` | `crates/ports/src/secondary/conntrack_kill_port.rs` | Tears down flows a rule change now denies |
| `application` | `crates/application/src/firewall_service_impl.rs` | App service (anti-lockout, mode, eBPF sync) |
| `application` | `crates/application/src/schedule_service_impl.rs` | Rule scheduling service |
| `application` | `crates/application/src/conntrack_service_impl.rs` | Conntrack management |
| `application` | `crates/application/src/routing_service_impl.rs` | Gateway monitoring & failover |
| `agent` | `crates/agent/src/http/firewall_handler.rs` | HTTP handler |
| `agent` | `crates/agent/src/http/conntrack_handler.rs` | Conntrack HTTP handler |

## Metrics

The firewall, the scrubber and the connection tracker export no family of
their own. Their counters are slots in per-CPU kernel maps, folded onto
`ebpfsentinel_packets_total` with `interface` naming the map and `action`
naming the slot.

- `ebpfsentinel_packets_total{interface="FIREWALL_METRICS", action}` - `passed`, `dropped`, `errors`, `events_dropped`, `total_seen`, `rejected` (TCP RST or ICMP unreachable sent via XDP_TX), `mtu_exceeded`, `reject_throttled`, `frags_pulled` (frames whose headers lay past their first buffer and were pulled into it), `reject_global_throttled` (forged replies refused once the host-wide budget of 2000 per second is spent), `reject_unanswerable` (refused packets that draw no reply: a RST, an ICMP error, a group address, or a source that is not one host)
- `ebpfsentinel_packets_total{interface="SCRUB_METRICS", action}` - `packets`, `ttl_fixed`, `mss_clamped`, `df_cleared`, `ipid_randomized`, `errors`, `hop_fixed`, `total_seen`, `tcp_flags_scrubbed`, `ecn_stripped`, `tos_normalized`, `tcp_ts_stripped`, `fragments_dropped`
- `ebpfsentinel_packets_total{interface="CT_METRICS", action}` - `new`, `established`, `closed`, `invalid`, `evicted`, `errors`, `lookups`, `hits`, `total_seen` and the `kfunc_*` slots
- `ebpfsentinel_conntrack_active` - active connections in the conntrack table
- `ebpfsentinel_rules_loaded{component="firewall"}` - number of loaded firewall rules
- `ebpfsentinel_packet_processing_duration_seconds{program="firewall"}` - firewall event dispatch latency
