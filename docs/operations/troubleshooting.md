# Troubleshooting

A refusal the agent logs or answers carries a code such as `KRN-001` and a link to its page among the [error codes](../errors/index.md), which says what happened and how to fix it. This page starts from the symptom instead.

## Agent Won't Start

### Kernel version too old

```
eBPFsentinel refuses to start: kernel 6.8 is below the required minimum 6.18. On Ubuntu 24.04 install the hardware enablement kernel (`apt install linux-generic-hwe-24.04`, 7.0 since 24.04.5) and reboot; ... The agent needs Linux 6.18 or later and has no degraded mode below it; restart it once the host runs the new kernel.
```

The agent reads `/proc/sys/kernel/osrelease` before anything else and exits below 6.18. BPF token delegation, the only way it loads eBPF, needs 6.9; 6.18 is the long-term kernel of 2025, the first that verifies the signature of a BPF program, and the floor. There is no degraded mode.

The second sentence is the way up for the distribution the release string belongs to: the Ubuntu hardware enablement kernel, Debian trixie-backports, the Amazon Linux 2023 6.18 kernel or Bottlerocket 1.36 and later outside FIPS, Talos 1.12, openSUSE Tumbleweed, or a GKE cluster version on COS milestone 133. Where the vendor ships no 6.18 kernel (RHEL and its rebuilds, Oracle UEK, SLES and Leap 16) the sentence says so. It is read off the kernel release rather than `/etc/os-release`, because in a container that file describes the image and not the host. An Azure kernel is pointed at the Ubuntu 26.04 node image, which carries 7.0, because a standard AKS node pool changes its kernel only by changing its node image; the Ubuntu 24.04, Azure Linux 3.0 and Ubuntu 22.04 node images are below the floor.

### BTF not available

```
failed to read vmlinux BTF at /sys/kernel/btf/vmlinux: No such file or directory (os error 2)
```

The version check does not look at BTF, so the agent starts, but the programs that resolve kfuncs against kernel BTF fail to load and the error lands in the log and in `/api/v1/ebpf/status`. The kernel was built without `CONFIG_DEBUG_INFO_BTF=y`; install a BTF-enabled kernel for your distribution.

### A program needs a kernel module that is not loaded

```
`xdp_firewall` calls `bpf_xdp_ct_lookup`, `bpf_ct_release` and `bpf_ct_change_timeout`, registered by kernel module `nf_conntrack`, which is not loaded on this host (absent from /sys/kernel/btf): load it with `modprobe nf_conntrack` or list it in /etc/modules-load.d, then restart the agent
```

The firewall, conntrack, IDS and NAT programs call kfuncs that `nf_conntrack`, `fou` and `xfrm_interface` register, and a minimal image loads none of them until something asks. The agent checks the module's BTF before loading. A missing `nf_conntrack` stops the load and names the module and the programs, every missing module in the same line. Without `fou` or `xfrm_interface` the NAT programs still load, and a warning names each NAT rule whose FOU header or `xfrmi` steering takes no effect. `/api/v1/ebpf/kernel-features` restates both: `degraded_programs` lists each program loaded with a call switched off, `weakened_rules` each rule that loses something by it. Loading the module then takes effect at the next restart, not before. Load them now and at every boot as the [prerequisites](../getting-started/prerequisites.md#kernel-modules) show. On a node image with no package manager, such as GKE's Container-Optimized OS, whether a module can be loaded at all is a property of the image rather than something the node can install, so the refusal is what tells you which one to ask for.

### "BPF token unavailable - running in API-only mode"

```
BPF token creation failed against `/sys/fs/bpf/ebpfsentinel`: ... point EBPFSENTINEL_WARDEN_SOCK at a running warden.
```

eBPF loads only through a BPF token, and the token needs a bpffs delegated by the warden. The agent stays up, serves the API and loads nothing (`/readyz` answers 503). Check, in order:

1. the warden is running and its socket exists: `systemctl status ebpfsentinel-warden`, `ls -l /run/ebpfsentinel/warden.sock`;
2. the agent has `EBPFSENTINEL_WARDEN_SOCK` pointing at that socket (the shipped unit sets it);
3. the agent runs as the uid the warden serves (`--user ebpfsentinel` in the shipped unit, `65534` by default); the warden refuses any other peer, root included;
4. unprivileged user namespaces are allowed on the host. On Ubuntu 24.04 and later `kernel.apparmor_restrict_unprivileged_userns=1` blocks them unless the agent's AppArmor profile is loaded, which `install.sh` does.

There is no `setcap cap_bpf` fallback. See the [BPF token guide](deployment/bpf-token.md#troubleshooting).

### Interface not found

```
resolve ifindex for `eth0`: No such file or directory (os error 2)
```

An interface named in `agent.interfaces` does not exist. The programs load but cannot attach there, the failure is listed in `attach_blocked` and `/readyz` answers 503. Check available interfaces with `ip link show` and update `agent.interfaces`. An empty list is refused at startup (`agent.interfaces: at least one interface is required`).

### Programs load but nothing attaches, and `/readyz` stays 503

The kernel allows exactly one XDP program per interface. Under Docker and
Kubernetes the container runtime or CNI frequently owns that slot already, so
the agent's program loads and then loses the attach. Ask the agent what is in
the way:

```bash
curl -s http://localhost:8080/readyz | jq .attach_blocked
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -s http://localhost:8080/api/v1/ebpf/status | jq .attach_blocked
```

```json
[
  {
    "program": "xdp-firewall",
    "interface": "eth0",
    "reason": "interface eth0 already has an XDP program attached (id 42, generic). It is held by a BPF link, so only the process owning that link can replace it. The kernel allows one XDP program per interface, so this one cannot attach on top. Native and generic XDP cannot both be active on one interface, so matching `agent.xdp_mode` to the attachment already there is the other way out.",
    "nested_xdp": true
  }
]
```

Confirm from the other side with `ip link show eth0` (look for the `xdp` marker)
or `sudo bpftool net list`. Options, in order of preference:

1. Attach to a different interface - one the runtime does not manage.
2. Have whatever owns the slot release it, if it is not load-bearing.
3. Accept the loss for that interface: the TC and uprobe programs still attach,
   so IDS, DLP and threat intel keep working without the XDP fast path.

When the reason mentions native and generic XDP, the slot is occupied in a mode
other than the one requested. Setting `agent.xdp_mode` to the mode already in
use does not free the slot, but it does remove the mode conflict as a second,
separate cause.

An empty `attach_blocked` with `"ebpf_loaded": false` is a different problem -
the agent has not finished loading, or loading failed outright. Each program
that did not load carries the code of its failure (`EBPF-001` to `EBPF-009`)
and the page that explains it:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -s http://localhost:8080/api/v1/ebpf/status \
  | jq '.programs[] | select(.loaded == false)'
```

### "another agent already holds /var/lib/ebpfsentinel/data/agent.lock"

```
refusing to start: another agent already holds /var/lib/ebpfsentinel/data/agent.lock (pid 2184); stop the running agent or point this one at its own state directory
```

One node runs one agent. Startup wipes the pinned maps it finds, because the kernel offers no way to ask whether a pin is still in use, and opens the redb stores for writing: a second process would unpin the maps the first one is still serving from, and neither would report anything wrong. So the agent takes an exclusive lock on a file beside its stores and refuses to start if it is held.

The pid in the message is the holder as it recorded itself. Check it, then either stop that agent (`ebpfsentinel-agent stop --reason "..."`) or, if you meant to run two agents on one host, give the second one its own `audit.storage_path` - and note that the two will still collide over `/sys/fs/bpf/ebpfsentinel`, which is not something the lock can see.

The lock is held by the open file, not by its contents, so the kernel releases it when the process ends however it ends. A crashed agent leaves nothing to clean up and the lock file is never deleted by hand.

### BPF filesystem not mounted

```
[warden] move_mount: No such file or directory (os error 2)
```

The agent mounts its delegated bpffs at `/sys/fs/bpf/ebpfsentinel`, which needs `/sys/fs/bpf` to be a bpffs itself (systemd mounts it at boot on every mainstream distribution). If `mount | grep /sys/fs/bpf` shows nothing, mount it:

```bash
sudo mount -t bpf bpf /sys/fs/bpf
```

## The API Answers 401

```
{"type":"https://docs.ebpfsentinel.io/errors/API-001","title":"Authentication required","status":401,"detail":"authentication required: no token provided","code":"API-001"}
```

The code is the same whatever went wrong; the message says which: no
credential at all, an empty `Bearer`, or a credential the agent does not accept.

The control API authenticates by default. Every route under `/api/v1` wants a
credential; `/healthz` and `/readyz` never do, and `/metrics` only when
`auth.metrics_auth_required` is on.

With no authentication method configured, the agent drew a key for itself at
first start and wrote it to `auth.bootstrap_key_path`; the log names the
path, never the key:

```bash
export EBPFSENTINEL_TOKEN=$(sudo cat /var/lib/ebpfsentinel/auth/api-key)
curl -s -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" localhost:8080/api/v1/ebpf/status
```

The CLI needs nothing when it runs beside the agent as a user who can read that
file, usually root: `sudo ebpfsentinel-agent status`. A 401 from the CLI on the
same host means the file is unreadable, the configuration points
`auth.bootstrap_key_path` elsewhere, or the agent is authenticating against
configured keys, a JWT secret or OIDC instead, in which case present one of
those. A key rotated by deleting the file takes effect at the next restart.

On Kubernetes, a pod draws its own key unless `auth.existingSecret` names one,
so the key differs per pod until a Secret is named. A Prometheus scrape
answering 401 means `metrics.authRequired` is on; the ServiceMonitor then
presents the Secret, and the chart refuses to render if none is named.

See [Authentication](../configuration/auth.md).

## The Agent Refuses To Start On A Non-Loopback Bind

The message names the address, the switch and the fix. Two separate refusals,
for two separate risks:

- an API that would answer anyone who can reach it, lifted only by
  `agent.allow_unauthenticated_api: true` and only meaningful with
  `auth.enabled: false`;
- an API that would carry its credentials in the clear, lifted by configuring
  TLS under `agent.tls`, or accepted as it is with
  `agent.allow_plaintext_api: true`.

Loopback triggers neither. See [TLS](../configuration/tls.md).

## Packets Go Missing

Start from what the kernel says. Every packet the kernel throws away carries a
reason, and the agent counts them by reason and interface:

```bash
ebpfsentinel-agent ebpf drops
```

Read the busiest rows first. The common ones point straight at a cause:

| Reason | Look at |
|--------|---------|
| `NO_SOCKET` | Nothing listens on the port, or the service restarted. Check `ss -lntu` on the receiving host |
| `NETFILTER_DROP` | An iptables or nftables rule, often a CNI's or a host firewall's. Not this agent's firewall, which drops in XDP before the stack sees the packet |
| `TCP_CSUM`, `UDP_CSUM`, `IP_CSUM` | Corruption on the wire or checksum offload misbehaving. Try `ethtool -K <if> rx off` on a test host |
| `SOCKET_RCVBUFF`, `PROTO_MEM` | The application reads too slowly or socket memory is exhausted. Raise `net.core.rmem_max` or fix the reader |
| `CPU_BACKLOG`, `QDISC_DROP` | The host cannot keep up on receive or the egress queue is full |
| `IP_RPFILTER` | Reverse-path filtering refused an asymmetric route. Check `net.ipv4.conf.*.rp_filter` |
| `NEIGH_FAILED`, `NEIGH_QUEUEFULL` | The next hop's address never resolved |

The full list, in plain language, is on
[Kernel Drop Reasons](../features/kernel-drops.md#what-the-reasons-mean). The
same counts are `ebpfsentinel_kernel_drops_total{reason, interface}`, so a
dashboard can graph a reason starting to climb rather than finding it after the
fact.

A packet dropped by this agent's own XDP programs in native mode never reaches
the kernel's stack and is not in these counts; in generic mode the kernel frees
it as `XDP`, and a drop decided by a TC program shows as `TC_INGRESS` or
`TC_EGRESS`. The agent's own counts of what it dropped are
`ebpfsentinel_packets_total{interface="FIREWALL_METRICS",action="dropped"}` and
its neighbours, described in the
[metrics reference](../api-reference/prometheus-metrics.md#kernel-counter-maps).

## No Traffic Captured

1. Verify the interface is correct and has traffic:

   ```bash
   tcpdump -i eth0 -c 10
   ```

2. Check eBPF programs are loaded:

   ```bash
   sudo bpftool prog list
   curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/status
   ```

3. Check eBPF maps have data:

   ```bash
   sudo bpftool map list
   sudo bpftool map dump id <MAP_ID>
   ```

## IDS Not Generating Alerts

1. Verify IDS is enabled and rules are loaded:

   ```bash
   ebpfsentinel-agent ids status
   ebpfsentinel-agent ids rules
   ```

2. Check sampling. With `ids.sampling.mode` set to `random` or `hash`, only the `ids.sampling.rate` fraction (0.0 to 1.0) of events is evaluated; `country_based` uses `high_risk_rate` and `default_rate` (0.1 unless set). The default mode is `none`, which evaluates everything.

3. Test a rule manually:

   ```bash
   # Send traffic matching a rule
   curl http://target-host/ -d "union select * from users"
   ```

4. Check per-rule `threshold` settings - with `type: threshold` a rule alerts only after `count` matches within `window_secs`, tracked by `track_by`.

## High CPU Usage

1. Check processing latency:

   ```bash
   curl -s http://localhost:9090/metrics | grep -E 'packet_processing_duration|worker_processing_duration'
   ```

2. Enable IDS sampling to reduce userspace load:

   ```yaml
   ids:
     sampling:
       mode: random
       rate: 0.01    # Inspect 1 in 100
   ```

3. Profile with perf:

   ```bash
   sudo perf top -p $(pidof ebpfsentinel-agent)
   ```

## High Memory Usage

1. Check DNS cache size:

   ```bash
   ebpfsentinel-agent dns stats
   ```

2. Reduce cache if needed:

   ```yaml
   dns:
     cache:
       max_entries: 10000
   ```

3. Check IPS blacklist size:

   ```bash
   ebpfsentinel-agent ips blacklist
   ```

## Config Reload Fails

1. Check the reload response. The endpoint validates the file on disk before applying it and answers 400 with the reason and its configuration code (`CFG-003` to `CFG-007`), whose page gives the fix, when it does not load:

   ```bash
   ebpfsentinel-agent config reload
   # or
   curl -v -X POST -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/config/reload
   ```

   With authentication on, the `viewer` role is refused with 403 `API-002`.

2. Check agent logs for validation errors:

   ```bash
   journalctl -u ebpfsentinel -f
   ```

3. Validate the config file manually - look for YAML syntax errors, invalid CIDRs, or invalid regex patterns. A reload does not re-read everything; see [Hot reload](hot-reload.md) for what needs a restart.

## Debugging Tools

```bash
# List loaded eBPF programs
sudo bpftool prog list

# Inspect a specific program
sudo bpftool prog show id <ID>

# Dump map contents
sudo bpftool map dump id <ID>

# Trace eBPF program execution
sudo bpftool prog tracelog

# System call tracing
sudo strace -p $(pidof ebpfsentinel-agent) -e bpf

# Performance profiling
sudo perf record -p $(pidof ebpfsentinel-agent) -g -- sleep 30
sudo perf report
```
