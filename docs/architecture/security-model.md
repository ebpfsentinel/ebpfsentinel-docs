# Security Model

## Code Safety

### Unsafe Code Policy

| Crate | Policy | Rationale |
|-------|--------|-----------|
| `domain` | `#![forbid(unsafe_code)]` | Pure business logic - no justification for unsafe |
| `ports` | `#![forbid(unsafe_code)]` | Trait definitions only |
| `application` | `#![forbid(unsafe_code)]` | Orchestration only |
| `infrastructure` | `#![forbid(unsafe_code)]` | Config, logging, metrics |
| `adapters` | `#![deny(unsafe_code)]` | Lifted with a file-level `#[allow]` in 16 files: ring-buffer record reads, raw BPF and netlink syscalls, fd passing |
| `agent` | `#![forbid(unsafe_code)]` | Wiring only |
| `warden-proto` | `#![forbid(unsafe_code)]` | Wire messages only |
| `warden-client` | `#![forbid(unsafe_code)]` unless the `fd-pass` feature is on | `SCM_RIGHTS` fd receipt needs `libc` |
| `warden` | `#![allow(unsafe_code)]` | Raw mount, bpf and user-namespace syscalls; the smallest privileged process in the deployment |
| `ebpf-common` | `#![deny(unsafe_op_in_unsafe_fn)]` | Shared kernel/userspace types - enforces explicit unsafe blocks inside unsafe fns |

### UB Detection

| Tool | Scope | What it checks |
|------|-------|----------------|
| **Miri** | `ebpf-common` | Undefined behavior in `Pod` impls, alignment, uninitialized memory, aliasing (Tree Borrows) |
| **cargo-careful** | All userspace crates | Extra stdlib UB checks, integer overflow, out-of-bounds in release mode |

Both run in the daily `security.yml` CI workflow.

### Dependency Auditing

```bash
cargo deny check    # License, advisory, ban, source checks
cargo audit         # Vulnerability scanning
```

`deny.toml` policy:

- 12 approved dependency licenses (MIT, Apache-2.0, Apache-2.0 WITH LLVM-exception, AGPL-3.0-only, BSD-2-Clause, BSD-3-Clause, 0BSD, ISC, Zlib, CC0-1.0, CDLA-Permissive-2.0, Unicode-3.0). OpenSSL is not on the list: nothing in the tree carries it, so a dependency that drags it in fails the check
- Yanked crates denied
- Unknown registries and git sources denied
- Vulnerability advisories denied

### SBOM Generation

CycloneDX Software Bill of Materials is generated in CI for supply chain transparency.

## Input Validation

### Regex DoS Prevention

All user-supplied regex patterns (IDS, DLP, L7 domain matching) are compiled
with the `regex` crate, which guarantees linear-time matching (no
backtracking), and with safety limits:

- **10 MiB** maximum compiled regex size
- **200** maximum nesting depth
- **4 KiB** maximum DLP pattern source length; **253** characters for an L7 domain pattern

A pattern over a limit is refused at load with an error naming it.

### DNS Parser Safety

- Pointer hop limit fixed at exactly **10 hops** to prevent infinite-loop or amplification attacks in compressed DNS names
- Checked arithmetic on DNS event payload offsets to prevent integer overflow

### Configuration Limits

- Rule count ceilings, checked at load (prevents OOM from oversized YAML):

| Section | Maximum |
|---|---:|
| Firewall rules | 65 536 |
| IDS rules | 50 000 |
| IPS rules | 50 000 |
| L7 rules | 10 000 |
| Rate-limit rules | 10 000 |
| DLP patterns | 1 000 |
| NAT rules | 256 |
| NPTv6 rules | 64 |

- Feed URL validation
- CIDR subnet validation
- Port range validation

### File Permission Checks

The agent refuses to load a configuration file that is world-readable, and
does the same for the TLS private key (when `agent.tls.enabled`) and the JWT
public key (when `auth.enabled`). Startup fails with a validation error naming
the file and its mode:

```
validation error: config file: /etc/ebpfsentinel/config.yaml is world-readable (mode 0644) - chmod 640 or stricter
```

## eBPF Safety

eBPF programs are verified by the kernel verifier before loading:

- **Memory safety** - all memory accesses bounds-checked
- **Termination** - programs must provably terminate (loop bounds, instruction limit)
- **No arbitrary kernel memory access** - only approved helper functions
- **Type safety** - BTF provides type information for CO-RE (Compile Once, Run Everywhere)

eBPF loads **exclusively** through a BPF token - there is no
capability-based loading path. The agent unshares a user namespace of its own
and asks the privileged **warden** to apply the `delegate_*` options to a bpffs
it prepared, which is the one step that needs `CAP_SYS_ADMIN` in the initial
user namespace. The agent then creates the token and loads its own programs, so
the long-running agent holds **no host capabilities**. See the
[BPF token guide](../operations/deployment/bpf-token.md).

### Signed program loaders

A kernel that verifies BPF program signatures checks the signature of the
program being loaded against a keyring named in the load. The agent uses it
where the kernel offers it, and the build is what makes that possible:

- **At build**, every program of every object is turned into a small loader
  of type `syscall`. Everything the loader loads - the relocated instructions,
  the licence, the BTF records, the kfunc names - sits in a metadata map that
  only that loader may read and that is frozen before the loader runs; the
  loader checks the map's digest against the one it carries before it does
  anything. Each loader is signed with the openssl command line (a detached
  CMS signature, SHA-256, no signed attributes), so the signature covers the
  program the agent runs by way of its loader. The loaders, their metadata
  and signatures are written beside each object as `<object>.loaders`, and
  the certificate as `loader-signing.der`.
- **The release key never lives on a host.** A release build makes a fresh
  key and a self-signed certificate inside the one job that builds the
  programs for both editions, signs, and shreds the key in a step that runs
  whether the build passed or failed. There is nothing to store, rotate or
  revoke: each release has its own certificate, and the release's signed
  measurements record its SHA-256 as `loader_certificate_sha256`. A
  development build signs with a test key committed to the source tree, which
  a release build refuses, and whose certificate the release measurements
  refuse.
- **On the host**, the warden reads the certificate its image or package
  installed (`/usr/local/share/ebpfsentinel/loader-signing.der`,
  `/usr/share/ebpfsentinel/loader-signing.der` from a distribution package,
  or the path in `EBPFSENTINEL_LOADER_CERT`), puts it in a keyring of its
  own before it confines itself, and hands the keyring's serial to the agent
  with the bpffs delegation. Other processes may view, read and search that
  keyring, never write to it or link into it, and the warden's seccomp filter
  kills any later key management call, so nothing the warden answers
  afterwards changes what the keyring trusts.
- **The agent** loads each loader through its BPF token with the signature
  and the keyring serial, runs it once, and reads the program's descriptor
  back from the loader's context. The kernel refuses a loader whose signature
  does not verify (`EKEYREJECTED`) or whose signer is not in the keyring
  (`ENOKEY`).

### The warden refuses an unsigned load

On a node whose kernel verifies BPF program signatures and that booted with
`bpf` in its `lsm=` list (`lsm=...,bpf`), the warden holds every load made
through a BPF token to its keyring. On any other node nothing refuses an
unsigned load, and the posture says so with the missing condition.

- **Before it confines itself**, the warden reads one program of its own,
  `lsm-bpf-load-guard`, for the `bpf_prog_load` security hook, and **attaches
  it when the agent asks**: once the agent has loaded its programs, run the
  probes it assembles at run time against the running kernel (those are never
  signed, so they run first) and handed its programs over, and before it reads
  any input. The warden is root in the initial namespaces and loads the guard
  without a token. The keyring's serial is written into the program's
  read-only data before the load, and the map holding it is frozen, so nothing
  changes the serial afterwards.
- **The guard's rule**: a load made through a BPF token passes only when it
  carries a signature and names the warden's keyring. The kernel has already
  checked that signature against that keyring by the time the hook runs, so a
  load that passes is one the warden's certificate signed. A load the kernel
  makes on a loader's behalf, and any load not made through a token, passes
  untouched. A refused load answers `EPERM`.
- **The warden holds the attachment while the agent it was attached for
  lives**, and tells the agent whether the guard is attached, or why not. The
  warden survives a crash of the agent: when a new agent asks for its bpffs
  after that process has exited, the guard is lifted for the new agent's
  probes and attached again when it asks; asked for while that process lives,
  the guard stays attached. It attaches
  the guard only where the kernel verifies signatures, the BPF LSM is active,
  its keyring exists and the guard's object is installed
  (`/usr/local/lib/ebpfsentinel/lsm-bpf-load-guard`,
  `/usr/lib/ebpfsentinel/lsm-bpf-load-guard` from a package, or the path in
  `EBPFSENTINEL_LOAD_GUARD_OBJECT`). Ending the warden detaches it.
- **The guard holds the whole host**: any process that loads through a BPF
  token, not only the agent, is held to the warden's keyring while the
  warden runs.

Nothing here stops the agent from starting. A kernel that does not verify
signatures, a warden with no certificate, an object without loaders, or a
loader the kernel refused: without the guard each loads the program unsigned,
as on any other node, and logs why. With the guard attached, that unsigned
fallback is refused: the agent logs the program refused by the warden's
guard, runs without it, and counts it. The programs the agent assembles at
run time to ask the kernel what it offers are never signed, so under the
guard those probes report the feature unavailable and name the guard as the
reason.

`GET /api/v1/crypto/posture` says which way it went in its `signing` block:

- `enforced`: the kernel verifies signatures, the BPF LSM is active, and the
  warden reports its guard attached over its keyring. Only this state reads
  as enforced.
- `verified_not_enforced`: the agent's programs went through loaders signed
  at build, checked by the kernel against the warden's keyring, and nothing
  refuses an unsigned load through the token. `not_enforced_because` names
  the missing condition: `bpf` absent from the `lsm=` list, no keyring, or the
  warden's own reason for leaving the guard out.
- `unsigned`, `unsupported` or `not_probed`: the kernel could check and the
  programs load without a signature, the kernel does not verify signatures,
  or start-up has not asked.

The block also carries the keyring serial, the certificate's SHA-256,
`load_guard_attached`, and the counts of signed, unsigned and refused
programs. Check a host's two conditions with `GET /api/v1/ebpf/kernel-features`
(`bpf_prog_signing` and `bpf_lsm`) or `ebpfsentinel-agent ebpf
kernel-features`.

To check a node against its release, compare the posture's
`certificate_sha256` with `loader_certificate_sha256` in that release's
`measurements.json`, whose signature you verify as for any other artefact of
the release:

```bash
curl -s -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/crypto/posture | jq -r '.signing.certificate_sha256'
jq -r '.loader_certificate_sha256' measurements.json
sha256sum /usr/local/share/ebpfsentinel/loader-signing.der
```

The three agree on a node running the release it was installed from.

## Container DLP and host procfs visibility

TLS data-loss prevention is a uprobe on `SSL_write`/`SSL_read` (and OpenSSL's `SSL_write_ex`/`SSL_read_ex`) inside each
workload's own `libssl` - the only place TLS plaintext exists. To inspect every
container on a node (not just the agent's own process), the agent resolves each
workload's library through the host `/proc` and attaches a uprobe per library.

This requires two privilege expansions, both isolated away from the agent, and
the host pid namespace is not one of them:

- **A read-only `/host/proc` mount**, named by `EBPFSENTINEL_HOST_PROC`. The
  agent and the warden read `/host/proc/<pid>/maps` to find each workload's
  `libssl`, and `/host/proc/<pid>/{exe,root,map_files}` to read the image the
  process actually mapped. The pod does **not** share the node's pid namespace:
  a uprobe link is created against a path and a file offset with `pid = 0`, so
  it fires for every process that maps the library whatever namespace it runs
  in, so DLP needs no host pid namespace. The one feature that does is the
  [hidden process sweep](../features/hidden-processes.md): the warden signals
  every pid and compares the answers with the `/host/proc` listing, so it must
  signal in the namespace that mount lists, and without it the sweep is skipped
  and `last_error` on its route says why. The mount is what
  the node-wide scan costs, and it is a read of `/proc`, not a shared process
  table: the pod sees the node's command lines through it, which is why it is
  mounted read-only and why `dlp.scope` exists. Without the mount, DLP covers
  only the libraries the agent itself maps (its own container).
- **Tracing capabilities on the warden only.** Reading a neighbouring
  container's `/proc/<pid>/root` (`CAP_SYS_PTRACE`) and creating the uprobe link
  (`CAP_BPF` + `CAP_PERFMON`) are brokered to the privileged **warden**, which
  returns the link descriptor over the control socket. The agent itself stays
  `cap-drop: ALL` - it never holds a tracing capability. A uprobe reads the
  memory of every process running the probed code, so the warden checks the
  offset against the file before creating the link: it must fall inside a TLS
  write or read call or a crypto library's encrypt call the file names
  (`SSL_write`, `gnutls_record_send`, `EVP_EncryptUpdate`, Go's
  `crypto/tls.(*Conn).Write` and their kin). In a file stripped of its symbols
  the offset must lie in executable code and the file must carry a TLS stack of
  its own. Anything else, such as an offset in `sshd` or in `libc`, is refused
  and the refusal names the function the offset lies in. The link is created on
  the file the warden checked, not on a path read a second time.
- **The file watch on the warden only.** Marking a whole filesystem
  (`CAP_SYS_ADMIN`) and turning the handle the kernel reports into a directory
  name (`CAP_DAC_READ_SEARCH`) are done by the warden, on a control connection
  of the agent's own; the watch ends with that connection. Reading a changed
  file for its baseline is the warden's too, and bounded the same way: only a
  path on a filesystem that connection's watch covers is read, a link is never
  followed, a device, socket or pipe is never opened, and what crosses the
  socket is a digest of the content and of each extended attribute, the
  entropy of the content's first 64 KiB and the content's first four bytes,
  the format's signature, and never the rest of the bytes.
- **Entering a pod's network namespace on the warden only.** A `pod` profile
  agent attaches its TC chain inside each selected pod, which means entering
  that pod's network namespace (`CAP_SYS_ADMIN`), so the warden does it: the
  agent hands over the program descriptor and a host pid, and the warden
  returns the link. The warden refuses before entering anything when the pid
  is 0 or 1, when the process is not in a cgroup the kubelet made for a pod,
  when its namespace is the host's or the warden's own, and when the interface
  name is one no interface could carry. The namespace is entered on a thread
  that ends with the request, so nothing else the warden serves ever runs
  inside a pod.
- **The warden confines itself before it serves.** Once the pcap pool and
  module BTF are open and the socket is bound, the warden sets
  no-new-privileges and installs a seccomp filter. In that filter `execve`,
  `ptrace`, the mount family, module loading, `kexec`, `unshare`, the uid and
  capability setters, `keyctl` and `io_uring` kill the process; a thread may
  not be created in a new namespace and `setns` enters a network namespace
  only; any call on no list fails with `EPERM`, so a call the list missed
  fails one request instead of stopping the broker. A warden that cannot set
  no-new-privileges or the filter refuses to serve. The warden takes no
  Landlock domain: a task inside one may not open the `/proc` entry of a task
  outside it (the executable link, the mappings, the descriptors), and every
  answer about a host process (what it runs, which libraries it maps, which
  sockets it holds) is read there. Writes are fenced by the read-only root
  filesystem the chart and the compose file give it and by the unit's
  `ProtectSystem=full`. Reads stay open: the file watch, the DLP scan and
  the runtime stores read host paths the configuration names. The start-up
  log prints `[warden] confined: no new privileges, seccomp filter`, and
  `grep -E 'NoNewPrivs|Seccomp' /proc/$(pidof warden)/status` reads `1` and
  `2`.
- **The warden bounds what it reads and logs what it answered.** It serves 64
  connections at once by default (`--max-connections`, at most 256); past
  that it stops accepting and the next connection waits in the listen backlog
  until one closes, so a flood of connections costs no thread. Each command
  has a frame bound read from its first bytes before the body is read: 64 KiB
  for a command that carries no list, 16 MiB for the few that carry one (the
  file watch facts and canaries, the hidden port and opener sweeps, process
  mappings, link pins, extensions); a frame past its bound closes the
  connection unread. Every command answered leaves one line,
  `[warden] audit command=<name> family=<family> outcome=served|refused|failed
  pid=<pid> process=<pidfs inode> duration_ms=<n>`, and never a parameter: no
  path, address or payload enters the log. The socket is mode `0666` because
  the agent runs under another uid and the warden holds no `CAP_CHOWN`; the
  peer's uid, read with `SO_PEERCRED` at accept, decides who is served.

What that mount lets an alert say is part of the cost. A DLP alert names the
binary of the writing process, read through the same `/host/proc`, and the
destination of the write, so anyone who can read the alert stream can read the
names of binaries running in neighbouring containers. The scope filter
(`dlp.scope`) is what bounds it, the alert carries no command line and no
environment, and an executable the agent could not resolve is left out rather
than guessed. Nothing of the matched data travels with it: the content is still
represented only by its data type and the redacted excerpt.

### What is read, and what is not

Plaintext is read **only inside the selected scope**. On `dlp.scope.mode:
workloads` the probe reads the task's cgroup id and up to eight levels of its
ancestry against the kernel allow-list the selectors compiled, and an event
from anything else is dropped in the probe, before any plaintext is copied out
of the kernel. A neighbouring tenant's writes are therefore not read, not
buffered and not redacted: there is nothing to redact, because the copy never
happened. The default is the other way round - `mode: all` reads every task the
agent has a probe on, which is what a single-tenant host wants and what a
shared node must change.

Two consequences follow and are stated rather than implied. A scope is a claim
about reading, not about seeing: the `/host/proc` mount above still lets the
pod read the node's command lines whatever the scope says. And an `exe` matcher
narrows per task while the kernel fence is keyed per cgroup, so naming an
executable inside a shared cgroup selects that cgroup.

### Terminating a workload's TLS, only when named

The Enterprise agent can also read a workload by terminating its TLS, and
nothing is terminated unless an operator names the workload in
`advanced_dlp.tls_inspection.redirect`. It is the last resort, used where
neither a symbol nor the offset catalogue reaches a build, because it changes
what the workload trusts and what it talks to:

- **The workload trusts a second authority.** The agent's CA certificate has
  to be in the workload's trust store, and anything holding the matching key
  can impersonate any server to that workload. The key stays on the node, read
  by the agent alone; a workload that was never named is never asked to trust
  it.
- **The workload talks to the agent, not to its server.** Its `connect()` is
  rewritten in the kernel to the agent's listener, and the agent opens the
  upstream connection itself. The server sees the node's address, the
  workload sees the agent's certificate, and the cleartext exists in the
  agent's memory for the time it takes to inspect it.
- **A pinned client refuses.** A workload that checks its server against a
  value of its own fails rather than being read, which is the client doing its
  job. The dry run reports the workloads that appear to pin before anything is
  redirected.
- **A failure is loud.** The agent does not start when a configured redirect
  cannot load, a connection whose destination could not be recorded is refused
  in the kernel rather than sent nowhere, and the agent's own cgroup is never
  redirected.

Everything outside the named workloads keeps the library-boundary model above:
no certificate, no rewritten connection, no change to what it trusts.

Verifying it on a running node is one call, and it answers with the effective
scope rather than the configured one:

```bash
ebpfsentinel-agent dlp scope
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/dlp/scope
```

The answer names each workload in scope and the rule that selected it, each
workload a rule took out, each rule that matched nothing - a typo in a pod
name is DLP reading nothing, and only this report says so - and how many
workloads the agent saw that no rule named. The dashboard's DLP screen renders
the same report beside the pattern file. Events the scope discarded are
counted as `out_of_scope` on the `DLP_METRICS` counter, so a fence that is too
narrow is visible rather than quiet.

Statically-linked TLS runtimes (Go `crypto/tls`, Rust rustls, Java JSSE) export
no `libssl` symbol to probe and are not covered by the OSS agent.

## Alert-triggered packet capture (enterprise)

A packet capture is personal data in the most literal sense: it holds the
payload of somebody's traffic, addresses included. The enterprise agent's
capture is therefore off unless `enterprise.forensics.capture.enabled` is set,
and what it keeps, where, for how long and who may read it are fixed by the
agent rather than left to the deployment's housekeeping. The full behaviour is
on the [Network forensics](../features/enterprise/network-forensics.md#alert-triggered-packet-capture)
page.

- **Nothing is written without a trigger.** Frames are kept in a per-interface
  ring in memory, bounded by `ring_max_bytes`, and overwritten as it turns. Only
  a context freeze writes a file, and the file holds that one flow, matched on
  its 5-tuple, for the configured window around the alert.
- **On disk, owner-only.** The capture directory is created `0700` and every
  file in it `0600`: each pcapng file, its JSON record, the custody key and the
  custody log.
- **Retention is the agent's.** A capture is deleted with its record
  `retention_hours` after it was written, by the agent's own sweep and again at
  startup for whatever expired while it was down, and deleting its freeze
  deletes it too. A volume cap (`max_total_bytes`) and a free-space floor
  (`min_free_bytes`) stop capture before the volume fills; a capture refused for
  either is a failed record with its reason, never a partial file.
- **Reading a capture is a privileged act.** Listing captures needs the read
  grant every viewer holds; downloading one needs the **write** grant on the
  agent and, through the dashboard, the analyst role or above - never a
  viewer or an auditor. The response carries
  `Cache-Control: no-store`, and the dashboard fetches it from the agent that
  wrote it rather than fanning out.
- **Custody is chained.** Every outcome - written, failed, expired, deleted,
  downloaded and by whom - is one HMAC-SHA256-chained line of the custody log.
  A line carries the event, the capture and the file's SHA-256, never a packet
  or an address, so the log can be retained and shipped longer than the
  captures it describes. A log that does not verify stops capture rather than
  being appended to, and a file whose digest no longer matches its record is
  refused rather than served.
- **The socket is brokered.** The `AF_PACKET` sockets come from the launcher's
  pre-opened pool or from the warden, so the agent itself does not need
  `CAP_NET_RAW`; only an agent with neither falls back to opening its own.

## Authentication Security

- **JWT validation** - RS256 or EdDSA signature, issuer, audience, expiration checks
- **OIDC** - JWKS key rotation support via discovery URL
- **API keys** - configurable salted SHA-256 hashing with constant-time comparison to prevent timing attacks
- **TLS 1.3** - rustls with aws-lc backend; TLS 1.2 is accepted only when `agent.tls.allow_tls12` is set, and never together with `pq_mode: require`
- **Hybrid key exchange by default** - every TLS surface, inbound and outbound, offers `X25519MLKEM768` ahead of the classical groups, so a harvested transcript is not decrypted by a later quantum adversary. The classical groups stay behind it for compatibility, and `pq_mode: disable` is what takes the hybrid group off the wire
- **CA private key zeroized on drop** - enterprise TLS inspection CA key material is securely erased from memory when no longer needed

## Network Security

- REST API listens on `127.0.0.1` by default (not exposed to network)
- Health endpoints (`/healthz`, `/readyz`) are unauthenticated for probe compatibility
- All other endpoints require authentication when `auth.enabled: true`
- Metrics endpoint is rate-limited regardless of authentication state (30 requests per minute per IP sustained, burst 10)
- Mutating control-plane endpoints are rate-limited per client IP (configurable; loopback exempt by default) so a leaked token cannot rapidly rewrite enforcement state - see [agent configuration](../configuration/agent.md#api-rate-limits)
- **CORS** - exact `localhost` host matching rejects subdomain bypass attempts (e.g., `localhost.attacker.com` is not treated as localhost)
- gRPC supports TLS when enabled

## Content Security Policy (dashboard)

The dashboard server enforces a strict, nonce-based CSP on every HTTP response:

```text
default-src 'self';
script-src  'self' 'nonce-<per-request>' 'strict-dynamic';
style-src   'self' 'nonce-<per-request>';
style-src-attr 'unsafe-hashes' 'sha256-YHUI4IMykJ7n5sDFEsxxDOvEvFU0suOaKbivPZWX70Y=';
img-src     'self' data:;
font-src    'self';
connect-src 'self' <oidc-issuer-origins>;
object-src  'none';
base-uri    'self';
frame-ancestors 'none';
form-action 'self';
upgrade-insecure-requests;
report-uri  /csp-report
```

### Nonce generation

A cryptographically random 128-bit nonce is generated per request using the OS CSPRNG, base64-encoded, and injected into:

- The `Content-Security-Policy` HTTP header (`'nonce-…'` in `script-src` and `style-src`)
- All `<script>` and `<style>` tags in the SPA `index.html` fallback response (`nonce="…"` attribute)
- The root component (`ngCspNonce="…"`), which Angular copies onto every style element it adds at runtime

The build inlines no critical CSS: the inliner loads the stylesheet through an `onload` handler, which no nonce can authorise. `base-uri 'self'` admits the page's own `<base href="/">`, so a deep link such as `/rules/ids` loads its scripts from the root.

### `style-src-attr`

A nonce covers style elements, never a `style` attribute. The icon set draws its stroke width through one fixed attribute, `stroke-width:var(--ng-icon__stroke-width, 2)`, and `style-src-attr` admits that attribute by its hash and nothing else: any other inline style, including one an injected fragment would carry, is refused. A dashboard test hashes the attribute and compares it with the header, and a front test scans the icon set for any other `style` value, so a new icon version cannot widen the policy unnoticed.

### `connect-src` allowlist

`connect-src` is locked to `'self'` plus the explicit OIDC issuer origin(s). The dashboard derives the origin (`scheme://host[:port]`) from the configured `oidc.issuer_url` at startup, plus every entry in `oidc.additional_issuers` for federated-discovery (multi-IdP) deployments. No wildcard, no `*`. A compromised dependency cannot exfiltrate via `fetch` / `EventSource` / `WebSocket` to an arbitrary host because the browser refuses any `connect-src` target outside that allowlist; CSP violations are reported via `/csp-report` and counted by `ebpfsentinel_dashboard_csp_violations_total{directive="connect-src"}`.

### `'strict-dynamic'`

With `'strict-dynamic'`, scripts loaded by a nonced script inherit trust without needing their own nonce. The Angular bundle's entry scripts carry the nonce in the `index.html` the server returns, and the chunks they load lazily inherit it. No `eval` and no WebAssembly is allowed.

### CSP violation reporting

Browsers send violation reports as `POST /csp-report` (Content-Type `application/csp-report`). The dashboard server logs each violation at `warn` level and increments the Prometheus counter `ebpfsentinel_dashboard_csp_violations_total{directive}`.

### Client error isolation

Each per-route subtree of the dashboard is wrapped in its own error boundary so
a fault in one detail view does not blank the sidebar, top bar, or the rest of
the application; the error fallback is reset on the next navigation. There is
no client panic uplink: the dashboard front sends no crash report to the
server, so no route accepts one and no metric counts one.

### Additional security headers

Every response also carries:

| Header | Value |
|--------|-------|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `geolocation=(), camera=(), microphone=()` |

## Error Handling

- `thiserror` for typed, matchable domain errors
- `anyhow` for application-level error aggregation
- Zero `.unwrap()` in production code
- Sensitive data (API keys, certificates) is never logged or returned in API responses
