# Firewall Configuration

The `firewall` section configures L3/L4 packet filtering rules enforced at XDP speed, with stateful connection tracking, IP/port aliases, packet normalization, and policy routing.

A rule may also name the workload that opened the connection - an executable, a systemd unit, a cgroup or a container - instead of, or as well as, an address. That half of the rule language is decided at `connect()` time by a different set of programs and has its own reference: [Workload Firewall Rules](workload-firewall.md).

## Reference

```yaml
firewall:
  enabled: true                         # Enable/disable firewall (default: true)
  mode: alert                           # block or alert (default: alert)
  default_policy: pass                  # pass or drop. Default: pass
  anti_lockout:
    enabled: true
    interfaces: ["eth0"]
    ports: [22]
  schedules:                            # Named time windows a rule may name (optional)
    business_hours:
      entries:
        - days: [mon, tue, wed, thu, fri]
          time: "08:00-18:00"
  scrub:
    enabled: true
    max_mss: 1440
    min_ttl: 64
    min_hop_limit: 64
    clear_df: true
    random_ip_id: true
  rules:
    - id: "rule-id"                     # Unique rule identifier
      priority: 10                      # Lower number = higher precedence
      action: allow                     # allow, deny, log, or reject
      protocol: tcp                     # tcp, udp, icmp, or any
      src_ip: "10.0.0.0/8"              # Source CIDR (optional - omit to match any)
      dst_ip: "192.168.1.0/24"          # Destination CIDR (optional)
      src_port: "1024-65535"            # Source port or range (optional)
      dst_port: "80-443"                # Destination port or range (optional)
      vlan_id: 100                      # 802.1Q VLAN ID (optional - omit to match any, 0 = untagged only)
      scope: global                     # global, a bare interface name (eth0), or a map (optional)
      flags: "S/SA"                     # TCP flags match/mask notation (optional)
      icmp_type: 8                      # ICMP type number or name (optional)
      icmp_code: 0                      # ICMP code number (optional)
      negate_source: false              # Invert source IP match (optional)
      negate_destination: false         # Invert destination IP match (optional)
      src_mac: "aa:bb:cc:dd:ee:ff"      # Source MAC address (optional)
      dst_mac: "00:11:22:33:44:55"      # Destination MAC address (optional)
      dscp_match: 46                    # Match DSCP value 0-63 (optional)
      dscp_mark: 46                     # Set DSCP value on matched packets (optional)
      state: [established, related]     # Conntrack state filter (optional)
      src_alias: trusted-networks       # Named IP alias for source (optional)
      dst_alias: servers                # Named IP alias for destination (optional)
      dst_port_alias: web-ports         # Named port alias for destination (optional)
      schedule: business_hours          # Time-based schedule name (optional)
      max_states: 1000                  # Per-rule connection state limit (optional)
      # interfaces: ["lan"]           # Restrict rule to interface groups (optional, see interface_groups)
```

## Fields

### Top-Level

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `true` | Enable/disable the firewall |
| `mode` | `string` | `alert` | `block` (a deny drops the packet and raises an alert) or `alert` (a deny passes the packet and raises an alert) |
| `default_policy` | `string` | `pass` | Action when no rule matches: `pass` or `drop`. A reload applies a change to the kernel and to what `GET /api/v1/exposure/listeners` reads, without a restart |
| `rules` | `[Rule]` | `[]` | Firewall rules list |
| `anti_lockout` | `AntiLockout` | see below | Anti-lockout safety mechanism |
| `scrub` | `Scrub` | see below | Packet normalization settings |
| `workload_dns` | `WorkloadDns` | no resolver, 30 s grace | Resolvers whose answers open the destinations a workload rule names by host name; see [Destinations by name](workload-firewall.md#destinations-by-name) |
| `network_executables` | `NetworkExecutables` | off | The only executables allowed to open an internet socket, decided by the kernel at a security module hook; needs the BPF LSM active at boot. See [Executables allowed to reach the network](workload-firewall.md#executables-allowed-to-reach-the-network) |

### Rule

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique identifier |
| `priority` | `integer` | Yes | Evaluation order (lowest = first) |
| `action` | `string` | Yes | `allow`/`pass`, `deny`/`drop`/`block`, `log`, or `reject`/`reset` (forge TCP RST / ICMP unreachable) |
| `enabled` | `bool` | No | Enable/disable this rule (default: `true`) |
| `description` | `string` | No | Why the rule exists, listed beside it by `GET /api/v1/firewall/rules` and the console; never read by the datapath |
| `mode` | `string` | No | `enforce` (default) decides traffic; `shadow` decides nothing and counts what the rule would have done. See [Shadow mode](#shadow-mode) |
| `protocol` | `string` | No | `tcp`, `udp`, `icmp`, or `any` (default: `any`) |
| `src_ip` | `string` | No | Source CIDR (`10.0.0.0/8`, `2001:db8::/32`) |
| `dst_ip` | `string` | No | Destination CIDR |
| `src_port` | `string` | No | Source port or range (`80`, `1024-65535`) |
| `dst_port` | `string` | No | Destination port or range |
| `vlan_id` | `integer` | No | 802.1Q VLAN ID (0--4094). Omit to match any VLAN, `0` matches untagged traffic only |
| `scope` | `string` or `map` | No | `global`, a bare interface name (`eth0`), or a map `{ interface: <name> }` / `{ namespace: <name> }`. An interface must be in `agent.interfaces`; a namespace is bound to its addresses by [`namespaces`](namespaces.md) |
| `flags` | `string` | No | TCP flags in `match/mask` notation (`S/SA`, `A/A`, `F/F`, `R/R`) |
| `icmp_type` | `integer` or `string` | No | ICMP type number or name (`echo-request`, `8`) |
| `icmp_code` | `integer` | No | ICMP code number |
| `negate_source` | `bool` | No | Invert source IP match (match if NOT in CIDR) |
| `negate_destination` | `bool` | No | Invert destination IP match |
| `src_mac` | `string` | No | Source MAC address (`aa:bb:cc:dd:ee:ff`) |
| `dst_mac` | `string` | No | Destination MAC address |
| `dscp_match` | `integer` | No | Match DSCP value (0-63, omit = any) |
| `dscp_mark` | `integer` | No | Rewrite the DSCP of packets this rule passes (0-63). Applied by `allow` and `log` rules, ECN bits kept; the rule is always evaluated in the linear scan |
| `state` | `[string]` | No | Conntrack state filter: `new`, `established`, `related`, `invalid`, `syn_sent`, `syn_recv`, `fin_wait`, `close_wait`, `time_wait` |
| `src_alias` | `string` | No | Named IP alias for source (ignored if `src_ip` is also set) |
| `dst_alias` | `string` | No | Named IP alias for destination (ignored if `dst_ip` is also set) |
| `src_port_alias` | `string` | No | Named port alias for source (ignored if `src_port` is also set) |
| `dst_port_alias` | `string` | No | Named port alias for destination (ignored if `dst_port` is also set) |
| `src_mac_alias` | `string` | No | Named MAC alias for source (ignored if `src_mac` is also set) |
| `dst_mac_alias` | `string` | No | Named MAC alias for destination (ignored if `dst_mac` is also set) |
| `schedule` | `string` | No | Time-based schedule name |
| `max_states` | `integer` | No | Per-rule concurrent connection state limit |
| `interfaces` | `[string]` | No | Restrict the rule to [interface groups](interface-groups.md), `!` inverting one; a bare interface name is refused |
| `tenant_id` | `integer` | No | Tenant this rule belongs to. `0` (the default) is global: the rule applies to traffic from every tenant. A non-zero value makes the kernel skip the rule for traffic it resolves to any other tenant. An agent without tenant attribution resolves every packet to `0`, so leave it unset there |

A rule scoped to a tenant is evaluated in the linear rule scan rather than the
exact-tuple fast path, since a hash lookup keyed on the tuple alone would serve
its verdict to the tenants the scope excludes. The cost is the same as for a
rule restricted to an interface group.

An alias reference is bound to what the alias holds when the rules are
installed: static aliases expand into one kernel rule per member, runtime
aliases back a kernel IP set the rule matches against, and an alias that
resolves to nothing drops its rule instead of widening it. See
[Aliases](../features/aliases.md#how-a-rule-reference-reaches-the-kernel).

### Shadow mode

A rule written with `mode: shadow` is loaded into the kernel beside the rules
in force and takes no part in the verdict. Every packet the firewall decides
is also matched against the shadow rules, and the kernel counts, per shadow
rule, how many packets and flows it matched and how many of them the rules in
force decided otherwise: a shadow `deny` matching traffic that was let
through, or a shadow `allow` matching traffic that was dropped. It keeps the
most recent flows each rule matched, with what the rules in force did to them,
so a reader sees which conversations a rule would have cut before it cuts one.

```yaml
firewall:
  default_policy: pass
  rules:
    - id: tighten-ssh
      priority: 5
      action: deny
      protocol: tcp
      dst_port: "22"
      src_ip: 0.0.0.0/0
      mode: shadow
```

The reading is `ebpfsentinel-agent firewall shadow`, or
`GET /api/v1/firewall/shadow`. Promoting the rule is changing `mode` to
`enforce` (or removing the line) and reloading.

What the counters do and do not say:

- They restart whenever the set of shadow rules changes, and the reading says
  since when it counts. A reload that leaves the shadow rules as they were
  keeps them.
- At most **64 shadow rules per address family** are counted. A rule past
  that is accepted, listed as not installed, and counts nothing.
- A disabled rule, or one outside its schedule, is not installed and counts
  nothing.
- The flow count is a floor: the flow table is bounded, and a flow it has
  forgotten is counted again when it comes back.
- A packet no rule decided is not counted: one that could not be parsed,
  one whose source sits in the overload list of a per-source state limit,
  and one an earlier program (rate limiting, DDoS) dropped before the
  firewall saw it.
- A shadow rule may not mark DSCP, cap states, name a workload or be a
  system rule: each of those acts on traffic, and a shadow rule acts on none.

### Anti-Lockout

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `true` | Enable anti-lockout protection |
| `interfaces` | `[string]` | `[]` | Management interfaces (e.g., `["eth0"]`), each one of `agent.interfaces`; empty = all interfaces |
| `ports` | `[integer]` | `[22]` | Management TCP ports kept reachable besides the agent's own API ports; `0` is refused |

Anti-lockout rules are injected at priority 0 (highest precedence) and marked as `system: true`. They cannot be deleted via the API. They are installed from the first rule load at startup and rebuilt from this section on every configuration reload, so a changed port list takes effect without a restart. `agent.http_port` and `agent.grpc_port` are always added to the list, so an agent moved off the default ports keeps its own API reachable without the list being edited to follow it; `ports` names what else to keep open, such as SSH. Each port gets two rules, `anti-lockout-<port>` for IPv4 and `anti-lockout-<port>-v6` for IPv6 (`anti-lockout-<interface>-<port>` and its `-v6` twin when `interfaces` is set), so the port stays reachable over both families.

While the deny-all posture is in force, anti-lockout stays on whatever `enabled` says; the configured value applies again when the posture is lifted. A configuration reload during the posture does not reopen the node: the new port list is installed at once, while the new rules and mode are checked, kept, and applied when the posture is lifted.

### Scrub (Packet Normalization)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable packet normalization |
| `min_ttl` | `integer` | `0` | Raise TTL to this minimum value (IPv4, 0 = no change) |
| `min_hop_limit` | `integer` | `0` | Raise hop limit to this minimum value (IPv6, 0 = no change) |
| `max_mss` | `integer` | `0` | Clamp TCP MSS on SYN packets (IPv4/IPv6, 0 = no clamp) |
| `clear_df` | `bool` | `false` | Clear the Don't Fragment flag (IPv4 only) |
| `random_ip_id` | `bool` | `false` | Randomize IP identification field (IPv4 only); fragments keep theirs, so their datagram still reassembles |
| `scrub_tcp_flags` | `bool` | `false` | Clear the TCP reserved and NS bits; CWR/ECE are kept on every segment |
| `strip_ecn` | `bool` | `false` | Clear ECN bits in IPv4 TOS / IPv6 Traffic Class |
| `normalize_tos` | `bool` | `false` | Force TOS/DSCP to a configured value |
| `tos_value` | `integer` | `0` | TOS/DSCP value to set (0-255, used with `normalize_tos`) |
| `strip_tcp_timestamps` | `bool` | `false` | Remove the TCP timestamp option (kind=8) from the handshake (SYN, SYN+ACK) for anti-fingerprinting |
| `drop_fragments` | `bool` | `false` | Drop IPv4 fragments (MF flag set or non-zero fragment offset). Closes a classic inspection-evasion vector at the cost of breaking legitimate fragmented traffic |

Scrub runs as a TC program (`tc-scrub`) after XDP processing. IPv4 uses `bpf_l3_csum_replace` for header checksum updates; IPv6 has no header checksum so hop limit changes require no checksum update.

## Limits

- Maximum **65,536 rules** in a configuration
- Of those, at most **4096 per address family** may need the linear scan: a rule on one TCP or UDP destination port, an exact IPv4 five-tuple or a CIDR alone does not count against it. A reload past it is refused whole, the rules in force stay
- A rule naming no address (no `src_ip`, `dst_ip` or alias) matches both families, so it is held once per family, and where it needs the scan it counts against both limits
- CIDR-only rules use LPM trie maps (O(log n) lookup)
- Rules with port/protocol/VLAN/flags/ICMP/MAC/DSCP are evaluated in priority order (linear scan)
- Maximum 65536 per-source state counters
- TCP flags matching requires `protocol: tcp`
- ICMP type/code matching requires `protocol: icmp`

## Examples

### Drop-by-default with stateful rules

```yaml
firewall:
  default_policy: drop
  anti_lockout:
    enabled: true
    interfaces: ["eth0"]
    ports: [22, 8080]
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
      icmp_code: 0
    - id: log-all
      priority: 1000
      action: log
```

### IPv6 with NDP

```yaml
firewall:
  default_policy: drop
  rules:
    - id: allow-ipv6-web
      priority: 10
      action: allow
      protocol: tcp
      src_ip: "2001:db8::/32"
      dst_port: "80-443"
    - id: allow-ndp-solicitation
      priority: 20
      action: allow
      protocol: icmp
      icmp_type: 135
    - id: allow-ndp-advertisement
      priority: 21
      action: allow
      protocol: icmp
      icmp_type: 136
```

### MAC address filtering

```yaml
firewall:
  rules:
    - id: block-rogue-device
      priority: 5
      action: deny
      src_mac: "aa:bb:cc:dd:ee:ff"
    - id: allow-trusted-server
      priority: 10
      action: allow
      dst_mac: "00:11:22:33:44:55"
      protocol: tcp
      dst_port: "80-443"
```

### IP negation (block RFC1918 on WAN)

```yaml
firewall:
  rules:
    - id: block-private-on-wan
      priority: 5
      action: deny
      src_ip: "10.0.0.0/8"
      negate_source: true
      scope: eth0
```

### DSCP / QoS marking

```yaml
firewall:
  rules:
    - id: voip-priority
      priority: 10
      action: allow
      protocol: udp
      dst_port: "5060-5061"
      dscp_match: 46
      dscp_mark: 46
```

### VLAN-based isolation

```yaml
firewall:
  default_policy: pass
  rules:
    - id: allow-mgmt-vlan
      priority: 5
      action: allow
      vlan_id: 100
      protocol: tcp
      dst_port: 22
    - id: isolate-guest
      priority: 10
      action: deny
      vlan_id: 200
      dst_ip: "10.0.0.0/8"
```

### Aliases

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

### Scheduled rules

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
      max_states: 1000
```

A rule with a schedule is installed only while one of the schedule's entries
is active: on one of its `days` (`mon` to `sun`, or the full English name),
from the start of `time` up to, not including, its end. The agent refuses a
configuration, at startup and on reload, where:

- a rule names a schedule that `schedules` does not declare;
- a schedule has no entry, or an entry has no day;
- a day is not one of the names above;
- `time` is not `HH:MM-HH:MM`, or does not end after it starts. A window
  crossing midnight is written as two entries, one each side of it.

A refused reload keeps the rules already running.

### Policy routing (multi-WAN)

Multi-WAN gateway selection is configured in the dedicated [`routing`](routing.md)
section (gateways, health checks, and GeoIP preference) - there is no per-firewall-rule
`route_to` field. The firewall and the policy router are independent: the firewall
filters, the router picks the egress gateway.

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

### Packet normalization

```yaml
firewall:
  scrub:
    enabled: true
    max_mss: 1440
    min_ttl: 64
    min_hop_limit: 64
    clear_df: true
    random_ip_id: true
```
