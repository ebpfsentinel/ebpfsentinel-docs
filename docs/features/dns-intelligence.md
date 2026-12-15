# DNS Intelligence

> **Edition: OSS** | **eBPF Program: tc-dns**

## Overview

DNS Intelligence provides passive DNS capture, domain-to-IP caching, and domain blocklists with feed integration. The `tc-dns` eBPF program captures DNS query/response packets at the TC classifier level and forwards them to the userspace engine for analysis, caching, and blocklist evaluation.

## How It Works

### Kernel Side (tc-dns)

The TC classifier identifies DNS traffic (UDP and TCP port 53) and emits DNS query/response pairs to userspace via `RingBuf`. For TCP DNS, the eBPF program parses the variable-length TCP header, skips the 2-byte DNS length prefix, and sets `FLAG_TCP` (0x04) on the event so userspace can distinguish transport.

### Userspace Side

1. **DNS parsing** - wire-format DNS packets are parsed to extract query names, response addresses, TTLs
2. **Domain-to-IP cache** - maintains a mapping of domains to resolved IPs (used for alert enrichment across all domains). Only a response that answers a query the kernel saw leave, under the same transaction id within 10 seconds, feeds the cache, the blocklist injection and the reputation engine; a forged answer nobody asked for is counted under `packets_total{interface="dns",action="unsolicited"}` and dropped. The kernel enforces this once tc-dns stands on the egress hook of every configured interface; where an egress attach is refused, the agent warns and takes every response as before
3. **Blocklist evaluation** - queries are checked against inline patterns and external feed-sourced blocklists
4. **Threat intel injection** - when a blocked domain resolves to an IP, that IP is automatically injected into the threat intel kernel tables (the slot `THREATINTEL_SLOT` names). The IP is removed when the DNS TTL expires (+grace period). This bridges domain-level blocklists with IP-level kernel enforcement
5. **Domain reputation** - every answered name feeds the domain reputation engine with the factors below; a domain whose score reaches `auto_block_threshold` is auto-blocked when `auto_block_enabled` is set
6. **GeoIP reputation scoring** - domains resolving to IPs in `high_risk_countries` receive a `HighRiskCountry` reputation factor (weight 0.4), accelerating their path toward the auto-block threshold

### Reputation Factors

The score is `1 - (1 - w1) * (1 - w2) * ...` over the factors a domain holds,
one of each kind, decayed by `decay_half_life_hours` since the domain was last
seen. A name that earns no factor never enters the reputation table.

| Factor | Weight | Earned when |
|--------|--------|-------------|
| `BlocklistHit` | 0.9 | The name matches a blocklist pattern: from the `domains` list, a blocklist feed, or a threat intel feed |
| `CtiMatch` | 0.8 | The pattern it matched came from a threat intel feed (a STIX domain indicator, a CTI connector) |
| `L7RuleMatch` | 0.5 | An L7 rule with action `deny`, `reject` or `log` matched a request addressed to the name (HTTP `Host`, TLS server name) |
| `HighRiskCountry` | 0.4 | An address it resolves to is geolocated in `high_risk_countries` (needs GeoIP) |
| `HighEntropy` | 0.3 | The second-level label's Shannon entropy is above 3.5 bits per character, the mark of a generated name |
| `ShortTtl` | 0.2 | After at least three answers, the average TTL is under 60 seconds (fast flux) |
| `FrequentQueries` | 0.1 | The name is answered more than 100 times within one minute |

Every factor but `HighRiskCountry` is read with no GeoIP database. A blocklist
hit alone (0.9) reaches the default threshold of 0.8, and a CTI-fed domain
holds both its hit and its CTI match (0.98), so at the default threshold a
listed domain is auto-blocked on its first answer. The weaker factors add up:
a generated name with a short TTL scores 0.44, and only clears the threshold
together with a stronger signal. The resolution history behind the TTL and
rate factors keeps up to 65,536 names and forgets those idle for a minute
when it fills.

### High-Risk Country Reputation

When `high_risk_countries` is configured in the reputation section, DNS responses are checked against GeoIP data. Domains resolving to IPs geolocated in listed countries accumulate negative reputation faster:

```yaml
dns:
  reputation:
    enabled: true
    auto_block_threshold: 0.8
    high_risk_countries: [RU, CN, KP, IR]
```

### Blocklist Matching

- **Exact match** - `malware.example.com`, case-insensitive
- **Wildcard** - `*.ad-network.com` matches subdomains up to five levels deep

A pattern reaches the blocklist from one of two places: the `domains` list in
the configuration file, or an external feed. Feed patterns are refreshed on a
schedule and a refresh replaces what that feed previously provided, so a domain
its publisher removed stops being blocked. Configured patterns are never
touched by a feed. See
[Configuration: DNS Intelligence](../configuration/dns.md) for the refresh
timer, the failure behaviour and the feed URL rules.

## Configuration

```yaml
dns:
  cache:
    max_entries: 100000        # Maximum cache entries
    min_ttl_secs: 60           # Floor applied to record TTLs
  blocklist:
    domains:
      - "malware.example.com"
      - "*.ad-network.com"
    action: block              # block, alert, or log (section-wide)
    inject_target: threatintel # threatintel, firewall, or ips
    feeds:
      - name: abuse-ch-domains
        url: "https://urlhaus.abuse.ch/downloads/hostfile/"
        format: hosts
        refresh_interval_secs: 3600
  reputation:
    enabled: true
    auto_block_threshold: 0.8       # Block domains scoring above this
    decay_half_life_hours: 24       # Exponential decay half-life
```

See [Configuration: DNS Intelligence](../configuration/dns.md) for the full reference.

## CLI Usage

```bash
# View DNS cache
ebpfsentinel-agent dns cache

# Lookup a specific domain
ebpfsentinel-agent dns cache --domain example.com

# DNS statistics
ebpfsentinel-agent dns stats

# View blocklist
ebpfsentinel-agent dns blocklist

# Flush DNS cache
ebpfsentinel-agent dns flush

# Domain reputation
ebpfsentinel-agent domains reputation
ebpfsentinel-agent domains reputation --domain suspicious.com --min-score 0.5

# Block/unblock domains
ebpfsentinel-agent domains block malware.example.com
ebpfsentinel-agent domains unblock example.com
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/dns/cache` | List DNS cache entries (filterable) |
| DELETE | `/api/v1/dns/cache` | Flush DNS cache |
| GET | `/api/v1/dns/stats` | DNS cache and blocklist statistics |
| GET | `/api/v1/dns/blocklist` | List loaded blocklist rules |
| GET | `/api/v1/domains/reputation` | Query domain reputations |
| POST | `/api/v1/domains/blocklist` | Add domain to runtime blocklist |
| DELETE | `/api/v1/domains/blocklist/{domain}` | Remove domain from blocklist |

Domains added to or removed from the blocklist through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `ebpf-programs` | `crates/ebpf-programs/tc-dns/` | TC classifier kernel program |
| `domain` | `crates/domain/src/dns/` | DNS engine (parser, cache, blocklist) |
| `domain` | `crates/domain/src/dns/reputation.rs` | Domain reputation engine |
| `ports` | `crates/ports/src/secondary/dns_cache_port.rs` | Passive DNS cache port |
| `ports` | `crates/ports/src/secondary/domain_reputation_port.rs` | Reputation store port |
| `application` | `crates/application/src/dns_cache_service_impl.rs` | Cache app service |
| `application` | `crates/application/src/dns_blocklist_service_impl.rs` | Blocklist app service |
| `application` | `crates/application/src/domain_reputation_service_impl.rs` | Reputation app service |

## Encrypted DNS Detection (DoH/DoT)

eBPFsentinel detects DNS traffic that bypasses traditional UDP/53 monitoring via encryption:

| Protocol | Detection Method | Criteria |
|----------|-----------------|----------|
| **DoT** | Port-based | Destination port 853 (TCP/TLS) |
| **DoH** | SNI-based | TLS ClientHello SNI matches known DoH resolvers |

Both read the TLS ClientHello the TC classifier ships, so detection needs `l7.enabled` and the port in the capture set. Port 853 is folded in on its own while `l7` and `dns` are both enabled; the port carrying DoH has to be listed in `l7.ports`.

Built-in DoH resolver domains are checked (dns.google, cloudflare-dns.com, dns.quad9.net, etc.), matched against the SNI exactly or as a parent of it. Custom resolvers are hostnames rather than URLs, and are added via config:

```yaml
dns:
  doh_resolvers:
    - internal-doh.corp.local
```

Encrypted DNS detection emits security alerts to the alert pipeline (webhooks, email, OTLP, gRPC stream) with MITRE ATT&CK technique T1071.004 (DNS). Enterprise adds policy enforcement (block/allow-list).

See [Operational Essentials: Encrypted DNS Detection](operational-essentials.md#encrypted-dns-detection-dohdot) for details.

## Per-container allow-list

`tc-dns` observes; it does not stop a name from resolving. For containers,
the agent can also be the resolver: with `dns.allowlist` enabled it listens on
an address the containers are pointed at, and each container named in the
list may resolve only the names that list carries. Anything else is answered
`REFUSED` at the resolver, so the container never learns the address, rather
than being noticed after the fact.

```yaml
container:
  docker:
    enabled: true
dns:
  allowlist:
    enabled: true
    listen: 172.17.0.1:53
    upstream: [1.1.1.1:53]
    containers:
      - container: web
        domains: [api.github.com, "*.debian.org"]
```

The container is known by its address on a bridge network, read from the
Docker socket and kept for 30 seconds, read again sooner when an address the
agent does not know asks. Containers the list does not name are forwarded
untouched, so turning it on changes nothing for them. A container can still
reach another resolver on its own: pair the list with a rule refusing port 53
to anything but the agent, as shown on the
[Docker deployment page](../operations/deployment/docker.md#a-dns-allow-list-per-container).
Fields are on the [DNS configuration page](../configuration/dns.md#allowlist).
The query goes upstream under a transaction id the agent picks, not the
container's. The agent takes an answer only when it carries that id, the
response bit and the same question, and hands it back under the container's
own id. A datagram forged at the agent's port therefore has to guess the id,
and an answer for another name is never relayed.

## DNS Coverage Summary

| Transport | Capture Method | Analysis |
|-----------|---------------|----------|
| **UDP port 53** | tc-dns eBPF (kernel) | Full: parsing, caching, blocklist, reputation, alerts |
| **TCP port 53** | tc-dns eBPF (kernel) | Full: parsing, caching, blocklist, reputation, alerts |
| **DoH (HTTPS/443)** | L7 TLS SNI match (userspace) | Detection + alert (T1071.004) |
| **DoT (TLS/853)** | L7 port match (userspace) | Detection + alert (T1071.004) |

## Known Limitations

### TCP DNS reassembly

TCP DNS responses that span multiple TCP segments are only partially captured: the `tc-dns` eBPF program captures the first segment of each packet. This is sufficient for parsing the DNS header and initial answer records, but very large zone transfers (AXFR/IXFR) spanning many segments may be truncated. Standard TCP DNS queries and responses fit within a single segment and are fully captured.

> **Note:** Encrypted DNS (DoH/DoT) is detected separately via the L7 pipeline and is not affected by this limitation. See the coverage table above.

## Alert Pipeline Integration

All DNS enforcement actions emit security alerts through the unified alert pipeline (webhooks, email, OTLP, gRPC stream, SIEM):

| Event | Severity | MITRE ATT&CK | Rule ID Format |
|-------|----------|---------------|----------------|
| Blocklist match (block) | High | T1071.004 - DNS | `dns-blocklist:{pattern}` |
| Blocklist match (alert) | Medium | T1071.004 - DNS | `dns-blocklist:{pattern}` |
| Blocklist match (log) | Low | T1071.004 - DNS | `dns-blocklist:{pattern}` |
| Reputation auto-block | High | T1568 - Dynamic Resolution | `dns-reputation:{score}` |
| Encrypted DNS (DoH/DoT) | Medium | T1071.004 - DNS | `dns-encrypted:{protocol}:{resolver}` |
| Allow-list refusal | Medium | T1071.004 - DNS | `dns-allowlist:{container}` |

Alerts include `matched_domain` for correlation and are routed through the same dedup/throttle/route matching as all other alert types.

## Metrics

- `ebpfsentinel_dns_cache_entries` - current DNS cache entry count
- `ebpfsentinel_dns_cache_hits_total` - cache lookup hits
- `ebpfsentinel_dns_cache_evictions_total` - entries evicted by LRU or TTL expiry
- `ebpfsentinel_packets_total{interface="DNS_METRICS", action="inspected"}` - DNS packets observed on the wire
- `ebpfsentinel_packets_total{interface="DNS_METRICS", action="queries_shed"}` - queries left out once the DNS ring is half full, so a query flood never crowds out the responses domain rules enforce from; past three quarters every record is left out and counted under `events_dropped`
- `ebpfsentinel_dns_blocked_domains_total` - domains matched by the blocklist
- `ebpfsentinel_dns_injected_ips` - IPs currently injected into the datapath from the blocklist
- `ebpfsentinel_domain_reputation_high_risk` - domains the reputation engine currently rates high risk
- `ebpfsentinel_domain_auto_blocked_total` - domains auto-blocked by the reputation engine
- `ebpfsentinel_dns_allowlist_queries_total{container, verdict}` - queries the allow-list resolver decided for a listed container, `verdict` being `allowed` or `refused`
- `ebpfsentinel_encrypted_dns_detections_total{protocol, resolver}` - DoH and DoT connections detected
