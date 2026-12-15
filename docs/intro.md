---
id: intro
slug: /
sidebar_position: 0
title: Introduction
---

# eBPFsentinel

Network and host security for Linux 6.18 and later, in one eBPF agent that holds no capability: it loads its own programs through a BPF token, and what the kernel will not delegate sits in a small broker beside it, the warden, which keeps a named set of capabilities and does nothing else ([The Agent and the Warden](security/agent-and-warden.md)). The agent binary carries the firewall, IDS/IPS, DDoS mitigation, NAT, load balancing and DLP of the network path, the workload firewall and Kubernetes `NetworkPolicy` of the node, and detections on its processes and files. Unwanted packets are dropped at XDP, before the network stack; what needs a regular expression, a protocol parser or a file read is decided in userspace, and the table below says which is which for each engine.

eBPFsentinel attaches eBPF programs at XDP, TC, uprobe and kprobe, cgroup socket, raw tracepoint and BPF LSM hook points ([every program and its hook](kernel/overview.md)) to inspect, filter, and react to network traffic and to what processes do on the host, with no kernel modules and no packet copies to userspace for the fast path. Written entirely in Rust - kernel programs and userspace - using the [Aya](https://aya-rs.dev/) framework.

## What It Does

The agent binary carries every security domain; the warden carries none. Its packet engines:

| Domain | Description | Enforcement Point |
|--------|------------|-------------------|
| **Firewall** | L3/L4 stateful filtering with LPM trie CIDR, port ranges, GeoIP blocking, VLAN/QinQ 802.1ad, security zones, schedule-based rules, reject action (TCP RST / ICMP Unreachable) | XDP |
| **IDS** | Intrusion detection with regex patterns, kernel-side sampling, L7 protocol detection, MITRE ATT&CK mapping | TC classifier |
| **IPS** | Intrusion prevention with automatic IP and /24 subnet blacklisting | Shared with IDS |
| **DLP** | Data loss prevention on TLS traffic read before encryption, no proxy and no key: built-in payment, personal and credential patterns in OSS, Enterprise adds your own patterns matched in one pass by Vectorscan and blocking | uprobe (SSL) |
| **Rate Limiting** | Per-IP/subnet rate limiting with 4 algorithms (token bucket, fixed/sliding window, leaky bucket), per-country tiers, SYN cookie generation | XDP |
| **DDoS Mitigation** | SYN cookie forging (XDP_TX), ICMP/UDP/RST/FIN/ACK flood detection, volumetric thresholds, EWMA state machine, auto-CIDR blocking | XDP + Userspace |
| **Traffic Shaping / QoS** | Dummynet-inspired pipes (bandwidth/delay/loss), queues, 5-tuple+DSCP classifiers, per-pipe token bucket with ECN CE marking, EDT pacing (egress, needs `fq`), random loss | TC ingress + egress |
| **Threat Intelligence** | Source-agnostic OSINT feeds (CSV, JSON, plaintext, STIX 2.1), address and CIDR range matching, atomic reload, auto-blocking | TC classifier |
| **L7 Firewall** | Application-layer filtering on parsed protocol fields ([protocols listed here](features/l7-firewall.md#supported-protocols---oss)) with GeoIP source/destination matching | Userspace |
| **DNS Intelligence** | Passive DNS capture, domain blocklists, behavioral reputation scoring, encrypted DNS detection (DoH/DoT) | TC classifier |
| **L4 Load Balancer** | TCP/UDP/TLS passthrough with round-robin, weighted, IP hash, least-connections and Maglev algorithms | XDP |
| **Connection Tracking** | Kernel netfilter CT probe via kfuncs, `nf_conn` field reading at runtime BTF offsets, SSE event stream | TC classifier |
| **NAT** | SNAT/DNAT/masquerade/1:1/redirect/port-forward, NPTv6 (RFC 6296), hairpin NAT | TC ingress/egress |
| **Packet Scrubbing** | TTL/hop limit normalization, MSS clamp, DF clear, IP ID random, TCP flag scrub, ECN strip, TOS normalize, TCP timestamp removal | TC classifier |

Plus **policy routing** (multi-WAN failover with health checks and automatic default-route switching) and **zone segmentation** (interface-based security zones with inter-zone policies).

Beside the packet engines, the same agent covers the node itself: the [workload firewall](configuration/workload-firewall.md) and [`NetworkPolicy`](features/network-policy.md) decided at `connect()`, [process detections](features/process-detections.md), [file watch](features/file-integrity.md), [write refusal](features/write-refusal.md) and [mass encryption](features/mass-encryption.md) killed with its workers, and what it sees of the network: [service map](features/service-map.md), [TCP health](features/tcp-health.md), [kernel drop reasons](features/kernel-drops.md) and [packet trace](features/packet-trace.md). The [feature overview](features/overview.md) lists every engine.

## Key Capabilities

- **IPv4/IPv6 dual-stack** across every IP-path eBPF program and userspace engine, with IPv6 extension header parsing and QinQ 802.1ad support
- **32 eBPF programs** - 7 XDP (firewall, firewall-reject, ratelimit, ratelimit-syncookie, loadbalancer, vip-announcer, pass), 8 TC (ids, threatintel, conntrack, dns, nat-ingress, nat-egress, qos, scrub), 2 uprobes (dlp; the calls into the system crypto library, counted per process), 4 cgroup objects (attribution, seven socket hooks; workload-firewall, six; connect-redirect, three, loaded only by the enterprise agent where a TLS redirect is configured; clusterip, resolving Service cluster addresses at `connect()` and `sendmsg()`, loaded only where that resolution is on), 4 raw-tracepoint objects (process exec and exit; stopping a process, loaded only where that capability is turned on; the reasons the kernel drops packets; the health of TCP connections per edge) and 7 BPF LSM objects (each executable's SHA-256 taken from IMA at the exec, loaded only where the process table runs and the BPF LSM and IMA are active; the executables allowed to reach the network, loaded only where that list is turned on and the BPF LSM is active; the guard keeping the agent's own maps and links from being rewritten or detached; the refusal, loaded by the warden only where the kernel verifies program signatures and the BPF LSM is active, of a program load through the agent's token that is not signed against the warden's keyring; the refusal of a signal, a trace or an unpin aimed at the agent, loaded only by the enterprise agent under tamper protection and where the BPF LSM is active; the refusal of a writer's write-opens past a count under watched directories, loaded only where it is turned on and the BPF LSM is active; the refusal, before the act, of what a host rule with `refuse` names at exec, connect, bind and chroot, decided at the BPF LSM where it is active and at the raw `sys_enter` tracepoint for connect, bind and chroot where it is not). `xdp-vip-announcer` answers ARP for load-balancer VIPs; `xdp-pass` is a test-only veth helper
- **Multi-NIC support** - attach to multiple interfaces, bond masters, VLAN trunks. [Interface groups](features/interface-groups.md) for per-interface rule scoping (up to 31 groups)
- **XDP tail-call chaining** - firewall → reject, firewall → ratelimit, ratelimit → syncookie in single attach points
- **XDP_TX packet forging** - firewall reject (TCP RST / ICMP Unreachable), SYN cookie SYN+ACK generation
- **Parallel event dispatch** - configurable worker count (default 4), deterministic per-source partitioning, lock-free ArcSwap service access
- **MITRE ATT&CK mapping** - every alert tagged with technique + tactic ID
- **JA4, JA3 and JA3S TLS fingerprinting** - ClientHello parsing in eBPF, JA4 client fingerprint computed in userspace (the JA4 method by FoxIO, BSD 3-Clause); JA3 and JA3S (Salesforce, BSD 3-Clause) matched by imported Suricata rules
- **Shared `ebpf-helpers` crate** - deduplicated network helpers, header parsing, metrics macros across all eBPF programs
- **Container link hot-plug** - auto-attach TC programs to every container and pod link as it appears (veth, netkit, macvlan, ipvlan, bridge members)
- **RingBuf adaptive backpressure** - skip event emission when buffer >75% full
<!-- feature-count: rest-surface -->
- **REST API** (Axum) with OpenAPI 3.1, Swagger UI, CORS (143 paths, 161 operations)
- **gRPC streaming** (tonic) for real-time alert subscriptions with severity, component, MITRE filters
- **JWT / OIDC / API key authentication** with role-based access control (Admin, Operator, Viewer)
- **TLS 1.3** via rustls + aws-lc-rs, post-quantum ready (X25519MLKEM768 hybrid)
- **Prometheus metrics** with per-domain counters, histograms, per-worker dispatch metrics, and kernel-side eBPF counters
- **OTLP export** - alerts as OpenTelemetry Logs (gRPC or HTTP) to any OTLP-compatible collector
- **Alert pipeline** with routing to the log and to OTLP, concurrent sender dispatch; a collector routes onward, and email and webhook senders come with the enterprise agent (Professional, licence feature `alert-notifications`)
- **Hot reload** of configuration without restart (SIGHUP, file watcher, or API trigger)
- **CLI** with 48 subcommands (status, conntrack, firewall, ids, dns, dlp, etc.) and table/JSON output
- **Helm chart** for Kubernetes DaemonSet deployment with JSON schema validation

## Who Is This For?

- **Security engineers** who need kernel-speed network detection and response without kernel modules
- **Platform teams** deploying network and host security on Linux hosts, VMs, or Kubernetes nodes
- **Compliance teams** needing audit trails, DLP, and threat detection for PCI-DSS, HIPAA, NIS2, DORA
- **Teams migrating** from iptables + tc + ipset + fail2ban to a single unified agent, keeping Suricata where its application-layer rules matter (see [Compared with Suricata](features/ids.md#compared-with-suricata))

## OSS vs Enterprise

eBPFsentinel is open source (AGPL-3.0). Every engine of the agent, the REST/gRPC API, CLI, authentication, TLS, Prometheus, OTLP, MITRE ATT&CK, and JA4 fingerprinting are included, on as many hosts as you like. A few engines stop at a ceiling the agent states when a configuration crosses it: three automatic response policies, one alert-triggered capture of at most 60 s, DLP in alert mode on the built-in card, national identifier and credential patterns, and three fixed roles. The paid tiers lift them.

An [enterprise edition](features/enterprise/overview.md) adds ML anomaly detection, advanced DLP (Vectorscan), multi-tenancy, SIEM integration (Splunk, Elastic, QRadar, S3, OTLP), compliance reporting (PCI-DSS, NIS2, DORA), HA clustering, multi-cluster federation, RBAC, air-gap deployment, analytics, AI/LLM security, TLS intelligence (behavioral scoring, cipher downgrade detection, SNI/cert mismatch, session tracking, handshake timing for beaconing, ONNX ML, peer-group rarity), network forensics, and automated response orchestration.

## Next Steps

- [Prerequisites](getting-started/prerequisites.md) - verify your system meets the requirements
- [Installation](getting-started/installation.md) - the signed package, tarball, image or chart
- [Quickstart](getting-started/quickstart.md) - get the agent running in 5 minutes
- [Core Concepts](getting-started/concepts.md) - understand the architecture before diving in
- [Kubernetes Deployment](operations/deployment/kubernetes.md) - Helm chart and DaemonSet guide
