# Compatibility

## Platform

**Linux only.** Requires kernel **6.18+** with BTF support.

Not supported: macOS, Windows, FreeBSD (no Linux eBPF subsystem).

The 6.18 floor is the long-term kernel of 2025 and the first release that verifies the signature of a BPF program (Ubuntu 26.04, Ubuntu 24.04's HWE line, Talos 1.12, GKE Container-Optimized OS 133 and EKS Amazon Linux 2023 run it or later). Everything the agent needs is in it:
**`BPF_TOKEN_CREATE` + `BPF_F_TOKEN_FD`** (kernel 6.9) is how the agent loads
its programs without holding `CAP_BPF` or `CAP_SYS_ADMIN` itself, and the
kfuncs the programs call arrived between 5.18 and 6.18, the newest
`bpf_xdp_pull_data` ([KFuncs](../kernel/kfuncs.md) lists each with the program
calling it). They all exist on every supported kernel, but the file kfuncs of
6.12 load only in a sleepable context behind the BPF LSM, so they are probed
at startup rather than assumed.

## Distributions

What matters is the running kernel, not the release: any distribution booting
6.18 or later with BTF (`/sys/kernel/btf/vmlinux`) works.

| Distribution | Supported | Notes |
|-------------|-----------|-------|
| Ubuntu 26.04 LTS | Yes | Ships 7.0 |
| Ubuntu 24.04 with the HWE kernel | Yes | `linux-generic-hwe-24.04` is 7.0 since 24.04.5 (6.17 in 24.04.4 was below the floor); any 24.04 host kept up to date gets it, whatever point release it was installed from |
| Ubuntu 24.04 on its GA kernel | No | Ships 6.8 - `apt install linux-generic-hwe-24.04` and reboot |
| Ubuntu 22.04 | No | The HWE kernel stops at 6.8 |
| Debian 13 with the backports kernel | Yes | `apt install -t trixie-backports linux-image-amd64` installs 6.18 or later |
| Debian 13 on its stock kernel | No | Ships 6.12 |
| Debian 12 | No | Ships 6.1, and its backports kernel stops at 6.12 |
| Fedora 43+ | Yes | Kernel updates keep released Fedora on current stable |
| openSUSE Tumbleweed | Yes | Rolling |
| SLES 16 / openSUSE Leap 16 | No | Ships 6.12 for the release's life |
| RHEL / Rocky / AlmaLinux 10 | No | Ships 6.12 for the release's life; only ELRepo's mainline `kernel-ml` reaches 6.18 |
| RHEL / Rocky / AlmaLinux 9 | No | Ships 5.14; only ELRepo's mainline `kernel-ml` reaches 6.18 |
| Alpine 3.23+ | Yes | `linux-lts` is 6.18 |
| Alpine 3.22 and earlier | No | `linux-lts` 6.12 or older is below the floor |
| Arch Linux | Yes | Rolling |
| NixOS 26.05+ | Yes | The default kernel is 6.18 |
| NixOS 25.11 | With `linuxPackages_6_18` | `boot.kernelPackages = pkgs.linuxPackages_6_18` |
| Talos Linux 1.12+ | Yes | Ships 6.18; Talos 1.11 and earlier ship 6.12 or older |
| Flatcar Container Linux | Where the release runs 6.18 | Releases of 2026 ship 6.18, earlier ones 6.12: read `uname -r` on the image |

## Managed Node Images

A managed cluster decides the node kernel, so the question is which node image
the provider runs and what the operator can turn to reach 6.18. The agent
refuses to start below the floor and says which kernel it found, so a node that
is out says so at startup rather than loading half its programs.

| Provider and node image | Supported | Kernel | The operator's lever |
|-------------------------|-----------|--------|----------------------|
| GKE, Container-Optimized OS milestone 133 and later | Yes | 6.18 | The cluster version: COS has no package manager, so the node image follows the GKE version and nothing else |
| GKE, Container-Optimized OS milestones 125 to 129 | No | 6.12 | Upgrade the cluster to a version whose default COS image is milestone 133 or later |
| GKE, Container-Optimized OS milestone 121 and earlier | No | 6.6 or older | Upgrade the cluster to a version whose default COS image is milestone 133 or later |
| GKE, Ubuntu node images | Where the image's kernel is 6.18 or later | Per image | The node image version, chosen per node pool; read `uname -r` on one node before rolling out |
| EKS, Amazon Linux 2023 on the 6.18 kernel | Yes | 6.18 | The AMI: AL2023's default kernel since 2026-08-17; a node group on an older AMI moves by updating its release version |
| EKS, Amazon Linux 2023 on the 6.1 or 6.12 kernel | No | 6.1 or 6.12 | Update the node group to an AMI on the 6.18 kernel, or build a custom AMI from `awslabs/amazon-eks-ami` on that stream |
| EKS, Bottlerocket `aws-k8s-1.36` and later, outside FIPS | Yes | 6.18 | The variant, which follows the Kubernetes version |
| EKS, Bottlerocket FIPS variants and `aws-k8s-1.35` and earlier | No | 6.12 or older | Move the node group to a non-FIPS 1.36 or later variant |
| AKS, Ubuntu 26.04 node images | Yes | 7.0 | The node pool's OS SKU: in preview from Kubernetes 1.36, and what the `Ubuntu` SKU defaults to from 1.38 |
| AKS, Ubuntu 24.04 node images | No | 6.8 | Move the node pool to Ubuntu 26.04 |
| AKS, Azure Linux 3.0 and Ubuntu 22.04 node images | No | 6.6 and 5.15 | Move the node pool to Ubuntu 26.04; Azure Linux 4.0 runs 6.18 and qualifies once AKS offers it |
| Scaleway Kapsule | Not measured | Not published | Read `uname -r` on one node before rolling out |

## The BPF LSM at Boot

Three protections need the BPF LSM, `bpf` among the LSMs the kernel starts
with: the warden refusing a program load nobody signed, the
[network executables list](../configuration/workload-firewall.md) and the agent's
self-protection guard. Without them the agent runs and says which is off. A
kernel started without `lsm=` on its command line starts the list it was built
with, read for every image above from the kernel each one installs
([record](https://github.com/ebpfsentinel/ebpfsentinel/blob/main/tests/integration/records/2026-11-23-bpf-lsm-by-distribution.md),
script `tests/integration/scripts/lsm-defaults.py`):

| `bpf` at boot | Distributions and node images |
|---|---|
| Yes | Ubuntu 26.04 and 24.04 HWE (AKS included), Debian 13 backports, Fedora, openSUSE Tumbleweed, Arch Linux, NixOS 26.05, Talos, Amazon Linux 2023 and Bottlerocket on 6.18 (EKS) |
| No, add `bpf` to `lsm=` | Alpine `linux-lts`, Flatcar |
| Not measured | Container-Optimized OS (GKE): read `/sys/kernel/security/lsm` on a node |

A command line that sets `lsm=` overrides the built list.
`ebpfsentinel-agent ebpf host-check` answers for your host in one line and names
the `lsm=` value to set.

## Architectures

| Architecture | Status |
|-------------|--------|
| x86_64 | Primary; every integration lane runs here |
| aarch64 (ARM64) | Binaries and images built natively by the release pipeline; not exercised by the integration lanes |

## Containers

The agent is split in two containers, both on the host network:

| Container | User | Privileges |
|-----------|------|------------|
| Warden | root | `SYS_ADMIN`, `NET_ADMIN`, `NET_RAW`, `SYS_PTRACE`, `BPF`, `PERFMON`, `DAC_READ_SEARCH`; read-only root filesystem; the runtime's AppArmor and seccomp profiles off, replaced by the warden's own no-new-privileges and seccomp filter, set before it serves |
| Agent | `65534` | `cap_drop: ALL`; AppArmor unconfined; seccomp either unconfined or the tailored profile `ebpfsentinel-agent.json`, a release asset |

Neither runs `--privileged`. The warden delegates a bpffs to the agent, which
unshares a user namespace and loads its own programs through a BPF token; the
warden then brokers the few operations a token does not cover (conntrack
teardown, pcap sockets, gratuitous ARP, DLP uprobe links). The host needs
unprivileged user namespaces enabled. See the
[BPF token guide](deployment/bpf-token.md) and [Docker](deployment/docker.md).

## Orchestrators

| Orchestrator | Deployment |
|-------------|-----------|
| Kubernetes 1.30+ | DaemonSet with `hostNetwork: true`; the warden runs as a native sidecar (init container with `restartPolicy: Always`), the agent as uid 65534 with every capability dropped. The chart refuses an older cluster: native sidecars are on by default from 1.29 and the `preStop` sleep action the agent drains with from 1.30. See [Kubernetes](deployment/kubernetes.md) |
| Docker Compose | `compose.yaml`, a release asset beside the seccomp profile it names: warden and agent services, `network_mode: host`. See [Docker](deployment/docker.md#docker-compose) |

## Kernel Feature Matrix

All features require kernel **6.18+**, the agent's floor. Here is when each eBPF feature the agent relies on became available:

| Feature / Helper | Kernel | Used By |
|-----------------|--------|---------|
| `BPF_TOKEN_CREATE` + `BPF_F_TOKEN_FD` | 6.9+ | Loading every program without `CAP_BPF` in the agent |
| `BPF_MAP_TYPE_ARENA` + `bpf_arena_alloc_pages` | 6.9+ | Not used - evaluated for zero-copy delivery, unusable on the `bpfel` target (verifier rejects the untyped arena pointer; alloc kfunc is sleepable-only) |
| `bpf_xdp_metadata_rx_vlan_tag` kfunc | 6.8+ | Hardware-offloaded 802.1Q VLAN tag read in XDP |
| `bpf_skb_get/set_xfrm_info` kfuncs | 6.2+ | XFRM interface metadata in TC |
| `bpf_skb_get/set_fou_encap` kfuncs | 6.4+ | FOU/GUE encapsulation metadata in TC |
| `bpf_xdp_metadata_rx_hash` / `rx_timestamp` kfuncs | 6.3+ | NIC hash and hardware timestamp in XDP |
| `bpf_skb_ct_*` / `bpf_xdp_ct_*` / `bpf_ct_*` kfuncs | 5.18+ (`bpf_ct_change_timeout` 6.0+) | Kernel conntrack lookup and flow kill |
| `bpf_dynptr_*` kfuncs | 6.4+ | Full packet length in the IDS and the XDP firewall |
| `bpf_tcp_raw_gen_syncookie_ipv4/_ipv6` | 6.0+ | Forging the SYN-ACK cookie in `xdp-ratelimit-syncookie` |
| `bpf_tcp_raw_check_syncookie_ipv4/_ipv6` | 6.0+ | Validating the returning ACK in `xdp-ratelimit` |
| `bpf_loop` | 5.17+ | XDP firewall rule iteration, NAT rule scanning |
| `bpf_check_mtu` | 5.12+ | MTU validation in XDP rate limiting and firewall |
| BPF ring buffer | 5.8+ | Event emission from the eight programs that report events |
| `bpf_ringbuf_query` | 5.8+ | Backpressure and batched reader wakeups, in every event-emitting program |
| `bpf_ktime_get_boot_ns` | 5.8+ | Suspend-aware timestamps |
| CO-RE / BTF | 5.8+ | Compile Once, Run Everywhere |
| `bpf_fib_lookup` | 4.18+ | FIB routing enrichment in the XDP firewall |
| `DEVMAP` | 4.14+ | Load balancer redirect to a backend interface |
| `bpf_get_socket_cookie` | 4.12+ | Flow tracking |
| `LPM_TRIE` | 4.11+ | CIDR matching |
| `PERCPU_HASH` | 4.6+ | Lock-free counters |
| `PROG_ARRAY` + tail call | 4.2+ | Program chaining |
| `bpf_get_prandom_u32` | 4.1+ | QoS loss emulation, scrub IP ID randomisation; IDS random sampling |
| `bpf_csum_diff` | 4.6+ | Checksums in scrub |

### Probed rather than read from the version

Four kfuncs read what a task executes and what a file carries:
`bpf_get_task_exe_file` and `bpf_put_file` take and release a task's
executable, `bpf_path_d_path` renders a path, and `bpf_get_dentry_xattr` reads
an extended attribute. The agent never assumes them from the kernel version,
because a vendor backports one and a configuration leaves another out. It asks
three questions at startup and reports each answer separately:

| Question | How it is answered |
|----------|--------------------|
| Does the kernel declare the kfunc? | Its name is a function in the kernel's own BTF |
| Does a sleepable LSM program load? | A two-instruction sleepable LSM program is loaded and closed, through the same BPF token the agent's own LSM programs use |
| Can it attach? | `bpf` is among the active security modules, the same `lsm=` condition as every LSM program |

A kfunc is usable only where all three answer yes. The kernel offers these four
to sleepable LSM programs alone, so a host that declares them and boots without
`bpf` in `lsm=` has them and can use none of them, and says so. Where the probe
itself is refused for lack of privilege, the answer is "not probed" with the
reason, never "unsupported". The answer is the `file_kfuncs` block of
[`GET /api/v1/ebpf/kernel-features`](../api-reference/rest-api.md) and the
last section of `ebpfsentinel-agent ebpf kernel-features`.

Three more facts are asked the same way, each named after the one thing it is
used for. The process table rests on `copy_from_user_str`, and attaches its
argument read only where the BPF LSM is active and the kernel loaded the
program ([Where the command line is read](../configuration/process-table.md#where-the-command-line-is-read)).
No shipped program uses the other two yet; they are asked so that the day one
is wired, whether a host offers it is already a reading rather than a kernel
version to interpret:

| Fact | Kfuncs | Used for | How it is confirmed |
|------|--------|-------------------|---------------------|
| `kprobe_session` | `bpf_session_is_return`, `bpf_session_cookie` | One program on a function's entry and return for the kernel TLS record path, instead of a kprobe, a kretprobe and a map correlating them | A kprobe program with the session attach type calling both kfuncs is loaded and closed |
| `copy_from_user_str` | `bpf_copy_from_user_task_str` | The real argument vector of a process, read at exec | A sleepable LSM program calling it on the current task is loaded and closed |
| `tcp_reqsk_assign` | `bpf_sk_assign_tcp_reqsk` | A validated SYN cookie handed to the stack as a request socket, so the stack does not revalidate a cookie it did not issue | Read from the kernel's BTF only: a call needs a listening socket looked up first, which a probe cannot honestly fake |

A load that succeeds confirms the fact; a kfunc the BTF does not declare, or a
load the verifier refuses, is a definite no with the verifier's first line as
the reason. The third is reported as declared and never as confirmed. Where
the load is refused for lack of privilege, the answer is "not probed". The
answer is the `kfunc_features` block of the same endpoint.

SYN cookies are computed by the kernel's raw syncookie helpers and the
SYN-ACK is written by `xdp-ratelimit-syncookie` and sent back with `XDP_TX`;
the socket-bound `bpf_tcp_gen_syncookie` is not used.

## Above the Floor

<!-- BEGIN GENERATED ABOVE THE FLOOR -->

Everything below is above the 6.18 floor: each entry is active only where its condition holds on the host, and its fallback runs everywhere else. The agent decides each one from a probe or an attach, never from the kernel version, and reports it in the `capabilities` block of `GET /api/v1/ebpf/kernel-features` and in `ebpfsentinel-agent ebpf kernel-features`, with the reason and the way to switch it on where it is off.

| Capability | What it unlocks | Condition | Where it is absent |
|------------|-----------------|-----------|--------------------|
| `bpf_lsm` | Programs attached at security module hooks, which is where the kernel decides a call before it happens | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Each capability resting on it runs its own fallback, listed beside it |
| `bpf_prog_signing` | A BPF program load checked by the kernel against a signature and a named keyring, and refused when the signature does not verify | A kernel built with it | Programs load unsigned, as on every other node, and the crypto posture says the kernel does not verify signatures here |
| `file_kfuncs` | A task's executable, a rendered path and a file's extended attribute read in the kernel | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Executables are identified by the device and inode read in userspace, and paths and attributes are read off the filesystem |
| `kprobe_session` | One program on a function's entry and return for the kernel TLS record path, instead of a kprobe, a kretprobe and a map correlating them | A kernel built with it | Nothing changes: no shipped program rests on it yet |
| `copy_from_user_str` | The real argument vector of a process, read at exec | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Arguments are read from /proc/<pid>/cmdline after the exec, which a process that has already exited leaves empty |
| `tcp_reqsk_assign` | A validated SYN cookie handed to the stack as a request socket, so the stack does not revalidate a cookie it did not issue | A kernel built with it | Nothing changes: no shipped program rests on it yet |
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
| `self_protection` | The agent's own maps and links refused to every other task | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | The agent's objects are guarded only by the privilege it takes to reach them, and the node reports itself unprotected |
| `tamper_protection` | A signal, a trace or an unpin aimed at the agent refused unless a signed stop opened the window | The BPF LSM active at boot, with bpf listed in the lsm= kernel parameter | Root stops the agent like any process, and the fleet raises the silence after the fact |
| `tcp_send_timestamps` | The time each write waits to be queued, handed to the driver and acknowledged, timed by the kernel per edge | Turned on in the configuration and attached on the node | Round-trip times are still sampled when a connection opens and closes, and no write is timed |
| `tpm_quote` | Every program the agent loads measured into a PCR of the node's TPM by the warden, before the kernel is asked and with the kernel's answer after | Attestation.tpm turned on and a TPM the warden reaches through its resource manager | Programs load unmeasured, said once in the log, and every load runs as it does without attestation |
| `ima_executables` | IMA's measurement list holding the warden's own executable with a SHA-256 digest, read as evidence that IMA attests the executables this host runs | Attestation.tpm turned on, and an IMA policy measuring executables with SHA-256 digests, such as ima_policy=tcb with ima_hash=sha256 | The PCR holds the program loads alone, and the binaries that loaded them are not attested by IMA |

<!-- END GENERATED ABOVE THE FLOOR -->

## Kernel Verification

```bash
# Check kernel version
uname -r

# Check BTF support
ls /sys/kernel/btf/vmlinux

# Check BPF filesystem
mount | grep bpf

# Check available BPF helpers
sudo bpftool feature probe
```
