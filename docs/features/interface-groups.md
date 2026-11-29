# Interface Groups

> **Edition: OSS** | **Scope: Cross-domain (6 eBPF programs)**

## Overview

Interface groups allow rules to be scoped to specific network interfaces or groups of interfaces. This enables per-zone policies (e.g., different firewall rules for LAN vs WAN, stricter rate limiting on public-facing interfaces, separate NAT policies per network segment) without duplicating rules or maintaining per-interface configuration files.

Rules without an `interfaces` field are **floating rules** - they apply to all interfaces, preserving full backward compatibility.

## How It Works

### Configuration

Define named interface groups at the top level, then reference them in the `interfaces` field on individual rules:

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

    - id: allow-internal-all
      priority: 20
      action: allow
      interfaces: ["!wan"]        # All interfaces EXCEPT WAN (inversion)

    - id: allow-dns
      priority: 30
      action: allow
      protocol: udp
      dst_port: 53                # No interfaces = floating (all interfaces)

nat:
  snat_rules:
    - id: masquerade-wan
      type: masquerade
      interface: wan              # SNAT using the WAN interface IP
      interfaces: [wan]           # Scope the rule to the WAN interface group

ratelimit:
  rules:
    - id: wan-scanner
      src_ip: 203.0.113.10        # a rule limits one source host
      rate: 50
      burst: 100
      algorithm: token_bucket
      interfaces: [wan]           # and only where it arrives on the WAN

qos:
  enabled: true
  pipes:
    - id: wan-uplink
      bandwidth: "100mbps"
      direction: egress
  queues:
    - id: https
      pipe_id: wan-uplink
  classifiers:
    - id: https-on-wan
      queue_id: https
      priority: 10
      match:
        protocol: tcp
        dst_port: 443
      interfaces: [wan]           # Shape HTTPS only on WAN egress

ids:
  rules:
    - id: dmz-strict
      severity: medium
      protocol: tcp
      dst_port: 80
      pattern: ".*"
      interfaces: [dmz]           # Full inspection on DMZ
```

### Inversion

Prefix a group name with `!` to invert the match. The rule applies to all interfaces *except* those in the specified group:

```yaml
interfaces: ["!wan"]    # Matches LAN, DMZ, and any other non-WAN interface
```

### Floating Rules

Rules without an `interfaces` field (or with an empty list) are floating - they apply to all interfaces regardless of group membership. This is the default behavior and ensures backward compatibility with configurations that predate interface groups.

## Supported Domains

Interface groups are enforced in 6 eBPF programs:

| Domain | eBPF Program | Rule Field |
|--------|-------------|------------|
| Firewall | `xdp-firewall` | `group_mask` on `FirewallRuleEntry` |
| Rate Limiting / DDoS | `xdp-ratelimit` | `group_mask` on rate limit rules |
| NAT (ingress) | `tc-nat-ingress` | `group_mask` on `NatRuleEntry` |
| NAT (egress) | `tc-nat-egress` | `group_mask` on `NatRuleEntry` |
| IDS | `tc-ids` | `group_mask` on IDS rules |
| QoS | `tc-qos` | `group_mask` on pipe/classifier entries |

Each row is checked on a running agent watching two links, one per group: for every program, a rule scoped to the group that holds the traffic's link acts on it and a twin scoped to the other group leaves it alone. The firewall refuses or answers, the IDS rule alerts or stays quiet, the redirect moves the port or not, the source translation rewrites the source or not, the QoS classifier sends the port into a pipe that loses every packet or not, and the rate limit drops a flood or passes it whole (integration suite `143-interface-groups`).

Programs without interface group support (tc-conntrack, tc-scrub, tc-threatintel, tc-dns, xdp-loadbalancer, uprobe-dlp) process all traffic unconditionally.

## REST API

Interface groups have no surface of their own: there is nothing to list, create or delete, because a group is a name a configuration file gives a set of interfaces. What the API does answer is which groups each rule is scoped to, so a listing reads the same way the file that declared it does.

| Method | Path | Answers `interfaces` on |
|--------|------|-------------------------|
| GET | `/api/v1/firewall/rules` | Each rule |
| GET | `/api/v1/ratelimit/rules` | Each rule |
| GET | `/api/v1/nat/rules` | Each rule |
| GET | `/api/v1/nat/nptv6` | Each prefix rule |
| GET | `/api/v1/ids/rules` | Each detection rule |
| GET | `/api/v1/ips/rules` | Each prevention rule |
| GET | `/api/v1/qos/pipes` | Each pipe |
| GET | `/api/v1/qos/classifiers` | Each classifier |

`interfaces` is a list of group names in the spelling the configuration file used, `!` prefix included, so `["wan", "!lab"]` on the wire is `interfaces: [wan, "!lab"]` in the file. The field is **omitted rather than empty** on a floating rule, which is the wider reading: a rule naming no group is evaluated on every interface the programs are attached to, never on none.

A group the running configuration no longer defines is reported as `bit-<position>`, naming the bit the rule still carries. That is a rule scoped to a group that has gone, which matches nothing on an interface nobody put back in it.

Rules created through the API are always floating: no create route accepts an `interfaces` field, because group membership is a property of the configuration and a rule the file does not carry cannot be scoped against it. Scope a rule by declaring it in the configuration file.

The eight CLI listings behind those routes - `firewall list`, `ratelimit list`, `nat rules`, `nat nptv6 list`, `ids rules`, `ips list`, `qos pipes` and `qos classifiers` - print the same reading in an `INTERFACES` column, `*` for a floating rule.

## eBPF Implementation

Each of the 6 programs has an `INTERFACE_GROUPS` HashMap map:

- **Key:** `u32` (ifindex of the network interface)
- **Value:** `u32` (bitmask of group memberships)
- **Max entries:** 64

Userspace writes the mapping at configuration load and reload. Each rule struct carries a `group_mask: u32` field.

### Matching Logic (per rule)

```
if group_mask == 0:
    # Floating rule - always matches
    evaluate rule

else:
    # A lookup miss is a membership of zero, not a skip
    iface_mask = INTERFACE_GROUPS.lookup(ifindex) or 0

    invert = group_mask & (1 << 31)
    mask   = group_mask & 0x7FFFFFFF
    hit    = (iface_mask & mask) != 0

    if hit != invert:
        evaluate rule
```

An interface that is in no group therefore has a membership of zero, which is a
miss for every group a rule can name: a non-inverted rule is skipped on it, and
an **inverted rule applies** to it. That is what makes `interfaces: ["!wan"]`
cover an interface nobody put in a group, which is the behaviour the inversion
section above promises.

This adds one HashMap lookup and one AND + compare per rule - negligible overhead at wire speed.

## Limits

- **Up to 31 groups** (bits 0-30 of the u32 bitmask). Bit 31 is reserved for the inversion flag.
- **Up to 64 interfaces** can have group membership (HashMap max_entries).
- An interface can belong to **multiple groups** simultaneously (multiple bits set).
- A rule can target **multiple groups** simultaneously (multiple group names in the `interfaces` list).

## Metrics

Interface group configuration is included in the standard config reload metrics. No additional per-group metrics are emitted - rule match counters already reflect per-rule hit rates regardless of interface scoping.
