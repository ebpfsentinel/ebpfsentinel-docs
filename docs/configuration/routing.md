# Policy Routing Configuration

Multi-WAN gateway management with health checks and automatic default-route failover, and policies sending chosen traffic through a named gateway or table. See [Policy Routing](../features/routing.md) for the feature overview.

## Configuration

```yaml
routing:
  enabled: false
  gateways:
    - id: 1
      name: wan1
      interface: eth0
      gateway_ip: "192.168.1.1"
      priority: 10
      health_check:
        target: "8.8.8.8"
        protocol: icmp
        interval_secs: 10
        timeout_secs: 5
        failure_threshold: 3
        recovery_threshold: 2

    - id: 2
      name: wan2
      interface: eth1
      gateway_ip: "192.168.2.1"
      priority: 20
      health_check:
        target: "1.1.1.1"
        protocol: "tcp:443"
        interval_secs: 15
```

Gateway names and ids must be unique, `gateway_ip` must be an IPv4 next hop, and `protocol` must be `icmp` or `tcp:<port>`. The agent refuses to start on any of these rather than degrading silently, because the values are written straight into the host routing table.

## Reference

### Core

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `false` | Enable policy routing |
| `gateways` | list | `[]` | Gateway definitions |
| `policies` | list | `[]` | Routing policies, at most 256 |

### Gateway Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | u8 | - | Unique gateway ID (0-255) |
| `name` | string | - | Human-readable name |
| `interface` | string | - | Network interface |
| `gateway_ip` | string | - | Next-hop IP address |
| `priority` | u32 | `100` | Selection priority (lower = preferred) |
| `enabled` | bool | `true` | Enable/disable without removing |
| `health_check` | object | - | Optional health probe |

### Health Check Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `target` | string | Required | IP or hostname to probe |
| `protocol` | string | `icmp` | `icmp` or `tcp:<port>` (e.g., `tcp:443`) |
| `interval_secs` | u32 | `10` | Seconds between probes |
| `timeout_secs` | u32 | `5` | Probe timeout |
| `failure_threshold` | u32 | `3` | Consecutive failures before marking gateway down |
| `recovery_threshold` | u32 | `2` | Consecutive successes before marking gateway healthy |

### Policy Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | string | Required | Unique policy name |
| `priority` | u32 | `100` | Order the policies are consulted in, `0` to `9999`, lower first |
| `match` | object | Required | What the policy selects; at least one selector |
| `gateway` | u8 | - | Gateway id the selected traffic leaves through |
| `table` | u32 | - | Routing table the selected traffic is looked up in, instead of a gateway |
| `enabled` | bool | `true` | Keep the policy configured without writing it |

Exactly one of `gateway` and `table` is set. A table may not be one the kernel reserves (`0`, `253`, `254`, `255`) nor one of the agent's gateway tables (`2000` to `2255`).

### Match Fields

Every selector given must match; the ones left out match anything.

| Field | Type | Description |
|-------|------|-------------|
| `source` | string | Source IPv4 prefix, `a.b.c.d/n` (a bare address is a `/32`) |
| `zone` | string | Zone the traffic arrives from: one rule per interface the zone lists in `zones.zones` |
| `fwmark` | u32 | Firewall mark, non-zero |
| `dscp` | u8 | DSCP code point, `0` to `63` |

## Examples

### Simple Failover

Two WAN links with automatic failover:

```yaml
routing:
  enabled: true
  gateways:
    - id: 1
      name: primary
      interface: eth0
      gateway_ip: "10.0.0.1"
      priority: 10
      health_check:
        target: "8.8.8.8"

    - id: 2
      name: backup
      interface: eth1
      gateway_ip: "10.1.0.1"
      priority: 20
      health_check:
        target: "1.1.1.1"
```

When `primary` fails 3 consecutive health checks, the agent rewrites the default route through `backup`. When `primary` recovers (2 consecutive successes), the route goes back.

Rewriting the routing table is a `CAP_NET_ADMIN` operation: a rootless agent proxies it through its warden, so failover needs no extra capability on the agent itself. The warden replaces the main table's default route and nothing else: a request for any other destination or table is refused, so the agent cannot steer one address or one network elsewhere through it.

### Backup Link Kept Out of Service

A metered link that should only carry traffic when everything else is down is just the highest priority value:

```yaml
routing:
  enabled: true
  gateways:
    - id: 1
      name: fiber
      interface: eth0
      gateway_ip: "10.0.0.1"
      priority: 10
      health_check:
        target: "8.8.8.8"

    - id: 2
      name: lte
      interface: wwan0
      gateway_ip: "10.2.0.1"
      priority: 200
      health_check:
        target: "1.1.1.1"
        interval_secs: 60
```

A gateway can also be taken out of the rotation without deleting it by setting `enabled: false`; it stays configured and is never elected.

### Split Traffic by Source and by Zone

A branch network and everything arriving from the guest zone leave through the second uplink; the rest follows the elected default route:

```yaml
zones:
  zones:
    - id: guest
      interfaces: [eth3]

routing:
  enabled: true
  gateways:
    - id: 1
      name: fiber
      interface: eth0
      gateway_ip: "10.0.0.1"
      priority: 10
      health_check:
        target: "8.8.8.8"
    - id: 2
      name: cable
      interface: eth1
      gateway_ip: "10.1.0.1"
      priority: 20
      health_check:
        target: "1.1.1.1"
  policies:
    - id: branch
      priority: 10
      match:
        source: "10.20.0.0/16"
      gateway: 2
    - id: guests
      priority: 20
      match:
        zone: guest
      gateway: 2
    - id: voice
      priority: 30
      match:
        dscp: 46
      table: 100
```

Each policy is written as a kernel routing rule (`ip rule`) at preference `20000 + priority`; a gateway action also gets a table of its own, `2000 + id`, holding a default route through that gateway. While any policy is in force one more rule, at preference `19999`, consults the main table with its default route ignored, so a connected subnet or a more specific route still wins: a policy moves only the traffic that would have taken the default route.

When a gateway fails its health check, or is disabled, the policies sending traffic through it are withdrawn and that traffic follows the elected default route again; they are written back when the gateway recovers. `GET /api/v1/routing/policies` and `ebpfsentinel-agent routing policies` list each policy as `in_force`, `withdrawn` or `disabled`, with the rules it holds and whether the kernel holds the plan listed.

Policies are read from this file and follow a reload; the API does not write them. Policy routing is IPv4, and needs `CAP_NET_ADMIN` on the agent itself: the warden brokers the main table's default route and no rule, so a rootless agent refuses the policies, names why on the capability report (`routing_policies`), and leaves every packet on the elected default route.
