# Load Balancer Configuration

The `loadbalancer` section configures L4 (TCP/UDP/TLS passthrough) load balancing services with backend pools, health checks, and balancing algorithms.

## Reference

```yaml
loadbalancer:
  enabled: true                          # Enable/disable load balancer
  max_maglev_services: 8                 # Optional: Maglev rings reserved at start (1-256)
  max_backends: 1024                     # Optional: backend slots reserved at start (1-65536)
  max_flows: 65536                       # Optional: connections tracked at once (1-16777216)
  services:
    - id: "service-id"                   # Unique service identifier (max 64 chars)
      name: "human-readable-name"        # Display name
      protocol: "tcp"                    # tcp, udp, or tls_passthrough
      listen_addr: "192.0.2.10"          # Optional: answer on this address only (IPv4 or IPv6)
      listen_port: 443                   # Frontend port
      algorithm: "round_robin"           # round_robin, weighted, ip_hash, least_conn, maglev
      mode: "dnat"                       # dnat (default) or l2dsr
      enabled: true                      # Administrative enable flag
      backends:
        - id: "backend-id"               # Unique backend identifier within service
          addr: "10.0.1.10"              # Backend IP (IPv4 or IPv6)
          port: 443                      # Backend port
          weight: 1                      # Traffic weight (higher = more traffic)
          enabled: true                  # Administrative enable flag
          same_segment: false            # required true for every backend of an l2dsr service
      health_check:                      # Optional health probe (probes each backend's addr:port)
        protocol: "tcp"                  # tcp or icmp
        interval_secs: 10                # Probe interval
        timeout_secs: 5                  # Probe timeout
        unhealthy_threshold: 3           # Failures before marking unhealthy (alias: failure_threshold)
        healthy_threshold: 3             # Successes before marking healthy (alias: recovery_threshold)
```

## Fields

### Top-Level

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable load balancer |
| `services` | `[LbService]` | `[]` | List of load balancer service definitions |
| `max_maglev_services` | `integer` | derived | Maglev rings the kernel table reserves, 1 to 256. Unset, it is the number of enabled `maglev` services the file lists, with a floor of 1. Each ring is 128 KiB, so this is the one capacity worth setting when Maglev services are added through the API rather than the file. Applies at the next agent start |
| `max_backends` | `integer` | derived | Backend slots the backend and backend-MAC tables reserve, 1 to 65,536. Unset, it is the backends the file lists across every service, with a floor of 256 so one full service always fits. Applies at the next agent start |
| `max_flows` | `integer` | `65536` | Connections the flow table keeps on their backend at once, 1 to 16,777,216. Past it the connection idle the longest is forgotten and balanced again when it next sends. The same capacity sizes the table that puts DNAT replies back in the service's name. Both are allocated whole at start, about 120 bytes of keys and values per flow plus the kernel's per-entry overhead. Applies at the next agent start |

The kernel tables are created once, when the agent starts. A service added through the API or a configuration reload that needs more Maglev rings or backend slots than were reserved is refused with an error naming the key to raise, and the running services stay as they were. With the load balancer off, its program is not loaded and the tables do not exist.

### LbService

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique service identifier (max 256 characters) |
| `name` | `string` | Yes | Human-readable service name |
| `protocol` | `string` | No | `tcp` (default), `udp`, or `tls_passthrough` |
| `listen_addr` | `string` | No | Destination address the service answers on, IPv4 or IPv6. This is how a virtual address is served: the data plane matches the exact address first, then a service carrying no `listen_addr` on the same port, so two services can share one port at two addresses and a service bound to an address never captures traffic sent to the node itself. Omitted, the service answers on every address on its port. |
| `listen_port` | `integer` | Yes | Frontend port to listen on (1-65535) |
| `algorithm` | `string` | No | `round_robin` (default), `weighted`, `ip_hash`, `least_conn`, `maglev` |
| `mode` | `string` | No | Forwarding mode: `dnat` (default) or `l2dsr`. Aliases for `l2dsr`: `l2_dsr`, `dsr`. With `l2dsr`, every backend must set `same_segment: true` or config is rejected. |
| `enabled` | `bool` | No | Enable/disable this service (default: `true`) |
| `backends` | `[LbBackend]` | Yes | At least one backend required, at most 256 |
| `health_check` | `LbHealthCheck` | No | Optional backend health probe |

Two services with the same protocol, `listen_addr` and `listen_port` are refused at load, because the data plane holds one service per key and the later would silently replace the earlier. `tcp` and `tls_passthrough` are one protocol on the wire, so they conflict with each other; a service carrying no `listen_addr` and one carrying an address on the same port do not.

### LbBackend

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique backend identifier within the service |
| `addr` | `string` | Yes | Backend IP address (IPv4 or IPv6) |
| `port` | `integer` | Yes | Backend port (1-65535) |
| `weight` | `integer` | No | Traffic weight, must be > 0 (default: `1`) |
| `enabled` | `bool` | No | Enable/disable this backend (default: `true`) |
| `same_segment` | `bool` | No | Backend is on the same L2 segment as the load balancer (default: `false`). Must be `true` for every backend of an `l2dsr` service. Ignored in `dnat` mode. |

### LbHealthCheck

The probe targets each backend's own `addr:port` - there is no separate target field.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `protocol` | `string` | `tcp` | `tcp` (connect to the backend's port) or `icmp` (one echo request to the backend's address, sent by the warden under a rootless agent) |
| `interval_secs` | `integer` | `10` | Seconds between probes, must be > 0 |
| `timeout_secs` | `integer` | `5` | Seconds before probe timeout, must be > 0 and must not exceed `interval_secs` |
| `unhealthy_threshold` | `integer` | `3` | Consecutive failures before marking unhealthy, must be > 0 (alias: `failure_threshold`) |
| `healthy_threshold` | `integer` | `3` | Consecutive successes before marking healthy, must be > 0 (alias: `recovery_threshold`) |

Every enabled backend of the service is probed on the interval configured
here. A backend that fails `unhealthy_threshold` probes in a row leaves the
balancing set - in userspace and in the eBPF backend map - and rejoins it
after `healthy_threshold` successes in a row. Omit the whole `health_check`
block and the service's backends are never probed; they stay in the
balancing set until an operator disables them.

The probe loop reads the services afresh every second, so a service added or
removed at run time is picked up or dropped without a restart. A service
created through `POST /api/v1/lb/services` takes the same probe in a
`health_check` object, with the API's names for the thresholds:

```json
"health_check": {
  "protocol": "tcp",
  "interval_secs": 10,
  "timeout_secs": 5,
  "failure_threshold": 3,
  "recovery_threshold": 3
}
```

Every field has the default shown, so `"health_check": {}` probes over TCP
every 10 seconds. The API refuses what the file refuses: a protocol other than
`tcp` or `icmp`, a zero value, a timeout longer than the interval.

## Limits

- Maximum **64 services**
- Each service must have at least **1 backend**
- An explicit `max_maglev_services` or `max_backends` must hold at least the Maglev services or backends the file lists
- `max_flows` must be between 1 and 16,777,216
- Service and backend IDs: max **64 characters**, must not be empty
- Backend weight must be **> 0**
- Listen port must be **> 0**
- An `l2dsr` service requires **every backend** to set `same_segment: true`
- A `health_check` block requires a known `protocol`, non-zero intervals and thresholds, and `timeout_secs` no larger than `interval_secs`

## Forwarding mode

`mode` selects how the selected backend is reached. It is independent of the balancing algorithm.

- **`dnat`** (default) - destination IP/port rewritten to the backend; L3/L4 checksums recomputed. Works across L3 boundaries. Backend replies must route back through this node, which rewrites their source to the service address and port.
- **`l2dsr`** - Direct Server Return: only the Ethernet header is rewritten, destination to the backend's resolved MAC and source to this node's interface MAC; destination IP stays the VIP and checksums are not recomputed. Backends reply directly to the client. Requires all backends on the same L2 segment (`same_segment: true`); backend MACs are resolved automatically via neighbor/ARP (IPv4) or ND (IPv6). Packets whose backend MAC cannot be resolved fall back to `dnat` automatically.

## Examples

### HTTPS load balancer - TLS passthrough

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-https
      name: web-https
      protocol: tls_passthrough
      listen_port: 443
      algorithm: round_robin
      backends:
        - id: web-1
          addr: "10.0.1.10"
          port: 443
          weight: 1
        - id: web-2
          addr: "10.0.1.11"
          port: 443
          weight: 1
        - id: web-3
          addr: "10.0.1.12"
          port: 443
          weight: 2
      health_check:
        protocol: tcp
        interval_secs: 10
        timeout_secs: 5
        unhealthy_threshold: 3
        healthy_threshold: 3
```

### DNS cluster - UDP round-robin

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-dns
      name: dns-cluster
      protocol: udp
      listen_port: 53
      algorithm: round_robin
      backends:
        - id: dns-1
          addr: "10.0.2.10"
          port: 53
        - id: dns-2
          addr: "10.0.2.11"
          port: 53
```

### Database pool - TCP least-connections

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-db
      name: postgres-cluster
      protocol: tcp
      listen_port: 5432
      algorithm: least_conn
      backends:
        - id: db-primary
          addr: "10.0.3.10"
          port: 5432
          weight: 3
        - id: db-replica-1
          addr: "10.0.3.11"
          port: 5432
          weight: 1
        - id: db-replica-2
          addr: "10.0.3.12"
          port: 5432
          weight: 1
      health_check:
        protocol: tcp
        interval_secs: 5
        timeout_secs: 3
        unhealthy_threshold: 2
        healthy_threshold: 2
```

### Sticky sessions - IP hash

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-app
      name: app-sticky
      protocol: tcp
      listen_port: 8080
      algorithm: ip_hash
      backends:
        - id: app-1
          addr: "10.0.4.10"
          port: 8080
        - id: app-2
          addr: "10.0.4.11"
          port: 8080
```

### L2 Direct Server Return

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-dsr
      name: web-dsr
      protocol: tcp
      listen_port: 80
      algorithm: maglev
      mode: l2dsr
      backends:
        - id: web-1
          addr: "10.0.6.10"
          port: 80
          same_segment: true
        - id: web-2
          addr: "10.0.6.11"
          port: 80
          same_segment: true
```

### Weighted traffic split

```yaml
loadbalancer:
  enabled: true
  services:
    - id: lb-canary
      name: canary-deploy
      protocol: tcp
      listen_port: 80
      algorithm: weighted
      backends:
        - id: stable
          addr: "10.0.5.10"
          port: 80
          weight: 9
        - id: canary
          addr: "10.0.5.11"
          port: 80
          weight: 1
```

## L2 VIP announcer

The optional `loadbalancer.announce` block makes this node claim one or
more virtual IPs (VIPs) on a flat L2 segment by answering ARP, and emit
gratuitous ARP on failover. See the
[L2 VIP announcer feature page](../features/loadbalancer.md#l2-vip-announcer)
for the design and split-brain guarantees.

```yaml
loadbalancer:
  enabled: true
  services: []
  announce:
    role: primary          # primary | standby | elected | disabled (default: disabled)
    interface: eth0        # NIC whose MAC answers ARP for the VIPs
    vips:
      - name: web-vip      # label used in metrics ({vip="web-vip"})
        addr: "10.0.6.100" # IPv4 VIP to claim while elected speaker
      - name: api-vip
        addr: "10.0.6.101"
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `role` | string | `disabled` | `primary` = always the speaker (answers ARP, emits gratuitous ARP). `standby` = silent until its role is changed. `elected` = silent until an elector grants it the speaker role for a bounded time, and silent again when that grant is not renewed. `disabled` = announcer off. Aliases: `speaker`/`active`, `passive`/`backup`, `off`/`none`. |
| `interface` | string | - | Interface whose NIC MAC is used as the ARP `sha`. Required unless `role: disabled`. |
| `vips` | list | `[]` | VIPs to announce. Required unless `role: disabled`. |
| `vips[].name` | string | - | Unique label, surfaced as the `{vip}` metric label. |
| `vips[].addr` | string | - | Unique IPv4 address. IPv6 entries are ignored (ARP is IPv4-only). |

Only a speaker ever populates the kernel `VIP_SET`; `standby` and
`disabled` nodes stay completely silent, so a misconfigured pair cannot both
answer ARP. With fixed roles, promotion is config-driven: change `role` to
`primary` on the surviving node and reload.

The ARP responder that answers requests for a VIP is reached only as a tail
call of the firewall's XDP program, so it runs only with `firewall.enabled:
true`. With the firewall off, or when the responder fails to load, the
announce policy still applies: the speaker sends gratuitous ARP on takeover
and exports its VIPs over BGP, but answers no ARP request. The program status
`xdp_vip_announcer` then reads `0`, and `GET /api/v1/lb/vips` returns
`arp_responder: false` with the reason in `arp_responder_reason`.

### Elected speaker

With `role: elected` every node carries the same block and none of them
answers until it is granted the role through
[`POST /api/v1/lb/vips/grant`](../api-reference/rest-api.md#post-apiv1lbvipsgrant)
with a number of seconds, at most 300. The grant is counted on the node's
own clock: the agent checks it every second and falls silent when it runs
out, without hearing from anybody. A grant of `0` releases the role at once.
A reload that keeps the role `elected` keeps the grant; any other role drops
it.

The Kubernetes operator is the elector. Only the replica holding the
operator's lease grants anything, so there is exactly one elector, and for
each `LoadBalancerConfig` whose `vipAnnounce.role` is `elected` it:

- renews the current speaker every 2 seconds with a 30-second grant, for as
  long as that agent answers;
- records the speaker in a `Lease` named `<policy>-vip-speaker` beside the
  policy and owned by it, so a replica taking over the lead keeps the speaker
  already chosen rather than picking another;
- when the speaker stops answering, grants nobody until 30 seconds after its
  last renewal, the instant its own grant lapses, and then grants the first
  selected agent (by node, then pod name) that accepts. That fence is what
  keeps two nodes from answering for one address.

What a failover costs:

| Event | Addresses unanswered |
|-------|----------------------|
| Speaker node lost, network cut or agent stopped | Up to 32 seconds: the 30-second grant plus one 2-second pass. |
| Operator leader lost | None. The standby replica takes the operator's lease within 17 seconds (15-second lease, 2-second retry) and renews the recorded speaker before its 30-second grant lapses. |
| Operator leader and speaker lost together | Up to 32 seconds after the speaker's last renewal, as above. |
| Every operator replica gone | The speaker keeps answering for up to 30 seconds, then falls silent until an operator is back. |

The operator writes the outcome to the policy's `status.speaker`: `Speaking`
with the pod, node and the time it took the role, `Fenced` with the previous
pod and the time its grant lapses, or `Unelected` when no selected agent took
the grant.

### BGP announcement

Where the VIPs have to reach a routed network rather than one L2 segment,
the same `announce` block can also announce them over BGP. The agent
implements no BGP itself: it drives [BIRD 2](https://bird.network.cz/), a
routing daemon run beside it, by writing BIRD's whole configuration to a file
and asking it to load that file over its control socket, then reading the
sessions back from the same socket. BIRD rather than a stack of our own,
because a BGP implementation is a multi-year commitment and an attack
surface, and BIRD is what the routers it peers with are already tested
against.

```yaml
loadbalancer:
  announce:
    role: elected
    interface: eth0
    vips:
      - name: web-vip
        addr: "192.0.2.10"
    bgp:
      enabled: true
      local_asn: 64512
      local_port: 179                   # default; the port BIRD listens on
      router_id: "10.0.0.11"            # optional; BIRD picks one when unset
      socket: /run/bird/bird.ctl        # default
      config_path: /run/bird/ebpfsentinel.conf  # default
      peers:
        - name: tor1                    # {peer} metric label
          address: "10.0.0.1"
          asn: 64513
          port: 179                     # default
          hold_time: 90                 # default; 0, or 3 and above
          password_file: /etc/ebpfsentinel/secrets/tor-md5/password  # optional
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `false` | Turns BGP announcement on. Refused with `role: disabled`. |
| `local_asn` | integer | - | Autonomous system of this node. Required when enabled. |
| `local_port` | integer | `179` | Port BIRD listens on. The sessions it opens still reach each peer on `peers[].port`; set another port where something else on the node already listens on 179, such as Calico in BGP mode, or BIRD cannot open its listening socket and every session stays down with `No listening socket`. |
| `router_id` | string | - | IPv4 router ID. Unset lets BIRD derive one from the node's addresses. |
| `socket` | string | `/run/bird/bird.ctl` | BIRD control socket. The agent must be allowed to connect to it. |
| `config_path` | string | `/run/bird/ebpfsentinel.conf` | File the agent writes BIRD's configuration to, mode `0600`. BIRD must be able to read it. |
| `peers` | list | `[]` | One to 16 neighbours. |
| `peers[].name` | string | - | 1 to 32 lowercase letters, digits or underscores, unique. |
| `peers[].address` | string | - | Neighbour address, IPv4 or IPv6, unique. |
| `peers[].asn` | integer | - | Neighbour autonomous system. |
| `peers[].port` | integer | `179` | Neighbour port. |
| `peers[].hold_time` | integer | `90` | Hold time in seconds: `0`, or `3` and above. |
| `peers[].password_file` | string | - | File holding the TCP MD5 password, read at load and never written into a log or an API answer. 1 to 80 printable characters, no quote or backslash. |

What the agent asks of BIRD:

- **Sessions on every node, routes only from the speaker.** Every node
  carrying the block holds its sessions up, and only the node that answers
  for the VIPs (`primary`, or `elected` while it holds a grant) exports a
  route for them, a `/32` or `/128` per VIP. A `standby` node, or an
  `elected` one whose grant lapsed, withdraws its routes on the same pass
  that silences ARP, so two nodes never announce one address and a takeover
  is a route appearing on a session that is already established. IPv6 VIPs
  are announced over BGP even though ARP ignores them.
- **Nothing imported.** Every session is `import none`: BIRD learns no
  route from a peer and installs nothing in the node's kernel table.
- **Supervision.** Every 5 seconds the agent reads the sessions back. A BIRD
  that restarted on its base configuration has lost the peers, and the agent
  pushes its configuration again. A daemon it cannot reach is reported as an
  error and retried on the next pass.

BIRD needs a base configuration to start on, and that is all it needs: the
agent replaces it on the first push.

```text
log stderr all;
protocol device {}
```

Run BIRD with `bird -f -c <base> -s /run/bird/bird.ctl -u <agent uid> -g <agent gid>`.
It binds `local_port` as root and then drops to the agent's user, which is
what makes the socket one the agent may dial and the configuration file one
BIRD may read. No BIRD image is published under this project's name: use the
one your estate already trusts. Under the Kubernetes operator, name it in
`bgpDaemon` on the agent resource and the operator runs it beside the agent
(see the [operator page](../features/enterprise/kubernetes-operator.md#bgp-announcement)).

In a container, the agent reaches BIRD through the directory holding both
defaults, `/run/bird`:

- **Compose**: `dist/compose.yaml` carries `/run/bird:/run/bird` commented out
  on the `agent` service. Uncomment it and run BIRD on the host with
  `-u 65534 -g 65534`, the agent's uid there, in a `/run/bird` owned by that
  uid, so the agent may create its file beside the socket.
- **Helm chart**: set `daemonset.bgpDaemon.repository` and `tag` to a BIRD 2
  image. The pod then runs it as a sidecar on the base configuration above,
  dropping to the agent's uid and sharing `/run/bird` with the agent through a
  volume of the pod's own. The sidecar keeps `NET_ADMIN`, `NET_RAW` and
  `NET_BROADCAST`, so the chart lists it among what a `baseline` or
  `restricted` Pod Security Admission level forbids.

The sessions are read through
[`GET /api/v1/lb/vips/bgp`](../api-reference/rest-api.md#get-apiv1lbvipsbgp),
`ebpfsentinel-agent lb bgp`, and the
`ebpfsentinel_lb_vip_bgp_session_established{peer}` gauge (`1` while the
session is established).

## Services of type LoadBalancer

Under the Kubernetes operator, a `LoadBalancerConfig` can also hand out
addresses to `Service` objects of type `LoadBalancer`, and the agents it
selects then serve those addresses on the XDP datapath. Pools are declared on
the policy:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: LoadBalancerConfig
metadata:
  name: edge
  namespace: ebpfsentinel
spec:
  target:
    all: true
  vipAnnounce:
    role: elected
    interface: eth0
  addressPools:
    - name: public
      addresses:
        - 192.0.2.32/28                  # a CIDR, with no host bits set
        - 198.51.100.10-198.51.100.19    # a range of one family
    - name: internal
      addresses:
        - 10.96.200.0/24
      namespaces: [payments]             # empty or omitted: every namespace
      autoAssign: false                  # only given to a Service naming it or an address in it
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | `string` | - | Pool name a Service selects with the `ebpfsentinel.io/address-pool` annotation. Unique across every policy the operator watches. |
| `addresses` | `[string]` | - | CIDRs, ranges `first-last` and single addresses, IPv4 or IPv6. |
| `namespaces` | `[string]` | `[]` | Namespaces whose Services may take an address here. Empty admits every namespace. |
| `autoAssign` | `bool` | `true` | Whether a Service naming no pool and no address may be given one from here. |

A pool whose name an earlier pool already took, one overlapping an earlier
pool's addresses, or one with an entry that does not parse is refused whole,
and the policy's `status.addressPools[].refused` says why. Policies are read
in namespace then name order, so "earlier" is the same on every pass. A
policy with `enabled: false` offers none of its pools.

### Which Services are served

The operator serves a Service of type `LoadBalancer` whose
`spec.loadBalancerClass` is `ebpfsentinel.io/xdp`. A Service naming no class
is left to whatever else serves the cluster, unless the chart value
`serviceLoadBalancer.claimUnclassed` is `true`. `serviceLoadBalancer.enabled:
false` turns the whole allocator off.

| Annotation | Effect |
|------------|--------|
| `ebpfsentinel.io/address-pool` | Take the address from this pool only. |
| `ebpfsentinel.io/load-balancer-ip` | Take this address. `spec.loadBalancerIP` is read the same way. The address may come from a pool with `autoAssign: false`. |
| `ebpfsentinel.io/allow-shared-ip` | Services carrying the same value may share one address, as long as no two of them expose the same port and protocol. |

The address is of the Service's first family, `spec.ipFamilies[0]`, IPv4 when
unset. An address once given is kept for as long as the Service asks for
nothing else and its pool still admits it: Services that already hold an
address keep it first, then the others are served in the order they were
created, each the lowest free address of the first pool that has one.

The operator writes the address into `status.loadBalancer.ingress` with
`ipMode: VIP`, and records the allocation (the address, each TCP and UDP
port, and the ready endpoints behind it from the Service's EndpointSlices) in
the policy's `status.addressPools`. The agents' configuration is rendered
from that record, so every allocated port becomes a service listening on the
address with Maglev and DNAT, and the address joins `vipAnnounce.vips` when
the policy announces. A port with no ready endpoint is left out until one is
ready, because an agent refuses a service with no backend.

### Conditions and events

Every Service the operator serves carries the condition
`ebpfsentinel.io/AddressAllocated`. A Service the pools cannot serve keeps an
empty ingress, the condition `False` and a warning event when the reason first
appears; it is never left pending without saying why.

| Status | Reason | Meaning |
|--------|--------|---------|
| `True` | `Allocated` | The address is served. |
| `True` | `EndpointsCapped` | A port has more than 256 ready endpoints; the first 256 are served. |
| `True` | `PortsUnsupported` | A port is neither TCP nor UDP (SCTP) and is not served; the others are. |
| `False` | `PoolExhausted` | Every address of the Service's family in its pools is held. |
| `False` | `NoPool` | No accepted pool admits the namespace, holds the requested address, or carries the Service's family. |
| `False` | `AddressInUse` | The requested address is held by a Service it may not share with. |
| `False` | `InvalidAddress` | The requested address does not parse. |
| `False` | `AgentCeiling` | The policy already carries the 64 services or the 256 addresses an agent serves; each port counts as one service. |

An agent serves at most 64 services, 256 backends per service and 256
announced addresses, and refuses a whole document above any of them. The
operator counts what the policy declares itself against those ceilings
before it allocates, so a Service past them is reported here rather than
taking every other Service of the policy down with it.

### Release

A Service given an address carries the finalizer `ebpfsentinel.io/load-balancer`.
When it is deleted, changes type or class, or the allocator is turned off,
the operator first removes the allocation from the policy's record, which
withdraws the address from the agents, then clears the ingress and its
condition, and only then removes the finalizer. The address is free for the
next Service on the same pass.

Only the replica holding the operator's lease allocates, so two replicas
never give one address twice.

### Runtime control surface

Both the REST API and the CLI expose live read/write access to this block;
applied changes go through the same validation + hot-reload path as a YAML
reload (Maglev tables are re-generated and bindings re-registered under
the per-domain reload lock).

- REST: [`GET /api/v1/lb/vips`, `POST /api/v1/lb/vips`](../api-reference/rest-api.md#get-apiv1lbvips)
- REST: [`GET /api/v1/lb/vips/bgp`](../api-reference/rest-api.md#get-apiv1lbvipsbgp)
- CLI: [`ebpfsentinel-agent lb vips`, `lb announce --json`, `lb bgp`](../cli-reference/index.md#lb)
