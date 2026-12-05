# Enterprise Deployment (rootless split)

The enterprise agent ships in the same **rootless split** posture as the OSS
agent: a fully unprivileged agent (uid 65534, every capability dropped) paired
with a privileged **enterprise-warden** broker. The warden is the OSS warden plus
one addition - it serves the enterprise **proc-TLS scan** (extended-TLS discovery
of the TLS libraries the OSS agent cannot reach) over the same socket. A
single privileged daemon therefore backs the whole rootless enterprise agent.

| Half | Runs as | Holds | Role |
|------|---------|-------|------|
| `enterprise-warden` | root | `CAP_SYS_ADMIN`, `NET_ADMIN`, `NET_RAW`, `SYS_PTRACE`, `BPF`, `PERFMON`, `DAC_READ_SEARCH` | bpffs delegation, conntrack, routes, ARP, pcap pool, DLP uprobe, extended-TLS `/proc` scan, file watch marks and baselines |
| `enterprise-agent` | uid 65534, `cap-drop: ALL` | nothing | self-unshares a user namespace, loads its own eBPF through a BPF token; brokers privileged ops to the warden |

The agent reaches the warden over an `AF_UNIX` socket given by
`EBPFSENTINEL_WARDEN_SOCK`. When that variable is unset the agent falls back to
reading `/proc` directly (bare-metal root). The extended-TLS scan is brokered
whenever the socket is set, so the rootless agent never needs `CAP_SYS_PTRACE`.

Where the licence key and the join secret used below come from, and how to
confirm afterwards that every node is reporting, is walked in
[From purchase to reporting agents](../../getting-started/from-purchase-to-reporting-agents.md).

## Prerequisites

- Linux kernel **6.18+** with BTF (`/sys/kernel/btf/vmlinux`).
- Unprivileged user namespaces enabled. On kernels that gate them behind AppArmor
  (`kernel.apparmor_restrict_unprivileged_userns=1`, the Ubuntu 24.04+ default)
  the agent (uid 65534) cannot self-unshare a userns. This is a **host-level**
  gate - an in-container/in-pod Unconfined profile does **not** lift it. Either:
  - load the per-binary AppArmor profile granting `userns` (the bundled
    `apparmor.d/ebpfsentinel-enterprise-agent`, which `install.sh` loads for
    you), keeping the restriction for every other binary, or
  - where no profile can be loaded, set
    `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`
    (persist via `/etc/sysctl.d/`), which lifts it host-wide.
- A signed **licence**. Without one the agent runs in OSS mode (every enterprise
  feature inert). Provide it at `/etc/ebpfsentinel/license.key`, via
  `EBPFSENTINEL_LICENSE`, or `enterprise.license_path` in the config.

## What the agent checks before it starts

The version floor is a proxy for capability, not capability itself: helpers get
backported into older trees and distributions compile features out. Before the
version gate runs, the enterprise agent asks the running kernel which helpers it
will accept for each program type, and the result decides the boot:

| Outcome | What it means | What the agent does |
|---------|---------------|---------------------|
| Verified | Every helper every object needs is accepted | Starts normally |
| Unverified | The probe itself could not run, so nothing was measured | Starts normally, logs a WARN carrying `helper_support="unverified"` and the reason. Nothing is refused on this basis |
| Degraded | Some objects need a helper the kernel rejects | Starts, skips those objects, and names each one |
| Refused | No object can load | Exits with code `2`, naming the missing helper rather than only the kernel version |

Refusal is reserved for the total case on purpose. A kernel that starves every
object is not one this agent can protect anything on, but a kernel that starves
one object still runs the rest, and refusing there would trade a partial
datapath for none.

The unverified case is the normal one on a rootless deployment: the probe issues
real `BPF_PROG_LOAD` calls, which need `CAP_BPF`, and the BPF-token path
deliberately holds no capabilities. It means "not measured", never "missing".

It also refuses to be the second agent on the node. It builds the same datapath
the community agent does, through the same loader, so it wipes the same pinned
maps and opens the same stores: it takes the exclusive lock beside those stores
and exits naming the holder's pid if it is already held. The community agent
takes the same lock in the same place, so running both on one host is refused
too, which is the point - they would be wiping each other's pins. The
[troubleshooting entry](../troubleshooting.md) covers the message and what to do
with it.

The detail is served on the enterprise API, reading the cached result without
issuing further kernel calls:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -s http://127.0.0.1:8444/api/v1/ebpf/kernel-features
```

Three signals a log aggregator can key on distinguish an unverified boot: the
WARN level, the `helper_support="unverified"` field, and the phrase stating that
helper support was not verified.

## Bare metal (systemd)

The release tarball carries everything `install.sh` reads: the agent,
`enterprise-warden`, the `ebpfsentinel-license` CLI, the eBPF objects under
`ebpf/`, the default config, both units, the AppArmor profile and the sysctl
drop-in, plus the two licence signing public keys and the licence agreements the
software is used under: `EULA.md` for an organisation running it on its own
infrastructure, `EULA-MSSP.md` for a provider reselling it to the customers it
manages, each with its French version (`EULA.fr.md`, `EULA-MSSP.fr.md`), which
prevails for a licensee established in France. The container image carries the
same four files under `/usr/share/doc/ebpfsentinel-enterprise/`. Each release on the
[releases page](https://github.com/ebpfsentinel/ebpfsentinel-release/releases) carries one per architecture. The tarball is not signed on its
own: the release signs `enterprise-SHA256SUMS`, which lists its digest, so
verify that file's signature first and then check the tarball against it,
before `install.sh` runs anything as root:

```bash
REL=<release>
VER=<version>        # the enterprise version that release pins
ARCH=amd64           # or arm64
BASE=https://github.com/ebpfsentinel/ebpfsentinel-release/releases/download/v$REL

curl -fsSLO "$BASE/ebpfsentinel-enterprise-${VER}-linux-${ARCH}.tar.gz"
curl -fsSLO "$BASE/enterprise-SHA256SUMS"
curl -fsSLO "$BASE/enterprise-SHA256SUMS.sig"
curl -fsSLO "$BASE/enterprise-SHA256SUMS.crt"

cosign verify-blob \
  --certificate enterprise-SHA256SUMS.crt \
  --signature enterprise-SHA256SUMS.sig \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/ebpfsentinel/ebpfsentinel-release/\.github/workflows/sign-blob\.yml@refs/tags/v.*$' \
  --certificate-github-workflow-repository ebpfsentinel/ebpfsentinel-release \
  enterprise-SHA256SUMS

sha256sum --ignore-missing -c enterprise-SHA256SUMS
```

`cosign verify-blob` must print `Verified OK` and `sha256sum` must print `OK`
for the tarball; stop at either failure. Then unpack and install:

```bash
tar xzf "ebpfsentinel-enterprise-${VER}-linux-${ARCH}.tar.gz"
cd "ebpfsentinel-enterprise-${VER}-linux-${ARCH}"
sudo ./install.sh
sudo install -m 0640 -g ebpfsentinel my-license.key /etc/ebpfsentinel/license.key
sudo systemctl enable --now ebpfsentinel-enterprise-warden ebpfsentinel-enterprise
journalctl -u ebpfsentinel-enterprise -u ebpfsentinel-enterprise-warden -f
```

`install.sh` reads everything from its own directory. It checks the kernel
version and BTF, then:

- installs `ebpfsentinel-enterprise-agent`, `enterprise-warden` and
  `ebpfsentinel-license` into `/usr/local/bin/`;
- copies the eBPF objects into `/usr/local/lib/ebpfsentinel/`;
- creates the `ebpfsentinel` system user the agent runs as, with no login;
- installs the config to `/etc/ebpfsentinel/config.yaml`, `root:ebpfsentinel`
  at mode `0640`, and leaves an existing one untouched; the licence, and any
  file the config names, must be readable by the group `ebpfsentinel` too;
- creates `/var/lib/ebpfsentinel/`, `captures/` and `data/` under it, owned by
  `ebpfsentinel`;
- installs both units and runs `systemctl daemon-reload`;
- on hosts where `kernel.apparmor_restrict_unprivileged_userns=1`, loads the
  per-binary AppArmor profile, or installs the sysctl drop-in when
  `apparmor_parser` is absent.

It enables and starts nothing.

What the units do:

- **`ebpfsentinel-enterprise-warden.service`** runs
  `enterprise-warden serve /run/ebpfsentinel/warden.sock --user ebpfsentinel --policy /run/ebpfsentinel/warden-policy.json`,
  with `RuntimeDirectory=ebpfsentinel` creating the socket directory; the
  `ebpfsentinel` user is the only peer it serves, and root is never served.
  Before it, `ebpfsentinel-enterprise-agent --config /etc/ebpfsentinel/config.yaml warden-policy`
  writes what the warden answers from the configuration: the OSS families,
  plus the flow restore when `enterprise.ha` is on and the extended TLS
  discovery when `enterprise.advanced_dlp.extended_tls.enabled`
  ([what the warden answers](bpf-token.md#what-the-warden-answers)).
- **`ebpfsentinel-enterprise.service`** sets `EBPFSENTINEL_WARDEN_SOCK` and
  `EBPFSENTINEL_LICENSE=/etc/ebpfsentinel/license.key`, waits up to ten seconds
  for the warden socket, then runs
  `ebpfsentinel-enterprise-agent --config /etc/ebpfsentinel/config.yaml` as the
  `ebpfsentinel` user, with no capability and a tmpfs on `/sys/fs/bpf` of its
  own, from `/var/lib/ebpfsentinel`, where the relative `data/*.redb` paths resolve. It
  `Wants` rather than `Requires` the warden, so a warden restart does not stop
  the agent.

On bare metal both run in the node's own pid and mount namespaces, so the
warden reads `/proc` directly and no `/host/proc` mount is needed. The enterprise API listens on
`127.0.0.1:8444` unless `--bind-address` says otherwise.

### The API key

This binary authenticates on the same terms as the community one. With no
method named in the configuration it draws a key at first start, writes it to
`auth.bootstrap_key_path` (`/var/lib/ebpfsentinel/auth/api-key`, `0600` in a
`0700` directory); the log names the path, never the key:

```bash
export EBPFSENTINEL_TOKEN=$(sudo cat /var/lib/ebpfsentinel/auth/api-key)
curl -s -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://127.0.0.1:8444/api/v1/license
```

A `--bind-address` off loopback refuses to start twice over: once because the
API would answer unauthenticated requests, which `agent.allow_unauthenticated_api`
is the only way past, and once because it would serve plaintext, which
`agent.allow_plaintext_api` or a certificate in `enterprise.api.tls` is the
way past. The two are separate decisions, and the message names the address,
the switch and the fix. With `enterprise.api.tls` set the agent terminates TLS
itself, on the key exchange `agent.tls.pq_mode` names, and the startup log
says `transport="tls"`; without it the log says `transport="plain-http"`. See
[TLS](../../configuration/tls.md).

The enterprise agent reloads its configuration on SIGHUP, on a change to the
file and on `POST /api/v1/config/reload`: the community sections (firewall,
IDS, IPS, rate limits and the rest) and the Sigma rule files are applied
again without a restart. Its enterprise sections - tenants, SIEM, federation,
HA and the rest of the `enterprise:` block - are read at startup only, so an
edit to one of them takes a stop and a start:

```bash
sudo ebpfsentinel-enterprise-agent stop --reason "config edit"
sudo systemctl start ebpfsentinel-enterprise
```

### Stopping the agent

The units refuse `systemctl stop` and `systemctl restart`, restart the agent on
any exit other than its own stop command, and treat that command's status `79`
as final, the same way as the community units, which the
[binary deployment guide](binary.md#stopping-the-agent) describes in full,
alerts on a signalled end and on a masked or edited unit included.

On an agent without [tamper protection](../../features/enterprise/tamper-protection.md)
`ebpfsentinel-enterprise-agent stop --reason "..."` is the whole of it. With
the protection armed the command takes `--authorisation <file>` instead: a
document signed for this node, which the agent verifies before it lifts the
kernel's refusal for a minute and ends. The run record says which of the two
it was, so a signed stop is never confused with a bare one. The stop route is
not licence-gated: a licence lapsing under a protected agent leaves the
kernel's refusal in place until the next start, and the signed stop is the way
through it.

### Restart, watchdog and stop budget

Both units carry the same four numbers as the community ones, for the same
reasons, which the
[binary deployment guide](binary.md#restart-watchdog-and-stop-budget) states in
full: `WatchdogSec=90s` fed by a ping every 45s, `TimeoutStopSec=20s`,
`StartLimitBurst=5` over `StartLimitIntervalSec=300`, and `NotifyAccess=main`
without which systemd would refuse the ping and kill a healthy agent every 90s.

One difference belongs to this edition. The ping is withheld when the datapath
has gone 60s without a ring-buffer pass, and an HA standby drains nothing by
design: it has never passed, which is read as having nothing to stall rather
than as a stall, so a follower is never restarted for being a follower. The
same holds on `/readyz`, where `datapath_stalled_secs` is reported on an active
node and left out on a standby.

## Docker Compose

The release tarball is also the Docker deployment. Beside the binaries it
carries `compose.yaml`, which runs the published `ebpfsentinel-enterprise` and
`ebpfsentinel-enterprise-warden` images at that release's version, and
`ebpfsentinel-agent.json`, the agent's seccomp profile. Both name their files by
relative path, the default config `ebpfsentinel.yaml` included, so the unpacked
directory runs as it is and nothing comes from a source checkout. Fetch the
tarball for the host's architecture and verify it before unpacking:

```bash
REL=<release>
VER=<version>        # the enterprise version that release pins
ARCH=amd64           # or arm64
BASE=https://github.com/ebpfsentinel/ebpfsentinel-release/releases/download/v$REL

curl -fsSLO "$BASE/ebpfsentinel-enterprise-${VER}-linux-${ARCH}.tar.gz"
curl -fsSLO "$BASE/enterprise-SHA256SUMS"
curl -fsSLO "$BASE/enterprise-SHA256SUMS.sig"
curl -fsSLO "$BASE/enterprise-SHA256SUMS.crt"

cosign verify-blob \
  --certificate enterprise-SHA256SUMS.crt \
  --signature enterprise-SHA256SUMS.sig \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/ebpfsentinel/ebpfsentinel-release/\.github/workflows/sign-blob\.yml@refs/tags/v.*$' \
  --certificate-github-workflow-repository ebpfsentinel/ebpfsentinel-release \
  enterprise-SHA256SUMS

sha256sum --ignore-missing -c enterprise-SHA256SUMS
tar xzf "ebpfsentinel-enterprise-${VER}-linux-${ARCH}.tar.gz"
cd "ebpfsentinel-enterprise-${VER}-linux-${ARCH}"
```

Then, in that directory:

```bash
# The license MUST exist before `up`: Docker creates a directory in its place
# if it is absent, and the agent then runs in OSS mode.
cp /path/to/my-license.key ./license.key
# The agent runs as uid 65534 and rejects a world-readable config.
sudo chown 65534:65534 ebpfsentinel.yaml && sudo chmod 640 ebpfsentinel.yaml
docker compose up -d
docker compose logs -f
# The agent drew its API key at first start, on the state volume. The image
# is distroless, so the key is read from the host side of the volume.
STATE=$(docker volume inspect -f '{{ .Mountpoint }}' ebpfsentinel-enterprise_ebpfsentinel-state)
export EBPFSENTINEL_TOKEN=$(sudo cat "$STATE/auth/api-key")
curl -s -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://127.0.0.1:8444/api/v1/license
```

Both services run on the host network and the agent keeps its default bind,
`127.0.0.1:8444`, which is the host's own loopback: reachable from the host
and from nothing else. To serve it further, put a TLS terminator in front of
it, set `enterprise.api.tls` so the agent terminates TLS itself, or add
`--bind-address` to the agent's `command` together with
`agent.allow_plaintext_api: true` in `ebpfsentinel.yaml`, since the agent
refuses plaintext off loopback.

The host prerequisites are the ones listed [above](#prerequisites): the
user-namespace sysctl has to be set on the host, since nothing inside a
container lifts it.

The `warden` service holds the host capabilities and bind-mounts host `/proc`
read-only at `/host/proc` (`EBPFSENTINEL_HOST_PROC`) for the cross-container
proc-TLS scan; both services run `network_mode: host` and neither runs
`pid: host`, because the scan reads that mount and the uprobe link carries a
path and an offset rather than a pid, so DLP needs no host pid namespace. The
[hidden process sweep](../../features/hidden-processes.md) does: the warden
signals every pid and compares the answers with the `/host/proc` listing, so
as shipped the sweep is skipped and `last_error` on
`/api/v1/ebpf/hidden-processes` says why. Add `pid: host` to the `warden`
service alone to run it; the agent never needs it. The agent runs as `65534:65534`,
`cap-drop: ALL`, with `seccomp=./ebpfsentinel-agent.json`: the Docker default
plus an allow-list for the `unshare`/`mount`/`bpf` syscalls the rootless
bootstrap needs. Docker resolves that path from the directory `docker compose`
runs in, so run it from the unpacked tarball. The profile is the OSS agent's,
byte for byte, and the release build refuses a tarball where it is not. The
licence is mounted at `/etc/ebpfsentinel/license.key`, the path the shipped
config names in `enterprise.license_path`. The agent also reads the
containerd and CRI-O sockets read-only for tenant attribution; on a host
running neither, it says once at startup that the socket is absent.

The agent's state lives on the `ebpfsentinel-state` volume at
`/var/lib/ebpfsentinel`, the image's working directory and owned by 65534: the
redb stores under `data/`, GeoIP databases and the telemetry installation
identifier. Captures go to the `ebpfsentinel-captures` volume under it. A config
edit takes an announced restart:

```bash
docker compose exec agent ebpfsentinel-enterprise-agent stop --reason "config edit"
docker compose restart agent
```

The agent carries `restart: always`, and Docker cannot prevent a stop: the
stop command arms the stop for the runtime's own instead of ending the agent,
and a stop that was not announced is raised at the next start, as the
[Docker guide](docker.md#docker-cannot-prevent-a-stop) describes. On a
tamper-protected agent the announcement is the signed authorisation, and the
container has to be stopped within the kernel's sixty-second window. Upgrading is unpacking the next
release's tarball and moving `ebpfsentinel.yaml` and `license.key` across: its
`compose.yaml` names the next release's images.

## Kubernetes (Helm)

The `ebpfsentinel-enterprise` chart deploys one agent per node as a
DaemonSet with the warden as a **native sidecar** (init container with
`restartPolicy: Always`, Kubernetes 1.30+). Each release publishes it
beside the OSS chart, signed the same way, at
`oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-enterprise`:

```bash
helm install ebpfsentinel-enterprise oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-enterprise \
  --version <version> \
  --namespace ebpfsentinel --create-namespace \
  --set image.repository=ghcr.io/ebpfsentinel/ebpfsentinel-enterprise \
  --set wardenImage.repository=ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-warden \
  --set 'agent.interfaces={eth0}' \
  --set-file license.key=./my-license.key
```

Provide the licence either inline (`--set-file license.key=…`, which creates a
Secret) or by referencing an existing one (`--set license.secretName=…` whose
`license` data entry holds the signed licence; `license.secretKey` names another
entry). `license` is the key the operator reads too, so one Secret made with
`kubectl create secret generic ebpfsentinel-license --from-file=license=license.key`
serves both. It is mounted read-only at
`/etc/ebpfsentinel-license/license.key` (the chart's `enterprise.license_path`).

The agent keeps its state under `/var/lib/ebpfsentinel`: the redb stores
under `data/`, captures, GeoIP databases, the portal enrolment under `portal/`,
and the HA, federation and analytics stores. The chart mounts a `state` volume
there, a node directory by default at
`/var/lib/ebpfsentinel/k8s/<namespace>/<release>`, so an agent reporting to the
portal keeps its enrolment across a rollout. Kubernetes applies no `fsGroup` to
a hostPath, so a `state-dir` init container runs `enterprise-warden
prepare-state` once as root, with `CHOWN` and `FOWNER` alone, to create the
directory at `0700` and hand it to the agent's uid. `daemonset.state.ephemeral`
puts it on an `emptyDir` instead, which survives a container restart but not
the pod being replaced: the agent then joins the portal again after every
rollout.

Key values:

| Value | Default | Purpose |
|-------|---------|---------|
| `agent.interfaces` | `[eth0]` | Host NICs to attach eBPF to (REQUIRED) |
| `license.secretName` / `license.key` | `""` | Enterprise license (OSS mode if unset) |
| `license.secretKey` | `license` | Data key holding the license in the Secret |
| `extendedTls.enabled` | `true` | Warden-brokered extended-TLS `/proc` scan |
| `daemonset.podSecurityAdmission` | `privileged` | The PSA level these values are checked against at render time |
| `daemonset.hostPID` | `false` | Host PID namespace, for the whole pod. DLP never needs it; the hidden process sweep is skipped without it |
| `daemonset.criSockets.containerd`, `daemonset.criSockets.crio` | `true`, `true` | Mount `/run/containerd` and `/run/crio` read-only so tenant attribution reads a container's labels. A node without that runtime gains an empty directory on its `/run` tmpfs and the agent reports the socket absent rather than the pod refusing to start; `false` on a pool whose runtime it is not |
| `daemonset.state.hostPath` | `""` | Host directory backing `/var/lib/ebpfsentinel`; empty means `/var/lib/ebpfsentinel/k8s/<namespace>/<release>` |
| `daemonset.state.ephemeral` | `false` | Keep the state in an `emptyDir`, lost when the pod is replaced |
| `daemonset.preStopSleepSeconds` | `5` | Seconds the agent is held before `SIGTERM`, so the endpoint leaves every node's rules first; `0` removes the hook |
| `daemonset.terminationGracePeriodSeconds` | `30` | Covers that hook and the agent's 20s stop budget together |
| `daemonset.resources` | `384Mi`/`100m` requests, `640Mi`/`2` CPU limits | The agent settles at about 429 MiB with every feature on and peaks at about 450 MiB while it loads its programs; per-CPU map memory sits outside the limit, see [Resource Limits](../performance-tuning.md#resource-limits) |
| `portal.enabled` | `false` | Enrol with the vendor portal and report in |
| `portal.baseUrl` | `""` | Where the portal answers (required when enabled) |
| `portal.agentName` | `""` | Name each agent reports under; empty means the node's host name |
| `portal.joinSecret.secretName` / `portal.joinSecret.key` | `""` / `join-secret` | Existing Secret holding the join secret (required when enabled) |
| `portal.telemetry.enabled` | `false` | Send the optional analytics readings |
| `portal.telemetry.intervalSeconds` | `300` | Gap between two readings, held between 60 and 86400 |
| `portal.ingestSecret.secretName` / `portal.ingestSecret.key` | `""` / `ingest-secret` | Existing Secret holding the ingest secret (required when telemetry is enabled) |
| `image.flavor` | `""` | `fips` runs the FIPS edition, `ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-fips`; the warden image is the same in both |
| `signedConfig.enabled` | `false` | Mount a configuration your pipeline signed instead of rendering one (licence feature `signed-config`) |
| `signedConfig.configMapName` / `signedConfig.secretName` | `""` | Where `config.yaml` and `config.yaml.sig` live; exactly one |
| `signedConfig.trust.configMapName` / `signedConfig.trust.secretName` | `""` | Where the `*.pub` keys a configuration may be signed with live; exactly one |
| `keyCustody.openbaoServiceAccountToken.enabled` | `false` | Project a service account token at `/var/run/secrets/kubernetes.io/serviceaccount/token` for a `key_custody` block that logs in to OpenBao with `auth.kubernetes`; the chart mounts no service account token otherwise |
| `keyCustody.openbaoServiceAccountToken.audience` | `openbao` | The audience the OpenBao Kubernetes role expects |
| `keyCustody.openbaoServiceAccountToken.expirationSeconds` | `3600` | Lifetime of the projected token; the kubelet renews it before it expires |
| `keyCustody.pkcs11Bridge.enabled` | `false` | Run `ebpfsentinel-pkcs11-bridge` as a sidecar and write `enterprise.key_custody.pkcs11` pointing at its socket; with `configOverride` or `signedConfig`, write `socket_path: /run/ebpfsentinel-pkcs11/bridge.sock` yourself |
| `keyCustody.pkcs11Bridge.module` / `keyCustody.pkcs11Bridge.tokenLabel` | `""` | Path of the vendor's PKCS#11 module inside the sidecar, label of the token (both required when enabled) |
| `keyCustody.pkcs11Bridge.pinSecret.name` / `keyCustody.pkcs11Bridge.pinSecret.key` | `""` / `pin` | Existing Secret holding the token's user PIN, mounted into the sidecar alone |
| `keyCustody.pkcs11Bridge.signKey` / `keyCustody.pkcs11Bridge.evidenceKey` | `ebpfsentinel-seal` / `ebpfsentinel-evidence` | Labels of the signing key and the AES key on the token |
| `keyCustody.pkcs11Bridge.volumes` / `keyCustody.pkcs11Bridge.volumeMounts` / `keyCustody.pkcs11Bridge.env` | `[]` | The image carries no vendor module: mount it and its client configuration here |

The portal's two secrets are only ever read from Secrets you create, never from
values, so they stay out of the release history. They reach the agent container
alone, as `EBPFSENTINEL_PORTAL_JOIN_SECRET` and
`EBPFSENTINEL_PORTAL_INGEST_SECRET`, and the chart refuses to render when a
switch is on and the Secret it needs is not named. The portal prints the exact
commands beside each secret it mints and beside the key you download, with its
own address filled in; they read the secret from a prompt that does not echo
rather than taking it as an argument:

```bash
read -rsp 'Join secret: ' SECRET && echo
printf '%s' "$SECRET" | kubectl -n ebpfsentinel create secret generic ebpfsentinel-portal-join \
  --from-file=join-secret=/dev/stdin
unset SECRET

helm upgrade ebpfsentinel-enterprise oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-enterprise -n ebpfsentinel \
  --version <version> \
  --reuse-values \
  --set portal.enabled=true \
  --set portal.baseUrl=https://portal.ebpfsentinel.io \
  --set portal.joinSecret.secretName=ebpfsentinel-portal-join
```

What the agent does with them is described under
[Vendor portal reporting](../../configuration/enterprise.md#vendor-portal-reporting).

### FIPS edition

Each release cuts the enterprise agent a second time, from the same commit,
with its TLS and signatures going through the AWS-LC FIPS module (its
version, and what NIST CMVP certificate #5596 covers of it, are written in
`FIPS-MODULE.txt` in the tarball and in the image labels;
[FIPS 140-3 module](../../features/enterprise/critical-controls.md#fips-140-3-module)). It is signed and listed in
`enterprise-SHA256SUMS` like the standard build, and measured under its own
names. `--set image.flavor=fips` runs it; on a host, fetch
`ebpfsentinel-enterprise-fips-${VER}-linux-${ARCH}.tar.gz`, whose
`compose.yaml` already names the FIPS image. Running it is what the licence
feature `fips-module` covers.

### Signed configuration

With `signedConfig.enabled`, the chart renders no `config.yaml`. It mounts the
`config.yaml` and `config.yaml.sig` your pipeline produced, from the ConfigMap
or Secret you name, and the keys in `signedConfig.trust` at
`/etc/ebpfsentinel-trust`, then passes `--config-trust /etc/ebpfsentinel-trust`
to the agent and to the `warden-policy` init container. The agent verifies the
pair at start and on every reload, and refuses a configuration no listed key
signed. The chart never signs: sign where the private key lives,

```bash
ebpfsentinel-enterprise-agent config sign --config config.yaml --key signing-key.pem
kubectl -n ebpfsentinel create secret generic ebpfsentinel-config \
  --from-file=config.yaml --from-file=config.yaml.sig
kubectl -n ebpfsentinel create configmap ebpfsentinel-config-trust \
  --from-file=signing-key.pub
```

then `--set signedConfig.enabled=true --set signedConfig.secretName=ebpfsentinel-config
--set signedConfig.trust.configMapName=ebpfsentinel-config-trust`. Since nothing
is rendered, the signed file names what the chart would have written itself:
`enterprise.license_path: /etc/ebpfsentinel-license/license.key`, and the
auth, API TLS and portal blocks your values turn on.

The warden holds the host capabilities
(`SYS_ADMIN, NET_ADMIN, NET_RAW, SYS_PTRACE, BPF, PERFMON, DAC_READ_SEARCH`); the agent stays
`cap-drop: ALL`. Both containers mount host `/proc` read-only at `/host/proc`,
and the agent also mounts host `/sys/fs/cgroup` read-only for cgroup attribution.
The config is a ConfigMap whose checksum is a pod annotation, so a values change
rolls the DaemonSet. The chart exposes the enterprise API (8444) and the HA peer gRPC port (9443), and
nothing else: this binary opens one HTTP listener, so the REST surface,
`/metrics` and the `/healthz` and `/readyz` probes are all served on 8444 and
the OSS agent's own 8080, 50051 and 9090 are never started. Name a Secret in
`agent.apiTls.existingSecret` holding `tls.crt` and `tls.key` and the agent
terminates TLS on 8444 itself: the chart mounts it at
`/etc/ebpfsentinel/api-tls`, writes the `enterprise.api.tls` block, switches
both probes to HTTPS, and the key exchange follows `agent.tls.pq_mode`. Left
empty, 8444 serves plain HTTP for a proxy or a mesh in front of it, which is
why the chart's values accept plaintext on the pod's non-loopback bind and why
the agent's startup log says `transport="plain-http"`. It still authenticates: name an existing Secret so every
pod answers to one key, or read the key a pod drew for itself out of its log. The HA port is mutual TLS: name a Secret in `ha.tls.existingSecret`
holding `ca.crt`, `tls.crt` and `tls.key` (the shape cert-manager writes), which
the chart mounts at `/etc/ebpfsentinel/ha-tls` for the `enterprise.ha.tls`
block of your configuration to name. It must still reach the HA peers and
nothing else - see
the [gRPC API reference](../../api-reference/grpc-api.md).

Stopping a pod works as it does in the community chart:
`daemonset.preStopSleepSeconds` (5 by default) holds the agent before the signal
so every node drops this endpoint first, the agent's own stop budget is 20s, and
`daemonset.terminationGracePeriodSeconds` (30) has to cover both. The sleep
action needs Kubernetes 1.30, which is the chart's floor.

The agent container's seccomp profile works as it does in the community chart
too: `Unconfined` by default, and
`daemonset.tailoredSeccomp.enabled=true` writes the tailored profile to the
kubelet's directory on each node from an init container on the enterprise
warden image, then runs the agent under it as `Localhost`. See
[Kubernetes deployment](kubernetes.md#tailored-seccomp-profile-for-the-agent)
for `kubeletRootDir` and what the option does not change.

> On Ubuntu 24.04+ nodes, load the agent's per-binary AppArmor profile
> (`apparmor.d/ebpfsentinel-enterprise-agent` from the release tarball) on each
> node from a bootstrap step, or, where no profile can be loaded, set
> `kernel.apparmor_restrict_unprivileged_userns=0` per node (a privileged init
> DaemonSet, a node-bootstrap MachineConfig, or `/etc/sysctl.d/`) - the in-pod
> Unconfined profiles do not lift that host gate.
