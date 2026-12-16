# Workload Firewall

> **Edition: OSS** | **Enforcement: cgroup socket hooks, BPF LSM for the executables list** | **Domain: firewall**

A firewall rule names addresses and ports. A workload rule names what opened
the connection as well: an executable, a systemd unit, a cgroup or a
container. The `cgroup-workload-firewall` programs decide it when the task
calls `connect()`, `sendmsg()` or `bind()`, before a packet exists, so it
needs no LSM and no kernel boot flag.

A datagram socket is decided at every `sendmsg()`, so a decision is reported at most once a second per task, hook, destination and rule; every call is still decided.

## How It Works

A workload rule lives in the same `firewall.rules` list as every other rule,
with one extra `workload` block:

```yaml
firewall:
  rules:
    - id: allow-curl-to-registry
      priority: 100
      action: allow
      protocol: tcp
      dst_ip: 10.20.0.0/16
      dst_port: 443
      workload:
        exe: /usr/bin/curl
        mode: enforce
```

The block selects by executable path or digest (`exe`, `exe_hash`), systemd
unit, cgroup, container, pod, namespace and service account, and the
destination may be a name or a remote workload rather than an address. Every
matcher, its semantics and its limits are on
[Workload firewall rules](../configuration/workload-firewall.md).

An executable path is forgeable and a digest is not: `exe_hash` names the
bytes of the binary (`sha256:` of its contents, or `fsverity-sha256:` where
fs-verity is on), and a task without a digest never matches a rule naming one.

## What a Socket Hook Does Not See

A workload rule is decided where the kernel calls its `cgroup/connect`,
`cgroup/sendmsg` and `cgroup/bind` hooks, and nowhere else:

- **A connection already open keeps running.** A TCP connection is decided
  once, at `connect()`; a rule added or tightened afterwards applies to the
  next connection, not to one established before it. A connected UDP socket
  is decided again at every `sendmsg()` that names a destination, and not at
  a `send()` on the destination it was connected to.
- **Raw and packet sockets are not decided.** The kernel runs the `sendmsg`
  hook from the UDP send path only (`udp_sendmsg` and `udpv6_sendmsg` in
  [`net/ipv4/udp.c`](https://github.com/torvalds/linux/blob/master/net/ipv4/udp.c)
  and [`net/ipv6/udp.c`](https://github.com/torvalds/linux/blob/master/net/ipv6/udp.c)),
  and raw sockets have no `connect` hook, so a task holding `CAP_NET_RAW`
  sends around a workload rule. Where the BPF LSM is active, the executables
  list below refuses an internet socket (`AF_INET`, `AF_INET6`, raw ones
  included) to an unlisted program; a packet socket (`AF_PACKET`) is not one.

Cutting an established connection when a rule changes is the agent's gap,
not the kernel's: it is not done today.

## Executables Allowed on the Network

A workload rule is decided against what the agent learned about a task from
`/proc`, which leaves a window between the exec and that read.
`firewall.network_executables` closes it for an allow-list: only the listed
executables may open or use an internet socket, decided in the kernel at the
`socket_create`, `socket_connect`, `socket_sendmsg`, `socket_recvmsg` and
`socket_accept` hooks by the `lsm-exec-network` program, so a socket handed
down by an allowed parent, passed over a unix socket or opened by a service
manager is unusable to an executable outside the list. Each program that
touches the network is listed itself, `sshd-session` beside `sshd` for
instance.

**This needs the BPF LSM active at boot**, `bpf` among the modules of the
`lsm=` boot parameter, which is not a kernel version. Without it an observing
list is skipped with a warning and an enforcing list refuses to start the
agent. Check your own host, as any user and with no agent running:

```bash
ebpfsentinel-agent ebpf host-check
```

```yaml
firewall:
  network_executables:
    enabled: true
    mode: observe                       # observe (default) or enforce
    executables:
      - /usr/sbin/sshd
      - /usr/bin/curl
```

Whether the list is attached, its mode and its size are in the
`network_executables` block of `GET /api/v1/ebpf/kernel-features`. What the
hooks decide and leave alone, and how a package upgrade is picked up, are on
[Executables allowed to reach the network](../configuration/workload-firewall.md#executables-allowed-to-reach-the-network).

## Related

- [Learning mode](learning-mode.md) renders what each workload dialled back as
  workload rules in observe mode.
- [Kubernetes NetworkPolicy](network-policy.md) uses the same cgroup hooks for
  the standard policy objects.
- [Process table](process-table.md) is where a task's identity is read.
