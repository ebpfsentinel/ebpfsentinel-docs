# Rate Limiting Configuration

The `ratelimit` section configures DDoS protection rules with four available algorithms. For SYN-flood mitigation (SYN cookies), see [DDoS protection](ddos.md) - it is configured under `ddos`, not as a rate-limit algorithm.

This section also carries the eBPF program the whole [`ddos`](ddos.md) section runs in, so `ratelimit.enabled: false` with `ddos.enabled: true` is refused at startup.

Every source address gets its own token bucket in the kernel. There are three ways to set the size of that bucket, checked in this order:

1. a **country tier**, which covers whole countries through an LPM trie and matches IPv4 and IPv6;
2. a **rule**, which overrides the defaults for exactly one source host;
3. the **section defaults**, which apply to every source no rule names.

So the general case needs no rule at all: `default_rate` and `default_burst` already give each unnamed source its own bucket. A rule exists to single out one host.

The bucket is held per CPU, so `rate` is enforced exactly for a single flow, which the NIC pins to one receive queue and therefore one CPU. A source spreading many flows across queues gets one bucket per CPU it lands on, and its aggregate ceiling is up to `rate` multiplied by the number of online CPUs. Divide the intended rate by the CPU count when the limit is meant to hold a source that opens many connections.

## Reference

```yaml
ratelimit:
  enabled: false                         # Enable/disable rate limiting (default: false)
  default_rate: 1000                     # Default PPS for unmatched IPs
  default_burst: 2000                    # Default burst capacity for unmatched IPs
  default_algorithm: token_bucket        # Default algorithm for unmatched IPs
  rules:
    - id: "rule-id"
      rate: 10000                        # Packets per second
      burst: 20000                       # Burst capacity
      algorithm: token_bucket            # Algorithm choice
      src_ip: "10.0.0.20/32"             # Source host this rule limits (required), IPv4 or IPv6
```

## Fields

### Top-Level

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable/disable rate limiting |
| `default_rate` | `integer` | `1000` | Default packets per second for unmatched source IPs |
| `default_burst` | `integer` | `2000` | Default burst capacity for unmatched source IPs |
| `default_algorithm` | `string` | `token_bucket` | Default algorithm for unmatched source IPs |
| `country_tiers` | `[CountryTier]` | `[]` | Per-country rate limit tiers enforced via kernel LPM maps. A reload replaces them whole: a file with no tier empties the kernel tables |
| `rules` | `[Rule]` | `[]` | Rate limit rules (max 10,000, IPv4 and IPv6 together) |
| `max_buckets` | `integer` | `65536` | Capacity of the kernel bucket table, in source addresses tracked at once, 1,024 to 4,194,304. The table is per CPU, so it costs this many slots on every possible CPU (`/sys/devices/system/cpu/possible`, which counts CPUs a hypervisor reserves for hotplug) and evicts the least recently seen source when full: at about 80 bytes a slot the default locks 5 MB per CPU. Applies at the next agent start |

### Rule

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `id` | `string` | Yes | - | Unique identifier |
| `rate` | `integer` | Yes | - | Packets per second |
| `burst` | `integer` | Yes | - | Burst capacity |
| `algorithm` | `string` | No | `token_bucket` | See algorithms below |
| `action` | `string` | No | `drop` | Action when the limit is exceeded: `drop` or `pass` |
| `src_ip` | `string` | Yes | - | Source host this rule limits: an IPv4 address or `/32`, or an IPv6 address or `/128` |
| `interfaces` | `[string]` | No | - | Restrict the rule to specific interfaces or interface groups |
| `tenant_id` | `integer` | No | `0` | Tenant this rule belongs to. `0` is global and limits the source address whichever tenant it resolves to. A non-zero value only limits that source inside the named tenant, and takes precedence over a global rule for the same address. An agent without tenant attribution resolves every packet to `0` |
| `enabled` | `bool` | No | `true` | Enable or disable this rule |

`src_ip` names one host and nothing else, of either family. An IPv4 rule is written to `RATELIMIT_CONFIG`, an exact-match hash on the packet's 32-bit source address, and an IPv6 rule to `RATELIMIT_CONFIG_V6`, the same hash on the full 128-bit address, so a rule for one family never matches a source of the other. A shorter prefix such as `10.0.0.0/8` or `fd00::/64` would match a single address rather than the range, so it is refused at config load, as are `0.0.0.0`, which is the key the section defaults occupy, and `::`, which no packet carries as a source. The section defaults apply to IPv6 sources no rule names exactly as they do to IPv4 ones, each source in a bucket of its own under its full address. To limit a range, use `country_tiers`, which resolves to CIDRs for both families.

Two rules naming the same source are also refused: one source carries one bucket, so the second would silently replace the first.

`action: pass` forwards the packet the bucket had no token for instead of dropping it, which is how a limit is sized against live traffic before it is enforced. Everything else happens exactly as for a drop: the kernel emits the event, userspace writes a `rate_exceeded` audit line and raises an alert carrying the word `pass`, and the packet is counted under `action="throttled_passed"` rather than `action="dropped"`, so a rule observing rather than enforcing never reads as drops that did not happen.

### CountryTier

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `tier_id` | `integer` | Yes | Tier identifier (1-15) |
| `country_codes` | `[string]` | Yes | ISO 3166-1 alpha-2 country codes assigned to this tier |
| `rate` | `integer` | Yes | Packets per second for this tier |
| `burst` | `integer` | Yes | Burst capacity for this tier |
| `algorithm` | `string` | No | Algorithm (default: `token_bucket`) |
| `action` | `string` | No | `drop` or `pass` (default: `drop`) |

Country tiers are resolved to CIDRs via GeoIP at startup and config reload, then loaded into dedicated kernel LPM Trie maps (`RL_LPM_SRC_V4`, `RL_LPM_SRC_V6`). The LPM lookup runs before per-IP rule matching.

A tier is keyed by country, not by source, so it carries no `tenant_id` and always applies globally. Scope a limit to one tenant with a `rules` entry instead.

## Algorithms

| Algorithm | Value | Description |
|-----------|-------|-------------|
| Token Bucket | `token_bucket` | Tokens refill at fixed rate; each packet consumes one |
| Fixed Window | `fixed_window` | Counter resets at fixed intervals |
| Sliding Window | `sliding_window` | Weighted average of current and previous windows |
| Leaky Bucket | `leaky_bucket` | Packets drain at fixed rate |

> SYN-cookie forging (kernel-issued cookies replayed via `XDP_TX`) is a SYN-flood mitigation configured under [`ddos.syn_protection`](ddos.md), not a `ratelimit` algorithm. There is no `syn_cookie` value in the `algorithm` vocabulary, so `algorithm: syn_cookie` fails config load as an unknown value rather than through a check written for it.

## Examples

### Multi-algorithm setup with defaults

```yaml
ratelimit:
  enabled: true
  default_rate: 1000
  default_burst: 2000
  default_algorithm: token_bucket
  rules:
    # A backup host that legitimately bursts: raise its ceiling.
    - id: backup-host
      rate: 10000
      burst: 20000
      algorithm: token_bucket
      src_ip: 10.0.0.20
    # A scraper hammering the edge: far below the default.
    - id: scraper
      rate: 100
      burst: 200
      algorithm: sliding_window
      src_ip: 203.0.113.10
```

### Country-based tiers

```yaml
ratelimit:
  enabled: true
  default_rate: 1000
  default_burst: 2000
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
    - tier_id: 3
      country_codes: [US, CA, GB, DE, FR]
      rate: 5000
      burst: 10000
```
