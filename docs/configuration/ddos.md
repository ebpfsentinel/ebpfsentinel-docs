# DDoS Protection Configuration

The `ddos` section configures kernel-side protections and userspace detection policies for DDoS mitigation.

## Prerequisites

Every guard in this section runs inside the rate-limit eBPF program, and the
detections the policies count are raised by those same guards. Two rules
follow, both enforced at startup:

- `ratelimit.enabled` must be `true`, otherwise the program carrying the
  guards is never loaded and the whole section is inert.
- At least one of `syn_protection`, `icmp_protection`,
  `amplification_protection` or `connection_tracking` must be enabled.
  Policies on their own count nothing: a guard is what reports the flood
  they measure.

The agent refuses to start on either case rather than running a section that
can never fire. Unknown keys under `ddos` are refused too, so a misspelt
guard name is reported instead of silently ignored.

## Reference

```yaml
ratelimit:
  enabled: true                     # Required: the guards live in its program

ddos:
  enabled: true                     # Enable/disable DDoS protection
  syn_protection:
    enabled: true
    threshold_mode: true            # Enable SYN rate threshold enforcement
    threshold_pps: 10000            # SYN packets per second before rate limiting
  icmp_protection:
    enabled: true
    max_pps: 10                     # Maximum ICMP packets per second
    max_payload_size: 64            # Maximum ICMP payload bytes (oversized = dropped)
  amplification_protection:
    enabled: true
    ports:
      - port: 53                    # DNS
        protocol: "udp"
        max_pps: 1000               # Per-source-per-port PPS limit
      - port: 123                   # NTP
        protocol: "udp"
        max_pps: 500
  connection_tracking:
    enabled: true
    half_open_threshold: 100        # Max half-open connections per source
    rst_threshold: 50               # RST packets/sec per source before drop
    fin_threshold: 50               # FIN packets/sec per source before drop
    ack_threshold: 200              # ACK packets/sec per source before drop
  policies:
    - id: "policy-id"
      attack_type: "syn_flood"
      detection_threshold_pps: 5000
      mitigation_action: "alert"
      auto_block_duration_secs: 300
      enabled: true
```

## Fields

### Top-Level

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable DDoS protection. Requires `ratelimit.enabled` and at least one guard |
| `syn_protection` | `SynProtection` | - | SYN flood kernel-side protection |
| `icmp_protection` | `IcmpProtection` | - | ICMP flood kernel-side protection |
| `amplification_protection` | `AmplificationProtection` | - | UDP amplification kernel-side protection |
| `connection_tracking` | `ConnectionTracking` | - | TCP connection tracking |
| `policies` | `[DdosPolicy]` | `[]` | Userspace detection policies, evaluated on the events the guards raise |
| `max_tracked_sources` | `integer` | `16384` | Capacity of each per-source kernel table the guards keep (SYN rate, ICMP rate, amplification rate, half-open counts, RST/FIN/ACK flood counters), in sources tracked at once, 1,024 to 1,048,576. Each table is per CPU, so it costs this many slots on every possible CPU (`/sys/devices/system/cpu/possible`, which counts CPUs a hypervisor reserves for hotplug) and evicts the least recently seen source when full. A guard off at start (`enabled: false` here or on the guard) gets 1,024 slots instead, and the connection table too when `connection_tracking` is off: turning a guard on by reload works on those until the next start. Applies at the next agent start |

### SynProtection

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable SYN protection in eBPF |
| `threshold_mode` | `bool` | `true` | Enforce SYN rate threshold |
| `threshold_pps` | `integer` | `10000` | SYN packets per second before rate limiting |

### IcmpProtection

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable ICMP protection in eBPF |
| `max_pps` | `integer` | `10` | Maximum ICMP packets per second |
| `max_payload_size` | `integer` | `64` | Maximum ICMP payload size in bytes |

With `icmp_protection` on, ICMP echo requests are judged by it alone, and every other ICMP type counts against the rate-limit rule naming its source, as all ICMP does with the protection off. Neighbour discovery and multicast listener messages (ICMPv6 types 130 to 137 and 143) are always passed, since starving them cuts the link.

### AmplificationProtection

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable UDP amplification protection |
| `ports` | `[AmplificationPort]` | `[]` | Per-port rate limits |

### AmplificationPort

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `port` | `integer` | Yes | UDP port number, must be > 0 |
| `protocol` | `string` | No | Protocol, `udp` only (default: `udp`). The kernel amplification path tracks UDP alone, so any other value is refused |
| `max_pps` | `integer` | Yes | Maximum packets per second per source IP, must be > 0. Switch the guard off with `enabled: false` rather than `0` |

### ConnectionTracking

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable TCP connection tracking |
| `half_open_threshold` | `integer` | `100` | Max half-open connections per source before dropping. Counted per CPU, released on handshake completion, RST or FIN, halved every ten seconds; retransmitted SYNs count once. See [DDoS protection](../features/ddos.md) |
| `rst_threshold` | `integer` | `50` | RST packets/sec per source before dropping |
| `fin_threshold` | `integer` | `50` | FIN packets/sec per source before dropping |
| `ack_threshold` | `integer` | `200` | ACK packets/sec per source before dropping |
| `max_entries` | `integer` | `65536` | Capacity of the kernel connection table, in connections tracked at once, 1,024 to 4,194,304. One table shared by every CPU, so a connection is found whatever receive queue its packets land on; least recently seen connection evicted when full. Applies at the next agent start. This key is read here only: the top-level `conntrack` section sizes no table and refuses it |

### DdosPolicy

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique policy identifier |
| `attack_type` | `string` | Yes | `syn_flood`, `udp_amplification`, `icmp_flood`, `rst_flood`, `fin_flood`, `ack_flood`, `volumetric` |
| `detection_threshold_pps` | `integer` | Yes | Packets per second to trigger detection |
| `mitigation_action` | `string` | No | `alert`, `throttle`, `block` (default: `alert`) |
| `auto_block_duration_secs` | `integer` | No | Seconds to block source after detection, 0 = indefinite (default: `300`) |
| `enabled` | `bool` | No | Enable/disable this policy (default: `true`) |
| `country_thresholds` | `map<string, integer>` | No | Per-country PPS thresholds (ISO 3166-1 alpha-2 → PPS). Overrides `detection_threshold_pps` for traffic from listed countries. When a `block` policy triggers for a country, all CIDRs for that country are auto-injected into the firewall LPM maps |

## Examples

### Full protection stack

```yaml
ratelimit:
  enabled: true

ddos:
  enabled: true
  syn_protection:
    enabled: true
    threshold_mode: true
    threshold_pps: 10000
  icmp_protection:
    enabled: true
    max_pps: 10
    max_payload_size: 64
  amplification_protection:
    enabled: true
    ports:
      - port: 53
        protocol: "udp"
        max_pps: 1000
      - port: 123
        protocol: "udp"
        max_pps: 500
      - port: 1900
        protocol: "udp"
        max_pps: 100
  connection_tracking:
    enabled: true
    half_open_threshold: 100
    rst_threshold: 50
    fin_threshold: 50
    ack_threshold: 200
  policies:
    - id: "syn-flood-block"
      attack_type: "syn_flood"
      detection_threshold_pps: 5000
      mitigation_action: "block"
      auto_block_duration_secs: 300
      enabled: true
    - id: "udp-amp-alert"
      attack_type: "udp_amplification"
      detection_threshold_pps: 10000
      mitigation_action: "alert"
      auto_block_duration_secs: 0
      enabled: true
```

### Minimal - SYN protection only

```yaml
ratelimit:
  enabled: true

ddos:
  enabled: true
  syn_protection:
    enabled: true
    threshold_pps: 5000
```

### Per-country thresholds with auto-block

```yaml
ratelimit:
  enabled: true

ddos:
  enabled: true
  syn_protection:
    enabled: true
    threshold_pps: 5000
  policies:
    - id: "syn-flood-geo"
      attack_type: "syn_flood"
      detection_threshold_pps: 5000
      mitigation_action: "block"
      auto_block_duration_secs: 300
      enabled: true
      country_thresholds:
        RU: 2000
        CN: 2000
        KP: 500
```

### Detection-only (no blocking)

```yaml
ratelimit:
  enabled: true

ddos:
  enabled: true
  syn_protection:
    enabled: true
    threshold_pps: 5000
  icmp_protection:
    enabled: true
    max_pps: 1000
  policies:
    - id: "syn-detect"
      attack_type: "syn_flood"
      detection_threshold_pps: 5000
      mitigation_action: "alert"
      auto_block_duration_secs: 0
      enabled: true
    - id: "icmp-detect"
      attack_type: "icmp_flood"
      detection_threshold_pps: 1000
      mitigation_action: "alert"
      auto_block_duration_secs: 0
      enabled: true
```
