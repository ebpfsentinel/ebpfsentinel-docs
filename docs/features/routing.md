# Policy Routing

> **Edition: OSS** - every tier, the enterprise agent serves it too

eBPFsentinel supports multi-WAN failover: each gateway is probed independently, and the agent installs the best usable gateway as the host default route. Selection is health first, then priority, so a link going down moves traffic to the next path without operator action.

## Gateways

Each gateway represents an outbound network path:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | u8 | - | Unique gateway ID (0-255) |
| `name` | string | - | Human-readable name (e.g., `wan1`) |
| `interface` | string | - | Network interface (e.g., `eth1`) |
| `gateway_ip` | string | - | Next-hop IP address |
| `priority` | u32 | 100 | Lower values preferred |
| `enabled` | bool | true | Enable/disable without removing |
| `health_check` | object | - | Optional health probe configuration |

## Health Checks

Each gateway can have an independent health probe:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `target` | string | Required | IP or hostname to probe |
| `protocol` | string | `icmp` | `icmp` or `tcp:<port>` |
| `interval_secs` | u32 | 10 | Probe interval |
| `timeout_secs` | u32 | 5 | Probe timeout |
| `failure_threshold` | u32 | 3 | Consecutive failures before marking down |
| `recovery_threshold` | u32 | 2 | Consecutive successes before marking healthy |

Each gateway is probed on its own `interval_secs`, and the probe leaves by that gateway's `interface` so it measures that path rather than whichever one the default route currently takes. An `icmp` probe is bound to the interface; a `tcp:<port>` probe is not, so it reports on the elected path and is the wrong choice for a gateway that is not currently carrying traffic. A gateway naming no interface is probed unbound.

An `icmp` probe needs a raw socket, or a ping socket the host's `net.ipv4.ping_group_range` grants, over the host network namespace. A rootless agent in its own user namespace has neither, so it asks its warden to send the echo: the warden sends it out of the gateway's interface and only to the targets the configuration it read at start names, which must then be IP addresses. Integration suite `165-multiwan-link-down.bats` runs the failover and the return on that path.

A gateway added through the API joins the probe rotation without a restart, and one removed leaves it. Under a warden, a gateway or target added that way is refused by the warden until it restarts on a configuration that names it, as its route is.

## Gateway States

| State | Description |
|-------|-------------|
| `healthy` | All probes passing |
| `down` | Failed health checks exceed threshold |

A probe either answers or it does not, and nothing measures how much of the
traffic a gateway is losing, so there is no state between the two: a gateway
carrying loss is healthy until `failure_threshold` consecutive probes fail.

The routing engine automatically fails over to the next-priority healthy gateway when a gateway goes down, and fails back when it recovers.

## What Failover Changes

Electing a gateway is only half the job: the agent then rewrites the host default route (`0.0.0.0/0 via <gateway_ip> dev <interface>` in the main table) so the kernel forwards through the elected path. Writing the routing table needs `CAP_NET_ADMIN`; a rootless agent asks its warden to perform the write instead.

The route is written only when the election changes, and a write that fails (missing capability, unreachable warden, unknown interface) is logged and retried on the next probe. When every gateway is down the last programmed route is left in place - there is no better path to switch to - and a `WAN_ALL_DOWN` alert is raised.

The election is health and priority only; choosing a gateway for part of the traffic is what policies are for.

## Routing Policies

A policy sends the traffic it selects through a named gateway, or looks it up in a named routing table, instead of the elected default route. It selects by source prefix, by the zone the traffic arrives from, by firewall mark, by DSCP, or by several of these at once. Typical uses: a branch network on its own uplink, a guest zone kept off the main link, voice on the link with the lowest latency.

```yaml
routing:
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
```

How it is written:

| What | Where |
|------|-------|
| One kernel rule per policy, one per interface for a zone | `ip rule` at preference `20000 + priority` |
| A gateway's default route | table `2000 + gateway id` |
| The main table's specific routes, kept first | `ip rule` at preference `19999`, `suppress_prefixlength 0` |

The rule at `19999` means a policy moves only the traffic that would have left by the default route: a connected subnet or a more specific route of the main table still wins, so a selected source keeps reaching its own neighbours.

Policies follow the gateways' health. When a gateway is down or disabled, the policies through it are withdrawn and their traffic follows the elected default route; they are written back when the gateway recovers. The agent rewrites its rules only when what they compile into changes.

The kernel's routing rules are the mechanism, not an eBPF program: the rules are evaluated by the kernel's own FIB lookup for both the agent's traffic and the traffic it forwards, and the capability report names the entry `routing_policies` with the fallback in force where it is inactive (every packet on the elected default route). Limits, each stated rather than worked around:

- IPv4 only.
- No selector by process or workload: a workload's traffic is selected by the mark a firewall rule gives it.
- A rootless agent has the warden write the rules, and the warden writes only those the configuration it started with compiles into: every policy and gateway it names, enabled or not, through any gateway's health. A policy added by a reload is refused until the warden policy is derived again (`ebpfsentinel-agent warden-policy`) and the warden restarted, and the capability report says so.
- Policies come from the configuration file and a reload; the API lists them and does not write them.

Integration suite `179-routing-policy-split.bats` splits traffic by source and by zone between two real uplinks on the 3-VM lane and withdraws the policies while their gateway fails its health check.

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/routing/status` | Enabled status and gateway count |
| GET | `/api/v1/routing/gateways` | List gateways with current health status |
| GET | `/api/v1/routing/routes` | Default route currently in effect (empty when no gateway is usable) |
| GET | `/api/v1/routing/policies` | Routing policies, each `in_force`, `withdrawn` or `disabled`, and whether the kernel holds them |
| POST | `/api/v1/routing/gateways` | Add a gateway |
| DELETE | `/api/v1/routing/gateways/{id}` | Remove a gateway |

Gateways created or deleted through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

See [REST API Reference](../api-reference/rest-api.md) for details.
