# Feature Overview

> **Edition: OSS and Enterprise** - this page lists both; each feature page names its own

<!--
Six counts on this page are read out of the agent tree rather than remembered.
Each carries a `feature-count:` marker on the line above it, and
`npm run check:feature-counts` holds it to the file it was counted from:

  eBPF programs        crates/ebpf-programs/       (one directory per program)
  REST paths and       openapi.json                (`paths`, and the methods
  operations                                        declared under each one)
  CLI subcommands      crates/agent/src/cli/args.rs (variants of `enum Command`)
  Rate limit           crates/domain/src/ratelimit/entity.rs
  algorithms                                       (`enum RateLimitAlgorithm`)
  Load balancer        crates/domain/src/loadbalancer/entity.rs
  algorithms                                       (`enum LbAlgorithm`)
  ATT&CK techniques    crates/domain/src/alert/mitre.rs
                                                   (distinct technique ids)

The first five went stale together and were corrected by hand; the sixth, the
technique count, went stale on its own afterwards, which is what settled the
question this comment used to leave open. The numbers are still written into
sentences rather than generated into them, so the checker reads the sentence
and holds the number in it to the tree: the prose stays editable and the fact
in it cannot drift. The program count is checked as a whole and as its parts,
because a total that is right while its breakdown is wrong reads as correct.

A marker naming a count the checker does not know, and a count the checker
knows that no page marks, both fail, so the register of checked numbers cannot
quietly shrink.
-->

## OSS / Enterprise Matrix

All features listed as **OSS** are included in the open-source release (AGPL-3.0). Features listed as Enterprise ship in the enterprise agent and are activated by a licence key - see [Enterprise Features](enterprise/overview.md).

### Security Domains

| Feature | Edition | Enforcement Point | Description |
|---------|---------|-------------------|-------------|
| [Firewall](firewall.md) | OSS | XDP | L3/L4 stateful filtering, LPM trie CIDR, TCP flags, ICMP type/code, MAC, DSCP, aliases, conntrack, NAT, zones, scheduling, scrub, policy routing |
| [Workload Firewall](workload-firewall.md) | OSS | cgroup socket hooks; BPF LSM for the executables list | Rules naming an executable (path or digest), a systemd unit, a cgroup or a container, decided at `connect()`, `sendmsg()` and `bind()`; only listed executables open internet sockets where `bpf` is in `lsm=` at boot (`ebpfsentinel-agent ebpf host-check` answers per host) |
| [Kubernetes NetworkPolicy](network-policy.md) | OSS | cgroup socket hooks | Standard `NetworkPolicy` enforced on the node's pods where the CNI leaves it unenforced, no CRD |
| [Cluster Address Resolution](cluster-ip.md) | OSS | cgroup socket hooks | An opted-in pod's connection to a Service address sent straight to a ready backend at `connect()` |
| [Host Rules](host-rules.md) | OSS | BPF LSM, sys_enter fallback | Rules written as intentions, refused in the kernel before the act where `bpf` is in `lsm=`, else the process stopped after it |
| [Process Table](process-table.md) | OSS | Raw tracepoint | Every fork, exec and exit with its container, digest and chain of ancestors, so a pid becomes a name |
| [Container Awareness](container-awareness.md) | OSS | Userspace + cgroup | Every event named with its container and pod: Docker, Podman, containerd, CRI-O, LXC, Kubernetes |
| [Self-Protection](foreign-programs.md#the-agents-own-objects) | OSS | BPF LSM | No other task detaches the agent's links or writes its maps, where `bpf` is in `lsm=` at boot |
| [Foreign Programs](foreign-programs.md) | OSS | Userspace | eBPF programs of other tools on the network path, and one put ahead of the agent's |
| [Packet Sockets](raw-sockets.md) | OSS | Userspace | Processes reading a copy of the node's frames through `AF_PACKET`, before the firewall |
| [Listening Sockets](listening-sockets.md) | OSS | Userspace | What listens on the node, bound by which process, user and container |
| [Hidden Ports](hidden-ports.md) | OSS | Userspace | A bound port that `/proc/net` leaves out |
| [Hidden Processes](hidden-processes.md) | OSS | Userspace | A running task that `/proc` leaves out |
| [Installed Packages](installed-packages.md) | OSS | Userspace | dpkg, rpm and Alpine databases on the host and in every container, exported per root as CycloneDX or SPDX |
| [Network Cryptography](network-cryptography.md) | OSS | Userspace | Which flows negotiate a post-quantum hybrid, a classical curve or less than TLS 1.2, without decrypting |
| [Segments](segments.md) | OSS | Userspace | Workloads grouped by what they reached during learning windows across a fleet |
| [Learning Mode](learning-mode.md) | OSS | Userspace | A declared window reads what each workload dialled, rendered back as workload firewall rules in observe mode, with prefix collapsing stated in the output |
| [Process Detections](process-detections.md) | OSS | Userspace | A reverse shell, a binary with no file on disk and a server's unexpected descendant, each read off the process tree where it holds a connection |
| [Mass Encryption](mass-encryption.md) | OSS | File watch + Userspace | One run encrypting many files recognised by signals that agree, and with the stop on the whole run killed and its files counted; detected and stopped, not prevented and not undone, the files written before the verdict are lost |
| [File Integrity](file-integrity.md) | OSS | fanotify + Userspace | Which file changed, how and by which process, against a baseline kept across restarts; profiles per kind of system and drift across a fleet in Enterprise. Reported once on disk, never held back |
| [Write Refusal](write-refusal.md) | OSS | BPF LSM, fanotify fallback | The kernel refuses a writer's write-open past a threshold under a data path, or the first unexpected one under a system path, before a byte is written. Needs `lsm=bpf` at boot for the BPF LSM route; ships in shadow; a run still loses `threshold - 1` files per writer |
| [TPM Evidence](tpm-evidence.md) | OSS | Warden + TPM 2.0 | Every program load measured into a PCR of the node's TPM, and a quote over a verifier's nonce with the logs it replays from. Needs a TPM 2.0 and `attestation.tpm` on; off by default because it takes over one PCR. The console's verifier is Enterprise |
| [IDS](ids.md) | OSS | TC classifier | Regex pattern matching, kernel-side sampling, payload shipped to the userspace L7 engine |
| [IPS](ips.md) | OSS | Shared with IDS | Automatic IP blacklisting, threshold detection |
| [DLP](dlp.md) | OSS | uprobe (SSL) | TLS traffic read before encryption; built-in payment, personal and credential patterns, alert mode (Enterprise: custom patterns in one Vectorscan pass, block mode) |
<!-- feature-count: ratelimit-algorithms -->
| [Rate Limiting](ratelimit.md) | OSS | XDP | 4 algorithms, per-CPU lock-free, SYN cookie protection |
| [DDoS Protection](ddos.md) | OSS | XDP + Userspace | SYN/ICMP/UDP flood detection, connection tracking, EWMA state machine |
<!-- feature-count: lb-algorithms -->
| [L4 Load Balancer](loadbalancer.md) | OSS | XDP | TCP/UDP/TLS passthrough, 5 algorithms: round-robin, weighted, ip-hash, least-conn, maglev |
| [Threat Intelligence](threatintel.md) | OSS | TC classifier | OSINT feeds (plaintext, CSV, JSON, STIX 2.1), IOC correlation, multi-engine distribution (IP, domain, URL), per-feed alert or block |
| [L7 Firewall](l7-firewall.md) | OSS | Userspace | HTTP, TLS/SNI, gRPC, SMTP, FTP, SMB protocol-aware rules |
| [DNS Intelligence](dns-intelligence.md) | OSS | TC classifier | Passive DNS, domain blocklists, feed integration |
| [Alerting](alerting.md) | OSS | Userspace | Circuit breaker, dedup, routing to the log and OTLP (email and webhook in the enterprise agent) |
| [Audit Trail](audit.md) | OSS | Userspace | Rule change history, retention policies |
| [Authentication](authentication.md) | OSS | Userspace | JWT (RS256), OIDC (JWKS), API keys, RBAC |
| [IPv6](ipv6.md) | OSS | All programs | Full dual-stack IPv4/IPv6 across all eBPF programs and engines |
| [GeoIP Enforcement](geoip.md) | OSS | Userspace + Kernel (LPM) | IP-to-location enrichment + cross-domain country-aware enforcement (DDoS auto-block, IPS /24 injection, rate limit tiers, L7 country matching, IDS country sampling) |
| [VLAN 802.1Q / 802.1ad](vlan.md) | OSS | XDP, TC | VLAN filtering, QinQ double tagging, VLAN ID on every event |
| [Connection Tracking](conntrack.md) | OSS | TC classifier | TCP/UDP/ICMP state machine, bidirectional tracking |
| [Kernel Drop Reasons](kernel-drops.md) | OSS | Raw tracepoint | Every packet the kernel drops, counted by its reason and interface |
| [TCP Health Per Edge](tcp-health.md) | OSS | Raw tracepoint | Retransmissions, resets and failed connections, counted per pair of services |
| [NAT](nat.md) | OSS | TC ingress/egress | DNAT/SNAT, NPTv6 (RFC 6296), hairpin NAT, port mapping, checksum offload |
| [Policy Routing](routing.md) | OSS | XDP | Multi-gateway, weighted selection, health-aware failover |
| [Zone Segmentation](zones.md) | OSS | Kernel + Userspace | Network zones with inter-zone policies |
| [QoS / Traffic Shaping](qos.md) | OSS | TC ingress + egress | Pipe/queue/classifier hierarchy, per-pipe token bucket with ECN CE marking, EDT pacing (`bpf_skb_set_tstamp`), delay/loss emulation |
| [Bandwidth Fairness](bandwidth-fairness.md) | OSS | TC egress | Egress ceiling per cgroup, paced by departure time on `fq`, achieved rate measured; what is and is not guaranteed |
| [IP/Port Aliases](aliases.md) | OSS | Userspace | Named address/port groups, external URL content |
| [Interface Groups](interface-groups.md) | OSS | XDP, TC | Scope rules to interface groups, floating rules, bitmask enforcement |
<!-- feature-count: mitre-techniques -->
| [MITRE ATT&CK Mapping](mitre-attack.md) | OSS | Userspace | 40 techniques mapped, filter by tactic/technique, coverage dashboard |
| [JA4, JA3 and JA3S Fingerprinting](ja4-fingerprinting.md) | OSS | Userspace | JA4 client fingerprints, GREASE filtering, flow cache; JA3 and JA3S matched by imported Suricata rules |
| [Encrypted DNS Detection](operational-essentials.md#encrypted-dns-detection-dohdot) | OSS | Userspace | DoH/DoT passive detection with built-in resolvers |

### Infrastructure

| Feature | Edition | Description |
|---------|---------|-------------|
<!-- feature-count: rest-surface -->
| REST API (143 paths, 161 operations) | OSS | OpenAPI 3.1 with SecurityScheme (JWT + API Key), Swagger UI, Axum |
| gRPC Streaming | OSS | Real-time alert subscriptions via tonic |
| Prometheus Metrics | OSS | Per-domain counters, histograms, gauges |
| [Post-Quantum TLS](pq-tls.md) | OSS | X25519MLKEM768 hybrid key exchange (inbound + outbound) |
| [Hot Reload](../operations/hot-reload.md) | OSS | SIGHUP, file watcher, or REST API trigger |
| [Configuration Check](config-check.md) | OSS | A section checked the way a write would, writing nothing, each refusal with its key, line and column; the JSON Schema of every section |
| [Packet Trace](packet-trace.md) | OSS | One crafted packet run through the loaded programs, each saying what it decided and which rule decided it |
| [Requests per Service](red-metrics.md) | OSS | Request rate, errors and duration per service for HTTP, Redis, PostgreSQL, MySQL and DNS |
| [Service Map](service-map.md) | OSS | Who called whom on the node, one edge per client, server, port and protocol |
| [Flow Export](../configuration/flow-export.md) | OSS | The connection table as IPFIX, OTLP logs, syslog, CEF or JSON lines |
| [OTLP Export](operational-essentials.md#otlp-export) | OSS | Fire-and-forget OTLP Logs via gRPC or HTTP |
| [Manual Response Actions](response.md) | OSS | Time-bounded block/throttle with TTL auto-expiry |
| [Auto-Response](operational-essentials.md#auto-response) | OSS | Severity-based auto block/throttle on alerts (max 3 policies, multi-component filter) |
| [Manual Packet Capture](capture.md) | OSS | libpcap-based pcap capture with BPF filter |
| [Auto-Capture](operational-essentials.md#auto-capture) | OSS | Event-triggered PCAP on high-severity alerts (1 capture, max 60s, auto BPF filter) |
<!-- feature-count: cli-subcommands -->
| CLI (48 subcommands) | OSS | `watch` (live alerts), `score` (risk score), `investigate` (an address, or a process with its lineage), `top` (top talkers), `flows`, `alerts stats` |
| Docker / Compose | OSS | Multi-stage build, compose file included |

### Enterprise

| Feature | Description |
|---------|-------------|
| [License System](enterprise/license.md) | Ed25519 + ML-DSA-65 dual-signed keys, machine fingerprint, air-gap activation |
| [Advanced DLP](enterprise/dlp.md) | Vectorscan engine, custom patterns, block mode, TLS termination opt-in per workload as a last resort |
| [ML Anomaly Detection](enterprise/ml-detection.md) | ONNX behavioral anomaly detection, multi-window, rule suggestion |
| [Multi-Tenancy](enterprise/multitenancy.md) | Namespace/interface isolation, quotas, tenant-scoped RBAC |
| [SIEM Integration](enterprise/siem-integration.md) | 10 connectors: Splunk, ES, OpenSearch, Wazuh, Sentinel, QRadar, Syslog, OTLP, S3, ClickHouse |
| [Compliance Reports](enterprise/compliance-reports.md) | PCI-DSS 4, HIPAA, GDPR, SOC 2, NIS2, DORA, SecNumCloud, HDS + PDF export |
| [High Availability](enterprise/high-availability.md) | Active-passive/active-active, state replication, graceful degradation |
| [Multi-Cluster](enterprise/multicluster.md) | Federation, policy distribution, alert aggregation |
| [Advanced RBAC](enterprise/advanced-rbac.md) | Per-domain permissions, custom roles, permission inheritance |
| [Air-Gap Mode](enterprise/airgap.md) | Offline feed bundles with Ed25519-signed import/export |
| [Advanced Analytics](enterprise/analytics.md) | Top talkers, trends, IOC summaries, flow query API |
| [Fleet Management](enterprise/fleet-management.md) | Agent registration, heartbeat, identity, config versioning |
| [Reachable Vulnerabilities](enterprise/reachable-vulnerabilities.md) | Findings of the console's Trivy or Grype scan, or of your own scanner, joined with what the host runs, maps, listens on and lets the outside reach, ordered without a score, exploited flaws first; drift and an evidence pack |
| [AI/LLM Security](enterprise/ai-security.md) | Shadow AI detection, AI-aware DLP, exfiltration, encrypted DNS |
<!-- feature-count: ja4-builtin-threats -->
| [TLS Intelligence](enterprise/tls-intelligence.md) | JA4 matching against imported intelligence (7 sourced built-ins as a starter sample), behavior anomaly, PQC compliance, cipher policy |
| [Network Forensics](enterprise/network-forensics.md) | Event ring buffer, event-triggered context freezes, flow timeline |
| [Automated Response](enterprise/automated-response.md) | Policy engine, SOAR webhook, eBPF enforcement, audit trail |
| [Dashboard UI](enterprise/dashboard.md) | Angular console over a fleet: OIDC login, tenant scope enforced server-side, a screen per feature |
| [Kubernetes Operator](enterprise/kubernetes-operator.md) | One agent resource and 36 policy resources reconciled into an agent DaemonSet |
| [Bare-Metal Load Balancer](enterprise/bare-metal-load-balancer.md) | Services of type LoadBalancer given an address from your pools, served by XDP, announced over ARP or BGP |

## Deployment Compatibility

Not all features work in every deployment mode. See the [deployment compatibility matrix](deployment-matrix.md) for per-feature support across bare metal, container, Kubernetes DaemonSet, and sidecar deployments.

## eBPF Program Map

<!-- feature-count: ebpf-programs -->
`crates/ebpf-programs/` holds thirty-two program directories: twenty-eight
attached at a hook of their own, three reached only by tail call from one of
those twenty-eight, and `xdp-pass`, which is peer-side test scaffolding rather than
part of the datapath. The twenty-eight attached programs, of which the eight after
`uprobe-dlp` read a task rather than a packet, the next two
read the kernel's own drops and the health of its TCP connections, the next one guards the agent's own maps and links, the next one keeps the agent itself from being stopped, the next one refuses a writer's write-opens past a count under watched directories, the next one refuses the act a host rule names at exec, connect, bind, chroot and AF_ALG bind, the next one counts the calls a process makes into the system crypto library, and the last one, loaded by the warden, refuses a program load through the agent's token that is not signed; of the eight after `uprobe-dlp` only the workload firewall, the
executables list, the connection redirect and the cluster address resolution act on a syscall and only the
signal program acts on a process:

| Program | Hook | Features |
|---------|------|----------|
| `xdp-firewall` | XDP | 4-phase pipeline, LPM trie, conntrack fast-path, TCP flags, ICMP, MAC, DSCP, aliases, connection limits, FIB lookup for zone resolution, tail-call to rate limiter, interface groups |
| `xdp-ratelimit` | XDP | 4 algorithms, per-CPU LRU buckets, SYN cookie, per-country LPM tier lookup, interface groups |
| `xdp-loadbalancer` | XDP | L4 load balancing, per-service round-robin, FIB next-hop MAC rewrite, backend selection, health-aware routing |
| `tc-conntrack` | TC classifier | Unified TCP/UDP/ICMP state machine, bidirectional tracking, packet+byte counters, IPv4/IPv6 |
| `tc-scrub` | TC classifier | TTL/hop limit normalization, MSS clamping, DF clearing, IP ID randomization, IPv4/IPv6 |
| `tc-nat-ingress` | TC ingress | NPTv6 prefix translation, hairpin NAT, destination NAT (DNAT), port mapping, checksum updates, IPv4/IPv6, interface groups |
| `tc-nat-egress` | TC egress | NPTv6 prefix translation, source NAT (SNAT), reverse mapping, checksum updates, IPv4/IPv6, interface groups |
| `tc-ids` | TC classifier | Regex matching, kernel sampling, full packet sizing (`bpf_dynptr_size`), RingBuf backpressure, interface groups |
| `tc-threatintel` | TC classifier | Address and CIDR range IOC matching, atomic slot flip on reload, VLAN and QinQ tag parsing, backpressure |
| `tc-qos` | TC ingress + egress | Per-pipe token bucket bandwidth limiting with ECN CE marking, 4-level classifier, EDT pacing (`bpf_skb_set_tstamp`), delay/loss emulation, interface groups |
| `tc-dns` | TC classifier | Passive DNS capture |
| `uprobe-dlp` | uprobe | SSL/TLS content inspection |
| `cgroup-attribution` | cgroup socket hooks | Records the task behind a socket, joins it to the five-tuple once the connection is established, and keeps the table of bound and listening sockets |
| `tracepoint-process` | raw tracepoint | Reports every exec and every exit, so userspace can say what a pid is |
| `cgroup-workload-firewall` | cgroup socket hooks | Decides a firewall rule naming a binary, a unit, a cgroup path or a container in the task own connect, sendmsg and bind, and refuses a quarantined cgroup before any rule is read |
| `tracepoint-signal` | raw tracepoint | Signals an armed thread group at its next system call, refusing the protected ones; loaded only where that capability is turned on |
| `lsm-exec-digest` | BPF LSM | Takes each executable's SHA-256 from IMA at the exec and keeps it on the file until the file is written, so the process table's digest costs the agent no read; needs the BPF LSM and IMA active, the agent's own read otherwise |
| `lsm-exec-network` | BPF LSM | Refuses an internet socket, and every use of one, to an executable outside the configured list, read in the kernel from the calling task; loaded only where the list is on and the BPF LSM is active at boot |
| `cgroup-connect-redirect` | cgroup socket hooks | Rewrites the destination of a selected cgroup's TCP connect to the enterprise TLS proxy and records where it was going, so the proxy can reach it; loaded only by the enterprise agent where a TLS redirect is configured |
| `cgroup-clusterip` | cgroup socket hooks | Sends an opted-in pod's connection to a Service cluster address straight to one of its ready backends at `connect()`, and answers `getpeername` and `recvmsg` with the cluster address; loaded only where cluster address resolution is turned on, every other pod keeping kube-proxy |
| `tracepoint-drop-reason` | raw tracepoint | Counts every packet the kernel drops by the reason it gave and the interface the packet was on |
| `tracepoint-tcp-health` | raw tracepoint | Counts retransmissions, resets and connections opened, failed and closed, per edge between two services |
| `lsm-bpf-guard` | BPF LSM | Refuses a writable descriptor to one of the agent's maps and a descriptor to one of its links, so another process cannot rewrite or detach them; read-only descriptors are let through |
| `lsm-tamper-guard` | BPF LSM | Refuses a signal, a trace, an unlink or a rename aimed at the agent and what it pinned, unless a signed stop opened a window; loaded only by the enterprise agent under `tamper-protection`, where the BPF LSM is active at boot |
| `lsm-write-refusal` | BPF LSM | Counts each writer's write-opens and truncations under watched directories and refuses those past a threshold inside a window, before a byte is written; fails open, needs the BPF LSM active |
| `lsm-host-refuse` | BPF LSM | Refuses with `EPERM` the exec, connect, bind, chroot or AF_ALG bind a host rule with `refuse` names, before the act, and counts what a rule in shadow would have refused; needs the BPF LSM active at boot, the raw `sys_enter` tracepoint reporting the act without refusing it otherwise |
| `uprobe-crypto` | uprobe | Counts calls into the encryption entry point of the system crypto libraries per process, for the mass encryption engine; reads no argument, key or buffer |
| `lsm-bpf-load-guard` | BPF LSM | Refuses a program load passing a BPF token, other than one made by a running signed loader, unless it carries a signature checked against the warden's keyring; loaded by the warden only where the kernel verifies program signatures and the BPF LSM is active, which `/api/v1/crypto/posture` answers per host |

The three tail-called programs are attached to no hook of their own. Each is
entered from the program that needs it, which is why they are counted apart:

| Program | Called from | Purpose |
|---------|-------------|---------|
| `xdp-firewall-reject` | `xdp-firewall` | Forges the TCP RST or ICMP unreachable a `reject` rule owes |
| `xdp-ratelimit-syncookie` | `xdp-ratelimit` | Forges the SYN-ACK cookie under SYN-flood protection |
| `xdp-vip-announcer` | `xdp-firewall` | Answers ARP requests for a VIP this node owns; the gratuitous ARP on takeover is sent from userspace, not from eBPF |

`xdp-pass` is the twenty-eighth directory. It is a no-op XDP program attached to the
far side of a veth pair in the integration tests, because native XDP_TX on a
veth needs a program on the peer to be delivered. Nothing deploys it.

All rule-bearing programs (xdp-firewall, xdp-ratelimit, tc-nat-ingress, tc-nat-egress, tc-ids, tc-qos) support **interface groups** - rules can be scoped to named groups of interfaces via a u32 bitmask. Rules with no `interfaces` field are floating (apply everywhere). See [Interface Groups](interface-groups.md).
