# Program Limits

Hard limits for each eBPF program, derived from map capacities defined in `ebpf-common` constants and eBPF program source code.

## Summary

| Program | Key Limit | Value |
|---------|-----------|-------|
| xdp-firewall | Rules per address family (array) | 4,096 |
| xdp-firewall | 5-tuple hash entries | 65,536 |
| xdp-firewall | Port hash entries | 16,384 |
| xdp-firewall | LPM CIDR entries (per direction per family) | 131,072 |
| xdp-firewall | IP set prefixes (per family) | 65,536 |
| xdp-firewall | Overload set entries (IPv4 sources) | 65,536 |
| xdp-firewall | Interface groups | 31 |
| xdp-firewall | Per-source state counters | 65,536 when a per-source limit is set, 1,024 otherwise |
| xdp-firewall-reject | Throttled reject sources | 65,536 when a rule forges a refusal, 1,024 otherwise |
| xdp-ratelimit | Rate limit configs | 10,240 |
| xdp-ratelimit | Tracked source IPs (bucket state) | `ratelimit.max_buckets`, 65,536 by default |
| xdp-ratelimit | Country CIDRs (per family) | 131,072 |
| xdp-ratelimit | Country tiers | 16 |
| xdp-ratelimit | SYN rate tracked IPs | `ddos.max_tracked_sources`, 16,384 by default |
| xdp-ratelimit | DDoS connection table | `ddos.connection_tracking.max_entries`, 65,536 by default |
| xdp-ratelimit | Amplification protection ports | 64 |
| xdp-loadbalancer | Services | 4,096 |
| xdp-loadbalancer | Backends per service | 256 |
| xdp-loadbalancer | Backends total | `loadbalancer.max_backends`, at most 65,536 |
| xdp-loadbalancer | Maglev services | `loadbalancer.max_maglev_services`, at most 256 |
| xdp-loadbalancer | Flows held on their backend, and DNAT replies translated back | `loadbalancer.max_flows`, 65,536 unset, at most 16,777,216 |
| xdp-vip-announcer | Virtual IPs | 256 |
| tc-conntrack | Connections | Kernel netfilter table (`nf_conntrack_max`) |
| tc-nat-ingress | DNAT rules (IPv4) | 256 |
| tc-nat-ingress | DNAT rules (IPv6) | 128 |
| tc-nat-ingress | NPTv6 rules | 64 |
| tc-nat-ingress | Hairpin CT entries | 16,384 with hairpin NAT on, 1,024 otherwise |
| tc-nat-ingress, tc-nat-egress | DNAT and SNAT reply tuples | 65,536 per table with NAT on, 1,024 otherwise |
| tc-nat-egress | SNAT rules (IPv4) | 256 |
| tc-nat-egress | SNAT rules (IPv6) | 128 |
| tc-ids | IDS patterns (destination-keyed and source-keyed) | 10,240 each |
| tc-ids | L7 inspection ports | 256 |
| tc-threatintel | Listed addresses per family | `threatintel.max_entries`, derived from the feeds, up to 4,194,304 |
| tc-threatintel | Listed CIDR ranges per family | same as the address table |
| tc-qos | Pipes | 64 |
| tc-qos | Queues | 256 |
| tc-qos | Classifiers | 1,024 |
| tc-qos | Tracked flows | 65,536 |
| uprobe-dlp | Concurrent SSL reads tracked | 10,240 |

## Per-Program Details

### xdp-firewall

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Rules per address family (IPv4 / IPv6) | 4,096 | `FIREWALL_RULES` / `FIREWALL_RULES_V6` (Array, `MAX_FIREWALL_RULES`) |
| 5-tuple hash entries | 65,536 | `FW_HASH_5TUPLE` (HashMap, `MAX_FW_HASH_5TUPLE`) |
| Port-only hash entries | 16,384 | `FW_HASH_PORT` (HashMap, `MAX_FW_HASH_PORT`) |
| LPM CIDR entries (per direction per family) | 131,072 | `FW_LPM_SRC_V4` / `FW_LPM_DST_V4` / `FW_LPM_SRC_V6` / `FW_LPM_DST_V6` (LPM Trie, `MAX_LPM_RULES`) |
| IP set prefixes (per family) | 65,536 | `FW_IPSET_LPM_V4` / `FW_IPSET_LPM_V6` (LPM Trie, `MAX_IPSET_PREFIXES`) |
| Sources refused for their connection rate | 65,536 | `FW_OVERLOAD` (LRU HashMap, `MAX_OVERLOAD_ENTRIES`, either family, oldest refusal evicted first) |
| IP set aliases | 255 | Set ids 1-255 (id 0 means the rule matches no set) |
| Per-source state counters | 65,536 when `conntrack.max_src_states` or `conntrack.max_src_conn_rate` is set, 1,024 otherwise | `CT_SRC_COUNTERS` (HashMap, `CT_SRC_COUNTER_MAX`, sized at load) |
| Per-rule state counters | 4,096 | `FW_RULE_STATE_COUNT` (Array, `MAX_FIREWALL_RULES`) |
| Interface groups | 31 | Bits 0-30 in `INTERFACE_GROUPS` bitmask (bit 31 = inversion) |
| Conntrack entries | Kernel-managed | Kernel netfilter (no BPF shadow tables) |
| Tail-call programs | 4 | `XDP_PROG_ARRAY` (ProgramArray) |
| RingBuf size | 1 MB | `EVENTS` |

### xdp-firewall-reject

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Throttled reject sources | 65,536 when a firewall rule forges a refusal, 1,024 otherwise | `REJECT_RATELIMIT` (LRU Hash, sized at load) |

No RingBuf. Reads the parsed offsets from `PKT_CTX`, shared with `xdp-firewall`.

### xdp-ratelimit

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Rate limit configs | 10,240 | `RATELIMIT_CONFIG` (HashMap) |
| Tracked source IPs (all algorithms) | `ratelimit.max_buckets` (65,536 by default, 1,024 to 4,194,304) | `RL_BUCKETS` (LruPerCpuHash, sized at load) |
| Country tiers | 16 | `RL_TIER_CONFIG` (Array, `MAX_RL_TIERS`) |
| Country CIDRs (IPv4) | 131,072 | `RL_LPM_SRC_V4` (LPM Trie, `MAX_RL_LPM_ENTRIES`) |
| Country CIDRs (IPv6) | 131,072 | `RL_LPM_SRC_V6` (LPM Trie, `MAX_RL_LPM_ENTRIES`) |
| SYN rate tracked IPs | `ddos.max_tracked_sources` (16,384 by default, 1,024 to 1,048,576) | `SYN_RATE_TRACKER` (LruPerCpuHash, sized at load) |
| ICMP rate tracked IPs | `ddos.max_tracked_sources` | `ICMP_RATE_BUCKETS` (LruPerCpuHash, sized at load) |
| Amplification protection ports | 64 | `AMP_PROTECT_CONFIG` (HashMap) |
| Amplification rate tracked sources | `ddos.max_tracked_sources` | `AMP_RATE_BUCKETS` (LruPerCpuHash, sized at load) |
| DDoS connection table | `ddos.connection_tracking.max_entries` (65,536 by default, 1,024 to 4,194,304) | `CONN_TABLE` (LruHash shared by every CPU, sized at load) |
| Half-open connection counters | `ddos.max_tracked_sources` | `HALF_OPEN_COUNTERS` (LruPerCpuHash, sized at load) |
| Flood counters | `ddos.max_tracked_sources` | `FLOOD_COUNTERS` (LruPerCpuHash, sized at load) |
| Tail-call programs | 2 used of 4 | `RL_PROG_ARRAY` (ProgramArray): slot 0 `xdp-ratelimit-syncookie`, slot 1 `xdp-loadbalancer` |
| Interface groups | 31 | Shared `INTERFACE_GROUPS` |
| RingBuf size | 1 MB | `EVENTS` |

**Memory footprint** at the defaults, from `bytes_memlock` measured on kernel 7.0.0-44-generic. `RL_BUCKETS` and `CONN_TABLE` are shared by every CPU and cost the same whatever the CPU count: 152 bytes a slot for `RL_BUCKETS`, whose key holds the full source address of either family, 10.0 MB at its 65,536 default (measured at 4 vCPUs, and the same table created per CPU there locked 23.1 MB); 104 bytes a slot for `CONN_TABLE`, 6.8 MB at its 65,536 default. The SYN, ICMP, amplification, flood and half-open tables are per CPU: each additional CPU costs 16 bytes per slot of each, about 1.3 MB per CPU at their 16,384 default, on top of 80 bytes a slot for the key, the LRU node and the hash bucket, paid once:

| CPUs | `RL_BUCKETS` only | The five per-CPU tables, `RL_BUCKETS` and `CONN_TABLE` combined |
|------|-------------------|------------------------------------------------------------------|
| 4 | 10.0 MB | ~28.6 MB |
| 6 | 10.0 MB | ~31.2 MB |
| 8 | 10.0 MB | ~33.9 MB |
| 16 | 10.0 MB | ~45 MB |
| 32 | 10.0 MB | ~65 MB |
| 64 | 10.0 MB | ~107 MB |

The combined column is the 61.1 MB measured at 6 CPUs when `RL_BUCKETS` and `CONN_TABLE` were still per CPU, with `RL_BUCKETS` at its shared 10.0 MB in place of its 31.5 MB per-CPU figure and `CONN_TABLE` less its 24 bytes per slot and CPU plus the 16 bytes a shared slot adds for its value in place of the per-CPU pointer; the other rows follow at 1.3 MB per CPU. The per-CPU part is what moves with the machine. With every program loaded the agent locked 216 MB in total on 6 CPUs, so the rest of the loaded maps is about 155 MB, most of it the other per-CPU tables (QoS flow state, socket attribution, TCP health, drop counters). The per-CPU values are node memory charged to no cgroup, so they sit outside the agent container's memory limit; see [Performance tuning](../operations/performance-tuning.md#resource-limits) for what that means when sizing a node. SYN cookies use the kernel's own secret through the raw SYN cookie helpers; there is no cookie secret map. Every one of these capacities is a configuration key applied at agent start, see [Performance tuning](../operations/performance-tuning.md#ebpf-map-sizes).

### xdp-loadbalancer

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Services | 4,096 | `LB_SERVICES` (HashMap, `MAX_LB_SERVICES`) |
| Backends per service | 256 | `LB_MAX_BACKENDS_V2` (slot: `service_id × 256 + [0..255]`) |
| Backends total | `loadbalancer.max_backends` (at most 65,536) | `LB_BACKENDS` (HashMap, sized at load) |
| Round-robin state entries | 4,096 | `LB_RR_STATE` (PerCpuArray, `MAX_LB_SERVICES`) |
| Maglev services | `loadbalancer.max_maglev_services` (at most 256) | `LB_MAGLEV` (HashMap, sized at load) |
| Backend MAC entries | as `LB_BACKENDS` | `LB_BACKEND_MAC` (HashMap, sized at load) |
| Open connections per backend | as `LB_BACKENDS` | `LB_BACKEND_CONNS` (HashMap, sized at load) |
| Flows held on their backend | `loadbalancer.max_flows` (65,536 unset) | `LB_FLOWS` (LRU HashMap, sized at load) |
| DNAT replies translated back to the service | `loadbalancer.max_flows` (65,536 unset) | `LB_REVERSE` (LRU HashMap, sized at load) |
| DEVMAP redirect targets | 256 | `LB_DEVMAP` (DevMap) |
| RingBuf size | 1 MB | `EVENTS` |

### tc-conntrack

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Conntrack entries | Kernel-managed | Kernel netfilter via the `bpf_skb_ct_lookup` kfunc, bounded by `nf_conntrack_max` |
| Config entries | 1 | `CT_CONFIG` (Array) |

The program keeps no connection table of its own, so there is no BPF-side eviction: the kernel's conntrack table and its timeouts decide what is tracked. No RingBuf.

### tc-scrub

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Config entries | 1 | `SCRUB_CONFIG` (Array, index 0) |
| Max MSS clamp | 65,535 | `u16` field |
| Min TTL / hop limit | 255 | `u8` field |

No RingBuf, no rule maps. Single global config.

### tc-nat-ingress

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| DNAT rules (IPv4) | 256 | `NAT_DNAT_RULES` (Array, `MAX_NAT_RULES`) |
| DNAT rules (IPv6) | 128 | `NAT_DNAT_RULES_V6` (Array, `MAX_NAT_RULES_V6`) |
| NPTv6 rules | 64 | `NPTV6_RULES` (Array, `MAX_NPTV6_RULES`) |
| DNAT reply tuples (IPv4, IPv6) | 65,536 each with `nat.enabled`, 1,024 otherwise | `NAT_DNAT_REVERSE` / `NAT_DNAT_REVERSE_V6` (LRU Hash, `MAX_NAT_REVERSE_ENTRIES`, sized at load, shared with tc-nat-egress) |
| SNAT reply tuples (IPv4, IPv6) | 65,536 each with `nat.enabled`, 1,024 otherwise | `NAT_SNAT_REVERSE` / `NAT_SNAT_REVERSE_V6` (LRU Hash, `MAX_NAT_REVERSE_ENTRIES`, sized at load, shared with tc-nat-egress) |
| Hairpin CT entries | 16,384 with `nat.hairpin.enabled`, 1,024 otherwise | `NAT_HAIRPIN_CT` (LRU Hash, `MAX_HAIRPIN_CT`, sized at load) |
| DNAT rule decisions (IPv4, IPv6) | 16,384 each with `nat.enabled` and 8 or more DNAT rules, 1,024 otherwise | `NAT_DNAT_DECISIONS` / `NAT_DNAT_DECISIONS_V6` (LRU Hash, `NAT_DECISION_ENTRIES`, sized at load) |
| Interface groups | 31 | Shared `INTERFACE_GROUPS` |

No RingBuf.

### tc-nat-egress

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| SNAT rules (IPv4) | 256 | `NAT_SNAT_RULES` (Array, `MAX_NAT_RULES`) |
| SNAT rules (IPv6) | 128 | `NAT_SNAT_RULES_V6` (Array, `MAX_NAT_RULES_V6`) |
| DNAT and SNAT reply tuples | Shared with tc-nat-ingress, see above | `NAT_DNAT_REVERSE`, `NAT_SNAT_REVERSE` and their `_V6` variants |
| SNAT rule decisions (IPv4, IPv6) | 16,384 each with `nat.enabled` and 8 or more SNAT rules, 1,024 otherwise | `NAT_SNAT_DECISIONS` / `NAT_SNAT_DECISIONS_V6` (LRU Hash, `NAT_DECISION_ENTRIES`, sized at load) |
| NPTv6 rules | 64 | `NPTV6_RULES` (Array, `MAX_NPTV6_RULES`) |
| Interface groups | 31 | Shared `INTERFACE_GROUPS` |

No RingBuf.

### tc-ids

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| IDS patterns | 10,240 | `IDS_PATTERNS` (HashMap, port+protocol key) |
| Source-keyed IDS patterns | 10,240 | `IDS_SRC_PATTERNS` (HashMap) |
| L7 inspection ports | 256 | `L7_PORTS` (HashMap, `MAX_L7_PORTS`) |
| L7 payload capture | 2,048 bytes | `MAX_L7_PAYLOAD` (compact: 512 bytes `SMALL_L7_PAYLOAD`) |
| Sampling rate | 0-100% | `IDS_SAMPLING_CONFIG` (Array, random threshold `rate * u32::MAX`); written when `ids.sampling.mode` is `random`, cleared otherwise; `hash` and `country_based` are applied in userspace |
| Tenant cgroups | 4,096 | `TENANT_CGROUP_MAP` (HashMap) |
| Interface groups | 31 | Shared `INTERFACE_GROUPS` |
| RingBuf size | 4 MB | `EVENTS` (two record sizes, 512 B and 2 KiB payload) |
| Backpressure threshold | 75% | Events dropped when buffer >75% full |

**Rationale for the 2 KiB payload budget**: full HTTP/1.1 request
headers, TLS ClientHello with SNI + ALPN + supported_groups +
signature_algorithms, gRPC HEADERS frames, and most database query
statements all fit below 2 KiB. The small-tier (512 B) still covers
HTTP request lines, TLS record headers, and protocol signatures -
it is selected when the TCP payload is ≤ 512 bytes, saving 1 536 B
per RingBuf entry. Captured payloads go to a 4 MiB ring of their own
(`CAPTURE_EVENTS`), each connection direction held to 256 KiB then
64 KiB/s; alerts and refused requests use a separate 1 MiB `EVENTS`
ring, so a bulk transfer never costs an alert.

The program forwards the payload; protocol detection runs in userspace.

### tc-threatintel

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Addresses (IPv4) | `threatintel.max_entries` (derived, 4,096 to 4,194,304) | `THREATINTEL_IOCS_A` / `_B` (Hash, no prealloc, sized at load) |
| Addresses (IPv6) | `threatintel.max_entries` | `THREATINTEL_IOCS_V6_A` / `_B` (Hash, no prealloc, sized at load) |
| CIDR ranges (IPv4) | `threatintel.max_entries` | `THREATINTEL_NETS_A` / `_B` (LPM trie, sized at load) |
| CIDR ranges (IPv6) | `threatintel.max_entries` | `THREATINTEL_NETS_V6_A` / `_B` (LPM trie, sized at load) |
| Over capacity | Feed set refused whole, set in force kept, never evicted | `ThreatIntelTables::reload` |
| RingBuf size | 1 MB | `EVENTS` |
| Backpressure threshold | 75% | Events dropped when buffer >75% full |

The capacity follows the enabled feeds' `max_iocs` unless set by hand, up to four million addresses and four million ranges per address family. Nothing is evicted: a feed set that does not fit is refused whole, the error names the table and `threatintel.max_entries`, and the set in force keeps matching. An agent with no feed gets the 4,096-slot floor rather than a million empty slots.

### tc-dns

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| DNS payload capture | 512 bytes | `DNS_MAX_PAYLOAD` |
| RingBuf size | 256 KB | `DNS_EVENTS` |
| Captured protocols | 1 | UDP port 53 only |
| Backpressure threshold | 75% | Events dropped when buffer >75% full |

Raw DNS wire-format forwarded to userspace. No rule maps.

### tc-qos

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Pipes | 64 | `QOS_PIPE_CONFIG` (Array, `MAX_QOS_PIPES`) |
| Queues | 256 | `QOS_QUEUE_CONFIG` (Array, `MAX_QOS_QUEUES`) |
| Classifiers | 1,024 | `QOS_CLASSIFIERS` (HashMap, `MAX_QOS_CLASSIFIERS`) |
| Tracked flows | 65,536, or 1,024 when no pipe sets a `delay` at start | `QOS_FLOW_STATE` (LruPerCpuHash, `MAX_QOS_FLOW_STATES`) |
| Classifier lookup levels | 4 | 5-tuple → wildcard ports → wildcard src → wildcard all |
| Interface groups | 31 | Shared `INTERFACE_GROUPS` |
| RingBuf size | 1 MB | `EVENTS` |

The `tc_qos_ingress` program in the same object shares these maps.

### uprobe-dlp

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Concurrent SSL reads tracked | 10,240 | `SSL_READ_ARGS` (LRU Hash, per task) |
| Concurrent `SSL_write_ex` calls tracked | 10,240 | `SSL_WRITE_EX_ARGS` (LRU Hash, per task) |
| Concurrent `SSL_read_ex` calls tracked | 10,240 | `SSL_READ_EX_ARGS` (LRU Hash, per task) |
| Concurrent Go TLS reads tracked | 10,240 | `GO_READ_ARGS` (LRU Hash, per goroutine) |
| Concurrent kernel TLS reads tracked | 10,240 | `KTLS_READ_ARGS` (LRU Hash, per task) |
| Threads with a recent library TLS write | 10,240 | `DLP_UPROBE_ACTIVE` (LRU Hash, the address range scanned, kernel TLS double-count suppression) |
| Processes held to an event budget | 16,384 | `DLP_PROCESS_BUDGET_STATE` (LRU Hash, per process, `DLP_PROCESS_BUDGET_MAX_TASKS`) |
| Events per process and second | 1,024 by default | `dlp.process_events_per_second` (`DLP_PROCESS_BUDGET_DEFAULT`), `0` for no budget |
| Kernel TLS suppression window | 100 ms | `DLP_KTLS_SUPPRESS_WINDOW_NS` |
| DLP excerpt size | 4,096 bytes | `DLP_MAX_EXCERPT` (compact: 256 bytes `DLP_SMALL_EXCERPT`) |
| Hooked functions | 8 | `SSL_write`, `SSL_read`, `SSL_write_ex`, `SSL_read_ex`, Go `(*Conn).Write` and `(*Conn).Read`, `tls_sw_sendmsg`, `tls_sw_recvmsg` |
| Supported libraries (OSS) | 2 | OpenSSL, BoringSSL; Enterprise adds Go, kernel TLS, GnuTLS, wolfSSL, mbedTLS, s2n-tls and static BoringSSL |
| RingBuf size | 4 MB | `EVENTS` (two record sizes, 256 B and 4 KiB excerpt) |

Larger RingBuf because DLP events carry L7 payload content. There is no 75% cut here: a record is lost only when the ring is full.

### xdp-vip-announcer

| Resource | Limit | Map / Constant |
|----------|-------|----------------|
| Virtual IPs | 256 | `VIP_SET` (HashMap, `MAX_VIPS`) |
| Interface MACs | 64 | `IFACE_MAC` (HashMap, `MAX_IFACE_MAC`) |
| Self-owned bindings | 256 | `SELF_OWNED_BINDINGS` (HashMap, `MAX_SELF_BINDINGS`) |

No RingBuf.

## Global Limits

| Resource | Limit | Notes |
|----------|-------|-------|
| Interface groups | 31 | Bits 0-30 in bitmask, shared across 6 programs |
| Interfaces tracked | 64 | `INTERFACE_GROUPS` max entries |
| Zones | 256 | `MAX_ZONE_ENTRIES` |
| Zone policies | 64 | `MAX_ZONE_POLICIES` |
| Tenant VLANs / interfaces | 1,024 each | `TENANT_VLAN_MAP` / `TENANT_IFINDEX_MAP` |
| Tenant subnets | 4,096 IPv4, 2,048 IPv6 | `TENANT_SUBNET_V4` / `TENANT_SUBNET_V6` (LPM Trie) |
| Total RingBuf memory | 13.25 MB | 4 MB each for `tc-ids` and `uprobe-dlp`, 1 MB each for the five other packet programs that report, 256 KB for `tc-dns`; each ring is private to its program |
| Tail-call chain depth | 2 | xdp-firewall → xdp-ratelimit → xdp-ratelimit-syncookie (or xdp-loadbalancer) |
| TC programs per hook | 7 ingress, 3 egress | TCX links at the head of the chain, in attach order; `tc-ids` on egress only with `inspect_egress` or the cgroup resolver |
| eBPF programs total | 16 | 7 XDP + 8 TC + 1 uprobe (`xdp-pass` is test-only) |
