# Kernel Overview

eBPFsentinel ships 32 eBPF programs that run in the Linux kernel. Fourteen of them (six XDP, eight TC) inspect, filter and forward network packets at wire speed - before they ever reach the userspace TCP/IP stack - four cgroup programs act on the sockets of a task (attribution, the workload firewall, the redirect to the enterprise TLS proxy, Service cluster address resolution), four raw tracepoints read what the kernel does (process exec and exit, signals, the reasons it drops a packet, TCP health per edge), seven BPF LSM programs take an executable's digest or refuse what a task attempts (one of them, loaded by the warden, refuses a program load through the agent's token that is not signed; another, `lsm-host-refuse`, refuses what a host rule names at exec, connect, bind and chroot, falling back to the raw `sys_enter` tracepoint where the BPF LSM is off), two uprobes read inside the process (TLS plaintext, calls into the system crypto library), and the thirty-second, `xdp-pass`, is a test-only veth helper never attached in production. This section documents the kernel-side architecture in detail.

## Why eBPF?

Traditional network security agents operate entirely in userspace, copying every packet across the kernel/user boundary. eBPF programs execute *inside* the kernel, attached to strategic hook points, and can drop, redirect, or annotate packets with zero context-switch overhead.

eBPFsentinel hooks into six kernel subsystems, probes on userspace and kernel functions for TLS plaintext among them:

| Subsystem | Hook Point | Programs |
|-----------|-----------|----------|
| [XDP](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_XDP/) | Driver receive path (before SKB allocation) | `xdp-firewall`, `xdp-ratelimit`, `xdp-loadbalancer`, and the tail-call targets `xdp-firewall-reject`, `xdp-ratelimit-syncookie`, `xdp-vip-announcer` |
| [TC](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_SCHED_CLS/) | Traffic Control classifier (after SKB), attached through TCX | `tc-conntrack`, `tc-nat-ingress`, `tc-nat-egress`, `tc-scrub`, `tc-ids`, `tc-threatintel`, `tc-dns`, `tc-qos` |
| [Uprobe / kprobe](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_KPROBE/) | TLS library calls (`SSL_write`/`SSL_read`, `SSL_write_ex`/`SSL_read_ex`, Go `crypto/tls`) and the kernel TLS path (`tls_sw_sendmsg`/`tls_sw_recvmsg`), and the calls into the system crypto library | `uprobe-dlp`, `uprobe-crypto` |
| [cgroup sock / sock_addr / sock_ops](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_CGROUP_SOCK_ADDR/) | The socket calls a task makes inside the cgroup: `connect4`/`connect6`, `sendmsg4`/`sendmsg6`, `post_bind4`/`post_bind6`, plus the `sock_ops` join that carries the socket cookie. `cgroup-workload-firewall` takes the pre-bind pair, `bind4`/`bind6`, because post-bind runs after the kernel assigned the address and cannot refuse it | `cgroup-attribution`, `cgroup-workload-firewall`, `cgroup-connect-redirect`, `cgroup-clusterip` |
| [Raw tracepoint](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_RAW_TRACEPOINT/) | `sched_process_exec` and `sched_process_exit`, the process events the kernel already raises, and `sys_enter`, where an armed thread group can be signalled, `kfree_skb` for the reason the kernel dropped a packet, and the TCP reset and state events | `tracepoint-process`, `tracepoint-signal`, `tracepoint-drop-reason`, `tracepoint-tcp-health` |
| [BPF LSM](https://docs.ebpf.io/linux/program-type/BPF_PROG_TYPE_LSM/) | Security hooks a task passes through before the kernel acts: exec, socket create, connect and bind, file open, truncate, unlink and rename, chroot, signals and traces, and the `bpf()` calls. Active only where `bpf` is in `lsm=` at boot; `ebpfsentinel-agent ebpf host-check` answers for the host | `lsm-exec-digest`, `lsm-exec-network`, `lsm-bpf-guard`, `lsm-bpf-load-guard`, `lsm-tamper-guard`, `lsm-write-refusal`, `lsm-host-refuse` |

Measured on live traffic at 25 kpps with the benchmark configuration (firewall, IPS, intrusion detection, rate limiting, connection tracking, NAT and threat intelligence, not every feature), a received packet walks seven programs and costs about 1.5 µs of kernel time in the open source agent and 1.7 µs in Enterprise: the XDP chain 882-952 ns, the kernel drop reason tracepoint 216-242 ns, each TC program between 33 and 234 ns. The cost per packet falls as the rate rises, to 1.1 and 1.3 µs at 84 kpps, the highest rate measured. The figures, the environment and the harness are in the agent repository's [benchmark results](https://github.com/ebpfsentinel/ebpfsentinel/blob/main/tests/perf/BENCHMARK-RESULTS.md); [Performance Tuning](../operations/performance-tuning.md) covers what to change when they matter.

## Program Inventory

| # | Program | Hook | Purpose | Key Kernel Features |
|---|---------|------|---------|---------------------|
| 1 | `xdp-firewall` | XDP | Stateful L3/L4 packet filtering | LPM trie, hash maps, `bpf_loop` rule scan, kernel conntrack lookup, PROG_ARRAY tail-call |
| 2 | `xdp-ratelimit` | XDP | DDoS protection & rate limiting | LRU hash buckets shared by every CPU, lock-free (atomic compare-and-swap), `bpf_ktime_get_coarse_ns`, oversized ICMP drop, kernel raw SYN cookie check, tail calls to `xdp-ratelimit-syncookie` and `xdp-loadbalancer` |
| 3 | `tc-conntrack` | TC ingress | Probe of kernel netfilter conntrack (IPv4/IPv6) | `bpf_skb_ct_lookup` kfunc, `nf_conn` fields read at offsets resolved from the running kernel's BTF |
| 4 | `tc-nat-ingress` | TC ingress | DNAT (port forwarding, 1:1 NAT, IPv4/IPv6) | [`bpf_skb_store_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_skb_store_bytes/), [`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/) rule scan, checksum helpers, `NatRuleEntryV6` |
| 5 | `tc-nat-egress` | TC egress | SNAT / masquerade (IPv4/IPv6) | [`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/) rule scan, [`bpf_l3_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l3_csum_replace/), [`bpf_l4_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l4_csum_replace/) |
| 6 | `tc-ids` | TC ingress (egress optional) | Intrusion detection | [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/), [`bpf_dynptr_size`](https://docs.ebpf.io/linux/kfuncs/bpf_dynptr_size/) |
| 7 | `tc-threatintel` | TC ingress | IOC matching (alert or drop) | Address hash and CIDR LPM trie per family, in two slots flipped on reload, VLAN and QinQ tag parsing |
| 8 | `tc-dns` | TC ingress | Passive DNS capture | UDP and TCP port 53, RingBuf emission |
| 9 | `uprobe-dlp` | uprobe, kprobe | SSL/TLS content inspection | Uprobes on `SSL_write`/`SSL_read`, `SSL_write_ex`/`SSL_read_ex` and Go `crypto/tls`, kprobes on `tls_sw_sendmsg`/`tls_sw_recvmsg` through `kprobe_multi` |
| 10 | `tc-scrub` | TC ingress | Packet normalization (TTL/hop limit, MSS, DF, IP ID, TCP flags, ECN, TOS, TCP timestamps, fragment drop, IPv4/IPv6) | [`bpf_csum_diff`](https://docs.ebpf.io/linux/helper-function/bpf_csum_diff/), [`bpf_l3_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l3_csum_replace/), [`bpf_l4_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l4_csum_replace/), [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/) |
| 11 | `xdp-loadbalancer` | XDP | L4 load balancing (TCP/UDP/TLS passthrough) | L2 direct server return or DNAT, DEVMAP redirect or `XDP_TX`, round-robin / IP hash / weighted / Maglev, health-aware backend selection |
| 12 | `tc-qos` | TC egress, plus `tc_qos_ingress` on ingress | QoS / traffic shaping | Per-pipe token bucket with ECN CE marking, wildcard classifier ladder, loss emulation, delay through EDT timestamps (`fq` qdisc) |
| 13 | `xdp-firewall-reject` | XDP (tail call) | Forges TCP RST / ICMP unreachable for REJECT rules | `XDP_TX`, per-source and host-wide reply rate limits, `PKT_CTX` shared with `xdp-firewall` |
| 14 | `xdp-ratelimit-syncookie` | XDP (tail call) | Answers a SYN flood with a SYN-ACK cookie | Kernel raw SYN cookie generation, `XDP_TX` |
| 15 | `xdp-vip-announcer` | XDP (tail call) | Answers ARP for load-balancer virtual IPs while this node is the elected speaker | `XDP_TX`, fixed 28-byte ARP rewrite |
| 16 | `cgroup-attribution` | cgroup sock_addr, cgroup sock, sock_ops | Names the task behind a socket, so a flow carries a process and a container rather than a five-tuple | LRU hash maps keyed by socket cookie, by task and by flow; `bpf_get_current_pid_tgid`, `bpf_get_current_cgroup_id`, `bpf_get_socket_cookie` on the `sock_ops` join |
| 17 | `tracepoint-process` | Raw tracepoint | Follows `execve` and exit, so the process table stays true without polling `/proc` | RingBuf emission, `bpf_probe_read_kernel_str` over the task struct |
| 18 | `cgroup-workload-firewall` | cgroup sock_addr | Decides a firewall rule that names a workload, in the `connect()`, `sendmsg()` and `bind()` of the task itself, and refuses a quarantined cgroup before any rule is read | Policy array plus two selector maps, one keyed by cgroup and one by thread group, plus a quarantine map keyed by cgroup whose entries expire on the boot clock; returns `0` to answer the syscall with `EPERM` |
| 19 | `tracepoint-signal` | Raw tracepoint | Signals a thread group userspace armed, at that thread group's next system call, refusing the protected ones in the kernel | `bpf_send_signal`, `bpf_ktime_get_boot_ns`, RingBuf emission |
| 20 | `xdp-pass` | XDP | Test-only: returns `XDP_PASS`, used on the peer side of a veth in tests | none |

## Ingress / Egress Pipeline

```
INGRESS:
  NIC → XDP (xdp-firewall)
          ├── XDP_DROP / XDP_PASS → [end of XDP]
          └── tail_call (XDP_PROG_ARRAY)
                ├── slot 0 → xdp-ratelimit
                │             ├── XDP_DROP / XDP_PASS
                │             └── tail_call (RL_PROG_ARRAY)
                │                   ├── slot 0 → xdp-ratelimit-syncookie (SYN-ACK via XDP_TX)
                │                   └── slot 1 → xdp-loadbalancer
                ├── slot 1 → xdp-firewall-reject (RST / ICMP via XDP_TX)
                ├── slot 2 → xdp-loadbalancer (DEVMAP redirect or XDP_TX)
                └── slot 3 → xdp-vip-announcer (ARP reply via XDP_TX)
                        │
                        ▼
                    Kernel Stack (SKB allocation)
                        │
                        ▼
                    TC ingress (tc-ids)           → L7 detect
                    TC ingress (tc-threatintel)   → IOC address + CIDR range match
                    TC ingress (tc-dns)           → DNS capture
                    TC ingress (tc-conntrack)     → state update
                    TC ingress (tc-nat-ingress)   → DNAT rewrite
                    TC ingress (tc-scrub)         → packet normalization
                    TC ingress (tc_qos_ingress)   → ingress shaping
                        │
                        ▼
                    Userspace (via RingBuf events)

EGRESS:
  Application → TC egress (tc-ids, only with inspect_egress or the cgroup resolver)
                    → TC egress (tc-nat-egress: SNAT/masquerade)
                    → TC egress (tc-qos: traffic shaping) → wire
```

`cgroup-attribution`, `cgroup-workload-firewall`, `tracepoint-process` and `tracepoint-signal` are absent from that pipeline on purpose: none of them sees a packet. The first two attach to the cgroup the agent is given and run on the socket calls a task makes, the third on the process events the kernel raises, the fourth on system call entry where a signal can be sent at all, and what the attribution object and the tracepoint write is read by the packet programs through the identity maps rather than by passing anything along the chain. The workload firewall passes nothing on at all: it answers the syscall itself. A host whose kernel refuses one of the cgroup attachments keeps the others and reports the refusal; flows then fall back to five-tuple matching, and a workload rule set to observe goes on observing nothing. The one refusal that stops the agent is a workload rule set to enforce on a host where those hooks did not attach, because an agent reporting healthy while a rule enforces nothing is worse than one that will not start.

When the firewall is disabled, `xdp-ratelimit` attaches on its own, and `xdp-loadbalancer` attaches on its own when no other XDP program is active. The order above is the startup order: each TC program is attached through TCX right after the agent's programs already on that hook, or at the head of the chain when it is the first, so the agent's programs run together, in startup order, ahead of anything else on the hook, and a program enabled later at runtime runs after the agent's ones already attached. The first TC program to parse a packet leaves its offsets in `skb->cb`, and the following programs of the same chain reuse them instead of parsing again; NAT invalidates that record after a rewrite. No metadata is passed from XDP to TC.

## XDP Attachment Modes

XDP programs can be attached in three modes, controlled by [`agent.xdp_mode`](../configuration/agent.md#xdp-attachment-mode):

| Mode | Where it runs | `sk_buff` allocated? | Performance | Kernel requirement |
|------|--------------|---------------------|-------------|-------------------|
| **Native** (`drv`) | Inside the NIC driver's receive path | No | Fastest - zero-copy packet access | Driver must implement `ndo_bpf` |
| **Generic** (`skb`) | After the kernel allocates an `sk_buff` | Yes | Slower - same as TC hook | Any interface (universal) |
| **Offloaded** (`hw`) | On the NIC hardware itself | No | Line-rate, zero CPU | SmartNIC required (Netronome NFP) |

In **auto** mode (default), the kernel tries native first, then falls back to generic. If native is explicitly requested but unsupported, eBPFsentinel falls back to auto and logs a warning.

> **Performance impact**: native XDP on `virtio_net` (common in VMs) processes packets before any kernel allocation. Generic XDP loses this advantage - packets are already wrapped in `sk_buff` when the program runs. Measured with iperf3 between two VMs, generic XDP lost about 23% of the throughput that native XDP kept.

## Dynamic Program Lifecycle

Enabling or disabling a feature in the configuration loads or detaches the matching program without restarting the agent: `tc-ids`, `tc-threatintel`, `tc-dns`, `tc-conntrack`, the NAT pair, `tc-scrub`, `uprobe-dlp`, and the three XDP programs `xdp-firewall`, `xdp-ratelimit` and `xdp-loadbalancer` with their tail-call targets. `tc-qos` is loaded at startup when QoS is enabled; later changes switch its maps, so turning QoS on for an agent started without it takes a restart. Shared maps are pinned under `/sys/fs/bpf/ebpfsentinel/` (the DLP program and the socket attribution it reads in its own directory, `/sys/fs/bpf/ebpfsentinel/dlp/`), so kernel state such as connection tracking tables and rate limit counters survives a program being detached and attached again; ring buffers and XDP redirect maps are private to each program and are not pinned. The XDP tail-call slots are rewritten whenever an XDP program is added or removed. The pin directories are removed when the agent shuts down. See [Hot Reload](../operations/hot-reload.md) for details.

## Cross-Cutting: Interface Groups

Six eBPF programs (`xdp-firewall`, `xdp-ratelimit`, `tc-nat-ingress`, `tc-nat-egress`, `tc-ids`, `tc-qos`) share an `INTERFACE_GROUPS` HashMap map that maps ifindex to a u32 bitmask. Each rule struct in these programs carries a `group_mask` field. When `group_mask == 0`, the rule is a **floating rule** and applies everywhere. Otherwise, the program performs a single AND + compare against the current interface's group bitmask to decide whether the rule applies. Bit 31 acts as an inversion flag. Up to 31 groups are supported. See [Interface Groups](../features/interface-groups.md).

## Compilation

All programs are written in `#![no_std]` Rust using the [Aya](https://aya-rs.dev/) framework, compiled for `bpfel-unknown-none` (little-endian BPF) with the nightly toolchain:

```bash
cargo xtask ebpf-build    # Builds all 32 programs
```

Shared `#[repr(C)]` types live in `crates/ebpf-common/` and are consumed by both kernel programs and the userspace agent.

## Kernel Requirements

- **Linux 6.18+** with `CONFIG_DEBUG_INFO_BTF=y`
- **CO-RE / BTF** for portable compilation ([`/sys/kernel/btf/vmlinux`](https://docs.ebpf.io/concepts/btf/) must exist)
- **A BPF token** for loading; the agent holds no `CAP_BPF`. `CAP_NET_ADMIN` is still needed for the host-network operations the warden brokers

The 6.18 minimum is the long-term kernel of 2025 and the first release that verifies the signature of a BPF program; BPF token delegation (6.9), `bpf_dynptr` and BPF filesystem map pinning all arrived below it, and the kfuncs the programs call run up to 6.18 itself (`bpf_xdp_pull_data`). See [Kernel Compatibility](requirements.md) for the full feature matrix and per-program optimization details.
