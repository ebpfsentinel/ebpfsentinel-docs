# Agent Configuration

The `agent` section configures the core agent behavior - network interfaces, API ports, and logging.

## Reference

```yaml
agent:
  interfaces: [eth0]                    # Required under profile: node. Network interfaces to attach eBPF programs to.
  profile: node                         # node or pod (see below). Default: node
  xdp_mode: auto                        # XDP attachment mode: auto, native, generic, offloaded. Default: auto
  bind_address: "127.0.0.1"             # REST API listen address. Default: 127.0.0.1
  allow_unauthenticated_api: false      # Safety override for non-loopback bind with auth disabled. Default: false
  allow_plaintext_api: false            # Safety override for non-loopback bind without TLS. Default: false
  http_port: 8080                       # REST API port. Default: 8080
  grpc_port: 50051                      # gRPC port. Default: 50051
  grpc_reflection: false                # gRPC reflection. Default: false (disabled for security)
  metrics_port: 9090                    # Prometheus metrics port. Default: 9090 (or shared with REST)
  ebpf_program_dir: null                # Directory for eBPF binaries. Default: null (uses embedded)
  event_workers: 4                      # Parallel event dispatcher workers. Default: 4
  log_level: "info"                     # Log level: error, warn, info, debug, trace. Default: info
  log_format: "json"                    # Log format: json or text. Default: json
  config_writes: refused                # Whether the control API may rewrite this file: refused or allowed. Default: refused
  api_writes: overlay                   # What a rule written through the control API outlives: overlay or refuse. Default: overlay
  on_exit: keep                         # What a graceful exit does with the pinned links: keep or detach. Default: keep
  api_rate_limit:                       # Control-API rate limits (see below). Optional.
    write_per_second: 1                 # Sustained write rate per IP. Default: 1
    write_burst: 60                     # Write burst per IP. Default: 60
    read_per_minute: 200                # Sustained read rate per IP. Default: 200
    read_burst: 200                     # Read burst per IP. Default: 200
    exempt_loopback: true               # Don't rate-limit loopback clients. Default: true
```

## Fields

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `interfaces` | `[string]` | Under `node` | - | Network interfaces to monitor. Required, and non-empty, under `profile: node`; empty under `profile: pod` |
| `profile` | `string` | No | `node` | `node` or `pod`, see [Pod profile](#pod-profile) |
| `pod_selector` | `object` | Under `pod` | - | The pods a `pod` profile agent attaches inside: `namespaces` and `match_labels`. Required under `profile: pod`, refused under `node` |
| `pod_claims_dir` | `string` | No | - | A node directory shared by every agent on the node, an absolute path. A `pod` profile agent writes in it which pods it inspects inside; a `node` profile agent reads it and stands back from those pods' links. Unset, neither looks, see [One flow, counted once](#one-flow-counted-once) |
| `xdp_mode` | `string` | No | `auto` | XDP attachment mode (see below) |
| `bind_address` | `string` | No | `127.0.0.1` | REST API listen address |
| `allow_unauthenticated_api` | `bool` | No | `false` | Safety override. With `auth.enabled: false` the agent **refuses to start** when `bind_address` is non-loopback, because that would expose the control plane (firewall, IPS, NAT, config reload) to anyone who can reach the port. Set `true` only when the API is fenced off by other means (network policy, mTLS-terminating proxy). Leaving auth enabled, or binding to `127.0.0.1`/`::1`, is the safe default. |
| `allow_plaintext_api` | `bool` | No | `false` | Safety override. With `agent.tls.enabled: false` the agent **refuses to start** when `bind_address` is non-loopback, because the API key and every configuration call then cross the network readable by anything on the path. Set `true` only where TLS is terminated in front of the agent or the hop is already a tunnel. The two overrides are separate on purpose: one says nobody is identified, the other says nothing is encrypted, and accepting one is not accepting the other. |
| `http_port` | `integer` | No | `8080` | REST API port |
| `grpc_port` | `integer` | No | `50051` | gRPC streaming port |
| `grpc_reflection` | `bool` | No | `false` | Enable gRPC server reflection. Disabled by default for security - exposes service definitions |
| `metrics_port` | `integer` | No | `9090` | Prometheus metrics port |
| `ebpf_program_dir` | `Option<string>` | No | `None` | Directory for eBPF binaries. When `None`, the agent uses embedded programs |
| `event_workers` | `usize` | No | `4` | Number of parallel event dispatcher workers |
| `attach_mode` | `string` | No | `auto` | TC program attachment mode (see below) |
| `swagger_ui` | `bool` | No | `false` | Enable Swagger UI at `/swagger-ui/` |
| `log_level` | `string` | No | `info` | Log level |
| `log_format` | `string` | No | `json` | Log output format |
| `api_rate_limit` | `object` | No | see below | Rate limits for the control-plane API, writes and reads (see below) |
| `config_writes` | `string` | No | `refused` | Whether `PUT /api/v1/config/{section}` may rewrite this agent's own configuration file: `refused` or `allowed`. Refused by default. Where the file is rendered by the Kubernetes operator from a custom resource, a write accepted here is reverted at the next reconcile and nobody is told why the setting went back, so allow it only where the file on disk is what decides what this agent does. |
| `api_writes` | `string` | No | `overlay` | What a rule, policy, service or domain written through the control API outlives. `overlay` keeps it in the agent's store, beside this file, and every reload and every start lays it over the file again (see [Configuration overlay](../operations/config-overlay.md)); without a storage path the write lasts until the next reload. `refuse` answers those writes `409 Conflict` and changes nothing, for an agent whose file alone decides what it runs: the Kubernetes operator renders `refuse` into every agent it manages. A reload reads it again. |
| `bpf_token.bpffs_path` | `string` | No | `/sys/fs/bpf/ebpfsentinel` | The delegated bpffs the agent creates its BPF token from. Loading is token-only, so this is the one setting of `bpf_token`; it changes only where the warden mounts that bpffs elsewhere. See [BPF token](../operations/deployment/bpf-token.md) |
| `on_exit` | `string` | No | `keep` | What a graceful exit does with the pinned XDP, TC and cgroup links: `keep` leaves them attached and enforcing the last rules written, `detach` removes them. A crash or a kill keeps them either way; `ebpfsentinel-agent uninstall` removes them. See [Enforcement After the Agent Exits](../operations/enforcement-after-exit.md) |

## Pod profile

`profile: node` is the agent as it is everywhere else on this site: XDP on the
node's uplinks and the TC chain on the host side of every workload link.
`profile: pod` is the same binary and the same configuration schema, run
**beside** a node agent and never instead of one, attaching inside the network
namespace of each pod its selector names. That is the only place two things are
visible: traffic over a pod's own loopback, and traffic on a link whose host
side refused the chain.

Deploy it only where the node agent's
[coverage verdict](../api-reference/rest-api.md#get-apiv1ebpfcoverage) says a
pod is missed for a reason it closes. Each class there carries
`closed_by_pod_profile`, each pod `pod_profile_recommended`, and the response
counts them; `ebpfsentinel-agent ebpf coverage` prints the same verdict as one
`Pod profile:` line. A host-network pod has no namespace of its own and is
beyond the profile; a node whose only gap is loopback is a node where the
profile buys loopback and nothing else.
What it closes gap by gap, what it costs per pod and when not to deploy it is
[When to Run an Agent Inside Pods](../operations/deployment/pod-profile.md).

```yaml
agent:
  profile: pod
  interfaces: []
  pod_selector:
    namespaces: [shop]              # Any namespace when empty
    match_labels:                   # Every label must match
      app: cart
container:
  kubernetes:
    enabled: true                   # The pods are selected from this inventory
ids:
  enabled: true
dns:
  enabled: true
```

The selector must name something, a namespace, a label or both: a selector
naming nothing would put a chain in every pod on the node, which is the node
agent's job done at a far higher cost. The Kubernetes enricher must be on, since
the pods are read from its inventory; a pod profile without it is refused at
startup.

**Refused, not ignored.** The sections that belong to the node are refused at
startup when the file names them, even with `enabled: false`, and every one of
them is off otherwise: `firewall`, `ratelimit`, `ddos`, `loadbalancer`, `nat`,
`routing`, `qos`, `zones`, `interface_groups`, `dlp`, `attribution`,
`process_table`, `auto_capture`, and `response.kill_process`. The XDP programs
sit on the uplink, NAT, routing and shaping decide for the node, and the cgroup,
tracepoint and uprobe programs are node-wide, so a second copy would see every
event the node agent already sees. A rule written into a configuration that
would never load it is a rule somebody believes is enforced, which is why the
agent says so rather than starting without it. A reload through the API is held
to the same rule.

What stays available is the TC chain and what reads from it: `ids`, `ips`,
`threatintel`, `dns`, `conntrack`, `l7`, `alerting`, `audit`, and the API.

**Resource envelope.** The programs and their maps are loaded once per agent,
not once per pod, so the agent's memory is sized by its configuration exactly
like a node agent's (map capacities, IDS rule count, threat-intelligence feed
size) and does not grow with the number of pods it selects. What does scale
with the pods is one TC chain per selected pod, on its interface and its
loopback, which costs a few kernel link objects each and a pass through the
chain for every packet the pod sends or receives, loopback included. Size
`resources` from the node agent of the same configuration, and measure the per-packet cost with
[`ebpfsentinel-agent ebpf status`](../cli-reference/index.md#ebpf) on the pods
you select rather than assuming it.

**How the chain gets inside.** Entering a pod's network namespace takes a
capability the agent never holds, so every link is made by the privileged
warden (`EBPFSENTINEL_WARDEN_SOCK`) and handed back; the agent holds the links
and dropping them detaches. The pods come from the Kubernetes pod inventory, read again every
fifteen seconds: a pod that
starts is covered within that, one that stops or stops matching the selector is
released, and a pod whose sandbox was recreated is attached again in its new
namespace. Each selected pod gets every loaded TC program on every interface
its namespace holds, loopback included, in the order the node agent runs them,
or nothing: a chain with a program missing is dropped whole and tried again on
the next pass. Without the warden socket, or when the enricher cannot reach the
API server, the agent logs why once and attaches nothing, and a host-network pod is never selected.
The warden's refusals are listed in the
[security model](../architecture/security-model.md).

Under the Kubernetes operator, an `EbpfSentinelAgent` with `profile: pod` and
`podSelector` is a second DaemonSet beside the node agent's; the operator
leaves the node sections out of its configuration and refuses to render a
policy that writes one into it, naming the policy.

### One flow, counted once

A pod's traffic crosses its own interface inside the pod and the host side of
its link, so with both agents attached every packet would be read, alerted on
and counted twice. Which of the two reads a pod's link is decided per link,
through `pod_claims_dir`:

- The `pod` profile agent writes one file per pod it holds the chain inside,
  named after the pod's uid and carrying the pod's network namespace, rewritten
  every fifteen seconds and removed when it lets the pod go.
- The `node` profile agent reads the directory when a link appears and again
  every fifteen seconds. While a pod's claim is fresh and names the namespace
  the link leads into, the node agent attaches nothing to that link, or drops
  what it had attached, and the coverage verdict reports the link as
  `inspected_inside`, with the pod at full coverage, loopback included.
- A claim the pod agent stops refreshing lapses after 45 seconds, and the node
  agent takes the link back on its next pass. A pod agent that crashed or was
  removed therefore leaves the pod read by nobody for at most a minute, and a
  claim naming another namespace (a recreated sandbox) is not this link's.

The decision cannot be taken per packet instead. On the host side of a veth a
pod's packet carries no socket and no cgroup, so nothing the kernel hands the
node agent says the pod agent has already read it.

Two places still read a selected pod's traffic twice, and both are stated
rather than hidden:

- **The uplink.** Traffic leaving or entering the node also crosses the
  node's physical interfaces, which belong to the node agent alone. A flow
  between a selected pod and the outside world is read inside the pod and
  again at the uplink. A flow between two pods of the node is read once.
- **The window before the claim is read.** When a pod is selected after the
  node agent attached to its link, both read it until the node agent's next
  pass. That window is measured, per link kind, as
  `ebpfsentinel_link_inspected_twice_seconds{kind}`, and is normally under
  fifteen seconds.

Every agent on the node runs as the same uid and reads the same directory; the
operator mounts `/run/ebpfsentinel-claims` from the node into every agent pod
and sets `pod_claims_dir` on both profiles. Outside the operator, set the same
absolute path on both agents and give the directory to the agents' uid. A
`pod` profile agent without it says once at startup that the node agent keeps
reading its pods.

## API rate limits

The mutating control-plane endpoints (`POST`/`DELETE`/`PATCH`/`PUT` under `/api/v1/`) are rate-limited per client IP with a GCRA token bucket, so a leaked token or a runaway client cannot rewrite the firewall, IPS blacklist, NAT, or rate-limit state at high speed. Read endpoints have a separate, looser bucket, 200 requests/minute per IP with a burst of 200 by default. The full set of tiers per port is in [REST API](../api-reference/rest-api.md#rate-limiting) and [Enterprise REST API](../api-reference/rest-api-enterprise.md#rate-limiting).

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `write_per_second` | `integer` | No | `1` | Sustained refill rate of the write bucket, requests/second/IP. Must be ≥ 1 |
| `write_burst` | `integer` | No | `60` | Burst capacity of the write bucket, requests/IP. Must be ≥ 1 |
| `read_per_minute` | `integer` | No | `200` | Sustained refill rate of the read bucket, requests/minute/IP. Between 1 and 60000 |
| `read_burst` | `integer` | No | `200` | Burst capacity of the read bucket, requests/IP. Must be ≥ 1 |
| `exempt_loopback` | `bool` | No | `true` | Exempt loopback clients (`127.0.0.0/8`, `::1`) from the write limit |

With the defaults, a non-loopback client gets a 60-request burst that refills at 1/s (60/minute); once exhausted, further writes return `429 Too Many Requests` with a `Retry-After` header. **Loopback is exempt by default**, so local CLI tooling and same-host bulk reconfiguration are never throttled. Raise `write_burst` / `write_per_second` if you drive bulk reconfiguration through the API from a remote host, or set `exempt_loopback: false` to rate-limit local clients too. Bulk rule/IOC sets are normally loaded from the YAML config at startup rather than the write API.

The read bucket is keyed by address too, so every caller that reaches the agent from one address shares it. That happens when the agent runs with host networking and its callers reach it through the node address, behind a NAT gateway, or through the Kubernetes API server proxy. Raise `read_per_minute` and `read_burst` there rather than have a dashboard or the operator answered `429`. A dashboard is always such a caller: everyone using it reads the agent from the dashboard's one address, a screen makes a dozen reads, so the default 200 a minute is one person's first few screens. An agent behind a dashboard raises `read_per_minute` to a few thousand. The operator itself waits what `Retry-After` asks, a few seconds at most, before reporting a refusal.

This block governs both ports. The enterprise agent reads the same fields and applies the same two tiers to its own API, so a deployment running both tunes one thing rather than two.

Every mutating route sits in that group, including the ones whose cost is not in the agent: `POST /api/v1/threatintel/feeds/refresh` starts an outbound download of every enabled feed, so it is throttled as a write like any other mutation. Because the limit bounds how often the route is called and not how many downloads it starts, that refresh is additionally single-flight: one feed cycle runs at a time, and a caller arriving while one is fetching gets `409 Conflict` with the code `REFRESH_IN_PROGRESS` rather than queueing a second download.

```yaml
agent:
  interfaces: [eth0]
  api_rate_limit:
    write_per_second: 5      # allow 5 writes/s sustained
    write_burst: 300         # with a 300-request burst
    exempt_loopback: true
```

## XDP Attachment Mode

The `xdp_mode` field controls how XDP programs (`xdp-firewall`, `xdp-ratelimit`, `xdp-loadbalancer`) are attached to network interfaces. This directly impacts packet processing performance.

| Mode | Flag | Performance | Description |
|------|------|-------------|-------------|
| `auto` | `0` (default) | Best available | Kernel tries native first, falls back to generic. Recommended for most deployments. |
| `native` | `XDP_FLAGS_DRV_MODE` | Fastest | Runs in the NIC driver, before `sk_buff` allocation. Requires driver support. |
| `generic` | `XDP_FLAGS_SKB_MODE` | Slowest | Runs after `sk_buff` allocation. Works on any interface but loses the zero-copy advantage. |
| `offloaded` | `XDP_FLAGS_HW_MODE` | Hardware | Offloads the program to the NIC itself (`SmartNIC`). Requires hardware support (e.g. Netronome NFP). |

**Fallback behavior**: if the requested mode is not supported by the NIC driver, eBPFsentinel automatically falls back to `auto` and logs a warning. The agent never fails to start because of an unsupported XDP mode.

**Drivers supporting native XDP**: `virtio_net`, `i40e`, `ixgbe`, `mlx4`, `mlx5`, `ice`, `bnxt`, `ena` (AWS), `gve` (GCP), `hv_netvsc` (Azure/Hyper-V), `veth`, `bond`.

> **Tip**: use `ethtool -i eth0 | grep driver` to check your NIC driver, then set `xdp_mode: native` if it appears in the list above.

## TC Attachment Mode

The `attach_mode` field controls how TC programs (tc-ids, tc-conntrack, tc-dns, tc-threatintel, tc-nat-ingress, tc-nat-egress, tc-scrub) are attached to network interfaces.

| Mode | Description |
|------|-------------|
| `auto` (default) | Use netkit for netkit interfaces (Kubernetes pods with Cilium 1.16+), fall back to TC clsact for standard interfaces |
| `tc` | Force TC clsact qdisc attach on all interfaces |
| `netkit` | Force netkit attach via `BPF_LINK_CREATE` on all interfaces (fails if interface is not a netkit device) |

### Netkit attach

**Netkit** devices (kernel **6.7+**) replace veth pairs for container networking and let BPF programs attach natively - no TC qdisc overhead. eBPFsentinel detects them by reading `/sys/class/net/{iface}/type` (netkit reports `ARPHRD_NONE` / `65534`) and attaches each TC program with a `BPF_LINK_CREATE` syscall using `BPF_NETKIT_PRIMARY` (the ingress side of the netkit pair).

The programs eligible for netkit attach are the TC datapath: `tc-ids`, `tc-threatintel`, `tc-dns`, `tc-conntrack`, `tc-nat-ingress`, `tc-nat-egress`, `tc-scrub`, `tc-qos`. XDP programs (`xdp-firewall`, `xdp-ratelimit`, `xdp-loadbalancer`) keep their own [XDP attach mode](#xdp-attachment-mode).

In `netkit` mode, attaching to a non-netkit interface is a hard error. In `auto` mode the agent silently falls back to TC clsact for any interface that is not a netkit device, so the same config works on bare metal and on Cilium clusters.

### Workload link hot-plug

A container's traffic crosses the host on a link its runtime creates for it, and the agent attaches its TC chain to each such link as it appears, **without restarting**. The watcher subscribes to rtnetlink's link group, so it hears a link created or removed the moment the kernel announces it rather than on a poll. It recognises:

| Link | Typical source | Hook used |
|------|----------------|-----------|
| `veth` | Docker, Podman, most CNIs (Calico, Flannel, kindnet, Cilium in veth mode) | TCX ingress and egress |
| `netkit` | Cilium 1.16+ in netkit mode | netkit primary and peer hooks (TCX in `tc` mode) |
| `macvlan`, `ipvlan` | Multus secondary networks, Docker macvlan/ipvlan networks | TCX ingress and egress |
| any virtual device enslaved to a bridge (a tap, for example) | VMs and KubeVirt, custom bridges | TCX ingress and egress |

`attach_mode` decides which of them the hot-plug takes: `auto` attaches all of them, netkit devices through their own hooks; `tc` attaches all of them through TCX; `netkit` attaches netkit devices only. Physical devices, loopback, bridges themselves, bonds, VLANs and tunnels (`vxlan`, `geneve`, `wireguard`...) are infrastructure and left alone. A link of a kind the agent does not know is logged once per kind, with the kind, and not attached:

```
hot-plug: link kind not understood, links of this kind are not attached (reported once per kind) kind=tun iface=tun0
```

Each attach is logged with the owning workload when the agent can find it: the namespace the link's peer sits in is matched against every network namespace behind a process in the host procfs (`EBPFSENTINEL_HOST_PROC` when the agent does not share the host pid namespace), and that process's cgroup gives the container id and runtime. A link whose owner cannot be found is attached all the same.

When a link goes away its attachments are released at once; a link renamed or re-enslaved is released and attached again under its new identity. Interfaces listed in `interfaces` are attached by the configuration and never a second time by the hot-plug.

**Bursts.** Messages are gathered over 100 ms and folded per interface before anything is attached, so a node starting fifty containers at once costs one attach per container, and a link created and moved into a namespace within that window costs nothing extra. If a burst overruns the socket buffer (the agent asks for 4 MB), the agent reads the whole link table again instead of trusting what survived, and it does so every 60 seconds regardless, so a lost message cannot leave a link unattached.

**Before the chain is attached.** A workload link carries traffic from the moment its runtime brings it up, and the TC chain is on it only once the attach completes: the 100 ms gathering window plus a few system calls per program, typically well under a second. Packets crossing the link in that window are not seen by the TC programs (IDS, threat intelligence, DNS, NAT, QoS, scrub). They are not unprotected altogether: XDP on the node's physical interfaces still applies to traffic entering or leaving the node, and the workload firewall, when enabled, sits on the cgroup rather than on the link, so a connection the workload opens is judged whether or not its link is attached yet. The window is measured rather than assumed, per link kind:

| Metric | What it says |
|--------|--------------|
| `ebpfsentinel_link_attach_gap_seconds{kind}` | Time from the first message announcing a link to the chain being attached to it |
| `ebpfsentinel_link_attach_unguarded_packets_total{kind}` | Packets the link had carried, both directions, by the time the chain was attached, read from the kernel's own counters for it |

Only links the watcher heard announced are counted. A link found by reading the table, at start, after a socket overrun or on the 60-second resync, has no announcement to measure from and is not counted: at start its traffic predates the agent. A link renamed or re-enslaved is not counted either, since the chain was on it until the release just before. A steady non-zero rate on the packet counter means workloads are talking before the agent can see them, and is the figure to alert on.

The watcher runs whenever at least one TC program is loaded.

## CLI Overrides

```bash
ebpfsentinel-agent \
  --config config/ebpfsentinel.yaml \
  --log-level debug \
  --log-format text
```

## Environment Variables

The listening address and port are read from the file only (`agent.bind_address`,
`agent.http_port`); no variable overrides them. `RUST_LOG`, when set, replaces
`agent.log_level` with a `tracing` filter.

The CLI subcommands that talk to a running agent read where to reach it from two
variables, the same as `--host` and `--port`:

```bash
RUST_LOG=info
EBPFSENTINEL_HOST=127.0.0.1   # --host
EBPFSENTINEL_PORT=8080        # --port
```

## Examples

### Listen on all interfaces

```yaml
agent:
  interfaces: [eth0, eth1]
  bind_address: "0.0.0.0"
  tls:                       # a reachable address is served over TLS
    enabled: true
    cert_path: /etc/ebpfsentinel/tls/server.crt
    key_path: /etc/ebpfsentinel/tls/server.key
```

### Force native XDP for production

```yaml
agent:
  interfaces: [eth0]
  xdp_mode: native
```

If the driver refuses the requested mode, the agent tries `auto`, then `generic` when the driver answered that it does not support the mode (`EOPNOTSUPP`), and logs each step:

```
WARN XDP attach refused, trying the next mode  requested_mode="native" next_mode="auto" error="..."
WARN XDP attach refused, trying the next mode  requested_mode="native" next_mode="generic" error="..."
INFO XDP kfunc program attached  requested_mode="native" mode="generic"
```

The generic step is what keeps the firewall on a driver without multi-buffer XDP at a jumbo MTU: `vmxnet3` (VMware), for one, refuses the programs at MTU 9000 in native and auto mode alike. Generic mode runs the same programs after the kernel has built the `sk_buff`, so it costs more per packet; the `ebpfsentinel_xdp_attach_mode` gauge says which mode each interface ended up in.

### Multi-NIC and Bond Interfaces

eBPFsentinel natively supports multiple interfaces. Every eBPF program (XDP and TC) is attached to **each** interface listed in `agent.interfaces`. Every security domain works identically across all listed interfaces.

```yaml
# Multi-NIC: attach to all physical interfaces
agent:
  interfaces: [eth0, eth1, eth2]
```

**Bond / Team interfaces**: attach to the bond master, not the member NICs. The bond device receives all traffic from its members:

```yaml
# Linux bond (active-passive or LACP)
agent:
  interfaces: [bond0]
```

**VLAN trunk interfaces**: attach to the parent interface. VLAN-tagged traffic passes through XDP/TC on the physical NIC before VLAN decapsulation. eBPFsentinel parses 802.1Q/802.1ad headers natively - firewall rules can match on `vlan_id`:

```yaml
# Physical interface carrying tagged VLANs
agent:
  interfaces: [eth0]

firewall:
  rules:
    - id: block-guest-vlan
      priority: 10
      action: deny
      vlan_id: 100         # matches 802.1Q VLAN 100
```

If you also need rules scoped per-interface, use [interface groups](../features/interface-groups.md):

```yaml
agent:
  interfaces: [eth0, eth1, eth2]

interface_groups:
  lan:
    interfaces: [eth0, eth1]
  wan:
    interfaces: [eth2]
```

**What NOT to do**:

- Do not list both a bond master and its members (`[bond0, eth0, eth1]`) - traffic would be processed twice.
- Do not list VLAN sub-interfaces (`eth0.100`) - attach to the parent (`eth0`) and use `vlan_id` in rules.

### Debug logging with text format

```yaml
agent:
  interfaces: [eth0]
  log_level: "debug"
  log_format: "text"
```

## Management metadata

Top-level `management:` block. Surfaces ownership of the agent's
configuration to the dashboard via `GET /api/v1/agent/identity`. Both
fields default to absent / `false` and are hot-reloadable.

| Field | Type | Default | Description |
|---|---|---|---|
| `operator_managed` | bool | `false` | When `true`, the dashboard locks its config-edit UI on this agent - the Kubernetes operator (CRD) owns the configuration and writes back from the dashboard would drift. |
| `operator_endpoint` | string (URL) | unset | Optional absolute `http://` or `https://` URL pointing at the operator's UI. The dashboard deep-links from the "operator-managed" badge. Validated at config load - malformed or non-`http(s)` URLs reject the reload. |

```yaml
management:
  operator_managed: true
  operator_endpoint: https://operator.example.com:9443/ui
```

A reload that toggles either field is reflected on the next request to
`GET /api/v1/agent/identity` without restarting the agent.
