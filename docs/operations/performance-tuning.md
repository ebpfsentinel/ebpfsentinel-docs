# Performance Tuning

## XDP Attachment Mode

The single highest-impact tuning knob. Native XDP runs inside the NIC driver - packets never allocate an `sk_buff`. Generic XDP (the fallback on unsupported drivers) runs after SKB allocation, losing the zero-copy advantage.

```yaml
agent:
  xdp_mode: native    # auto | native | generic | offloaded
```

| Mode | When to use |
|------|-------------|
| `native` | Production on supported drivers (`virtio_net`, `mlx5`, `i40e`, `ena`, `gve`, etc.) |
| `generic` | Development, veth pairs, unsupported drivers |
| `auto` | The default: the kernel picks native where the driver has it |
| `offloaded` | Netronome NFP SmartNICs only |

Check your driver: `ethtool -i eth0 | grep driver`. A requested mode the interface refuses does not stop the agent: the attach falls back to `auto`, then to `generic` when the driver answers that it does not support the mode, and logs `XDP attach refused, trying the next mode` at each step. A driver without multi-buffer XDP (`vmxnet3`, for one) refuses native and auto alike at a jumbo MTU, so there the firewall runs in generic mode. Read the mode the kernel actually granted from the attach log or from the `ebpfsentinel_xdp_attach_mode` gauge rather than from the configuration.

**On `virtio_net`, native XDP turns off the guest receive offloads.** Without a program attached the host hands the guest TCP already coalesced (`rx-gro-hw: on`), so 1 Gbps of TCP arrives as about 5,000 packets a second; with one attached the driver takes the offloads away, because an XDP program has to see one frame at a time, and the same 1 Gbps arrives as about 93,000 MTU-sized frames. Measured on a 4-vCPU KubeVirt guest on Kube-OVN, that is about 0.15 of a core more at 1 Gbps and about 0.4 at 2.5 Gbps than the same guest with no agent, and TCP retransmissions where there were none. Most of that is the kernel stack handling eighteen times as many packets rather than the eBPF programs themselves, and it is the price of native XDP on that driver: generic mode keeps the offloads but runs every program after the `sk_buff` is built.

> **Note**: `xdp_mode` is read at program attachment time. Changing it requires a restart or a hot-reload that re-attaches XDP programs (e.g. toggling the firewall off and on).

## IDS Sampling

Sampling cuts the work done on IDS and IPS events:

```yaml
ids:
  sampling:
    mode: random    # none | random | hash | country_based
    rate: 0.01      # share sampled, 0.0 to 1.0
```

`ips.sampling` takes the same keys and gates the IPS blacklist counter.

| Mode | Keys | Effect |
|------|------|--------|
| `none` | - | Every event is evaluated (the default) |
| `random` | `rate` | The `tc-ids` classifier draws per packet and emits a match only when the draw falls under `rate` |
| `hash` | `rate` | Evaluated when a hash of the source and destination addresses falls under `rate` |
| `country_based` | `high_risk_countries`, `high_risk_rate` (default 1.0), `default_rate` (default 0.1) | `high_risk_rate` for sources in the listed countries, `default_rate` for the rest |

`random` is the one mode that lightens the kernel-to-userspace path: the agent writes the rate into the `IDS_SAMPLING_CONFIG` map and `tc-ids` skips the ring-buffer write for a packet it did not draw, so a sampled-out match costs neither a ring-buffer slot nor a userspace wakeup. A drop decided by an IPS rule in block mode is enforced whatever the draw; only its event is sampled. What the kernel does not sample - a captured L7 payload matched by a content rule, and the IPS blacklist counter - selects on a hash of the address pair at the same rate.

`hash` and `country_based` decide on the address pair after the kernel has emitted the event: an address pair evaluated once is evaluated every time, and one skipped is always skipped. They save rule evaluation, alert routing and the IPS counter, not the ring-buffer traffic. Keep that in mind before sampling a detection that needs to see a given source, since a sampled-out pair never raises an alert.

## Rate Limiting Algorithm Selection

```yaml
ratelimit:
  default_algorithm: token_bucket   # token_bucket | fixed_window | sliding_window | leaky_bucket
  default_rate: 1000
  default_burst: 2000
```

| Algorithm | Behaviour |
|-----------|-----------|
| `token_bucket` | The default. Allows bursts up to `burst`, refills at `rate` |
| `fixed_window` | Counts per window and resets at its edge, so a burst straddling two windows can pass twice the rate |
| `sliding_window` | Eight sub-slots per window, which smooths the edge effect of `fixed_window` |
| `leaky_bucket` | A level that rises by one per packet up to `burst` and drains at `rate`. It is a meter, not a queue: a packet over the level is dropped rather than delayed, so it admits the same bursts as `token_bucket` |

Every bucket is stored in the same fixed-size slot whatever its algorithm, so the choice changes the enforcement curve and not the map memory. Pick it for the behaviour you want.

A rule names one source address (`src_ip`); every source no rule names gets its own bucket from the section defaults, and the number of sources tracked at once is `ratelimit.max_buckets` (see [eBPF Map Sizes](#ebpf-map-sizes)). SYN flood protection is not a rate-limit algorithm: it is the SYN cookie path of the DDoS guard (`ddos`).

## DNS Cache Sizing

Size the DNS cache based on the number of unique domains in your environment:

```yaml
dns:
  cache:
    max_entries: 100000       # Default
    min_ttl_secs: 60          # Floor applied to short record TTLs
    purge_interval_secs: 30   # How often expired entries are swept
```

Monitor `ebpfsentinel_dns_cache_entries` against `max_entries`, and `ebpfsentinel_dns_cache_evictions_total`: evictions climbing while the cache sits at its ceiling means it is too small for the estate.

## Firewall Rule Optimization

- **CIDR-only rules** (an address match and nothing else) go into LPM tries and are looked up in logarithmic time whatever their number.
- **A rule on one TCP or UDP destination port** (and nothing else) is a slot in a table indexed by protocol and port, and an **exact IPv4 five-tuple** a hash lookup: both cost the same at 10 rules or 10,000.
- **Every other rule** is scanned linearly in priority order, lowest number first, and the first match wins. Fewer such rules is a faster scan.
- **Priority is precedence, not a speed knob.** Moving a rule to a lower number changes which rule wins for traffic several rules match, so reorder for the verdict you want, not for speed.
- Maximum 4096 scanned rules per address family, 65,536 rules in a configuration.

How a flood dropped by deny rules, a flood held to a rate limit and a load balancer compare with iptables, nftables, IPVS and HAProxy loaded alone on the same 4 vCPU guest, and the suites that produce it, are in the agent repository's [benchmark results](https://github.com/ebpfsentinel/ebpfsentinel/blob/main/tests/perf/BENCHMARK-RESULTS.md#against-netfilter-ipvs-and-haproxy).

## eBPF Map Sizes

The kernel allocates every map's memory at load time and locks it, whether the slots are used or not. It is not visible in the process's RSS. Most of it is charged to the cgroup that created the maps, so the agent container's memory limit holds it; the per-CPU copies of per-CPU map values are the exception, charged to no cgroup at all (see [Resource Limits](#resource-limits)):

```bash
# Kernel map memory, per map and in total
sudo bpftool map show -j | python3 -c 'import json,sys; m=json.load(sys.stdin); print(sum(x.get("bytes_memlock",0) for x in m)//1000000, "MB")'
```

Map memory has two parts:

- **A fixed part** that does not depend on the machine: the hash, array, LRU and ring buffer maps, and the keys of the per-CPU tables. About 148 MB with every feature on.
- **A per-CPU part** that is paid once per possible CPU: the tables the kernel fills on its own are per-CPU LRU hashes, so a table of 65,536 slots holds a value for each slot on every CPU the kernel could ever bring online, which is `/sys/devices/system/cpu/possible` rather than the CPUs running now. That part of a configuration that fits a 4-vCPU test VM is sixteen times larger on a 64-core node, and a VM whose hypervisor reserves CPUs for hotplug pays for those too: a 4-vCPU KubeVirt guest that declares 16 possible CPUs pays the per-CPU part sixteen times, not four.

The per-CPU tables take their capacity from the configuration at agent start, at the value's size per slot per CPU, 8 to 64 bytes depending on the table:

| Key | Default | Tables it sizes |
|---|---|---|
| `ratelimit.max_buckets` | 65,536 | the rate-limit bucket table |
| `ddos.max_tracked_sources` | 16,384 | the five per-source DDoS tables (SYN rate, ICMP rate, amplification rate, half-open counts, flood counters); a table whose guard is off at start, or every one with `ddos.enabled: false`, takes 1,024 slots |
| `ddos.connection_tracking.max_entries` | 65,536 | the DDoS connection table; not per CPU, 104 bytes a slot; 1,024 slots while `connection_tracking` or `ddos` is off at start |
| `loadbalancer.max_maglev_services` | derived | the Maglev ring table, 128 KiB a ring; not per CPU. Unset, it is the Maglev services the file lists, floor 1 |
| `loadbalancer.max_backends` | derived | the backend, backend-MAC and open-connection tables; not per CPU. Unset, it is the backends the file lists, floor 256 |
| `loadbalancer.max_flows` | 65,536 | the flow table that keeps each connection on its backend, and the table translating DNAT replies back; not per CPU. Past it the longest-idle flow is forgotten and balanced again |
| `threatintel.max_entries` | derived | each threat intel table (IPv4 and IPv6 addresses, IPv4 and IPv6 ranges), in two slots; not per CPU and not preallocated, so memory follows the indicators loaded, twice over during a reload. Unset, it is the enabled feeds' `max_iocs` added up and rounded up to a power of two, and a configuration with no feed gets the floor of 4,096 |

QoS keeps a per-CPU flow table of a fixed 65,536 slots, 16 bytes a slot per CPU.

With the defaults and every program loaded, measured on kernel 7.0.0-44-generic, the maps locked 216 MB on 6 CPUs when the rate-limit buckets and the DDoS connection table were still per CPU. Both are now one table every CPU shares, which takes 31.5 MB and 9.4 MB of per-CPU values off and adds back 10.0 MB and 1 MB of shared ones: about 186 MB on 6 CPUs, and about 3.2 MB more per additional CPU, so about 193 MB on 8, 218 MB on 16, 269 MB on 32 and 372 MB on 64. The DDoS per-source tables account for 1.3 MB of each CPU's share and QoS for 1.1 MB; with all three off, the programs that load whatever the configuration (socket attribution, TCP health, the drop counter) keep about 0.7 MB per CPU. The agent logs the plan it applied at start (`eBPF table capacities`, at info level), and a capacity changed by a configuration reload is reported and applied at the next start, because a pinned map keeps the size it was created with.

Size the tables for the estate rather than the worst case: `max_tracked_sources` is how many distinct source addresses the DDoS guards need to remember at once, `max_buckets` how many sources the rate limiter tracks, and each evicts its least recently seen entry when full. A rate-limit rule keyed on one address needs one slot, not 65,536.

## Logging

Reduce log verbosity in production:

```yaml
agent:
  log_level: "warn"     # error | warn | info | debug | trace
  log_format: "json"    # json | text
```

`RUST_LOG` overrides `log_level` and takes per-module directives: `RUST_LOG=warn,domain::ids=info`.

Debug statements are compiled into release builds and filtered at runtime by the level, so below `debug` they cost a level check and nothing else. Set `log_level: "debug"` only during troubleshooting: on a busy node the per-event lines are what costs.

## Resource Limits

The Helm chart runs two containers per node and sets requests and limits for both:

```yaml
daemonset:
  resources:            # the agent
    requests:
      memory: "256Mi"
      cpu: "100m"
    limits:
      memory: "512Mi"
      cpu: "1000m"
  warden:
    resources:          # the warden
      requests:
        memory: "64Mi"
        cpu: "50m"
      limits:
        memory: "256Mi"
        cpu: "1000m"
```

These are the chart defaults. The agent's memory falls in two places, and only one of them is inside its container.

**What the container limit sees.** Measured on kernel 7.0.0-42-generic, the agent container settles at about 160 MiB with no feature enabled, 240 MiB under the benchmark configuration (firewall, IDS, IPS, rate limiting, connection tracking, NAT, threat intelligence) and 293 MiB (307 MB) with every feature on. Most of it is kernel memory for the maps and the programs, charged to the container's cgroup; the agent's own resident set is 120 to 150 MB of it. The limit also has to hold the peak while the agent loads and verifies its programs, which sits about 20 MiB above the steady figure: 200 MiB with the firewall alone and 313 MiB with every feature on. Neither figure moves with the CPU count, measured at 4 and 8 vCPUs. The 512Mi default keeps about 60% over that peak and the 256Mi request covers the benchmark configuration; with every feature on, raise the request to the 293 MiB the agent then settles at. A load balancer with many Maglev services adds 128 KiB per ring reserved through `loadbalancer.max_maglev_services` on top of these figures, which reserve one. Read the container's `memory.peak` in its cgroup after a start to see how much room is left. The enterprise agent settled at 429 MiB with every feature on and peaked at 450 MiB over the BPF token path its pod uses, measured before the load balancer's tables were sized from the configuration, which takes the same 45.5 MB of maps out of it; its chart defaults to a 640Mi limit.

**What the node pays outside it.** The per-CPU copies of per-CPU map values come from the kernel's per-CPU allocator and are charged to no cgroup: they show in the node's `Percpu` line of `/proc/meminfo` and in no container's `memory.stat`. No pod limit holds them and the scheduler, which counts requests, does not see them. With every feature on at the default capacities that was about 7.9 MiB per possible CPU, measured as 31.7 MiB on 4 vCPUs and 63.0 MiB on 8, before the DDoS connection table and the rate-limit buckets became tables shared by every CPU; those take 1.5 MiB and 4.0 MiB per CPU off, so about 2.4 MiB per possible CPU, about 77 MiB on a 32-CPU node and about 154 MiB on a 64-CPU node. Most of it comes from the DDoS guards and QoS: with both off, about 0.7 MB per CPU remains, from the programs that load whatever the configuration. On large nodes, reserve it through the kubelet's `kube-reserved` or `system-reserved` memory so the scheduler does not hand it to pods; shrinking `ddos.max_tracked_sources` (see [eBPF Map Sizes](#ebpf-map-sizes)) shrinks it in proportion.

Monitor `ebpfsentinel_memory_usage_bytes` and `ebpfsentinel_cpu_usage_percent` to right-size; the first is the process's resident set and does not include the maps.
