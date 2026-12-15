# Kernel Compatibility

## Minimum Requirements

| Requirement | Value |
|-------------|-------|
| Linux kernel | **6.18+** |
| BTF | `CONFIG_DEBUG_INFO_BTF=y` (`/sys/kernel/btf/vmlinux` must exist) |
| Privileges | The warden broker (a container, a sidecar or a systemd unit, never `privileged: true`, holding a named capability set) delegates a BPF filesystem; the agent unshares a user namespace, creates the BPF token itself and holds no capability. Unprivileged user namespaces must be enabled. No `CAP_BPF`/`setcap` path. |

The 6.18 floor is enforced at agent startup before any BPF program is loaded - there is no fallback path. The floor is the long-term kernel of 2025 and the first release that verifies the signature of a BPF program (Ubuntu 26.04, Ubuntu 24.04's HWE line, Talos 1.12, GKE Container-Optimized OS 133 and EKS Amazon Linux 2023 run it or later); BPF token delegation (`BPF_TOKEN_CREATE` + `BPF_F_TOKEN_FD`, 6.9) is older than it, and the kfuncs the programs call (see [KFuncs](kfuncs.md)) arrived at it or before, the newest `bpf_xdp_pull_data` in 6.18 itself. The floor guarantees that the file kfuncs of 6.12 exist, never that they load: each is probed, and refused ones fall back to userspace.

Verify on your system:

```bash
uname -r                       # Must be >= 6.18
ls /sys/kernel/btf/vmlinux     # Must exist
```

## Ask the running kernel

A version number is a proxy for capability, not capability itself: vendors backport helpers into older trees and distributions compile features out. At startup the agent therefore asks the kernel directly, per program type, about every helper its programs call, logs a one-line summary, and serves the detail:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -s http://127.0.0.1:8080/api/v1/ebpf/kernel-features
```

```json
{
  "probed": true,
  "load_mode": "bpf-token",
  "program_types": [{"program_type": "xdp", "supported": true}],
  "helpers": [{"program_type": "xdp", "helper": "bpf_fib_lookup", "supported": true}],
  "missing_required": []
}
```

Read it as follows.

- `missing_required` is the actionable field. Each entry names the program object, the program type and the helper. A program whose helper is missing is refused before it is loaded, with that same sentence as the error, instead of an opaque verifier rejection. `/readyz` stays `not_ready` while any entry remains, and repeats the list in `kernel_helpers_missing`.
- `probed: false` means the probe could not run, **not** that the kernel is missing anything. `helpers` and `missing_required` are then empty because nothing was measured, and `reason` says why. Nothing is refused on this basis and the agent starts normally.
- **`probed: false` is the expected answer on the standard deployment.** The probe issues a plain program load, which needs `CAP_BPF`; the agent loads through a BPF token and holds no capabilities, so it cannot probe. `load_mode` is printed alongside precisely so this asymmetry is visible rather than inferred. To get a full reading, run the agent once with `CAP_BPF` on a representative host.
- Helpers only. KFuncs, map types and program types have no equivalent probe; for those the matrix below and the BTF check remain the source of truth.

The probe does not move the floor, and cannot: the newest helper in the matrix below arrived in 6.0, well under 6.18. What sets the floor is the verification of signed programs and the long-term release that carries it, which no probe answers. Measured on a 7.0 kernel with `CAP_BPF`, every helper/program-type pair the agent needs is supported and `missing_required` is empty.

## The BPF LSM: a boot parameter, not a version

Restricting which executables may reach the network is decided at a Linux security module hook, and a program attached there loads only where the kernel was built with `CONFIG_BPF_LSM=y` **and** booted with `bpf` among its active security modules. The second half is the `lsm=` boot parameter, which distributions and host providers set differently, so no kernel version and no table here can answer it for your host. One command does, as any user and with nothing installed:

```bash
ebpfsentinel-agent ebpf host-check
```

It prints whether the BPF LSM is active and, when it is not, the exact `lsm=` value that keeps the modules already running and adds `bpf`. A running agent reports the same answer in the `bpf_lsm` block of `/api/v1/ebpf/kernel-features`. It is what [Executables allowed to reach the network](../configuration/workload-firewall.md#executables-allowed-to-reach-the-network) needs, and what keeps another process from detaching the agent's programs or writing its maps ([Foreign eBPF Programs](../features/foreign-programs.md#the-agents-own-objects)), and, on a kernel that verifies program signatures, what lets the warden refuse an unsigned load ([below](#program-signatures-a-kernel-build-not-a-version)); everything else the agent does works without it.

## Program signatures: a kernel build, not a version

A kernel built with BPF program signature verification reads a signature and a
keyring in every program load and refuses one that does not verify. Whether
the running kernel does is asked, not inferred from its release: start-up
loads a trivial program carrying a signature and reads the kernel's answer. A
running agent reports it in the `bpf_prog_signing` block of
`/api/v1/ebpf/kernel-features` and in the `signing` block of
`/api/v1/crypto/posture`. Where it does, and the warden has made its keyring,
the agent's programs load through loaders signed at build
([Security Model](../architecture/security-model.md#signed-program-loaders));
everywhere else they load unsigned, and the agent starts either way.

Refusing an unsigned load needs both conditions on the same host: a kernel
that verifies program signatures **and** `bpf` in the `lsm=` boot list. Where
both hold, the warden attaches its guard on program loads and every load
through the BPF token passes only signed against its keyring; the `signing`
block of `/api/v1/crypto/posture` reads `enforced`. Where the kernel verifies
but the BPF LSM is not active, the signed loads still happen, nothing refuses
an unsigned one, and the block reads `verified_not_enforced` with
`not_enforced_because` naming the boot line
([Security Model](../architecture/security-model.md#the-warden-refuses-an-unsigned-load)).
`/api/v1/ebpf/kernel-features` answers both conditions per host, in its
`bpf_prog_signing` and `bpf_lsm` blocks.

## Above the Floor

<!-- BEGIN GENERATED ABOVE THE FLOOR -->

Everything below is above the 6.18 floor: each entry is active only where its condition holds on the host, and its fallback runs everywhere else. The agent decides each one from a probe or an attach, never from the kernel version, and reports it in the `capabilities` block of `GET /api/v1/ebpf/kernel-features` and in `ebpfsentinel-agent ebpf kernel-features`, with the reason and the way to switch it on where it is off.

| Capability | What it unlocks | Condition | Where it is absent |
|------------|-----------------|-----------|--------------------|
| `bpf_lsm` | Programs attached at security module hooks, which is where the kernel decides a call before it happens | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Each capability resting on it runs its own fallback, listed beside it |
| `bpf_prog_signing` | A BPF program load checked by the kernel against a signature and a named keyring, and refused when the signature does not verify | A kernel built with it | Programs load unsigned, as on every other node, and the crypto posture says the kernel does not verify signatures here |
| `file_kfuncs` | A task's executable, a rendered path and a file's extended attribute read in the kernel | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Executables are identified by the device and inode read in userspace, and paths and attributes are read off the filesystem |
| `copy_from_user_str` | The real argument vector of a process, read at exec | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Arguments are read from /proc/<pid>/cmdline after the exec, which a process that has already exited leaves empty |
| `xdp_pull_data` | Frames larger than one buffer, such as jumbo frames and hardware GRO aggregates, parsed by the XDP firewall and load balancer when their headers fall past the first buffer | A kernel built with it | The XDP programs load without declaring multi-buffer frames, as they loaded before the pull was used |
| `attribution` | The workload that opened a socket, named on every flow | Turned on in the configuration and attached on the node | Flows carry no workload name and everything else is unchanged |
| `process_tracing` | The process behind a flow or an alert, with its command line and lineage | Turned on in the configuration and attached on the node | Flows and alerts carry no process and everything else is unchanged |
| `workload_firewall` | Rules on what a named workload may connect to, send to or bind, decided in the syscall | Turned on in the configuration and attached on the node | No workload rule is enforced, and a configuration that needs one refuses to start rather than running unenforced |
| `cgroup_labels` | A workload label set on a cgroup directory read by the kernel at the call, for a cgroup the agent has not resolved yet | A kernel built with it | Labels are read by the agent off the cgroup directory when it resolves the cgroup |
| `quarantine` | A workload cut off from the network in the kernel for a bounded time | Turned on in the configuration and attached on the node | A quarantine is refused with the reason and the alert still fires |
| `process_signal` | A process stopped by a signal sent from the kernel | Turned on in the configuration and attached on the node | A signal is refused with the reason and the alert still fires |
| `immediate_signal` | A signal that reaches its target at once, even a process making no syscall | A kernel built with it | The signal waits for the target's next syscall, and a target making none within the window is reported as a survivor |
| `dlp_whole_record` | A DLP event carrying a whole TLS record, up to dlp.record_bytes of plaintext, read straight into the ring buffer | A kernel built with it | The DLP probes copy at most 4,096 bytes of each buffer, and a pattern past them is not seen |
| `network_executables` | The list of executables allowed to reach the network, decided before the socket exists | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | An observing list is skipped with the reason and an enforcing list refuses to start the agent |
| `executable_digest` | Each executable's SHA-256 taken from IMA's hash at the exec, on hosts where IMA is also active, and kept on the file until it is written | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | The agent reads each executable itself, once per file, and the digest it keeps is the same SHA-256 |
| `write_refusal` | A write-open refused past a count, before a byte is written | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | A fanotify permission group refuses on at most 4,096 marked inodes, and where that cannot run the mass encryption detection and its stop remain |
| `host_refuse` | A host rule refusing an exec, a connect, a bind, a chroot or an AF_ALG bind with EPERM, before the act | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | The act is reported once made, and a rule in force stops the process after it where response.kill_process is enabled |
| `host_refuse_host_hooks` | A host rule hearing or refusing a gain of root, a kernel module load, a ptrace attach or a mount, before the act | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Nothing hears those acts: a rule naming them is not applicable and says why |
| `self_protection` | The agent's own maps and links refused to every other task | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | The agent's objects are guarded only by the privilege it takes to reach them, and the node reports itself unprotected |
| `tamper_protection` | A signal, a trace or an unpin aimed at the agent refused unless a signed stop opened the window | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Root stops the agent like any process, and the fleet raises the silence after the fact |
| `tcp_send_timestamps` | The time each write waits to be queued, handed to the driver and acknowledged, timed by the kernel per edge | Turned on in the configuration and attached on the node | Round-trip times are still sampled when a connection opens and closes, and no write is timed |
| `qos_departure_time` | An egress pipe or workload held to its rate by a departure time the fq qdisc honours, so traffic above the rate waits instead of being dropped | Fq as the root qdisc of the interface the traffic leaves on, or mq with fq under every queue, put there by qos.install_fq or by hand | The pipe polices: packets above the rate are dropped by a token bucket, and TCP backs off on the losses |
| `routing_policies` | Traffic selected by source, zone, mark or DSCP leaving through a named gateway or table, by kernel routing rules the agent writes and withdraws while the gateway's health check fails | Routing turned on in the configuration and CAP_NET_ADMIN held in the host network namespace, which the rootless split does not give the agent | Every packet follows the main table's default route, which the gateway failover elects |
| `tpm_quote` | Every program the agent loads measured into a PCR of the node's TPM by the warden, before the kernel is asked and with the kernel's answer after | Attestation.tpm turned on and a TPM the warden reaches through its resource manager | Programs load unmeasured, said once in the log, and every load runs as it does without attestation |
| `ima_executables` | IMA's measurement list holding the warden's own executable with a SHA-256 digest, read as evidence that IMA attests the executables this host runs | Attestation.tpm turned on, and an IMA policy measuring executables with SHA-256 digests, such as ima_policy=tcb with ima_hash=sha256 | The PCR holds the program loads alone, and the binaries that loaded them are not attested by IMA |

<!-- END GENERATED ABOVE THE FLOOR -->

## Feature-to-Kernel-Version Matrix

Every eBPF feature used by eBPFsentinel, the minimum kernel version, and which program relies on it.

### Helper Functions

| Feature | Min Kernel | Used By | Reference |
|---------|-----------|---------|-----------|
| [`bpf_map_lookup_elem`](https://docs.ebpf.io/linux/helper-function/bpf_map_lookup_elem/) | 3.19+ | All programs | Map read on every packet path |
| [`bpf_l3_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l3_csum_replace/) | 4.1+ | tc-nat-ingress, tc-nat-egress, tc-scrub | IP header checksum update |
| [`bpf_l4_csum_replace`](https://docs.ebpf.io/linux/helper-function/bpf_l4_csum_replace/) | 4.1+ | tc-nat-ingress, tc-nat-egress, tc-scrub | TCP/UDP checksum update |
| [`bpf_skb_store_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_skb_store_bytes/) | 4.1+ | tc-nat-ingress, tc-nat-egress, tc-scrub | Packet byte rewriting |
| [`bpf_skb_load_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_skb_load_bytes/) | 4.5+ | tc-ids, tc-dns, tc-scrub | Payload copy into the event record, TCP option reads |
| [`bpf_get_smp_processor_id`](https://docs.ebpf.io/linux/helper-function/bpf_get_smp_processor_id/) | 4.1+ | xdp-firewall, xdp-ratelimit, xdp-loadbalancer, tc-ids, tc-threatintel, tc-qos | CPU number carried in the event record |
| [`bpf_tail_call`](https://docs.ebpf.io/linux/helper-function/bpf_tail_call/) | 4.2+ | xdp-firewall, xdp-ratelimit | Chaining to reject, VIP announce, rate limit and load balancer |
| [`bpf_clone_redirect`](https://docs.ebpf.io/linux/helper-function/bpf_clone_redirect/) | 4.2+ | tc-ids | Mirror a matched packet to the capture interface |
| [`bpf_csum_diff`](https://docs.ebpf.io/linux/helper-function/bpf_csum_diff/) | 4.6+ | tc-scrub | Checksum delta for the rewritten IP fields and TCP options |
| [`bpf_get_current_pid_tgid`](https://docs.ebpf.io/linux/helper-function/bpf_get_current_pid_tgid/) | 4.2+ | uprobe-dlp | Attribute a TLS write to its process |
| [`bpf_probe_read_user`](https://docs.ebpf.io/linux/helper-function/bpf_probe_read_user/) | 5.5+ | uprobe-dlp | Read the plaintext buffer from the traced process |
| [`bpf_probe_read_kernel`](https://docs.ebpf.io/linux/helper-function/bpf_probe_read_kernel/) | 5.5+ | xdp-firewall, tc-conntrack, uprobe-dlp | Read `nf_conn` fields and the kernel TLS message iterator at BTF-resolved offsets |
| [`bpf_get_current_cgroup_id`](https://docs.ebpf.io/linux/helper-function/bpf_get_current_cgroup_id/) | 4.18+ | uprobe-dlp, tracepoint-process, cgroup-attribution, cgroup-workload-firewall, cgroup-connect-redirect, cgroup-clusterip, lsm-host-refuse, lsm-write-refusal | Container attribution from the running task, outside the TC path |
| [`bpf_skb_cgroup_id`](https://docs.ebpf.io/linux/helper-function/bpf_skb_cgroup_id/) | 4.18+ | tc-ids, tc-threatintel, tc-dns, tc-qos, cgroup-workload-firewall | Container attribution from the socket a packet carries, on either hook; 0 for a packet without a full socket |
| [`bpf_fib_lookup`](https://docs.ebpf.io/linux/helper-function/bpf_fib_lookup/) | 4.18+ | xdp-firewall, xdp-loadbalancer | FIB routing enrichment, DNAT next hop |
| [`bpf_get_prandom_u32`](https://docs.ebpf.io/linux/helper-function/bpf_get_prandom_u32/) | 4.1+ | tc-ids, tc-qos, tc-scrub | Kernel-side sampling, loss emulation, IP ID randomization |
| [`bpf_get_socket_cookie`](https://docs.ebpf.io/linux/helper-function/bpf_get_socket_cookie/) | 4.12+ | tc-ids, tc-threatintel, tc-qos | Per-connection flow identity |
| [`bpf_redirect_map`](https://docs.ebpf.io/linux/helper-function/bpf_redirect_map/) | 4.14+ | xdp-loadbalancer (DEVMAP) | Wire-speed backend forwarding |
| [`bpf_redirect`](https://docs.ebpf.io/linux/helper-function/bpf_redirect/) | 4.4+ | xdp-loadbalancer | Backend forwarding without a DevMap entry |
| [`bpf_xdp_adjust_tail`](https://docs.ebpf.io/linux/helper-function/bpf_xdp_adjust_tail/) | 4.15+ | xdp-firewall-reject, xdp-ratelimit-syncookie | Resize the forged reply |
| [`bpf_xdp_get_buff_len`](https://docs.ebpf.io/linux/helper-function/bpf_xdp_get_buff_len/) | 5.18+ | xdp-firewall, xdp-firewall-reject, xdp-ratelimit-syncookie, xdp-loadbalancer | Length of a frame larger than one buffer, every buffer counted |
| [`bpf_xdp_load_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_xdp_load_bytes/) | 5.18+ | xdp-firewall-reject | Copy the IPv4 header an ICMP unreachable quotes, options included |
| [`bpf_xdp_store_bytes`](https://docs.ebpf.io/linux/helper-function/bpf_xdp_store_bytes/) | 5.18+ | xdp-firewall-reject | Write that quote into the forged reply |
| [`bpf_ktime_get_boot_ns`](https://docs.ebpf.io/linux/helper-function/bpf_ktime_get_boot_ns/) | 5.8+ | Most programs | Suspend-aware timestamps |
| [`bpf_ktime_get_coarse_ns`](https://docs.ebpf.io/linux/helper-function/bpf_ktime_get_coarse_ns/) | 5.11+ | xdp-ratelimit | Cheap clock for token-bucket refill |
| [`bpf_ringbuf_reserve`](https://docs.ebpf.io/linux/helper-function/bpf_ringbuf_reserve/) | 5.8+ | Every event-emitting program | Ring buffer record reservation |
| [`bpf_ringbuf_submit`](https://docs.ebpf.io/linux/helper-function/bpf_ringbuf_submit/) | 5.8+ | Every event-emitting program | Ring buffer record submission |
| [`bpf_ringbuf_discard`](https://docs.ebpf.io/linux/helper-function/bpf_ringbuf_discard/) | 5.8+ | Every event-emitting program | Drop a reservation whose payload read failed |
| [`bpf_ringbuf_query`](https://docs.ebpf.io/linux/helper-function/bpf_ringbuf_query/) | 5.8+ | Every event-emitting program | Backpressure at 3/4 full and batched reader wakeups |
| [`bpf_check_mtu`](https://docs.ebpf.io/linux/helper-function/bpf_check_mtu/) | 5.12+ | xdp-firewall, xdp-ratelimit, xdp-loadbalancer | MTU validation before pass or forward |
| [`bpf_skb_ecn_set_ce`](https://docs.ebpf.io/linux/helper-function/bpf_skb_ecn_set_ce/) | 5.1+ | tc-qos | ECN congestion marking instead of dropping |
| [`bpf_skb_set_tstamp`](https://docs.ebpf.io/linux/helper-function/bpf_skb_set_tstamp/) | 5.18+ | tc-qos | Earliest-departure-time pacing |
| [`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/) | 5.17+ | xdp-firewall, tc-nat-ingress, tc-nat-egress, tc-scrub | Rule set iteration |
| [`bpf_tcp_raw_gen_syncookie_ipv4`](https://docs.ebpf.io/linux/helper-function/bpf_tcp_raw_gen_syncookie_ipv4/) / `_ipv6` | 6.0+ | xdp-ratelimit-syncookie | Forge a SYN cookie without a socket |
| [`bpf_tcp_raw_check_syncookie_ipv4`](https://docs.ebpf.io/linux/helper-function/bpf_tcp_raw_check_syncookie_ipv4/) / `_ipv6` | 6.0+ | xdp-ratelimit | Validate the returning ACK |

This table is generated from the same requirement table the agent probes with (`crates/adapters/src/ebpf/helper_probe.rs`), which a unit test keeps in step with the program sources: a helper call added without a matching entry fails the build rather than surfacing as a verifier rejection on an operator's kernel.

### Map Types

| Feature | Min Kernel | Used By | Reference |
|---------|-----------|---------|-----------|
| [`BPF_MAP_TYPE_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_HASH/) | 3.19+ | xdp-firewall, xdp-ratelimit, xdp-loadbalancer, xdp-vip-announcer, tc-ids, tc-nat-ingress, tc-nat-egress, tc-qos | Exact-match rules and configuration |
| [`BPF_MAP_TYPE_ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_ARRAY/) | 3.19+ | Most programs | Configuration slots and indexed rule tables |
| [`BPF_MAP_TYPE_PROG_ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_PROG_ARRAY/) | 4.2+ | xdp-firewall, xdp-ratelimit | Tail-call chaining |
| [`BPF_MAP_TYPE_PERCPU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_PERCPU_HASH/) | 4.6+ | xdp-vip-announcer | Per-CPU announce state |
| [`BPF_MAP_TYPE_PERCPU_ARRAY`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_PERCPU_ARRAY/) | 4.6+ | Every program but xdp-pass | Per-CPU metrics counters and scratch space |
| [`BPF_MAP_TYPE_LRU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LRU_HASH/) | 4.10+ | tc-nat-ingress, uprobe-dlp, xdp-firewall-reject | Auto-evicting state (hairpin mappings, pending TLS reads) |
| [`BPF_MAP_TYPE_LRU_PERCPU_HASH`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LRU_PERCPU_HASH/) | 4.10+ | xdp-ratelimit, tc-qos | Rate-limit buckets and per-flow departure times |
| [`BPF_MAP_TYPE_LPM_TRIE`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_LPM_TRIE/) | 4.11+ | xdp-firewall, xdp-ratelimit, tc-ids, tc-nat-ingress, tc-nat-egress, tc-qos, tc-threatintel | CIDR matching |
| [`BPF_MAP_TYPE_DEVMAP`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_DEVMAP/) | 4.14+ | xdp-loadbalancer | Redirect to a backend interface |
| [`BPF_MAP_TYPE_RINGBUF`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_RINGBUF/) | 5.8+ | xdp-firewall, xdp-ratelimit, xdp-loadbalancer, tc-ids, tc-threatintel, tc-dns, tc-qos, uprobe-dlp | Kernel to userspace events |
| [`BPF_MAP_TYPE_BLOOM_FILTER`](https://docs.ebpf.io/linux/map-type/BPF_MAP_TYPE_BLOOM_FILTER/) | 5.16+ | tc-threatintel | IOC pre-filtering |

### KFuncs

KFuncs are bound manually through `crates/ebpf-helpers/src/kfuncs.rs`: aya 0.16 relocates none of them, so the agent loads every program that calls one with its own loader. See [KFuncs](kfuncs.md) for full per-kfunc semantics and safe-wrapper coverage.

| Feature | Min Kernel | Used By | Reference |
|---------|-----------|---------|-----------|
| `bpf_skb_ct_lookup` / `bpf_ct_release` | 5.18+ | tc-conntrack, tc-ids | Read kernel netfilter conntrack from TC |
| `bpf_xdp_ct_lookup` / `bpf_ct_release` | 5.18+ | xdp-firewall | Read kernel netfilter conntrack from XDP |
| `bpf_ct_change_timeout` | 6.0+ | tc-ids, xdp-firewall | Kill a flow by expiring its conntrack entry |
| `bpf_skb_get_xfrm_info` / `bpf_skb_set_xfrm_info` | 6.2+ | tc-nat-ingress (get), tc-nat-egress (set) | IPsec interface steering via `xfrmi` devices |
| `bpf_xdp_metadata_rx_hash` / `bpf_xdp_metadata_rx_timestamp` | 6.3+ | xdp-firewall, xdp-ratelimit, xdp-loadbalancer | NIC RSS hash and hardware RX timestamp |
| `bpf_dynptr_from_skb` / `bpf_dynptr_from_xdp` / `bpf_dynptr_size` | 6.4+ | tc-ids (skb), xdp-firewall (xdp) | Full packet length, fragments included |
| `bpf_skb_set_fou_encap` | 6.4+ | tc-nat-egress | FOU/GUE encapsulation metadata |
| `bpf_xdp_metadata_rx_vlan_tag` | 6.8+ | xdp-firewall | Hardware-offloaded VLAN tag |
| `bpf_cast_to_kern_ctx` / `bpf_sock_ops_enable_tx_tstamp` | 6.15+ | tracepoint-tcp-health | Send latency per write (capability `tcp_send_timestamps`) |
| `bpf_get_task_exe_file` / `bpf_put_file` | 6.12+ | lsm-exec-digest | Digest of the executable in the kernel (capability `executable_digest`) |
| `bpf_copy_from_user_task_str` | 6.15+ | tracepoint-process | Command line read at exec (capability `copy_from_user_str`) |
| `bpf_probe_read_user_dynptr` | 6.16+ | uprobe-dlp | Whole TLS record copied (capability `dlp_whole_record`) |
| `bpf_cgroup_read_xattr` | 6.17+ | cgroup-workload-firewall | Workload label read off the cgroup (capability `cgroup_labels`) |
| `bpf_strcmp` | 6.17+ | lsm-tamper-guard | Name comparison in the tamper guard (capability `tamper_protection`) |
| `bpf_xdp_pull_data` | 6.18+ | xdp-firewall, xdp-loadbalancer | Headers of multi-buffer frames (capability `xdp_pull_data`) |

The kfuncs from `bpf_cast_to_kern_ctx` down are probed at startup and each has a fallback, named by its capability in `/api/v1/ebpf/kernel-features`. Container attribution uses the `bpf_get_current_cgroup_id` and `bpf_skb_cgroup_id` helpers above; no RCU or iterator kfunc is called.

### Other Kernel Features

| Feature | Min Kernel | Description |
|---------|-----------|-------------|
| CO-RE / BTF | 5.8+ | Compile Once, Run Everywhere - portable eBPF binaries |
| `CONFIG_DEBUG_INFO_BTF` | 5.2+ | Type information embedded in vmlinux |
| BPF filesystem pinning | 5.8+ | `/sys/fs/bpf/` map sharing across programs |
| `kprobe_multi` link (`BPF_TRACE_KPROBE_MULTI`) | 5.18+ | Kernel TLS probes of `uprobe-dlp` on `tls_sw_sendmsg`/`tls_sw_recvmsg` |
| BPF token delegation | 6.9+ (below the 6.18 floor) | Sandboxed BPF object loading from unprivileged user namespaces |
| Netkit device + `BPF_NETKIT_PRIMARY` attach | 6.7+ | Native TC-program attach to netkit interfaces via `BPF_LINK_CREATE` (Cilium 1.16+ pod networking); standard interfaces fall back to TC clsact |

## How the Programs Use the Kernel

### Firewall: Layered Rule Lookup

**Program:** `xdp-firewall`

After the overload set and the kernel conntrack lookup, a packet is matched in this order, the first hit deciding:

| Step | Map | Match Type |
|------|-----|------------|
| 1 | `FW_LPM_*` (LPM trie) | Source CIDR, then destination CIDR |
| 2 | `FW_HASH_5TUPLE` (hash) | Exact 5-tuple |
| 3 | `FW_HASH_PORT` (hash) | Protocol + port |
| 4 | `FIREWALL_RULES` / `FIREWALL_RULES_V6` + `bpf_loop` | Every other rule shape, up to 4096 per family |

NAT has no hash or LPM level: `tc-nat-ingress` and `tc-nat-egress` scan `NAT_DNAT_RULES` / `NAT_SNAT_RULES` (256 entries) with `bpf_loop`. From 8 rules in a direction, the rule found for each set of match values is recorded (`NAT_DNAT_DECISIONS`, `NAT_SNAT_DECISIONS`), so a packet whose values were already seen under the current rule set skips the scan.

### Rate Limiter: One Bucket Map

**Program:** `xdp-ratelimit`

Every algorithm keeps its state in one `RL_BUCKETS` map (`LruPerCpuHashMap`) holding a discriminated union (`RateLimitBucketUnion`, 64 bytes). Its size comes from `ratelimit.max_buckets`, 65,536 by default.

### Load Balancer: Two-Level HashMap

**Program:** `xdp-loadbalancer`

- `LB_SERVICES` (HashMap, 4096 entries) → `LbServiceConfigV2` (8 bytes: algorithm, mode, backend count, first backend id)
- `LB_BACKENDS` (HashMap, 65536 entries) → `LbBackendEntry`

The map holds 4096 services; the agent runs at most 64 (`loadbalancer.services`), and a file naming more is refused when it is loaded or reloaded. Each service has up to 256 backends.

### Conntrack: Kernel Netfilter Kfuncs

**Programs:** `tc-conntrack`, `xdp-firewall`

Connection tracking uses kernel netfilter directly via `bpf_skb_ct_lookup` / `bpf_xdp_ct_lookup` kfuncs (kernel 5.18+). Connection state comes from the kernel, which manages it; the agent keeps no connection table of its own. NAT is the one exception: `tc-nat-ingress` and `tc-nat-egress` keep their own reply tuples in LRU tables (`NAT_DNAT_REVERSE`, `NAT_SNAT_REVERSE` and their IPv6 twins, see [Maps](maps.md)) to reverse a translation, rather than asking the kernel's conntrack to do it. `nf_conn` field offsets are resolved at startup from vmlinux BTF and pushed to the `CT_NF_CONN_OFFSETS` Array map. The `INTERFACE_GROUPS` map (6 programs) is pinned to `/sys/fs/bpf/`.

### Attribution: Four Hooks Off the Datapath

**Programs:** `cgroup-attribution`, `tracepoint-process`

Naming the process behind a flow is done by four program types that sit outside the packet path. None of them enforces: every one returns the allow verdict and writes a single record, so a kernel refusing the attach costs a name and never a packet.

| Program type | Hooks | Min Kernel | What its absence costs |
|---|---|---|---|
| `cgroup_sock_addr` | `connect4`, `connect6`, `sendmsg4`, `sendmsg6` | 4.17+ (`sendmsg*` 4.18+) | No socket is recorded as a task opens or sends on it, so an outbound flow carries no workload at all |
| `cgroup_sock` | `post_bind4`, `post_bind6` | 4.17+ | A listening socket is unnamed, so an inbound flow reaching it carries no workload |
| `sock_ops` | `BPF_CGROUP_SOCK_OPS` | 4.13+ | The socket cookie is never joined to the established connection, so conntrack entries and tc alerts fall back to a five-tuple correlation and the workload is reported as `flow` rather than `socket` |
| `raw_tracepoint` | `sched_process_exec`, `sched_process_exit` | 4.17+ | No process table is kept, so a pid resolves to no executable, container, image or unit and the block carries the pid alone |

Every hook is well under the agent's 6.18 floor, so a refusal is a host decision rather than a kernel version: a cgroup v1 hierarchy, a container with no access to the host's cgroup root, a locked-down `bpf()` or a tracepoint the kernel was built without. The attach is all-or-nothing per object, with one exception stated below - a partial set of socket hooks is reported as not attached, because half the hooks would make an absent workload mean two different things.

The exception is the `sock_ops` join, which is the one hook of the object that may be absent on its own. It is also the only program here calling `bpf_get_socket_cookie` from a `sock_ops` context, and a kernel is allowed to take every other hook and refuse that one helper to that one program type. Rather than lose every hook to that, the agent loads the join as optional: the six socket hooks attach, `Socket attribution` reports `attached` with six hooks and a reason carrying the kernel's own error, and an established flow is matched to its socket by five-tuple, so the workload arrives with `flow` as its source rather than `socket`. Every socket is still named. The reason is in the `ebpf kernel-features` output and in `/api/v1/ebpf/kernel-features`, so a host that pays this fallback says so rather than looking identical to one that does not.

What the host actually did is answered per node rather than inferred from this table:

```bash
ebpfsentinel-agent ebpf kernel-features
```

The `Workload firewall`, `Socket attribution` and `Process tracing` sections of that output name the hooks that took, the cgroup they sit on, and the reason where nothing attached. The configuration for both, and the counters they export, are in [attribution](../configuration/attribution.md) and [the process table](../configuration/process-table.md).

### Workload Rules: The One Object That Answers a Syscall

**Programs:** `cgroup-workload-firewall`

A firewall rule naming a workload is decided in the task's own `connect()`, `sendmsg()` or `bind()`, on the same cgroup the attribution object sits on and with the opposite posture: these hooks refuse.

| Program type | Hooks | Min Kernel | What its absence costs |
|---|---|---|---|
| `cgroup_sock_addr` | `connect4`, `connect6`, `sendmsg4`, `sendmsg6` | 4.17+ (`sendmsg*` 4.18+) | A rule naming a workload decides nothing about what that workload reaches |
| `cgroup_sock_addr` | `bind4`, `bind6` | 4.17+ | A rule about where a workload may listen decides nothing. These are the pre-bind hooks: the post-bind pair runs after the kernel assigned the address and cannot refuse it |

The attach is all-or-nothing, with no optional hook: half a policy is a policy that reads as in force and is not. What a refusal costs depends on the document rather than on the host. A policy whose rules all observe loses its readings and the agent starts, saying so. A policy with one enforcing rule stops the agent at start-up and a reload carrying one is rejected whole, because an agent reporting healthy while a deny rule enforces nothing is the failure this object exists to avoid.

### Tiered Ring Buffer Records

**Programs:** `tc-ids`, `tc-dns`, `uprobe-dlp`

Events are fixed-size records; a program that carries a payload reserves a small record when the payload fits and a large one otherwise (for `tc-dns`, 128 or 512 bytes of DNS message), so a short payload does not occupy a full-size slot. No `bpf_dynptr` ring buffer reservation is used.

## Distribution Compatibility

What matters is the running kernel, not the release: any distribution booting 6.18 or later with BTF works. Older LTS distributions need the vendor's backport or HWE kernel, and the releases whose vendor ships none are not supported.

| Distribution | Stock Kernel | Supported |
|-------------|--------------|-----------|
| Ubuntu 26.04 LTS | 7.0 | Yes |
| Ubuntu 24.04 (HWE kernel) | 7.0 since 24.04.5 | Yes, with `linux-generic-hwe-24.04` on any 24.04 host kept up to date |
| Ubuntu 24.04 (GA kernel) | 6.8 | No - move to the HWE kernel |
| Ubuntu 22.04 LTS | 5.15 (HWE 6.8) | No |
| Debian 13 (Trixie) | 6.12 (backports 6.18 and later) | Yes, with the `trixie-backports` kernel |
| Debian 12 (Bookworm) | 6.1 (backports 6.12) | No |
| Fedora 43+ | Current stable | Yes |
| openSUSE Tumbleweed | Rolling | Yes |
| SLES 16 / openSUSE Leap 16 | 6.12 | No |
| RHEL / Rocky / AlmaLinux 10 | 6.12 | No - only ELRepo's mainline `kernel-ml` reaches 6.18 |
| RHEL / Rocky / AlmaLinux 9 | 5.14 | No - only ELRepo's mainline `kernel-ml` reaches 6.18 |
| Arch Linux | Rolling | Yes |
| Alpine 3.23+ | `linux-lts` 6.18 | Yes |
| Alpine 3.22 and earlier | `linux-lts` 6.12 or older | No |
| NixOS 26.05+ | 6.18 | Yes |
| NixOS 25.11 | 6.12 | Yes, with `boot.kernelPackages = pkgs.linuxPackages_6_18` |
| Talos Linux 1.12+ | 6.18 | Yes |
| Flatcar Container Linux | 6.18 in the releases of 2026 | On a release that runs 6.18 |

**Not supported:** macOS, Windows, FreeBSD (no Linux eBPF subsystem).

**Architectures:** x86_64 (primary, every integration lane runs here); aarch64/ARM64 binaries and images are built natively by the release pipeline but not exercised by the integration lanes.

## Verifying Kernel Support

```bash
# Check kernel version (must be >= 6.18)
uname -r

# Check BTF support
ls /sys/kernel/btf/vmlinux

# Check available eBPF helpers (requires bpftool)
sudo bpftool feature probe kernel

# Check specific map type support
sudo bpftool feature probe kernel | grep -i "map_type hash"
sudo bpftool feature probe kernel | grep -i lpm

# Check loaded eBPF programs
sudo bpftool prog list

# Check loaded eBPF maps
sudo bpftool map list
```
