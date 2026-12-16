# Program Details

Detailed documentation for each of the 32 eBPF kernel programs (the
tail-call helpers `xdp-firewall-reject` and `xdp-ratelimit-syncookie` are
described inline under their parent programs).

## XDP Programs

### xdp-firewall

**Hook:** [XDP](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_XDP/) | **Path:** `crates/ebpf-programs/xdp-firewall/`

The most feature-rich program. Every IPv4 and IPv6 packet goes through the
same ordered checks in `process_firewall_v4` / `process_firewall_v6`; the first
rule that matches decides.

#### Overload Set and Conntrack State

Two lookups happen before any rule is read:

- **Overload table.** A source, IPv4 or IPv6, that exceeded
  `max_src_conn_rate` sits in `FW_OVERLOAD` (LRU hash) with the time it was
  refused. Such a source is dropped at once, unless its overload TTL has run
  out, in which case the entry is removed and the packet carries on. The table
  is its own, so the per-source counters dropping a source under a flood of
  spoofed ones does not lift its refusal, and when it is full the oldest
  refusal makes room for the newest. The probe is skipped entirely while no
  per-source limit is set.
- **Kernel conntrack.** `bpf_xdp_ct_lookup` asks **kernel netfilter** for the
  flow; there is no BPF-side connection table. `nf_conn->status` is read with
  `bpf_probe_read_kernel` at offsets resolved from the running kernel's BTF
  (`CT_NF_CONN_OFFSETS`): `IPS_CONFIRMED`/`IPS_SEEN_REPLY` give ESTABLISHED,
  `IPS_EXPECTED` gives RELATED, `IPS_DYING` gives INVALID, nothing gives NEW.

The state does **not** skip rule evaluation. It is matched by rules carrying a
`state` filter, and an ESTABLISHED or RELATED flow that no rule matched is
passed instead of falling to the default policy. Because the rules are still
read for live flows, a `deny` added while a connection is open drops it on its
next packet, and `kill_flow_via_xdp_ct` marks the kernel entry DYING so the
flow does not come back through conntrack.

#### Rule Lookup, Fastest First

| Order | Map | Complexity | Matches |
|-------|-----|-----------|---------|
| 1 | `FW_LPM_SRC_V4/V6`, then `FW_LPM_DST_V4/V6` ([`LPM_TRIE`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LPM_TRIE/), 131,072 entries each) | O(log n) | Rules that are only a source or only a destination CIDR |
| 2 | `FW_HASH_5TUPLE` (HashMap, 65,536) | O(1) | Exact 5-tuple |
| 3 | `FW_PORT_TABLE` (Array, one slot per TCP and UDP port and family) | O(1), no hash | Destination port + protocol, TCP or UDP |
| 4 | `FIREWALL_RULES` / `FIREWALL_RULES_V6` (Array, 4096) + `bpf_loop` | O(n) | Every other rule |

Userspace places each rule in the cheapest map able to express it, so only
rules combining several criteria reach the scan. A rule scoped to a tenant or
an interface group, or carrying a state ceiling or a DSCP mark, goes to the
scan whatever its criteria, because the LPM and hash levels answer with an
action and no rule to read the rest from. The scan uses
[`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/) (kernel 5.17+),
so the verifier checks the callback body once whatever the rule count.

Match fields (all optional - omitted = wildcard):

| Field | Match Logic |
|-------|------------|
| `src_ip` / `dst_ip` | CIDR subnet |
| `src_port` / `dst_port` | Range (e.g., `1024-65535`) or single port |
| `protocol` | Exact: `tcp`, `udp`, `icmp` |
| `vlan_id` | 802.1Q VLAN ID: `0xFFFF` any, 0 untagged only, 1-4094 exact |
| `state` | Conntrack: `new`, `established`, `related`, `invalid` |
| `src_alias` / `dst_alias` | IP set lookup (GeoIP, blocklists) |
| `tcp_flags` | Match/mask notation |
| `icmp_type` / `icmp_code` | Exact match |
| `src_mac` / `dst_mac` | L2 MAC address |
| `dscp` | DSCP value of the packet |

Maximum **4096 scanned rules** per address family (IPv4/IPv6); the LPM, hash and port levels hold more, and a configuration holds 65,536 rules in all. A reload that would need more than the scan holds is refused whole and the rules in force stay: no rule is dropped silently.

Each rule carries a `group_mask` field for **interface group filtering**. Before evaluating a rule, the program looks up the current ifindex in the `INTERFACE_GROUPS` map and checks the bitmask. Rules with `group_mask == 0` are floating (apply everywhere). See [Interface Groups](../features/interface-groups.md).

#### Connection Limits

A `pass` or `log` rule on a NEW flow checks its per-source limits
(`check_connection_limits`, counters in `CT_SRC_COUNTERS`). A source over the
limit is refused, flagged overloaded and inserted into the overload set above,
where it stays until the configured TTL runs out.

#### DSCP Marking

A `pass` or `log` rule carrying `dscp_mark` rewrites the packet's DSCP before
the packet goes on, keeping the two ECN bits. On IPv4 the TOS byte is written
and the header checksum is patched incrementally over the one 16-bit word that
holds it; on IPv6 the traffic class is written across the first two bytes and
the flow label is left alone. The transport checksums cover neither field, so
they stay valid. The mark is read off the matched rule by its index, so
userspace never puts a marking rule in the LPM or hash levels: it always goes
through the scan. `deny`, `reject` and a packet refused by a connection limit
are not marked.

#### Zone Resolution

At ingress the destination zone belongs to whichever interface the packet would
leave by, so the program asks the kernel FIB with
[`bpf_fib_lookup`](https://docs.ebpf.io/linux/helper-function/bpf_fib_lookup/)
through the policy rules, without reading the neighbour table
(`BPF_FIB_LOOKUP_SKIP_NEIGH`), and maps the answer to a zone: a packet a
routing policy sends out of another interface is judged against that
interface's zone. A route that cannot be resolved falls back to the zone's own
posture. This is the only use
of the FIB here: a rule carries no per-rule routing action, and the egress
gateway is picked by the [`routing`](../features/routing.md) section instead.

MTU validated with [`bpf_check_mtu`](https://docs.ebpf.io/linux/helper-function/bpf_check_mtu/) before any redirect or pass. Packets exceeding the interface MTU are dropped and the `mtu_exceeded` metric is incremented.

#### Reject Action (Tail-Call to xdp-firewall-reject)

When a rule has `action: reject`, the firewall returns a sentinel value (`0xFF`) to the entry point, which tail-calls into `xdp-firewall-reject` via `PROG_ARRAY` slot 1. The reject program runs with its own fresh 512-byte stack:

- **TCP**: Constructs a TCP RST with correct seq/ack numbers per RFC 793
- **UDP/other IPv4**: Constructs an ICMP Destination Unreachable (type 3, code 3)
- **IPv6 + TCP**: TCP RST with IPv6 headers
- **IPv6 + UDP**: ICMPv6 Destination Unreachable (type 1, code 4)

The reject program reads packet context from the shared `PKT_CTX` PerCpuArray map (populated by `process_firewall_v4/v6`), rebuilds the packet at constant offsets (stripping any VLAN tags), and transmits via `XDP_TX`. If the reject program is not loaded, the tail-call silently fails and the packet is dropped (`XDP_DROP`).

Verifier-safe patterns used:

- `copy_mac_asm!` for MAC address swaps (prevents LLVM memcpy outlining)
- `barrier()` after `bpf_xdp_adjust_tail` (prevents pointer hoisting)
- Constant write offsets (14/34/54) for verifier-provable packet writes
- `REJECT_SCRATCH` PerCpuArray for ICMP payload buffers (avoids stack overflow)
- Shared checksum functions from `ebpf_helpers::checksum` with fixed-iteration folds

#### XDP Tail-Call Chain

The firewall entry point dispatches via `XDP_PROG_ARRAY`:

| Slot | Target | Condition |
|------|--------|-----------|
| 0 | `xdp-ratelimit` | On `XDP_PASS` (first attempt) |
| 1 | `xdp-firewall-reject` | On the reject sentinel (`0xFF`); `XDP_DROP` if the slot is empty |
| 2 | `xdp-loadbalancer` | On `XDP_PASS` if the ratelimit slot is empty |
| 3 | `xdp-vip-announcer` | On an ARP frame; `XDP_PASS` if the slot is empty |

When ratelimit is loaded, it continues the chain itself through its own
`RL_PROG_ARRAY` (slot 0 `xdp-ratelimit-syncookie`, slot 1 `xdp-loadbalancer`).
The firewall's slot 2 is the path used when ratelimit is disabled and the load
balancer is enabled.

XDP passes nothing to the TC programs: the TC chain parses once for itself and shares the result through `skb->cb`, see [Pipeline](pipeline.md#one-parse-per-tc-chain).

---

### xdp-ratelimit

**Hook:** XDP (standalone or via tail-call from xdp-firewall) | **Path:** `crates/ebpf-programs/xdp-ratelimit/`

Per-IP rate limiting and DDoS protection at XDP speed.

#### Rate Limiting Algorithms

4 algorithms, configurable per-rule. All 4 share a single consolidated [`LRU_PERCPU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LRU_PERCPU_HASH/) map (`RL_BUCKETS`, 65,536 entries by default, set with `ratelimit.max_buckets`) using a discriminated union (`RateLimitBucketUnion`, 64 bytes per entry).

| Algorithm | Union Variant | Behavior |
|-----------|---------------|----------|
| Token Bucket | `RateLimitBucketUnion::TokenBucket` | Steady rate with burst allowance |
| Fixed Window | `RateLimitBucketUnion::FixedWindow` | Counter resets every interval |
| Sliding Window | `RateLimitBucketUnion::SlidingWindow` | Weighted average of current + previous window |
| Leaky Bucket | `RateLimitBucketUnion::LeakyBucket` | Constant drain rate, queued excess |

SYN cookie forging is not a fifth algorithm and `algorithm: syn_cookie` is rejected at config load. It is configured under [`ddos.syn_protection`](../features/ddos.md) and runs in the same program, described below.

Per-CPU maps eliminate lock contention: each CPU core maintains independent counters, aggregated at read time.

Rate limit rules carry a `group_mask` field for **interface group filtering** via the `INTERFACE_GROUPS` map. Rules with `group_mask == 0` are floating (apply everywhere). See [Interface Groups](../features/interface-groups.md).

#### DDoS Protections

| Protection | Mechanism |
|-----------|-----------|
| **SYN flood** | SYN cookies computed by the kernel's raw syncookie helpers; the SYN+ACK is forged by `xdp-ratelimit-syncookie` and sent with `XDP_TX` |
| **ICMP flood** | Rate limiting + oversized payload detection (potential tunneling indicator) |
| **UDP amplification** | Per-source-per-port rate limiting on amplification ports (DNS/53, NTP/123, SSDP/1900, etc.) |
| **TCP connection floods** | Half-open connection monitoring, RST/FIN/ACK flood detection |

#### SYN Cookie Forging

When SYN protection is active, a SYN over the threshold is answered with a
forged SYN+ACK instead of reaching the host:

1. **Handoff**: `xdp-ratelimit` records the parsed offsets in the per-CPU
   `SYNCOOKIE_CTX` map and tail-calls `xdp-ratelimit-syncookie` through
   `RL_PROG_ARRAY` slot 0, which gives the forge its own 512-byte stack.
2. **Cookie**: `bpf_tcp_raw_gen_syncookie_ipv4` / `_ipv6` computes the cookie
   with the kernel's own algorithm and secret, so the kernel accepts the ACK
   that comes back. It needs `net.ipv4.tcp_syncookies` enabled.
3. **Forge**: the SYN is rewritten in place (MACs, addresses and ports swapped,
   SYN+ACK flags, the cookie as sequence number, checksums recomputed) and sent
   back with `XDP_TX`. Any failure is `XDP_DROP`.
4. **ACK validation**: the completing ACK is checked in `xdp-ratelimit` with
   `bpf_tcp_raw_check_syncookie_ipv4` / `_ipv6`; a valid one passes, an invalid
   one is dropped.

#### Per-Country Rate Limit Tiers (LPM)

3 additional maps for country-based rate limiting:

| Map | Type | Purpose |
|-----|------|---------|
| `RL_LPM_SRC_V4` | LPM Trie (131,072 entries) | Source IPv4 → tier_id lookup |
| `RL_LPM_SRC_V6` | LPM Trie (131,072 entries) | Source IPv6 → tier_id lookup |
| `RL_TIER_CONFIG` | Array (16 entries) | tier_id → `RateLimitConfig` (rate, burst, algorithm) |

The LPM lookup runs **before** per-IP rule matching. If a source IP falls within a country tier's CIDR range, the tier's `RateLimitConfig` is applied instead of the per-IP or default config. Country CIDRs are loaded from the GeoIP database at startup and config reload.

Bucket refills and window checks read `bpf_ktime_get_coarse_ns`, whose millisecond precision is enough for rate limiting and which costs far less per packet. Event timestamps use [`bpf_ktime_get_boot_ns`](https://docs.ebpf.io/linux/helper-function/bpf_ktime_get_boot_ns/), monotonic and suspend-aware.

---

### xdp-loadbalancer

**Hook:** [XDP](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_XDP/), plus a [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) for forwarding after GRO | **Path:** `crates/ebpf-programs/xdp-loadbalancer/`

L4 load balancing at XDP speed, before the kernel allocates an SKB.

| Feature | Description |
|---------|-------------|
| **Service lookup** | `LB_SERVICES` (HashMap, 4096 services) holds each service's backend slots, up to 256 per service; `LB_BACKENDS` (HashMap, 65,536) holds the backends themselves |
| **Backend selection** | Round-robin (per-CPU index in `LB_RR_STATE`, 4096), IP hash (the NIC's `xdp_rx_hash` when the driver offers it), weighted, or Maglev (FNV-1a of the source address into the service's prime-sized table in `LB_MAGLEV`) |
| **Health awareness** | The chosen slot is probed linearly until a backend marked healthy by userspace is found |
| **Forwarding** | L2 direct server return when `LB_BACKEND_MAC` holds the backend's MAC: only the Ethernet addresses are rewritten, the VIP stays in the packet and the backend answers the client itself. Otherwise DNAT: destination address and port rewritten, checksums fixed up |
| **Transmit** | DNAT: `bpf_fib_lookup` with neighbour resolution names the next hop towards the backend, and both MACs are rewritten from its answer; the frame leaves with `XDP_TX`, its TTL or hop limit lowered by one, when that next hop is on the receiving interface. Any other case is handed to the stack (`XDP_PASS`) untouched, and a packet is never sent back to the router it came from. After GRO, the classifier `tc_lb_forward` of the same object, attached last on the TCX ingress chain, recognises a balanced connection from `LB_REVERSE` and `LB_FLOWS`, lowers its TTL and redirects it to the backend's interface with `bpf_redirect_neigh`, which also resolves the neighbour; a packet it does not recognise or cannot route goes on to the stack. L2 DSR: the destination MAC is the backend's and the source becomes this interface's own |
| **Event emission** | RingBuf events for forward/no-backend actions |
| **Per-CPU metrics** | `LB_METRICS` PerCpuArray for high-frequency counters |

Supports TCP, UDP, and TLS passthrough (TLS is forwarded without termination). On the DNAT path IPv4 and IPv6 use different checksum strategies:

- **IPv4**: L3 IP header checksum + L4 TCP/UDP checksum (incremental update for address + port diff)
- **IPv6**: L4 pseudo-header checksum only (8 × u16 words for 128-bit address diff + port diff, no IP header checksum in IPv6)

---

### xdp-vip-announcer

**Hook:** [XDP](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_XDP/) | **Path:** `crates/ebpf-programs/xdp-vip-announcer/`

A bounded XDP ARP responder for load-balancer virtual IPs (VIPs). It is kept off the load-balancer hot path: `xdp-firewall` tail-calls it via `XDP_PROG_ARRAY` slot 3 **only for ARP frames**. When an ARP "who-has" targets an owned VIP and this node is the elected speaker, it forges an ARP reply (`sha` = this node's NIC MAC), rewrites a fixed 28 bytes, and `XDP_TX`s it back out the receiving interface - no loops, no SKB allocation.

| Aspect | Description |
|--------|-------------|
| **Speaker election** | Userspace populates `VIP_SET` **only** while this node is the elected speaker; a standby node keeps an empty set and never answers, so two nodes never claim the same VIP (split-brain safe) |
| **Gratuitous ARP** | On takeover, userspace broadcasts a gratuitous ARP per VIP (raw `AF_PACKET`, not eBPF) so upstream switches relearn the MAC immediately |
| **Metrics** | `ebpfsentinel_lb_vip_arp_replies` (forged replies per VIP) and `ebpfsentinel_lb_vip_takeovers_total` |

Configured via the `loadbalancer.announce` block. See [Load balancer → L2 VIP announcer](../features/loadbalancer.md#l2-vip-announcer).

---

### xdp-pass

**Hook:** [XDP](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_XDP/) | **Path:** `crates/ebpf-programs/xdp-pass/`

A minimal program that returns `XDP_PASS` for every frame. **Test-rig only - never attached in production.** The kernel arms a veth's receive-side XDP path (and so delivers `XDP_TX`'d frames from the peer) only when that end has an XDP program loaded; the integration harness attaches `xdp-pass` on the netns-side veth so the agent's native `XDP_TX` reflections (forged ARP replies, TCP RSTs) reach the probing namespace. On a physical NIC no such helper is needed.

---

## TC Programs

### tc-conntrack

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress) | **Path:** `crates/ebpf-programs/tc-conntrack/`

Lightweight kernel netfilter conntrack probe. Parses L3/L4 headers (IPv4/IPv6, TCP/UDP/ICMP) and queries **kernel netfilter** directly via `bpf_skb_ct_lookup` kfunc - no connection table of its own, no BPF-side state machine.

| Feature | Mechanism |
|---------|-----------|
| CT lookup | `bpf_skb_ct_lookup` kfunc (kernel 5.18+) |
| Field reading | `bpf_probe_read_kernel` at runtime BTF offsets |
| Fields read | `nf_conn->status`, `nf_conn->mark` |
| Offset resolution | `CT_NF_CONN_OFFSETS` Array map populated at startup from vmlinux BTF |

Key design decisions:

- **Kernel netfilter is the sole CT engine** - no shadow `CT_TABLE_V4/V6` maps, no BPF-side TCP state machine. Kernel manages timeouts, state transitions, and eviction. NAT keeps its own reply tuples apart from it: `tc-nat-ingress` and `tc-nat-egress` reverse a translation out of their LRU tables `NAT_DNAT_REVERSE` and `NAT_SNAT_REVERSE` (and their IPv6 twins), not out of the kernel's conntrack.
- **Runtime BTF offsets**: `nf_conn` field offsets are resolved at agent startup by reading `/sys/kernel/btf/vmlinux` directly and pushed to the `CT_NF_CONN_OFFSETS` map. This bypasses aya's lack of CO-RE support.
- **Userspace coherence**: `/proc/net/nf_conntrack` parsing provides a userspace view of kernel CT state for the REST API and SSE event stream.
- **Metrics**: `CT_METRIC_KFUNC_LOOKUPS`, `CT_METRIC_KFUNC_HITS`, `CT_METRIC_KFUNC_MISSES` track kfunc probe success rate.

---

### tc-scrub

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress) | **Path:** `crates/ebpf-programs/tc-scrub/`

Packet normalization running after XDP. Configuration via the `SCRUB_CONFIG` [`ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_ARRAY/) map (one `ScrubFlags` entry); counters in the `SCRUB_METRICS` per-CPU array.

| Normalization | Helper | Metric Index | Description |
|--------------|--------|-------------|-------------|
| TTL normalization | [`bpf_csum_diff`](https://docs.ebpf.io/linux/helper-function/bpf_csum_diff/) + [`bpf_l3_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l3_csum_replace/) | 1 | Raise TTL to configured minimum (IPv4) |
| DF bit clearing | same write as TTL | 3 | Clear Don't Fragment flag (IPv4 only) |
| IP ID randomization | [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/), same write as TTL | 4 | Set `ip.id` to a random value (IPv4 only, prevents fingerprinting) |
| Hop limit normalization | direct store | 6 | Raise hop limit to configured minimum (IPv6, no header checksum) |
| MSS clamping | `bpf_csum_diff` + [`bpf_l4_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l4_csum_replace/) | 2 | On a SYN, walk the TCP options with `bpf_loop` and lower an MSS above `max_mss` (IPv4/IPv6) |
| TCP flags scrubbing | `bpf_l4_csum_replace` | 8 | Clear the reserved and NS bits; CWR/ECE are ECN signals and stay on every segment |
| ECN stripping | `bpf_l3_csum_replace` (IPv4), Traffic Class write (IPv6) | 9 | Clear the ECN bits |
| TOS normalization | `bpf_l3_csum_replace` (IPv4), Traffic Class write (IPv6) | 10 | Force TOS/DSCP to the configured value (default 0) |
| TCP timestamp stripping | `bpf_csum_diff` + `bpf_l4_csum_replace` | 11 | Replace the timestamp option (kind 8) with NOPs on SYN and SYN+ACK only, against fingerprinting |
| Fragment drop | `TC_ACT_SHOT` | 12 | With `drop_fragments`, drop IPv4 fragments |

The TTL, DF and IP ID changes are coalesced into one header write and one checksum update. Index 0 counts packets inspected while scrubbing is enabled, 5 errors, and 7 every packet the program sees.

> **Note:** fragments can be dropped but not reassembled; reassembly does not fit within eBPF program constraints.

---

### tc-nat-ingress

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress) | **Path:** `crates/ebpf-programs/tc-nat-ingress/`

Destination NAT for incoming packets (IPv4 and IPv6):

- **NPTv6 (RFC 6296)**: stateless IPv6 prefix translation - rewrites destination prefix from `external_prefix` to `internal_prefix` using `NPTV6_RULES` and `NPTV6_RULE_COUNT` maps. Checked **before** stateful DNAT rules. Checksum-neutral via pre-computed adjustment word.
- **Hairpin NAT**: detects when a DNAT target and source are in the same internal subnet. Applies additional SNAT (source → `hairpin_snat_ip`) and stores reverse mapping in `NAT_HAIRPIN_CT` LRU map (16,384). Return path reverses both translations. Configured via `NAT_HAIRPIN_CONFIG` map. IPv4 only, and never for a redirect.
- **DNAT**: rewrite destination IP/port for port forwarding
- **1:1 NAT**: rewrite the destination address of a whole mapped address
- **Redirect**: keep the destination address and rewrite the port, so the flow lands on a local socket
- **Rule lookup**: `NAT_DNAT_RULES` / `NAT_DNAT_RULES_V6` (Array, 256 rules each, live count in `NAT_DNAT_RULE_COUNT`) scanned with [`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/); first match wins. From 8 rules, the match found for each set of match values is kept in `NAT_DNAT_DECISIONS` / `NAT_DNAT_DECISIONS_V6` under the rule set's generation, and a packet with the same values takes it after matching that rule again (see [Maps](maps.md#nat-rule-decision-maps)). A rule may also require the packet to have arrived through an IPsec state
- Packet rewriting via [`bpf_skb_store_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_skb_store_bytes/)
- IPv4: checksum updates via [`bpf_l3_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l3_csum_replace/) + [`bpf_l4_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l4_csum_replace/)
- IPv6: L4 pseudo-header checksum update only (4-word loop, no IP header checksum in IPv6)
- `NatRuleEntryV6` with `[u32; 4]` address/mask fields for IPv6 rule matching
- **Return path**: each DNAT records the reply tuple in `NAT_DNAT_REVERSE` / `NAT_DNAT_REVERSE_V6` (LRU, 65,536 with `nat.enabled`), which tc-nat-egress reads to rewrite the reply source back to the address and port the client first saw; replies to SNAT flows are looked up here in `NAT_SNAT_REVERSE` / `NAT_SNAT_REVERSE_V6` and their destination rewritten back. Netfilter only sees the translated tuple and tracks it as an ordinary flow
- **Interface groups and tenants**: NAT rules carry a `group_mask` (`INTERFACE_GROUPS` map) and a `tenant_id` (`TENANT_SUBNET_V4/V6`)

---

### tc-nat-egress

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (egress) | **Path:** `crates/ebpf-programs/tc-nat-egress/`

Source NAT for outgoing packets (IPv4 and IPv6):

- **NPTv6 (RFC 6296)**: stateless IPv6 prefix translation - rewrites source prefix from `internal_prefix` to `external_prefix` using `NPTV6_RULES` and `NPTV6_RULE_COUNT` maps. Checked **before** stateful SNAT rules. Checksum-neutral via pre-computed adjustment word.
- **SNAT**: static source IP rewrite
- **Masquerade**: source rewritten to the outgoing interface's address, which userspace writes into the rule
- **Port allocation**: up to 16 candidate ports per flow (inside the rule's `port_range` from a point hashed from the source, an IPv6 source XOR-folded to 32 bits; without a range the flow's own port first, then ports from 61000 up), the first free one claimed with `BPF_NOEXIST` in the reverse table; a flow with none free is dropped (`port_exhausted`)
- **Rule lookup**: `NAT_SNAT_RULES` / `NAT_SNAT_RULES_V6` (Array, 256 rules each) scanned with `bpf_loop`, the same way as tc-nat-ingress, with its decisions in `NAT_SNAT_DECISIONS` / `NAT_SNAT_DECISIONS_V6`
- **Tunnel steering**: a matched rule can set the XFRM interface metadata and the FOU/GUE encapsulation of the packet
- **Return path**: each SNAT records the reply tuple in `NAT_SNAT_REVERSE` / `NAT_SNAT_REVERSE_V6` (LRU, 65,536 with `nat.enabled`) for tc-nat-ingress to reverse, and replies to DNAT flows are looked up here in `NAT_DNAT_REVERSE` / `NAT_DNAT_REVERSE_V6` and their source rewritten back
- Same checksum strategy as tc-nat-ingress (L3+L4 for IPv4, L4-only for IPv6)
- **Interface groups and tenants**: NAT rules carry a `group_mask` (`INTERFACE_GROUPS` map) and a `tenant_id`

---

### tc-ids

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress, and egress when `inspect_egress`, the resolver or `l7` is enabled) | **Path:** `crates/ebpf-programs/tc-ids/`

Kernel-side intrusion detection with sampling and L7 protocol awareness.

| Feature | Helper | Description |
|---------|--------|-------------|
| Random sampling | [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/) | Sample N% of matches against `IDS_SAMPLING_CONFIG`, written from `ids.sampling` in `random` mode; an IPS drop is enforced whatever the draw |
| Packet sizing | [`bpf_dynptr_size`](https://docs.ebpf.io/linux/kfuncs/bpf_dynptr_size/) | Measure the full packet, fragments included, so the payload copy is bounded by what the packet carries |
| Payload copy | [`bpf_skb_load_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_skb_load_bytes/) | Reads across SKB fragments (jumbo frames, GRO aggregates) without linearizing |
| Backpressure | [`bpf_ringbuf_query`](https://docs.ebpf.io/linux/helper-function/bpf_ringbuf_query/) | Skip emission when ring buffer >75% full |
| Tiered L7 events | fixed-size reservations | Up to 512 bytes of TCP payload go into `L7EventSmall` (624 bytes), more into `L7EventBuf` (2160 bytes, up to 2048 payload bytes); each carries the segment's TCP sequence number and length on the wire, so userspace knows which bytes it did not see |
| L7 refusal | `L7_DENIED_FLOWS` lookup | Drop every packet, both directions, of a connection an L7 `deny` refused, counted on the `l7_flow_dropped` slot of `IDS_METRICS` |
| Mirroring | [`bpf_clone_redirect`](https://docs.ebpf.io/linux/helper-function/bpf_clone_redirect/) | Copy matched traffic to the interface named in `IDS_MIRROR_CONFIG` |
| Cgroup attribution | `bpf_skb_cgroup_id` | On egress, tag the event with the sending container's cgroup, mapped to a tenant through `TENANT_CGROUP_MAP` |

Rules are keyed by **tenant, destination port and protocol** in `IDS_PATTERNS`, with a second map `IDS_SRC_PATTERNS` for source-port rules; the tenant's key is tried first, then the global one (tenant 0). The key carries no address, so the same rules apply to IPv4 and IPv6. `L7_PORTS` names the ports whose payload is captured for L7 inspection.

IDS rules carry a `group_mask` field for **interface group filtering** via the `INTERFACE_GROUPS` map. Rules with `group_mask == 0` are floating (apply everywhere). See [Interface Groups](../features/interface-groups.md).

---

### tc-threatintel

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress) | **Path:** `crates/ebpf-programs/tc-threatintel/`

Threat intelligence matching on the source and destination address, in the slot `THREATINTEL_SLOT` names:

1. **[Hash table](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_HASH/) of listed addresses** - exact match, O(1).
2. **[LPM trie](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LPM_TRIE/) of listed CIDR ranges** - only when no address matched; the longest range holding the address wins.

A table userspace left empty is skipped. A feed refresh writes the other slot and flips the selector, so a packet is matched against one whole set, old or new. Nothing is evicted: the tables hold `threatintel.max_entries` each and a set that does not fit is refused.

A match is either alerted or dropped, per the matched IOC's action. VLAN and QinQ tags are parsed and carried onto the emitted event so a match is attributable to the VLAN it arrived on; no tag is pushed, popped or rewritten.

Separate V6 maps for IPv6 IOC lookups. Same RingBuf backpressure pattern as tc-ids.

---

### tc-dns

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress and egress) | **Path:** `crates/ebpf-programs/tc-dns/`

Passive DNS capture:

- Identifies UDP and TCP port 53 traffic (queries and responses)
- Reads the DNS payload, up to 512 bytes, with `bpf_skb_load_bytes`, which reads across SKB fragments without linearizing; the length is the full SKB length (`ctx.len()`) minus the DNS offset
- Tiered events: up to 128 bytes of payload in a small record, more in the 512-byte one
- DNS events delivered to userspace via `RingBuf` (`DNS_EVENTS`, 256 KB)
- Userspace DNS engine parses, caches domain↔IP mappings, and checks blocklists
- Each query is recorded in `DNS_PENDING` (an [`LRU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LRU_HASH/) of 16384 entries) twice, once under the server it went to and once under the client and its port, both with the transaction id. A response is flagged as an answer when either key was recorded at most 10 seconds earlier. Two keys mean the agent's own address translation, which may run before this program on one hook and after it on the other, changes one side at most.
- Only flagged responses feed the cache and the blocklist. The rule is enforced (`DNS_QUERY_GATE` set to 1) once the program stands on the egress hook of every configured interface. If an egress attach is refused, the agent logs a warning and every response is flagged as before, since an answer whose query could not be seen must not be lost.

---

### tc-qos

**Hook:** [TC classifier](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) (ingress and egress) | **Path:** `crates/ebpf-programs/tc-qos/`

QoS traffic shaping. The program sits on both hooks; a pipe shapes one direction unless it declares both, so forwarded traffic is not charged twice. Implements a three-level pipe/queue/classifier hierarchy for bandwidth limiting, delay emulation, and packet loss simulation.

#### Maps

| Map | Type | Max Entries | Description |
|-----|------|-------------|-------------|
| `QOS_PIPE_CONFIG` | [`ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_ARRAY/) | 64 | Pipe definitions (ns_per_byte, burst_bytes, delay_ns, loss_rate in basis points, direction, group_mask, tenant_id) |
| `QOS_QUEUE_CONFIG` | [`ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_ARRAY/) | 256 | Queue definitions (pipe_id, enabled); a queue only names the pipe that shapes it |
| `QOS_CLASSIFIERS` | [`HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_HASH/) | 1024 | 5-tuple + DSCP classifier rules → queue_id |
| `QOS_PIPE_STATE` | [`ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_ARRAY/) | 64 | Token bucket per pipe (tokens, last refill) |
| `QOS_FLOW_STATE` | [`LRU_PERCPU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LRU_PERCPU_HASH/) | 65536 (1024 with no delaying pipe at start) | Per-flow departure time for delay pacing |
| `QOS_METRICS` | [`PERCPU_ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_PERCPU_ARRAY/) | 6 | Per-CPU shaping counters (total_seen, shaped, dropped_loss, dropped_queue, delayed, errors), the program's only report |

#### Processing Pipeline

1. **Parse** - Extract L3/L4 headers (IPv4/IPv6, TCP/UDP), read DSCP from IP header. IPv6 addresses are XOR-folded to 32 bits for the classifier key.
2. **Classify** - progressive wildcard lookups in `QOS_CLASSIFIERS`, first against classifiers naming the packet's VLAN, then against VLAN-agnostic ones. A classifier leaves a field open by holding zero there; within a scope the ladder goes from most specific to least:
   - exact 5-tuple; hosts with any source port; hosts with any ports; ports with any hosts; destination port only; source port only
   - that ladder is tried first at the packet's DSCP, then with the DSCP left open
   - then DSCP-only rules, protocol-wide rules, and the catch-all
   Shapes no classifier uses are skipped. First match determines the target queue and its parent pipe; no match passes the packet.
3. **Group and tenant** - the classifier and the pipe must both apply to this interface and tenant, otherwise the packet passes.
4. **Loss** - If the pipe has a loss rate, call [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/) and drop with the configured probability.
5. **Token bucket** - Refill the pipe's bucket in `QOS_PIPE_STATE` from the time elapsed ([`bpf_ktime_get_boot_ns`](https://docs.ebpf.io/linux/helper-function/bpf_ktime_get_boot_ns/)). If tokens >= packet size, deduct and pass, marking the packet ECN CE with `bpf_skb_ecn_set_ce` once the bucket is below 25% of its burst. Otherwise drop (`TC_ACT_SHOT`).
6. **Delay** - If the pipe has a delay, set the packet's earliest departure time with `bpf_skb_set_tstamp` to `max(now + delay, previous departure)` per flow (`QOS_FLOW_STATE`), `now` read from [`bpf_ktime_get_ns`](https://docs.ebpf.io/linux/helper-function/bpf_ktime_get_ns/) because the delivery time is `CLOCK_MONOTONIC`. The `fq` qdisc on the interface honours it; without `fq` the delay is not applied.
7. **Count** - Add the outcome to its `QOS_METRICS` slot. No `PacketEvent` is sent: a saturated pipe shapes or drops nearly every packet, and one event each would fill the channel firewall and IDS alerts share, so the counters, polled into `ebpfsentinel_packets_total{interface="QOS_METRICS"}`, are the whole report.

QoS pipes and classifiers carry a `group_mask` field for **interface group filtering** via the `INTERFACE_GROUPS` map. Rules with `group_mask == 0` are floating (apply everywhere). See [Interface Groups](../features/interface-groups.md).

---

## Uprobe Programs

### uprobe-dlp

**Hook:** [uprobe and kprobe](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_KPROBE/) | **Path:** `crates/ebpf-programs/uprobe-dlp/`

Data Loss Prevention via SSL/TLS interception. One object carries four sets of programs, thirteen in all:

- **C TLS libraries** (`ssl_write`, `ssl_read_entry`, `ssl_read_ret`): `SSL_write` (entry) and `SSL_read` (entry and return) in `libssl.so` and `libboringssl.so`; the `SSL_read` buffer pointer is kept in `SSL_READ_ARGS` (LRU, 10,240) between the two. The Enterprise extended scan reuses the same three programs on wolfSSL, mbedTLS, s2n-tls, GnuTLS and statically linked BoringSSL, whose write and read calls share the `(handle, buffer, length)` shape.
- **OpenSSL's size-taking calls** (`ssl_write_ex_entry`, `ssl_write_ex_ret`, `ssl_read_ex_entry`, `ssl_read_ex_ret`): `SSL_write_ex` and `SSL_read_ex`, entry and return. They return 1 or 0 and hand the byte count back through a `size_t *`, so the buffer and the count's address are saved at entry (`SSL_WRITE_EX_ARGS`, `SSL_READ_EX_ARGS`, LRU, 10,240 each) and the plaintext is read at return, clamped to the buffer the call was given. In OpenSSL neither goes through `SSL_write` or `SSL_read`. They are optional: a library that does not export them (an OpenSSL 1.1.0 or a BoringSSL build may not) is probed on the `int` calls alone.
- **Go `crypto/tls`** (`go_tls_write`, `go_tls_read_entry`, `go_tls_read_ret`): uprobes on `(*Conn).Write` and `(*Conn).Read` that read Go's register ABI rather than the C one, with one `go_tls_read_ret` probe on every return instruction of `Read`. The read context sits in `GO_READ_ARGS`, keyed by process and goroutine, because a goroutine blocked inside `Read` resumes on whichever thread the scheduler picks.
- **Kernel TLS** (`ktls_sendmsg`, `ktls_recvmsg_entry`, `ktls_recvmsg_ret`): kprobes on the kernel's `tls_sw_sendmsg` and `tls_sw_recvmsg` through a `kprobe_multi` link, which cover every software kTLS socket on the host whatever its library. The message-iterator offsets come from the running kernel's BTF through `KTLS_ITER_OFFSETS`, and the read buffer waits in `KTLS_READ_ARGS` for the kretprobe. Hardware-offloaded sockets do not pass through `tls_sw_*` and stay unread.
- The C-library write probes record in `DLP_UPROBE_ACTIVE` the user address range they scanned on this thread. A kernel TLS send stands down only when its buffer lies inside that range and within 100 ms of the scan, and consumes the bytes it covers, so an OpenSSL build with kernel TLS enabled raises one event and not two, and a library call buys no pass for other bytes sent straight through the socket. A kernel TLS receive stands down only while an `SSL_read` or `SSL_read_ex` call is open on the same thread, whose return probe reports those bytes.
- Each process is held to `dlp.process_events_per_second` events a second (`DLP_PROCESS_BUDGET`, counts in `DLP_PROCESS_BUDGET_STATE`, LRU, 16,384 processes); an event past it is cut and counted as `over_budget`.
- Captures plaintext **before** encryption (write) and **after** decryption (read)
- Tiered event emission via RingBuf (`EVENTS`, 4 MB): small payloads (≤256 B) → `DlpEventSmall`, large payloads → full `DlpEvent`
- Userspace engine runs pattern matching (credit card, SSN, API keys, JWT, etc.)

The OSS agent attaches the C-library set to OpenSSL and BoringSSL. The Go and kernel TLS sets, and the other libraries, are attached by the Enterprise extended TLS scan; see [Enterprise DLP](../features/enterprise/dlp.md).

This is the only program that reads application data. The two below it read neither a packet nor a payload: they read what a task does.

## Attribution Programs

### cgroup-attribution

**Hook:** [cgroup sock_addr, cgroup sock and sock_ops](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_CGROUP_SOCK_ADDR/) | **Path:** `crates/ebpf-programs/cgroup-attribution/`

Eight programs in one object, attached to the cgroup the agent is given, answering the one question a packet cannot: which task opened this socket.

- `attribution_connect4` / `attribution_connect6` fire when a task asks for a connection, before the SYN exists.
- `attribution_post_bind4` / `attribution_post_bind6` fire when a task takes a local address, which is how a server's listening socket is named, and record the address, port and protocol it took in `LISTENING_SOCKETS`.
- `attribution_sock_release` fires when a socket is closed and takes it out of `LISTENING_SOCKETS`, so that table holds what is bound now.
- `attribution_sendmsg4` / `attribution_sendmsg6` fire on every datagram sent through an unconnected socket. DNS is the traffic this product parses most and almost none of it calls `connect()`, so leaving the datagram path out would make the identity partial exactly where it matters.
- `attribution_sockops` runs on the established connection and is the only hook that knows both ends at once, so it is the one that writes the five-tuple index. It also marks a bound TCP socket as listening when `listen()` is called on it, removes one that connected out instead, and counts every handshake the node completes as the server in `LISTENER_ACCEPTS`, per local address and port.

What is written: `SOCKET_IDENTITY` (socket cookie to `SocketIdentity`: pid, tgid, uid, gid, cgroup id, the hook that recorded it and a boot-time stamp), `SOCKET_FLOW` (`FlowIdentityKey` to the same identity, for a reader holding addresses and ports rather than a cookie, such as a row of the kernel's conntrack table) `LISTENING_SOCKETS` (socket cookie to `ListeningSocket`: the same identity plus the bound address, port and whether it listens) `LISTENER_ACCEPTS` (local address and port to a per-CPU count of accepted connections and the time of the last, read as whether anybody used a listener) and `DLP_TASK_SOCKET`, shared by name with `uprobe-dlp` so a plaintext write can be given its destination. All five are LRU: a node that opens more sockets than the table holds evicts its coldest entries instead of refusing the newest, and the capacities are a configuration the loader applies at map creation.

Identities carry `ATTRIBUTION_IDENTITY_TTL_NS` and `ATTRIBUTION_METRICS` holds per-CPU counters per hook, plus `no_cookie`, `insert_failed`, `listener`, `listener_gone` and `accept`, which is how an operator sees which hook is doing the work on a node. Identities in `LISTENING_SOCKETS` carry no time to live: a listener stays as long as its socket, and the close is what removes it.

Nothing here enforces anything: every program returns allow unconditionally. A kernel that refuses the `sock_ops` join - the one hook of the object allowed to be absent on its own - keeps the other seven, reports the kernel's own error through `/api/v1/ebpf/kernel-features`, and the flows it would have named fall back to five-tuple matching.

### cgroup-workload-firewall

**Hook:** [cgroup sock_addr](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_CGROUP_SOCK_ADDR/) | **Path:** `crates/ebpf-programs/cgroup-workload-firewall/`

Six programs on the same cgroup, and the only object in the tree that answers a syscall. A firewall rule naming a binary, a systemd unit, a cgroup path or a container has nowhere to be decided on the packet path, because by the time a frame reaches an interface there is no task left to ask about.

- `workload_connect4` / `workload_connect6` decide a connected socket's destination before the SYN exists.
- `workload_sendmsg4` / `workload_sendmsg6` decide the unconnected datagram path, which is where almost all DNS goes.
- `workload_bind4` / `workload_bind6` decide the local address a workload asks for. These are the **pre-bind** hooks, not the post-bind pair the attribution object uses: post-bind runs after the kernel has assigned the address and has no way to refuse it.

The kernel compares integers and never a string. Userspace resolves who a cgroup and a task are and writes one bit per selector of the loaded policy into `WORKLOAD_CGROUP_SELECTORS`, keyed by cgroup id, or `WORKLOAD_TASK_SELECTORS`, keyed by thread group id, because an executable path belongs to a task rather than to its cgroup. The two masks are ORed; a selector naming both halves is decided in userspace and written to one map only, so it can never be half-satisfied. The cgroup table is a plain hash map rather than an LRU, since an eviction there would be a rule quietly ceasing to apply to a container that is still running.

`WORKLOAD_RULES` holds the policy in priority order with no holes, so the walk stops at the first disabled slot; slot zero disabled is a node with no policy, where the hooks count nothing and allow everything. A rule matching returns `1` for allow, and `0` for a refusal the caller sees as `EPERM`. A rule in observe mode - the default - counts what it would have refused under `would_refuse` and returns `1`, so turning enforcement on changes which counter moves and not how much.

`WORKLOAD_METRICS` counts the three hooks apart, then `allowed`, `refused`, `would_refuse`, and the two honest ones: `unresolved`, a task userspace had not named yet, which is the exec-then-connect race counted rather than hidden, and `no_rule`, a workload no rule covers. `event_lost` is the ninth: a refusal the kernel counted but could not describe, because the ring buffer carrying the detail was full. It is exactly the gap between the per-rule counters and the alerts, which is why both are published.

A selector naming a `parent` or an `ancestor` is the one thing userspace does not decide, because the chain of parents changes under a task that never executes anything. Its bit is withheld from both selector maps and decided at the call: `WORKLOAD_LINEAGE_CONFIG` says which selector bits are lineage ones, which of them name nothing else and so stand for every task, and the offsets of `real_parent`, `mm` and the executable file in the task structure, read from BTF. The hook follows `real_parent` up to 16 levels, so a debugger attaching is not mistaken for the process that started the task, and looks each parent's executable up in `WORKLOAD_LINEAGE_EXES` by inode and device, the same key the LSM executable list uses. Userspace fills that map when the policy loads and again each time a named path is executed, so a replaced binary is recognised by the file it now is. A chain still going at the bound counts `lineage_truncated`, the last slot of `WORKLOAD_METRICS`, and satisfies nothing it did not reach; a configuration without valid offsets withholds every lineage bit rather than granting it.

The object is loaded at start whatever the document says, and its hooks are attached off the rules: a document with no workload rule keeps them unattached until the reload that brings the first rule, unless quarantining is turned on, because a quarantine is decided by the same six programs and attaches them on its own. A document whose workload rules enforce stops the agent on a host where these hooks did not attach, because an agent reporting healthy while a rule enforces nothing is worse than one that refuses to start.

`QUARANTINE_CGROUPS` is asked **before** the rule walk, and before the early return that leaves a node with no policy. A cgroup holding an entry is refused whatever the rules say, since an allow rule written for a workload's ordinary traffic must not survive the decision to cut that workload off. Each entry carries a deadline on the boot clock rather than a TTL, so an expired entry is answered as allow by the kernel itself and a quarantine outlives the agent dying; userspace only sweeps the lapsed keys out of the map afterwards. The entry also carries its mode, and enforcing is the zero mode on purpose: a zeroed or truncated entry refuses rather than failing open. A report-only entry counts what it would have refused and allows. The table is a plain hash map for the same reason as the selector one, an eviction being a quarantine quietly ending, and `QUARANTINE_METRICS` counts `refused`, `expired`, `observed`, `dropped` and `event_lost` while `QUARANTINE_EVENTS` carries the detail of each decision in a ring of its own, so a flood of refusals cannot push a workload rule's alerts out. Each hook asks the quarantine of the task's cgroup and of its ancestors, up to sixteen levels, so a cgroup the workload creates below its own is held too.

Two `cgroup_skb` programs sit on the packet side of the same cgroups. `workload_skb_egress` and `workload_skb_ingress` copy the UDP DNS of a workload whose rules name a destination by host name up to userspace, and carry the ingress half of Kubernetes `NetworkPolicy` when the agent enforces it. They also drop every packet of a cgroup, or of a cgroup below one, under an enforcing quarantine, which is what cuts the connections a workload held before the alert, accepted ones included; an entry written with `tear_down_flows: false` carries a flag that lets those flows through. `QUARANTINE_ARMED` is set while the table holds an entry, so a node with nothing quarantined pays one array read per packet and no hash lookup. That half lives in `NETPOL_RULES`, one longest-prefix trie keyed by rule set, direction, family and address, with `NETPOL_CGROUPS` pointing each container cgroup of a selected pod at its rule set. Egress is answered in the connect and sendmsg hooks, ahead of the workload rules; ingress drops only an opening `SYN` or a UDP datagram that `NETPOL_REPLIES` does not recognise as an answer to one the pod sent. `NETPOL_METRICS` counts `egress_checked`, `egress_refused`, `egress_would_refuse`, the same three for ingress, and `reply_admitted`. See [Kubernetes NetworkPolicy](../features/network-policy.md).

### cgroup-connect-redirect

**Hook:** [cgroup sock_addr](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_CGROUP_SOCK_ADDR/) and [sock_ops](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SOCK_OPS/) | **Path:** `crates/ebpf-programs/cgroup-connect-redirect/`

Three programs, loaded only by the enterprise agent and only where its TLS inspection proxy is given a redirect. They steer the TCP connections of selected workloads to that proxy without a route or a netfilter rule.

- `redirect_connect4` / `redirect_connect6` run while the destination is still an argument of `connect()`. A task whose own cgroup, or one of its first eight ancestors from the root, is in `REDIRECT_CGROUPS`, and is not in `REDIRECT_EXEMPT`, connecting to a port in `REDIRECT_PORTS`, has its destination recorded in `REDIRECT_BY_COOKIE` against the socket cookie and rewritten to the listener in `REDIRECT_TARGET`. When the record cannot be written the connection is refused, since the proxy would receive a connection it cannot route.
- `redirect_sockops` runs once the kernel has chosen the source port, and moves the record into `REDIRECT_BY_PEER` under the address the proxy will see the connection come from. The proxy deletes the entry when it reads it. Each entry carries the time it was published; the proxy ignores one older than 150 seconds, longer than a handshake's SYN retransmissions last.

Userspace writes the selection off the configured cgroups and the workload selectors, the same resolver the DLP scope uses, and always exempts the agent's own cgroup. `REDIRECT_METRICS` counts `redirected`, `refused`, `port_skipped`, `published` and `publish_failed`.

### cgroup-clusterip

**Hook:** [cgroup sock_addr](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_CGROUP_SOCK_ADDR/) | **Path:** `crates/ebpf-programs/cgroup-clusterip/`

Eight programs, loaded only where cluster address resolution is turned on. They send the connections an opted-in pod makes to a Service cluster address straight to one of the Service's ready backends, so those connections never reach the node's kube-proxy rules.

- `clusterip_connect4` / `clusterip_connect6` run while the destination is still an argument of `connect()`, for TCP and for connected UDP. A task whose own cgroup, or one of its first eight ancestors from the root, is in `CLUSTERIP_CGROUPS`, connecting to an address and port in `CLUSTERIP_SERVICES`, is given a backend: the one `CLUSTERIP_AFFINITY` remembers for its network namespace when the Service carries `ClientIP` session affinity and that backend is still in `CLUSTERIP_READY`, a random slot of the Service's current list in `CLUSTERIP_BACKENDS` otherwise. The pair is recorded in `CLUSTERIP_REVERSE` against the socket cookie before the destination is rewritten; when the record cannot be written the connection is left to kube-proxy rather than translated.
- `clusterip_sendmsg4` / `clusterip_sendmsg6` resolve a datagram sent with an address the same way, recording the pair in `CLUSTERIP_DATAGRAMS` against the socket cookie and the backend, so a reply is answered with the cluster address it was sent to. An entry already holding the same pair is not written again.
- `clusterip_getpeername4` / `clusterip_getpeername6` and `clusterip_recvmsg4` / `clusterip_recvmsg6` rewrite the backend address back to the cluster address, so the task reads the address it asked for.

A Service's list is written under a new revision before its entry points at it, and the old revision is removed afterwards, so a connection never reads a half-written list. The maps are pinned nowhere and shared with no other object: they go with the agent's descriptors. `CLUSTERIP_METRICS` counts `translated`, `left_to_kube_proxy`, `affinity_hit` and `reversed`. See [Cluster address resolution](../features/cluster-ip.md).

### tracepoint-process

**Hook:** [raw tracepoint](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_RAW_TRACEPOINT/) | **Path:** `crates/ebpf-programs/tracepoint-process/`

Two programs, `process_exec` on `sched_process_exec` and `process_exit` on `sched_process_exit`, so a pid means one thing at a time.

- `sched_process_exec` fires once the new image is installed, which is what makes the userspace read of `/proc/<pid>/exe` answer with the new path rather than with the shell that called it.
- `sched_process_exit` fires once a thread is gone; a thread exit that is not the last one is counted separately from a process exit.

`ProcessEvent` carries the calling task's own numbers and nothing else: pid, tgid, uid, gid, cgroup id, `comm`, the event kind and a boot-time stamp. The executable path, the command line, the parent and the container come from `/proc` in userspace on the strength of these notifications, because they live in `task_struct` and `linux_binprm` and reading them in the kernel would pin the object to one kernel's field offsets.

`PROCESS_EVENTS` is a RingBuf of its own rather than a share of the packet ring, for two reasons: a process event is rare and must not be dropped behind a flood of packets, and the table reading it wants to be woken at once, since an exec read a second late is an alert naming a pid instead of a binary. `PROCESS_METRICS` counts exec, exit, thread exit and dropped. Both programs return zero unconditionally; a raw tracepoint has no verdict to give.

### tracepoint-tcp-health

**Hook:** [raw tracepoint](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_RAW_TRACEPOINT/) | **Path:** `crates/ebpf-programs/tracepoint-tcp-health/`

Four programs on the TCP stack's own tracepoints: `tcp_retransmit_skb`, `tcp_send_reset`, `tcp_receive_reset` and `inet_sock_set_state`. Each adds one to a per-CPU counter in `TCP_EDGES`, keyed by the two addresses, the service port (the lower of the two ports), which end is local and the cgroup of the local socket. A reset sent where no socket exists is keyed with port zero, so a scan is counted apart from the services it probes. When `inet_sock_set_state` moves a socket into or out of the established state, it also reads `tcp_sock.srtt_us` and adds the smoothed round trip to the edge's histogram in `TCP_RTT`, a hash shared by every CPU and updated with atomic adds, since one value per CPU would multiply sixteen buckets by the CPU count for two samples a connection.

The `sock`, `sock_common` and `tcp_sock` field offsets are read from the running kernel's BTF by userspace and written into `TCP_HEALTH_CONFIG` before the tracepoints attach, so the object is not compiled against one kernel's layout; an event arriving before that write is counted as `unconfigured`. `TCP_EDGES` is a per-CPU LRU of 8192 entries, and `TCP_RTT` and `TCP_SEND` are LRUs, so a flood of spoofed edges pushes out the least recently counted ones instead of locking real edges out; userspace reads an edge that disappeared and came back as counting from zero. `TCP_HEALTH_METRICS` counts `counted`, `keys_full`, `unconfigured`, `unreadable` and `send_refused`. Nothing goes on a ring: the agent reads the counters on an interval. See [TCP Health Per Edge](../features/tcp-health.md).

The object carries a fifth program, `tcp_health_send_timestamps`, of type [sock_ops](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SOCK_OPS/), attached by the agent to the attribution cgroup root rather than handed to the warden. On `BPF_SOCK_OPS_ACTIVE_ESTABLISHED_CB` and `BPF_SOCK_OPS_PASSIVE_ESTABLISHED_CB` when the socket cookie falls in one connection out of `tcp_health.send_latency_sample`, it opts the socket in with `bpf_setsockopt(SOL_SOCKET, SK_BPF_CB_FLAGS, SK_BPF_CB_TX_TIMESTAMPING)`. On `BPF_SOCK_OPS_TSTAMP_SENDMSG_CB`, when the socket has no write in flight in `TCP_SEND_PENDING` (an LRU of 8192 entries keyed by socket cookie), it tags the write with the `bpf_sock_ops_enable_tx_tstamp` kfunc, reaching the socket through `bpf_cast_to_kern_ctx`. `BPF_SOCK_OPS_TSTAMP_SCHED_CB`, `BPF_SOCK_OPS_TSTAMP_SND_SW_CB` and `BPF_SOCK_OPS_TSTAMP_ACK_CB` then add the time since the tag to the edge's three histograms in `TCP_SEND`, shared by every CPU like `TCP_RTT`; the acknowledgement frees the socket's entry. `BPF_SOCK_OPS_TSTAMP_SND_HW_CB` is not used: its time is the network card's clock. The callbacks and the kfunc are in Linux 6.15. The program is optional in the object: a kernel refusing it loads the four tracepoints alone, and `tcp_send_timestamps` reads inactive in the capability report.

### tracepoint-drop-reason

**Hook:** [raw tracepoint](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_RAW_TRACEPOINT/) | **Path:** `crates/ebpf-programs/tracepoint-drop-reason/`

One program, `drop_reason_kfree_skb`, on `kfree_skb`: the kernel freeing a packet it did not deliver, with the reason it gives. A reason below the running kernel's first drop value is a normal consumption and returns at the first comparison, so a node pays one array read for each packet it delivers. A drop adds one to `DROP_COUNTS`, a per-CPU hash of 4096 entries keyed by reason and interface (the packet's device when it still has one and that device's namespace list links back to it, the index it arrived on otherwise). `TC_INGRESS` and `TC_EGRESS` are counted in two slots of `DROP_METRICS` instead and never reach the hash. A reason from a subsystem keeps only its subsystem, a core reason is kept whole.

While an investigation watches workloads, their cgroups sit in `DROP_WATCHED` (64 at most) and `DROP_WATCHING` holds how many: a drop whose socket, the one the receive path found or else the sender's, sits in a watched cgroup is also counted in `DROP_WORKLOADS` per cgroup and reason, and userspace removes a workload's rows when it stops watching it. Field offsets and the first drop value are read from the running kernel's BTF and written into `DROP_CONFIG` before the tracepoint attaches; a drop arriving before that write is counted as `unconfigured`. Both hashes are plain rather than LRU, because an eviction would make a counter go backwards; a full one is counted under `keys_full` in `DROP_METRICS`. Nothing goes on a ring. See [Kernel Drop Reasons](../features/kernel-drops.md).

### uprobe-crypto

**Hook:** [uprobe](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_KPROBE/) | **Path:** `crates/ebpf-programs/uprobe-crypto/`

One program, `crypto_call`, attached at the symmetric encryption entry point of each crypto library a process maps: `EVP_EncryptUpdate` in `libcrypto`, `gcry_cipher_encrypt` in `libgcrypt`, and `crypto_secretstream_xchacha20poly1305_push` and `crypto_aead_xchacha20poly1305_ietf_encrypt` in `libsodium`. Userspace finds the libraries in `/proc/<pid>/maps`, opens each through the process's own root so a container's copy is the one probed, and attaches once per inode; the host's library directories are probed at start so the first call of a process started later is counted.

The program adds one to `CRYPTO_CALLS`, a per-CPU LRU hash of 16384 entries keyed by thread group, and reads no argument: the key, the buffer and its length stay where they are. An evicted entry comes back counting from one, which userspace reads as a fresh count rather than a counter that went backwards. Nothing goes on a ring: the agent reads the map every second and hands each process's new calls to the [mass encryption](../features/mass-encryption.md#encryption-calls) engine. The program returns zero unconditionally.

### tracepoint-signal

**Hook:** [raw tracepoint](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_RAW_TRACEPOINT/) | **Path:** `crates/ebpf-programs/tracepoint-signal/`

One program, `signal_on_syscall_entry` on `sys_enter`, and the only object in the tree that can stop a running program. The object is loaded only where the configuration turns the capability on; a node that left it off carries no such program at all.

The hook is what it is because of the helper. `bpf_send_signal` exists in the tracing function prototypes and in none of the packet or socket ones, and it signals the thread group of the task the program is currently running as rather than a pid it is handed. So there is no way to signal a process from the hook that saw its traffic: the decision is taken in userspace, the thread group is written into `SIGNAL_TARGETS`, and the signal leaves the kernel the next time that thread group enters a system call. A target that makes no system call before its entry expires is never signalled, and is reported as having survived rather than assumed dead.

`SIGNAL_ARMED` is a one-slot array holding how many targets are live, read first on every system call entry: zero is the fast path and the only path on a node where nothing is armed. Past it, a map lookup keyed by the current thread group decides, and a task nobody armed returns immediately.

Three refusals happen in the kernel rather than in userspace, because userspace decided a moment ago and a pid can be reused in between:

- an entry whose `expires_at_ns` has passed is dropped, counted under `expired` and reported as such,
- thread group `0` and `1` are refused outright,
- a thread group present in `SIGNAL_PROTECTED` is refused and counted under `protected`.

Userspace fills `SIGNAL_PROTECTED` with the ids it will not signal whatever a rule asks, which is why a refusal recorded there outranks the verdict that armed the target. The names behind those ids, and the ones configuration may add, are in [Response Configuration](../configuration/response.md).

`SIGNAL_EVENTS` is a small RingBuf carrying one record per decision - the thread group, the signal, the outcome and a boot-time stamp - so what the audit log says happened is what the kernel did and not what userspace asked for. `SIGNAL_METRICS` counts `sent`, `protected`, `expired`, `helper_failed` and `event_lost`. `sent` is a signal delivered, which is not the same as a process stopped: userspace looks the process up again after the window to tell a kill from a survivor. The program returns zero unconditionally, like every raw tracepoint.

## BPF LSM Programs

### lsm-exec-network

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-exec-network/`

Six programs sharing one decision, an internet socket refused to a task whose executable is outside `EXEC_NET_ALLOWED`: `exec_network_socket_create` on `socket_create` and `exec_network_socket_connect` on `socket_connect` decide what a task opens, and `exec_network_socket_sendmsg` on `socket_sendmsg`, `exec_network_socket_recvmsg` on `socket_recvmsg` and `exec_network_socket_accept` on `socket_accept` decide every use of a socket that already exists, connected or not. Those three are what keep the list from being walked around with a socket the task did not open: one a listed parent handed down across `exec`, one passed over a unix socket, a listening socket a service manager opened for socket activation. `exec_network_task_prctl` on `task_prctl` refuses `PR_SET_MM_EXE_FILE` and `PR_SET_MM_MAP` to a task outside the list: both replace the file `mm->exe_file` names, the second granted to an unprivileged user inside a user namespace it owns, so a task that unmapped its own executable could otherwise point the field at a listed program and be judged as it. `PR_SET_MM_MAP` is refused whole, since the descriptor it carries could be read only before the kernel reads it again. They read the family through `socket.sk` and `sock_common.skc_family`, and never decide a socket with no `socket.file`, one the kernel opened for itself. The decision depends on the executable alone, so deciding every use costs one probe walk and one hash lookup per call, and nothing is kept per socket. The six are attached together or not at all, and not at all where the kernel declares one of the hooks with another parameter count than the program was written for, since each reads the previous program's verdict from the argument after the hook's own. The object is loaded only where the list is turned on and the BPF LSM is active; see [The BPF LSM](requirements.md#the-bpf-lsm-a-boot-parameter-not-a-version).

The executable is read in the kernel from the task making the call, `current->mm->exe_file->f_inode`, as its inode number and the device of its superblock, so a process that executes and connects at once is decided like any other. The field offsets along that walk are read by userspace from the running kernel's BTF and written into `EXEC_NET_CONFIG` with the mode; a hook reading a slot not yet marked valid decides nothing, because the programs are attached after the set is written and a hook refusing every call in between would cut the node off. `EXEC_NET_ALLOWED` is a plain hash of at most 1024 `(inode, device)` keys rather than an LRU, since an eviction would be an allowed binary silently refused.

Only `AF_INET` and `AF_INET6` are decided; kernel sockets and kernel threads are let through. A refusal returns `-EPERM`, and an observing hook counts and lets the call through. `EXEC_NET_EVENTS` is a small RingBuf carrying one record per refused or would-be-refused call, throttled through the `EXEC_NET_REPORTED` LRU to one per thread group and hook a minute. `EXEC_NET_METRICS` counts `checked`, `allowed`, `refused`, `would_refuse`, `unreadable` and `event_lost`, exact whatever the throttle drops.

### lsm-exec-digest

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-exec-digest/`

Takes the SHA-256 of each executable when it is executed, so the process table's `exe_hash` costs the agent no read of the file. `exec_digest_exec` is a sleepable program on `bprm_committed_creds`: it takes the new image with the `bpf_get_task_exe_file` kfunc, asks IMA for the file's hash with the `bpf_ima_file_hash` helper, and keeps the answer in `EXEC_DIGEST_FILES`, an LRU of 8,192 entries keyed by the inode number and the device of its superblock, beside the size and both change times it was taken for. A second exec of the same unchanged file is answered from the entry. `exec_digest_file_open` on `file_open` drops the entry of a file opened with `FMODE_WRITE`, and `exec_digest_path_truncate` on `path_truncate` that of a file truncated; both are non-sleepable and decide nothing. The field offsets along the walk are read from the running kernel's BTF and written into `EXEC_DIGEST_CONFIG`, whose slot is marked valid last, and the two hooks that drop entries are attached before the one that takes them.

The hash is kept only where IMA answers SHA-256, its default and the only algorithm a rule is written in. A file with fs-verity on is left to its verity measurement, a file above 64 MiB is not hashed in the kernel, and a file whose inode cannot be read is skipped: the agent reads all of those itself, as it does on any host without the BPF LSM and IMA. `EXEC_DIGEST_METRICS` counts `execs`, `computed`, `reused`, `unavailable`, `verity`, `too_large`, `unreadable` and `invalidated`. See [Process table](../configuration/process-table.md#executable-digests).

### lsm-bpf-guard

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-bpf-guard/`

Keeps the agent's own programs where it put them. Detaching a link, or swapping the program behind it, starts with a descriptor to that link, and changing what a program decides starts with a writable descriptor to one of its maps; the kernel hands out both through `bpf(2)`, by id or from a pinned path, and both pass through a security hook first. `bpf_guard_map` on `bpf_map` refuses a descriptor opened for writing on a map in `BPF_GUARD_MAPS`, and the `bpf` hook refuses `BPF_LINK_GET_FD_BY_ID` on a link in `BPF_GUARD_LINKS`. A read-only descriptor is let through, so inspecting the agent's maps still works.

The agent pins its links so they outlive it, and a pin hands out a descriptor by path. `bpf_guard_pin` on `inode_permission` refuses opening one: on a bpffs inode it reads the object the inode pins and refuses when that object is a link in `BPF_GUARD_LINKS`, its id and its type both agreeing, so a program pin carrying the same small number where a link keeps its id is not mistaken for one. The link is named by the object, not by a path, so a rename or a second mount of the same bpffs changes nothing. `BPF_LINK_DETACH` and `BPF_LINK_UPDATE` are also refused when the descriptor they name leads to a protected link, read through the caller's file table before the kernel resolves it; that read alone could be raced by another thread swapping the descriptor, which is why the pin is refused at its opening.

Nobody is refused who is in `BPF_GUARD_TASKS`: the agent, and in the rootless posture its warden. Each entry is a thread group as numbered in its own pid namespace, with that namespace's device and inode, and the program asks the kernel with `bpf_get_ns_current_pid_tgid` whether the caller is that thread group, so a process in another namespace carrying the same number is not mistaken for the agent. The entry also carries when that thread group started, read by userspace from `starttime` in `/proc/<pid>/stat` with any time namespace offset taken off, and the program compares it, within one clock tick, with `start_boottime` of the caller's group leader (offsets from the running kernel's BTF): a process handed the agent's number after the agent exited is not the agent either. An entry whose start could not be read, or a kernel whose BTF does not describe `start_boottime`, is compared by number alone.

The `bpf` hook gained a fourth argument after 6.12, a flag set when the kernel makes the call itself, and a program may not read past the arguments its hook has, even on a branch never taken. The object therefore carries two programs on that hook, `bpf_guard_cmd3` and `bpf_guard_cmd4`, and userspace reads the hook's arity from the running kernel's BTF and attaches the one that fits; the four-argument one lets a call the kernel makes on its own behalf through. The offset of the map id inside `struct bpf_map`, and those the descriptor walk and the pin check follow (`inode.i_sb`, `super_block.s_magic`, `inode.i_private`, `bpf_link.id`, `bpf_link.type`), are read from the BTF too and written into `BPF_GUARD_CONFIG`, whose slot is marked valid last: the sets are written, the hooks attached, the agent's ids read back from its own descriptors, those of the guard included, and only then is anything refused. The ids are read again half a second after any object the agent loads and every 30 seconds otherwise, adding the new ones before taking the old ones out, along with the warden's identity, which changes when the warden restarts. A refusal returns `-EPERM`. `BPF_GUARD_METRICS` counts `checked`, `refused_map`, `refused_link` and `refused_attach`.

The same `bpf` hook keeps the head of each TCX chain the agent classifies on. The agent's programs sit there and hand every packet on; a program put ahead of them that returns `TC_ACT_OK` or redirects would decide what they never see. A `BPF_LINK_CREATE` or `BPF_PROG_ATTACH` on `BPF_TCX_INGRESS` or `BPF_TCX_EGRESS` of a hook in `BPF_GUARD_TCX_HOOKS` is refused to anybody else when it carries `BPF_F_BEFORE`, or `BPF_F_AFTER` with a relative program or link; an attach at the tail, which is how Cilium places its own, goes through. The hooks are read from the `ifindex` and `attach_type` of the agent's TCX link descriptors with the ids.

### lsm-tamper-guard

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-tamper-guard/`

Keeps the agent running. Loaded only by the enterprise agent on a licence carrying `tamper-protection`, and inert until armed: `TAMPER_GUARD_CONFIG` holds the field offsets read from the running kernel's BTF and the signals refused, and its slot is marked valid last. `tamper_guard_task_kill` on `task_kill` refuses a configured signal aimed at a task in `TAMPER_GUARD_TASKS`, the agent and its warden, numbered in their own pid namespace and checked against their start time like the bpf guard's; `tamper_guard_ptrace` on `ptrace_access_check` refuses a trace of them, which also covers opening `/proc/<pid>/mem`. `tamper_guard_unlink` and `tamper_guard_rename` refuse removing or renaming an entry of a directory in `TAMPER_GUARD_INODES`, the link pins, or a file held itself, the configuration and the licence; `tamper_guard_file_open` refuses a write-open of `cgroup.kill` or `cgroup.freeze` under a cgroup holding a protected task, the name compared by the kernel's own `bpf_strcmp` kfunc rather than a loop in the program. `tamper_guard_umount` on `sb_umount` refuses unmounting the mount holding a protected entry or one enclosing it, `/` aside; `tamper_guard_mount` on `sb_mount` and `tamper_guard_move_mount` on `move_mount` refuse a mount over a protected entry or the mount holding it, a propagation change or a remount passing. The protected tasks pass. `TAMPER_GUARD_WINDOW` holds a deadline: before it every hook but the trace lets the call through, which is how a signed stop is admitted without unloading anything. A refusal returns `-EPERM` and is reported on `TAMPER_GUARD_EVENTS` with the caller; `TAMPER_GUARD_METRICS` counts `checked`, `refused`, `window` and `event_lost`. See [Tamper protection](../features/enterprise/tamper-protection.md).

### lsm-bpf-load-guard

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-bpf-load-guard/`

Loaded by the warden, never by the agent, and only where the kernel verifies program signatures and the BPF LSM is active; `/api/v1/crypto/posture` says per host whether it is attached. `bpf_load_guard` on `bpf_prog_load` lets through a load made by a running loader (the kernel sets `kernel`, and only a signed loader runs) and a load passing no token, which is not the agent's. A load through a token is refused with `-EPERM` unless `attr->signature` is set and `attr->keyring_id` is the warden's keyring serial, which the warden writes into the program's read-only data before loading it. The warden attaches it when the agent asks, after the agent's start-up probes, which are assembled at run time and never signed, and before the agent reads input; it lifts it for a new agent's start-up only once the agent it was attached for has exited. The kernel has already refused a bad signature by the time the hook runs. See [The agent and the warden](../security/agent-and-warden.md).

### lsm-host-refuse

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/), raw tracepoint `sys_enter` where the BPF LSM is off | **Path:** `crates/ebpf-programs/lsm-host-refuse/`

Refuses with `-EPERM` the act a host rule with `refuse` in `then` names, before it happens. `host_refuse_bprm_check` on `bprm_check_security` decides an exec on the executable's (device, inode), `host_refuse_socket_connect` and `host_refuse_socket_bind` on `socket_connect` and `socket_bind` decide a TCP or UDP connect or bind on its family, protocol and port and an `AF_ALG` bind on its algorithm type and name, `host_refuse_socket_sendmsg` on `socket_sendmsg` decides a send that carries an address (a UDP `sendto`, a TCP Fast Open `sendto`) as the connect to that address, reading it from `msghdr.msg_name`, and, while a rule decides a connect, a send on a connected socket as the connect to its peer's port (`sock_common.skc_dport`), `host_refuse_socket_accept` on `socket_accept` decides an accept, while a rule decides a bind, as the bind of the listening port (`sock_common.skc_num`), so a socket another executable opened and handed over is held to the same rules, and `host_refuse_path_chroot` on `path_chroot` decides a chroot on the name of the target directory. `host_refuse_task_prctl` on `task_prctl` refuses `PR_SET_MM_EXE_FILE` and `PR_SET_MM_MAP` to every task but the agent and the warden while a rule in enforce names an executable as its subject or its exemption: a task that unmapped its own executable could otherwise name another file there and be decided as that one. Each hook first returns the answer an earlier LSM already gave. The caller is named by its executable, read from `task_struct.mm` and `mm_struct.exe_file`: a kernel thread is never refused, the agent's and the warden's thread groups are never refused, and one whose executable cannot be read is counted `unreadable`. `HOST_REFUSE_RULES` holds one key per caller executable and object a rule names, with its user ids (at most eight, in or not in), its mode and the rule's index; `HOST_REFUSE_CGROUPS` the cgroups of the workloads a narrowed rule names, learned by userspace as their processes start; `HOST_REFUSE_ALGORITHMS` an LPM trie of the algorithm names an `AF_ALG` rule tests, exact or by prefix, read through the per-CPU `HOST_REFUSE_SCRATCH` because the key and the record would not fit the stack beside each other. The field offsets are read from the running kernel's BTF and written into `HOST_REFUSE_CONFIG`, marked valid last, so nothing is decided against a partial layout.

A rule in enforce is refused, a rule in shadow is counted `would_refuse` and let through, and either way `HOST_REFUSE_EVENTS` carries one record per match, which the agent turns into the rule's alert. Where `bpf` is not in `lsm=`, `host_refuse_sys_enter` on the raw `sys_enter` tracepoint, filtered to `connect`, `bind` and `chroot` in both the 64-bit and the 32-bit call tables (a 32-bit call told apart by `TS_COMPAT` on x86 and the AArch32 bit of `pstate` on arm64), reads the arguments the call is about to be given, reads the protocol of the socket the descriptor names through `task_struct.files`, its file table and `file.private_data` once the file's inode is a socket, and records the match; an i386 program calling through `socketcall` is not read, which is our gap; the kernel ignores a tracepoint's answer, so nothing is refused, and the agent stops the process after the act only where `response.kill_process.enabled` is `true`. `HOST_REFUSE_METRICS` counts `checked`, `refused`, `would_refuse`, `matched`, `event_lost`, `unreadable` and `executable_replaced`. The links are never pinned, so the refusal ends with the agent. See [Host rules](../features/host-rules.md#refused-in-the-kernel).

### lsm-write-refusal

**Hook:** [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | **Path:** `crates/ebpf-programs/lsm-write-refusal/`

Refuses a writer's write-opens past a count. `write_refusal_file_open` on `file_open` decides a file opened with `FMODE_WRITE`, which covers an open for writing, a creation and a truncation by `O_TRUNC`, and `write_refusal_path_truncate` on `path_truncate` decides `truncate(2)`; `write_refusal_task_prctl` on `task_prctl` refuses `PR_SET_MM_EXE_FILE` and `PR_SET_MM_MAP` to a task that is not an expected writer, since replacing the file `mm->exe_file` names would have it judged as one, and counts `executable_replaced` (in shadow it counts and lets the call through). The hooks are non-sleepable and run before any data moves. From the file's dentry the program walks up through `d_parent`, at most sixteen steps, looking for a (device, inode) in `WRITE_REFUSAL_DIRS`; the field offsets of `struct file`, `path`, `dentry`, `qstr`, `inode` and `super_block` are read from the running kernel's BTF and written into `WRITE_REFUSAL_CONFIG`, whose slot is marked valid last, so nothing is decided against a partial layout.

The file's own (device, inode) is looked up first, so a watched path may be a file as well as a directory, and the value found is the path's regime. Under a system path the writer is named by its executable, read from `task_struct.mm`, `mm_struct.exe_file` and `file.f_inode`: an executable found in `WRITE_REFUSAL_WRITERS`, or a kernel thread with no memory map, is let through and counted `expected`, one whose executable cannot be read is let through and counted `unresolved`, and any other is refused at its first write-open. Under a data path, the writer, its process or with `count_by: cgroup` its cgroup, is counted in `WRITE_REFUSAL_COUNTS`, an LRU of 16,384 entries: a writer being counted touches its entry on every write, so the entries the table gives up when full are the writers that stopped writing, and a write the kernel cannot make room for is let through and counted as `table_full`. With `count_by: process`, `write_refusal_fork` on the `sched_process_fork` raw tracepoint records in `WRITE_REFUSAL_LINEAGE` (an LRU of 32,768) whose count each process forked since the attach shares: a child forked in the cgroup its parent was forked in shares the parent's root, however deep the chain, and a process that left that cgroup, was forked into another, or descends from a kernel thread counts on its own. A write counted against the process that forked the writer is counted `inherited`. The tracepoint is attached first and is not a condition of the refusal: where it does not attach, the agent logs it and each process counts alone. The write-open reaching the threshold inside the window is refused with `-EACCES`, and every one after it until the window ends; in shadow the hook counts `would_refuse` and lets it through. `WRITE_REFUSAL_EVENTS` carries one record per writer and window, with the file's name read off its dentry. The agent's own thread group is never counted, userspace removes expired counts every 30 seconds, and the links are never pinned, so the refusal ends with the agent. A system path's writer is counted under a key of its own, so the two regimes never share a count. `WRITE_REFUSAL_METRICS` counts `checked`, `watched`, `refused`, `would_refuse`, `unresolved`, `table_full`, `event_lost`, `expected`, `inherited` and `executable_replaced`.
