# FAQ

## General

### What is eBPFsentinel?

A high-performance network security agent powered by eBPF, written entirely in Rust. It provides firewall, IDS/IPS, DLP, rate limiting, threat intelligence, L7 filtering, DNS intelligence, and domain reputation in one agent binary, which holds no capability; a small broker beside it, the warden, keeps the capabilities the kernel will not delegate and does nothing else (see [What capabilities does it need?](#what-capabilities-does-it-need)).

### What license is eBPFsentinel?

Two licences. The open-source agent is under the GNU Affero General Public License v3.0 (AGPL-3.0), and every feature documented as OSS is in it. The enterprise layer, the Kubernetes operator and the web console are proprietary: they run under `EULA.md` on your own infrastructure, or `EULA-MSSP.md` for a provider reselling them, both shipped in every enterprise release (see [Enterprise deployment](operations/deployment/enterprise.md)).

### Does it work on macOS / Windows?

No. eBPFsentinel requires the Linux eBPF subsystem (kernel 6.18+). It is Linux-only.

## Installation & Requirements

### What kernel version do I need?

Linux kernel **6.18 or later** with BTF support (`/sys/kernel/btf/vmlinux` must exist), the long-term kernel of 2025 and the first release that verifies the signature of a BPF program. BPF token delegation, which arrived in 6.9, is older than the floor.

### Does it require kernel modules?

No. eBPF programs are loaded by the userspace agent at runtime - no kernel module compilation, no DKMS.

### Does it support ARM64?

Yes. x86_64 is the primary platform; aarch64/ARM64 is cross-tested.

### What capabilities does it need?

eBPF loads **exclusively** through a BPF token, and there is no `CAP_BPF`/`setcap` loading path. A deployment is two processes, and no container runs with `privileged: true`: the **warden** broker holds the host capabilities (`CAP_SYS_ADMIN`, `CAP_NET_ADMIN`, `CAP_NET_RAW`, plus `CAP_BPF`, `CAP_PERFMON` and `CAP_SYS_PTRACE` for the DLP uprobe and `CAP_DAC_READ_SEARCH` for the file watch), and the **agent** runs with none: it unshares a user namespace, has the warden delegate a bpffs, and loads its programs through the token. Unprivileged user namespaces must be enabled on the host. In Docker the agent runs as uid 65534 with `cap_drop: [ALL]`; `docker compose up -d` wires both containers. In Kubernetes the namespace needs the `privileged` Pod Security level, for the host network namespace and the warden's capabilities. See the [BPF token guide](operations/deployment/bpf-token.md).

## Performance

### What is the CPU overhead?

XDP programs run before the kernel network stack, adding minimal overhead. The exact impact depends on rule complexity and traffic volume. IDS sampling (`ids.sampling`) reduces userspace CPU usage for high-traffic environments.

### How fast is the firewall?

XDP runs at the earliest possible hook point - packets can be dropped before the kernel allocates an SKB. CIDR-only rules use LPM tries for O(log n) matching.

### How do I reduce CPU usage?

1. Enable IDS sampling: `ids.sampling: { mode: random, rate: 0.01 }` (1 match in 100 leaves the kernel)
2. Use CIDR-only firewall rules (LPM trie - faster than port/protocol rules)
3. Reduce log verbosity: `agent.log_level: "warn"`

## Features

### Can the IDS block traffic?

The IDS itself only detects. Enable **IPS** (Intrusion Prevention) to automatically blacklist source IPs when block-mode rules match.

### Can I customize DLP patterns?

The OSS edition ships with 17 built-in patterns (payment cards, national identifiers from nine countries, credentials) that are always loaded, in alert mode. Custom patterns and block mode come with every paid tier from Professional upwards. See [DLP](features/dlp.md) for details.

### Do you ship a maintained JA4 fingerprint feed?

<!-- feature-count: ja4-builtin-threats -->

No. The enterprise JA4 threat database ships a starter sample of 7 sourced
fingerprints, each naming the public source it was taken from and the day it
was last confirmed, and the detection value comes from the intelligence you
import: STIX 2.1 indicators, your own captures, or entries added through the
configuration or the API. A signed content channel shipping curated
fingerprints on our schedule does not exist today. See
[TLS Intelligence](features/enterprise/tls-intelligence.md).

### What threat intelligence feed formats are supported?

Plaintext (one IOC per line), CSV (configurable column mapping), JSON (field name mapping), and STIX 2.1 bundles. STIX feeds automatically distribute indicators to the appropriate engines: IPs to threat intel, domains to DNS blocklist and reputation, URLs to L7 firewall.

### How does hot reload work?

Three methods:

1. **SIGHUP**: `kill -HUP $(pidof ebpfsentinel-agent)`
2. **File watcher**: the agent detects config file changes automatically
3. **REST API**: `POST /api/v1/config/reload`

Rules are reloaded without dropping traffic. eBPF maps are updated in-place.

### What L7 protocols are supported?

The [L7 firewall page](features/l7-firewall.md#supported-protocols---oss) lists every protocol the agent detects and the fields a rule matches on each; the enterprise layer adds its own under the licence feature `extended-l7-protocols`, listed on the same page.

## Operations

### Can I run it without Docker?

Yes. Install the signed [apt or rpm package](getting-started/installation.md#packages-recommended), or the [release tarball](getting-started/installation.md#release-tarball) on a host without a package manager: both run the agent and the warden as two systemd units, described in [Binary Deployment](operations/deployment/binary.md). Building from source is for contributors: a local build produces eBPF objects nobody signed.

### How do I monitor the agent?

Scrape Prometheus metrics from `:9090/metrics`. Use Grafana for dashboards. The agent also provides `/healthz` and `/readyz` endpoints for health checks.

### How do I back up configuration?

The configuration is a single YAML file. Back it up with your existing backup tooling. Audit trail data is stored at the configured `audit.storage_path`.

### Can I connect the CLI to a remote agent?

Yes:

```bash
ebpfsentinel-agent --host 10.0.0.1 --port 8080 status
```

## Security

### Is eBPF safe?

The kernel verifier checks every program before it loads, and refuses one it cannot prove:

- every memory access is checked against the bounds of what it reads
- the program terminates, its loops bounded
- it calls only the helpers and kfuncs its program type is allowed
- it reaches no kernel memory outside what it was handed

That is a guarantee about the program as the verifier understands it. A verifier bug is a kernel bug: it is fixed upstream and reaches you as a kernel update, which is why the agent's floor is a maintained long-term kernel.

### What if an eBPF program crashes?

A loaded program has no crash of its own to have: the verifier refused at load time the accesses that would fault, and a fault the verifier missed is the kernel bug above. What stops is the agent. The XDP, TC and cgroup links stay pinned when it crashes or is killed, enforcing the last rules it wrote until it starts again and adopts them; a graceful exit keeps them too unless `agent.on_exit` is `detach`. See [Enforcement After the Agent Exits](operations/enforcement-after-exit.md).

### How are API keys secured?

A static API key (`auth.api_keys`) is written in the configuration file in clear, and the agent reads no environment variable in its place, so the file is the secret: keep it `0640` or stricter. The agent refuses to start on a world-readable configuration file, TLS private key or JWT public key. To keep no key in the file at all, authenticate with `auth.jwt` or `auth.oidc` instead, or leave the agent to the key it draws for itself at first start (`auth.bootstrap_key_path`, written `0600`). See [Authentication](configuration/auth.md).

## Troubleshooting

### Agent fails to start with "BTF not found"

Your kernel was built without `CONFIG_DEBUG_INFO_BTF=y`. Install a BTF-enabled kernel for your distribution or upgrade to a newer kernel.

### Agent fails to start with "permission denied" / no eBPF attached

Start the warden first and point the agent at its socket: without `EBPFSENTINEL_WARDEN_SOCK` the agent cannot create a BPF token, logs `BPF token unavailable - running in API-only mode` and attaches nothing. Under systemd, `sudo systemctl enable --now ebpfsentinel-warden ebpfsentinel`; by hand, see [running the agent by hand](operations/deployment/binary.md): the agent drops to uid 65534 and needs a tmpfs on `/sys/fs/bpf` of its own. On Ubuntu 24.04 and later, `uid_map: Operation not permitted` means `kernel.apparmor_restrict_unprivileged_userns=1` is blocking the user namespace: load the shipped AppArmor profile with `sudo apparmor_parser -r -W /etc/apparmor.d/ebpfsentinel-agent`, which grants the namespace to the agent alone. There is no `setcap` fallback.

### No alerts are generated

1. Check rules are loaded: `ebpfsentinel-agent ips list`
2. Check sampling is not too aggressive: raise `ids.sampling.rate`, or set `ids.sampling.mode: none`
3. Check threshold settings: `threshold` mode requires N matches before alerting
4. Check the agent is attached to the right interface

### Config reload fails

Check agent logs for validation errors. Common causes: YAML syntax errors, invalid CIDR notation, invalid regex patterns.

See [Troubleshooting](operations/troubleshooting.md) for more detailed debugging steps.
