# Rate Limiting

> **Edition: OSS** | **eBPF Program: xdp-ratelimit**

## Overview

XDP-based rate limiting provides DDoS protection with four algorithms and lock-free buckets shared by every CPU, updated by the next packet and evicted by the kernel when the map fills. The rate limiter runs at XDP speed and is typically invoked via tail-call from the firewall, avoiding a separate program attachment.

## How It Works

### Algorithms

| Algorithm | Description | Best For |
|-----------|-------------|----------|
| **Token Bucket** | Tokens refill at a fixed rate; each packet consumes one | Bursty traffic with average rate control |
| **Fixed Window** | Counter resets at fixed intervals | Simple rate caps per time window |
| **Sliding Window** | Weighted average of current and previous windows | Smoother rate enforcement |
| **Leaky Bucket** | Packets queue and drain at a fixed rate | Constant output rate |

SYN-flood mitigation (kernel-issued SYN cookie forging via `XDP_TX`) is configured under [`ddos.syn_protection`](ddos.md), not as a rate-limit algorithm. There is no `syn_cookie` value: `algorithm` accepts the four listed above and nothing else, so `algorithm: syn_cookie` fails config load as an unknown value rather than through a check written for it.

### Kernel-Side Implementation

- **One bucket per source, shared by every CPU** - `rate` holds the source as a whole, however many flows it opens and however RSS spreads them over the receive queues. The bucket takes no lock: a packet over the limit only reads it, so a flood from one source does not move its cache line between CPUs, and a packet the limit lets through updates it with one atomic compare-and-swap (token and leaky bucket keep one word, the theoretical arrival time of the next conforming packet) or one atomic add (the window counters)
- **Lazy window reset** - a bucket whose window has elapsed is rewritten by the packet that finds it, so an idle source costs nothing between packets
- **LRU eviction** - the bucket map holds `max_buckets` sources (65,536 by default) and the kernel drops the least recently used entry when it is full, so a source that stops sending is forgotten without any periodic sweep. There is no `bpf_timer`, and nothing in userspace walks the map to expire entries
- **Suspend-aware timestamps** via `bpf_ktime_get_boot_ns`

### Tail-Call Integration

The rate limiter is invoked via `PROG_ARRAY` tail-call from `xdp-firewall`:

```
Packet → xdp-firewall → (XDP_PASS) → tail_call → xdp-ratelimit → XDP_PASS/XDP_DROP
```

The firewall writes metadata (rule ID, flags) that the rate limiter can read for per-rule rate decisions.

### Interface Groups

Rate limit rules can be scoped to specific interface groups using the `interfaces` field. For example, you can enforce stricter rate limits on WAN-facing interfaces while allowing higher rates on internal interfaces. Rules without an `interfaces` field are floating and apply to all interfaces. See [Interface Groups](interface-groups.md).

### Buckets, Defaults and Rules

Each source address gets its own bucket, keyed on the packet's full source address in a hash map every CPU shares, an IPv4 source in its IPv4-mapped form (`::ffff:a.b.c.d`), so no two sources of either family share one. The bucket's size comes from one of three places, checked in this order: a country tier, then a rule naming that exact source, then the section defaults.

The defaults are stored under key `{src_ip: 0}` and cover every source no rule names, so the general case needs no rule at all. A rule exists to single out one host, and its `src_ip` must therefore be a single address, an IPv4 host or an IPv6 `/128`: rules live in one exact-match hash per family (`RATELIMIT_CONFIG`, `RATELIMIT_CONFIG_V6`), so a shorter prefix would match one address rather than the range and is refused at config load. Use `country_tiers` for ranges. An IPv6 flood from a source a rule names is dropped past that rule's burst (integration suite `55-ipv6-full-path-sweep`).

### What Happens Over the Limit

The bucket's `action` decides the verdict, and both values report the same way. `drop` returns `XDP_DROP`. `pass` returns `XDP_PASS`, which is how a limit is sized against live traffic before it is enforced: the packet is forwarded, the kernel still emits the event, userspace still writes a `rate_exceeded` audit line and still raises an alert, and the packet is counted under `throttled_passed` rather than under `dropped`, so an observing rule never reads as drops that did not happen. A tier and a rule each carry their own `action`, and the one that decided the bucket is the one applied.

### Per-Country Rate Limit Tiers (LPM)

Country-specific rate limits are enforced via dedicated kernel-side LPM Trie maps (`RL_LPM_SRC_V4`, `RL_LPM_SRC_V6`). Each tier maps a set of country codes to a rate limit profile (rate, burst, algorithm, action). The LPM lookup runs **before** per-IP rule matching - if a source IP falls within a country tier's CIDR range, the tier's config is used instead.

Tier configurations are stored in `RL_TIER_CONFIG` (an eBPF Array map, up to 16 tiers). Country CIDRs are resolved from the GeoIP database and loaded at startup and config reload.

```yaml
ratelimit:
  country_tiers:
    - tier_id: 1
      country_codes: [RU, CN]
      rate: 200
      burst: 400
      algorithm: token_bucket
      action: drop

    - tier_id: 2
      country_codes: [KP, IR, SY]
      rate: 50
      burst: 100
      algorithm: token_bucket
      action: drop

    - tier_id: 3
      country_codes: [US, CA, GB, DE, FR]
      rate: 5000
      burst: 10000
      algorithm: token_bucket
      action: drop
```

### Fragments

A fragment after the first carries no transport header: the protections that read one (ICMP flood, SYN and UDP amplification checks) skip it, and the source's rate limit still counts it, so splitting a flood into fragments does not take it out of its budget.

## Configuration

```yaml
ratelimit:
  default_rate: 1000           # PPS for every source no rule names
  default_burst: 2000          # Burst for every source no rule names
  default_algorithm: token_bucket
  rules:
    - id: backup-host
      rate: 10000              # Packets per second
      burst: 20000             # Burst capacity
      algorithm: token_bucket
      src_ip: 10.0.0.20        # One source host, required
    - id: scraper
      rate: 100
      burst: 200
      algorithm: sliding_window
      src_ip: 203.0.113.10
    - id: scraper-v6
      rate: 100
      burst: 200
      src_ip: 2001:db8::10     # An IPv6 host, keyed by its full address
```

Maximum **10,000 rules** in the configuration file, IPv4 and IPv6 together.

See [Configuration: Rate Limiting](../configuration/ratelimit.md) for the full reference.

## CLI Usage

```bash
# List rate limit rules
ebpfsentinel-agent ratelimit list

# Add a rule
ebpfsentinel-agent ratelimit add --json '{
  "id": "emergency-throttle",
  "rate": 500,
  "burst": 1000,
  "algorithm": "token_bucket",
  "src_ip": "203.0.113.10"
}'

# Delete a rule
ebpfsentinel-agent ratelimit delete emergency-throttle
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/ratelimit/rules` | List rate limit rules |
| POST | `/api/v1/ratelimit/rules` | Create a rate limit rule |
| DELETE | `/api/v1/ratelimit/rules/{id}` | Delete a rate limit rule |

Rate limit rules created or deleted through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-programs` | `crates/ebpf-programs/xdp-ratelimit/` | XDP kernel program |
| `domain` | `crates/domain/src/ratelimit/` | Rate limit engine (entity, engine, error) |
| `ports` | `crates/ports/src/secondary/ratelimit_map_port.rs` | Per-CPU bucket map writes |
| `ports` | `crates/ports/src/secondary/ratelimit_lpm_port.rs` | Subnet rule LPM trie writes |
| `application` | `crates/application/src/ratelimit_service_impl.rs` | App service |
| `agent` | `crates/agent/src/http/ratelimit_handler.rs` | HTTP handler |

## Metrics

- `ebpfsentinel_packets_total{interface="RATELIMIT_METRICS", action="dropped"}` - packets the rate limiter dropped because a bucket was empty. The same map carries `passed`, `errors`, `events_dropped`, `total_seen`, `mtu_exceeded` and `throttled_passed`
- `throttled_passed` counts the packets that were over the limit and forwarded anyway because the bucket's `action` is `pass`. It is kept apart from `dropped` so a rule observing rather than enforcing is readable as the dry run it is
- `passed` counts every packet the limiter let through, which includes the sources no rule names and the packets an interface group excluded from the rule. It is not a count of rule matches: on a link with no rule at all, `passed` and `total_seen` track each other. `errors` counts packets the limiter could not read or account, never a source no rule names: those are `passed`
- `ebpfsentinel_rules_loaded{component="ratelimit"}` - number of loaded rate limit rules
- `ebpfsentinel_packet_processing_duration_seconds{program="ratelimit"}` - rate limit event dispatch latency
