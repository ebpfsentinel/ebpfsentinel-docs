# Dashboard configuration

The dashboard server reads exactly one YAML file at the path passed via
`--config` (or `DASHBOARD_CONFIG` env var, default
`/etc/ebpfsentinel-dashboard/dashboard.yaml`). The file is parsed,
validated, and held in a typed `Config` struct; misconfiguration fails
fast at startup with a structured error pointing at the offending field.

## CLI flags

| Flag | Default | Purpose |
|---|---|---|
| `--config <path>` / `-c` | `/etc/ebpfsentinel-dashboard/dashboard.yaml` | Path to the YAML configuration. Also reads `DASHBOARD_CONFIG`. |
| `--config-check` | off | Parse + validate the config and exit `0` (success) or `1` (any structured error). Useful in CI / pre-deploy gates. |
| `--standalone` | off | UI development only: serves the bundled screens from synthetic data with no sign-in. Present only in a build made with the `standalone` cargo feature; the released image and chart are built without it and refuse to start when this flag, `server.standalone: true` or `EBPFSENTINEL_STANDALONE=1` asks for it. |

## Schema

Every section uses `serde(deny_unknown_fields, default)` - typos fail
fast. Every value is validated below.

### `server`

| Field | Type | Default | Validation |
|---|---|---|---|
| `bind` | `host:port` | `0.0.0.0:8080` | Port in `1..=65535`. |
| `public_url` | URL | `https://dashboard.example.com` | Must be `http(s)://`. |
| `tls.enabled` | bool | `false` | `true` terminates TLS in the process with rustls, for an air-gapped or single-binary install; otherwise put a reverse proxy, an ingress or a mesh sidecar in front. |
| `tls.cert_path` | path | unset | Must exist when set. Set together with `key_path`. |
| `tls.key_path` | path | unset | Must exist when set. Warn if mode > `0640`. |
| `tls.pq_mode` | `prefer` \| `require` \| `disable` | `prefer` | Post-quantum key exchange on the listener. See below. |
| `cors_allow_origins` | string list | `[]` | Empty = same-origin only. |
| `trusted_proxies` | address or range list | `[]` | Each an address or `a.b.c.d/n`, `x::y/n`. See below. |
| `static_dir` | path | `/app/site` | Static asset root served at `/`. |
| `request_timeout_seconds` | u64 | `30` | `1..=600`. |
| `standalone` | bool | `false` | UI development only: the console serves its pages and an in-process API of synthetic data, and reads no agent, identity provider, tenant or ClickHouse section. `EBPFSENTINEL_STANDALONE=1` does the same. A build without standalone mode refuses `true` at load. |

The rate limits on `/auth/login` and `/auth/callback` (1 per second,
burst 3), `/.well-known/jwks.json` (1 per second), `/csp-report` (2 per
second, burst 5) and the agent proxy `/api/v1/{tenant}/*` (20 per second,
burst 40) count each client address. With `trusted_proxies` empty that is
the TCP peer, so behind an ingress every browser shares the ingress pod's
budget. A request whose peer is in `trusted_proxies` is counted against
the right-most `X-Forwarded-For` address outside the list (the left-most
when every one is listed); a request from any other peer is counted
against that peer, whatever header it sends. List the ingress controller's
pod range, never a range a client can send from. `/metrics` always counts
its peer: it is scraped directly.

### `oidc`

| Field | Type | Default | Validation |
|---|---|---|---|
| `issuer_url` | URL | (required) | Must be `https://`. `http://127.0.0.1`, `http://::1`, `http://localhost` accepted for local development only. |
| `client_id` | string | (required) | Non-empty. |
| `client_secret_file` | path | (required) | Path to a file holding the OIDC client secret. Read at startup, body trimmed, stored in `secrecy::SecretString` (zeroised on drop, never `Debug`-printed). Warn if mode > `0640`. |
| `scopes` | string list | `[openid, profile, email, groups]` | |
| `tenant_claim` | string | `tenant` | OIDC claim mapped to the dashboard tenant id. |
| `role_claim` | string | `groups` | OIDC claim mapped to the dashboard role list. |
| `platform_admin_groups` | string list | `[]` | OIDC `groups` claim values that make the operator a platform administrator: role `admin`, which reaches every tenant, each access to a tenant they are not a member of being written to the audit log as `admin.override`. The only way to that role. A name here may not also appear in any tenant's `oidc_groups`, `admin_groups` or `viewer_groups`, and may not be blank. Empty means no platform administrator. |
| `additional_issuers` | URL list | `[]` | Each `https://` (loopback `http://` for local development). Further identity providers the browser may reach for discovery, userinfo and JWKS: their origins are added to the CSP `connect-src`. Discovery itself still runs against `issuer_url`. |
| `post_logout_redirect_uri` | URL | unset | Optional URL the IdP redirects to after `end_session_endpoint`. Must be `http(s)://` when set. |
| `session_ttl_seconds` | u64 | `14400` | Lifetime of the per-user session JWT (`60..=2592000`). Default 4 h. Signing out withdraws the token, and an administrator can sign an operator out everywhere (see [Sessions and revocation](#sessions-and-revocation)); an expiry costs a live operator a silent redirect through the identity provider rather than a sign-in. |
| `cookie_signing_key_file` | path | (required) | Path to a file holding the HMAC seed used to sign the short-lived `pkce_state` cookie. Same on-disk contract as every other secret (mode ≤ `0640`). An empty file falls back to an ephemeral key - sessions do not survive a restart. |

### `jwt`

EdDSA session tokens + per-tenant agent JWTs + the published JWKS
(`/.well-known/jwks.json`) are all driven from this section.
`signing_keys[]` is a multi-key list - the first non-expired entry is
the active mint key, every other non-expired entry stays in JWKS for
the rotation grace window.

Each entry with a `private_key_file` also signs with an ML-DSA-65 key
derived from its Ed25519 key (HKDF-SHA256), so nothing new has to be
generated or stored. The JWKS publishes it under the same `kid` as an
`AKP` entry (`alg: ML-DSA-65`), and every agent token goes out with that
cosignature in `X-Ebpfsentinel-Token-Cosignature`. Because the JWKS
publishes that key, an agent left at `auth.pq_tokens: prefer` holds every
token to it as if set to `require`: a token reaching the agent without its
cosignature is refused. A verify-only entry (`public_key_path` alone)
publishes no ML-DSA-65 key, so tokens minted under it are classical only and
an agent set to `pq_tokens: require` refuses them.

| Field | Type | Default | Validation |
|---|---|---|---|
| `algorithm` | string | `EdDSA` | Only `EdDSA` is accepted. |
| `signing_keys[]` | list | (1 entry required) | Non-empty, all `id`s unique. |
| `signing_keys[].id` | string | (required) | Stable kid. Surfaces in JWT `kid` header + JWKS entry. |
| `signing_keys[].private_key_file` | path | one of `private_key_file` / `public_key_path` required | Ed25519 PEM (`PRIVATE KEY`). Mode-warned. |
| `signing_keys[].public_key_path` | path | unset | Verify-only entry - kept for grace-window verification of tokens minted under a now-private-less kid. |
| `signing_keys[].not_after` | RFC 3339 timestamp | unset | Rotation deadline. Past `not_after` → key drops out of JWKS and is no longer eligible as the active mint key. |
| `access_token_ttl_seconds` | u64 | `900` | `1..=86400`. |
| `refresh_token_ttl_seconds` | u64 | `86400` | `60..=2592000` (30 days). |
| `jwks_cache_seconds` | u64 | `300` | `1..=86400`. Stamped into the `Cache-Control: max-age=` header on `/.well-known/jwks.json`. |
| `agent_audience_pattern` | string | `ebpfsentinel-agent-{tenant_id}` | Must contain the `{tenant_id}` placeholder; resolved at agent-JWT mint time. |
| `agent_token_ttl_seconds` | u64 | `600` | `1..=86400`. Per-tenant agent JWT lifetime. |

### `tenants[]`

Static tenant catalogue. At least one entry required, all `id`s unique. `auditor` and `federation` are refused as an `id`: the console serves `/api/v1/auditor/` and `/api/v1/federation/` itself, and every other `/api/v1/<name>/` path is a tenant's.

| Field | Type | Default | Validation |
|---|---|---|---|
| `id` | string | (required) | Non-empty, unique across the list. |
| `display_name` | string | (required) | Non-empty. |
| `agent_pool` | string | (required) | Non-empty pool name keyed by fleet discovery. |
| `oidc_groups` | string list | `[]` | OIDC `groups` claim values that grant `analyst` on this tenant. Any match elects the tenant for that user. |
| `admin_groups` | string list | `[]` | OIDC `groups` claim values that grant `tenant-admin` on this tenant, and on no other. Membership implies tenant access too. A tenant's administrator never becomes a platform administrator, whatever the number of tenants they administer: that comes only from `oidc.platform_admin_groups`. |
| `viewer_groups` | string list | `[]` | OIDC `groups` claim values that grant `viewer` (read only) on this tenant. |
| `require_second_approver` | bool | `false` | A stop one administrator asks for waits for a second administrator of the tenant, never the one who asked, before the console signs it. |
| `notification_recipients` | string list | `[]` | Addresses the console mails a licence, quota or fleet notification of this tenant to, through [`notifications`](#notifications). |
| `controls[]` | list | `[]` | Packets the tenant says must be stopped or let through, each traced on its nodes on an interval and kept in a chain of checks: `id`, `name`, `packet` (`src_ip`, `dst_ip`, `dst_port`, `protocol`), `expect` (`stopped` or `passes`), `nodes` (empty for every node). Exercised only for a tenant licensed for `control-assurance`, see [Proven controls](../features/enterprise/regulated-estates.md#proven-controls). |
| `license_org` | string | unset | The organisation the tenant's licences are issued to, compared exactly with the `org` of each agent's verified licence. An agent whose licence names another organisation, or listed under a tenant that sets none, stays out of the pool as `license_locked`. A blank value is refused. A console whose tenants list agents without this key keeps every one of those agents out of the pool, so set it on each tenant before moving to a console version that reads it. |

An operator holds one role per tenant, the strongest their groups grant there:
`tenant-admin` from `admin_groups`, else `analyst` from `oidc_groups`, else
`viewer` from `viewer_groups`. The role decides what each request on that
tenant may do; a member of `acme-admin` and `globex-soc` is `tenant-admin` on
`acme` and `analyst` on `globex`. The session token carries this per-tenant
map, so a token minted before it existed no longer verifies and its holder
signs in once more. A group named in no list grants nothing, and a session
holding no recognised role on a tenant is refused that tenant: nothing falls
back to `analyst` or any other default role.

### `fleet_discovery`

How the dashboard learns about agents.

| Field | Type | Default | Validation |
|---|---|---|---|
| `mode` | enum | `static` | `static`, the only mode: the console reads the agents listed in `static_agents` and discovers none. Any other value is refused at load. |
| `static_agents[]` | list | `[]` | Every agent the console reads. |
| `static_agents[].tenant` | string | (required) | Non-empty. |
| `static_agents[].name` | string | (required) | Non-empty. |
| `static_agents[].base_url` | URL | (required) | Must be `https://`. |
| `static_agents[].api_token_env` | string | unset | Env var name holding the agent API key, used when `agent_tokens_file` lists none for the agent. Required unless `agent_tokens_file` is set; non-empty when given. The console reads the environment it started with, so a key given here changes only with a restart. |
| `static_agents[].tls_pin_sha256` | string | unset | Hex-encoded SHA-256 of the agent's TLS `SubjectPublicKeyInfo` DER. Pin mismatches are fatal - the agent is excluded and `ebpfsentinel_dashboard_tls_pin_mismatch_total{tenant}` increments. |
| `static_agents[].cluster_id` | string | `default` | The cluster the agent runs in, which a screen can be narrowed to. |
| `static_agents[].groups` | string list | `[]` | Further named groups the agent belongs to (a team, a site, an environment), each 1 to 63 characters of `A-Z a-z 0-9 . _ -`. A screen can be narrowed to one. |
| `static_agents[].grpc_endpoint` | `host:port` or URL | unset | The agent's gRPC surface. Set and reachable at startup, the console reads high-rate streams (alerts) over gRPC and falls back to SSE when the connection fails; unset, SSE alone. |
| `refresh_interval_seconds` | u64 | `60` | `5..=3600`. How often the agent pool re-probes every known agent's `/api/v1/license` + `/api/v1/agent/identity`. |
| `agent_tokens_file` | path | unset | A YAML file mapping each tenant to its agents' names and the key each agent's API answers to. A key listed here wins over `api_token_env`. Re-read on change and on `SIGHUP`, see [Agent keys](#agent-keys). |

#### Agent keys

An agent shuts its API from its first start and prints its key once, so the
console reaches it only with that key. Keep the keys in the file
`fleet_discovery.agent_tokens_file` names, readable by the console alone
(`0600`), one map per tenant, one key per agent name as listed in
`static_agents`:

```yaml
acme:
  edge-fw-01: <the key the agent printed at its first start>
  edge-fw-02: <...>
globex:
  core-01: <...>
```

The console reads the file at startup and stops if it cannot read it or it
is not that shape. It then re-reads the file whenever it is saved (a
`notify` watcher on its directory, debounced 500 ms) and on `SIGHUP`, and
every successful re-read probes the whole fleet at once rather than at the
next refresh tick. A file that turns unreadable or malformed later is
logged at `error`, naming the line and never the value, and the keys read
before stay in force, so a half-saved edit never locks the console out of
its fleet. An empty file lists no key; a blank key counts as none.

Enrolling a host on a running console is therefore two saves and no
restart: list the agent under `static_agents`, and its key in this file.
Changing the path itself takes a restart.

### `clickhouse` (optional)

History store. When omitted, the dashboard runs with live data only.

| Field | Type | Default | Validation |
|---|---|---|---|
| `url` | URL | (required) | `http(s)://`. |
| `user` | string | (required) | Non-empty. |
| `password_file` | path | (required) | Same disk-only contract as `oidc.client_secret_file`. |
| `database` | string | (required) | Non-empty. |
| `table_prefix` | string | (required) | Used as a prefix on every table the dashboard creates. |
| `tls_ca_path` | path | unset | Must exist when set. |
| `retention_days` | u32 | `30` | `1..=3650`. |
| `batch_size` | usize | `1000` | `1..=100000`. Number of rows accumulated before a batch insert is flushed. |
| `batch_flush_interval_seconds` | u64 | `5` | `1..=300`. Maximum age of a batch before it is flushed regardless of size. |
| `purge_hour_utc` | u8 | `2` | `0..=23`. Hour (UTC) at which the nightly retention purge runs. |

### `state_store` (optional)

The PostgreSQL database holding what operators did: sessions and revoked
tokens, preferences, custom boards, auditor tokens, notifications, the audit
trail, compliance reports and rollouts waiting on an approver. When omitted,
that state lives in the process's memory. See [State store](#state-store).

| Field | Type | Default | Validation |
|---|---|---|---|
| `host` | string | (required) | Non-empty. A host other than `localhost` or a loopback address is always reached over TLS with the certificate and the host name verified. |
| `port` | u16 | `5432` | Not `0`. |
| `user` | string | (required) | Non-empty. |
| `password_file` | path | (required) | Same disk-only contract as `oidc.client_secret_file`. |
| `database` | string | (required) | Non-empty. |
| `tls_ca_path` | path | unset | Must exist when set. The CA that signed the server's certificate, when it is not in the system store. |
| `max_connections` | u32 | `8` | `1..=64`, per replica. |
| `connect_timeout_seconds` | u64 | `10` | `1..=120`. How long startup waits for the database before refusing. |

### `upgrades` (optional)

Moving the operator's agent resources from one release to the next, through a
canary node, a watch window and a second operator. When omitted, the
**Upgrades** screen says so and every upgrade route answers `404`. The
runbook is [Rolling an upgrade out](../operations/upgrade-rollout.md).

| Field | Type | Default | Validation |
|---|---|---|---|
| `release_index` | path | (required) | Non-empty. The release index the release repository publishes; re-read on every request, so a new release appears without a restart. |
| `component` | string | `ebpfsentinel` | `ebpfsentinel` or `ebpfsentinel-enterprise`. The component whose version in the chosen release is the image tag written. |
| `watch_minutes` | u32 | `15` | `1..=1440`. The window each step is watched for when the proposal names none. |
| `api_server` | string | in-cluster address | Must be `https://`. Read at startup only. Absent, the pod's service account and `https://kubernetes.default.svc` are used. |
| `resources[]` | list | (required) | At least one. Each entry, `tenant`, `namespace` and `name`, is an `EbpfSentinelAgent` the tenant's operators may upgrade; the tenant must exist, the namespace and name are Kubernetes object names, and a resource is listed once. |

The dashboard reads and patches `spec.image` and `spec.stoppedNodes` of the
listed resources and nothing else, as its own service account, so that
account needs `get` and `patch` on exactly those. A GitOps tool reconciling
the same resources must ignore `spec.image.tag`, `spec.image.canary` and
`spec.stoppedNodes`, or it reverts every step and gives back every stopped
node. With the operator's tamper protection on, `spec.image` of a resource
is changed only by the service accounts named in the operator chart's
`tamperProtection.allowedServiceAccounts`, so the console's account belongs
there or every step is refused. The same list is where the console finds the
resource to hand a stop of an operator-run agent to (see
[`tamper`](#tamper-optional)).

### `clusters` (optional)

The clusters whose operator reports to this dashboard, for an estate that
runs one console over several clusters. Each cluster's operator posts what it
runs every minute; the **Clusters** screen shows each tenant the clusters
serving it, with the nodes ready against the nodes desired and the policies
not ready, and names a cluster that stopped reporting rather than leaving it
out. A report carries counts and resource names, never what a policy says.

| Field | Type | Default | Validation |
|---|---|---|---|
| `stale_after_seconds` | u32 | `300` | `60..=86400`. A cluster silent this long is shown as stopped reporting. |
| `reporters[].id` | string | (required) | Lowercase letters, digits and hyphens, at most 63, listed once. The cluster's name, and the path its operator posts to. |
| `reporters[].tenants` | list | (required) | At least one, each an existing tenant. The tenants that see this cluster. |
| `reporters[].token_sha256` | hex | (required) | The SHA-256 of the cluster's bearer token, 64 hex characters, never shared by two clusters. |

Only the digest of a token is held, so the configuration file reveals no
credential. Generate a token per cluster, keep it in a Secret in that
cluster, and put its digest here:

```bash
TOKEN=$(openssl rand -hex 32)
kubectl -n ebpfsentinel create secret generic console-token --from-literal=token="$TOKEN"
printf %s "$TOKEN" | sha256sum | cut -d' ' -f1
```

A report is filed under the cluster the token belongs to: a cluster posting
under another cluster's name, or with no token, is answered `401`. Each cluster's last
report is kept in the [state store](#state-store), so every replica lists the
same clusters whichever one the report reached, and a report older than the
one held never replaces it; when the store cannot keep a report the operator
is answered `503` and sends it again at its next interval. Without a state
store the reports live in the process, and after a restart every cluster
reads as never reported until its next report, a minute later at most. The operator side is
[Reporting to a console](../features/enterprise/kubernetes-operator.md#reporting-to-a-console).

### `tamper` (optional)

Stopping a tamper-protected agent from the console. A tenant administrator
asks for a stop with a reason and a lifetime; the console signs a document
naming the agent's node with its own key pair, as issuer `dashboard`, and
hands it to the agent, or, for an agent the operator runs, to the agent
resource listed for the tenant under `upgrades.resources`.

| Field | Type | Default | Validation |
|---|---|---|---|
| `stop_signing.ed25519_key_file` | path | unset | The Ed25519 private half, a file mounted from a Secret. Must read as a key at startup. |
| `stop_signing.ml_dsa_key_file` | path | unset | The ML-DSA-65 private half, beside it. |
| `stops_per_tenant_per_hour` | u32 | `20` | At least `1`. How many stops one tenant may have signed in an hour; an agent is never sent two within a minute. |

Without `stop_signing` the console signs no stop and says so where one would
be offered. Generate the pair once:

```bash
dashboard-server stop-keygen --out-dir ./stop-key
```

It writes the two private files and the two public ones, and prints both
snippets: the private files go under `tamper.stop_signing`, the public files
on each agent under `enterprise.tamper_protection.stop_keys` with
`issuer: dashboard` (or, on Kubernetes, in the Secrets
`EnterpriseSettings.spec.tamperProtection.stopKeys` names). An agent that
lists only a break-glass pair is shown with the stop disabled and the reason.

For an operator-run agent the console's service account writes
`spec.stoppedNodes` on the agent resource, so it must be named in the
operator chart's `tamperProtection.allowedServiceAccounts`. A tenant without
an `upgrades.resources` entry for the cluster running that node is refused
before anything is signed. The **Fleet** page lists the nodes kept off by a
signed stop and gives one back; both need the stop permission, and a give-back is audited as
`agent.resume`. The key never leaves the console: the vendor holds no stop
key. The full procedure, including the offline break-glass pair for when the
console cannot answer, is
[Tamper protection](../features/enterprise/tamper-protection.md#stopping-a-protected-agent).

### `key_custody` (optional)

Keys the customer holds, for a tenant licensed for `customer-keys`: each
hourly seal is signed with `sign_key`, and each piece of case evidence is
encrypted under a fresh data key `evidence_key` wraps. The console names a key
and asks; it never reads key material. The block has the agent's shape
([customer-held keys](enterprise.md#customer-held-keys)): exactly one of
`openbao` (OpenBao or Vault Transit) and `pkcs11` (the socket of
`ebpfsentinel-pkcs11-bridge` in front of an HSM).

```yaml
key_custody:
  pkcs11:
    socket_path: /run/ebpfsentinel-pkcs11/bridge.sock
  sign_key: ebpfsentinel-seal
  evidence_key: ebpfsentinel-evidence
```

A block the client refuses leaves seals unsigned and evidence stored as
before rather than stopping the console. The chart runs the bridge beside the
console with `keyCustody.pkcs11Bridge`
([Dashboard on Kubernetes](../operations/deployment/dashboard-kubernetes.md#other-values)).

### `vulnerability_scanning` (optional)

The scanners the console runs and the databases it keeps for them, on its own
deployment and never on an agent. What a scan does and how its reports are
ranked is on
[Reachable Vulnerabilities](../features/enterprise/reachable-vulnerabilities.md#scanning-from-the-console).
Omit the block and the console keeps no database and scans nothing. The block
is read once at start: a change takes a restart. The Helm chart writes it by
default (Trivy alone, fetched online, a daily scan with Trivy as the
default scanner); `vulnerabilityScanning.enabled: false` leaves it out, see
[Dashboard on Kubernetes](../operations/deployment/dashboard-kubernetes.md#vulnerability-scanning).

| Field | Type | Default | Validation |
|---|---|---|---|
| `db_dir` | path | (required) | Absolute. The directory the databases are kept in, on a volume every replica mounts; nothing is written outside it, an upload included. |
| `scanners` | list | `[trivy]` | At least one of `trivy` and `grype`, none twice. The scanners whose database is kept: Grype is offered, kept only where it is listed. |
| `online` | bool | `true` | Whether each database is fetched from its publisher, on its interval whether or not a scan schedule is set. `false` in an air gap: a database then arrives only by upload. |
| `max_archive_bytes` | u64 | `1073741824` (1 GiB) | `1048576..=68719476736`. The largest archive accepted, downloaded or uploaded. |
| `databases.trivy.interval_seconds` | u64 | `21600` | `3600..=604800`. Trivy's database is rebuilt every six hours. |
| `databases.grype.interval_seconds` | u64 | `86400` | `3600..=604800`. Grype's is rebuilt once a day. |
| `databases.kev.interval_seconds` | u64 | `21600` | `3600..=604800`. CISA's Known Exploited Vulnerabilities catalogue, kept whatever `scanners` says. |
| `databases.<name>.stale_after_hours` | u64 | `72` | `1..=8760`. Hours after its build past which the database is answered as stale. |
| `scan.interval_seconds` | u64 | unset | `3600..=604800`. Seconds between two scans of every agent of every tenant, run by the replica holding the lease. Unset, the console scans when asked and when a database changes. |
| `scan.default_scanner` | enum | unset | One of `scanners`, with or without a schedule: the scanner of every tenant that chose none. Required with `scan.interval_seconds`. |
| `scan.timeout_seconds` | u64 | `900` | `60..=3000`. Wall time one scanner run may take before it is killed. |
| `scan.max_concurrent` | usize | `2` | `1..=16`. Scanner runs at once across every agent. |
| `scan.threads_per_scan` | u32 | `1` | `1..=64`. Threads one run may execute on (`GOMAXPROCS`). |
| `scan.trivy_binary` | path | `/opt/scanners/trivy/trivy` | Where the dashboard image puts Trivy. |
| `scan.grype_binary` | path | `/opt/scanners/grype/grype` | Where the dashboard image puts Grype. |

```yaml
vulnerability_scanning:
  db_dir: /var/lib/dashboard/vulnerability-db
  scanners: [trivy]                   # add grype to keep its database too
  online: true
  databases:
    trivy: { interval_seconds: 21600, stale_after_hours: 72 }
    grype: { interval_seconds: 86400, stale_after_hours: 72 }  # read only when listed
    kev:   { interval_seconds: 21600, stale_after_hours: 72 }
  scan:
    interval_seconds: 86400
    default_scanner: trivy
    timeout_seconds: 900
    max_concurrent: 2
    threads_per_scan: 1
```

Online, Trivy's database comes from `ghcr.io/aquasecurity/trivy-db:2`, Grype's
from `grype.anchore.io`, the catalogue from `www.cisa.gov`; the replica
holding the lease fetches for every replica, and a scanner's archive replaces
the one in use only once its digest matches its publisher's index. With
`online: false` each arrives as an upload, built as
[An air-gapped console](../features/enterprise/reachable-vulnerabilities.md#an-air-gapped-console)
describes. Whatever the schedule, a newer database rescans every agent
holding a report of the console's it bears on, within `scan.max_concurrent`
and on the audit trail under the console's account (see
[A newer database rescans the hosts](../features/enterprise/reachable-vulnerabilities.md#a-newer-database-rescans-the-hosts)).
Reading the databases and the tenant's scan settings is a viewer's;
uploading a database and scanning an agent now are the platform
administrator's, or the tenant administrator's on a console serving that
tenant alone; choosing the tenant's scanner is the tenant administrator's.
The routes are in the [route surface](#route-surface).

### `observability`

| Field | Type | Default | Validation |
|---|---|---|---|
| `log_format` | enum | `json` | `json` or `pretty`. |
| `log_level` | enum | `info` | `trace` / `debug` / `info` / `warn` / `error`. |
| `metrics_path` | string | `/metrics` | Must start with `/`. |
| `prometheus_bind` | `host:port` | `0.0.0.0:9100` | Dedicated Prometheus metrics port, separate from main server. |
| `metrics_auth.mode` | enum | `none` | `bearer` or `none`. `bearer` asks every scrape for `Authorization: Bearer <token>`; `none` leaves the port open to whoever reaches it and logs a warning at startup, for a port only a trusted network reaches. |
| `metrics_auth.bearer_token_file` | path | unset | Required with `bearer`, an absolute path: the file holding the token a scraper presents. |

### `i18n`

| Field | Type | Default | Validation |
|---|---|---|---|
| `default_locale` | string | `en` | Must appear in `supported_locales`. |
| `supported_locales` | list | `[en, fr, de]` | Non-empty. |

### `proxy`

Tunables for the per-tenant proxy fan-out (`/api/v1/{tenant}/...`).

| Field | Type | Default | Validation |
|---|---|---|---|
| `max_concurrent_fanout` | u32 | `50` | `1..=200`. Hard cap on the number of agents queried in parallel during a single fan-out call. |
| `per_agent_timeout_seconds` | u64 | `10` | `1..=60`. Per-agent timeout applied via `tokio::time::timeout` around each upstream call. |

### `fanout`

Depth of the queue each tenant's live streams (alerts, events) are handed to
the browsers through. A browser that falls further behind than the queue loses
the oldest entries and is told so.

| Field | Type | Default | Validation |
|---|---|---|---|
| `broadcast_capacity_per_tenant` | usize | `4096` | `16..=1048576`. Entries held per tenant and stream. |
| `per_tenant_overrides` | map of tenant id to usize | `{}` | Each `16..=1048576`. A deeper queue for a noisy tenant without deepening every other one. |

### `compliance`

Where the PDF reports the console signs are kept. With `in_memory` and a
[state store](#state-store) configured, the reports are kept in the store, see
[Running several replicas](#running-several-replicas).

| Field | Type | Default | Validation |
|---|---|---|---|
| `signing_key_file` | path | unset | Must exist when set. The key each report is signed with. |
| `storage_type` | enum | `in_memory` | `in_memory` or `filesystem`. |
| `storage_dir` | path | `/var/lib/ebpfsentinel-dashboard/reports` | Read with `filesystem`. |
| `in_memory_ttl_seconds` | u64 | `3600` | `1..=86400`. How long a report stays downloadable with `in_memory`. |

### `notifications`

The mail the console sends a tenant's `notification_recipients` (see
[`tenants[]`](#tenants)) about a licence, a quota or the fleet, through an
SMTP relay the deployment names.

| Field | Type | Default | Validation |
|---|---|---|---|
| `enabled` | bool | `false` | Off, no mail is sent. |
| `smtp_host` | string | `localhost` | Required when `enabled`. |
| `smtp_port` | u16 | `587` | |
| `smtp_username` | string | empty | Empty, the relay is reached without authentication. |
| `smtp_password` | path | unset | Path to a file holding the relay password, read at startup like every other secret. |
| `smtp_password_file` | path | unset | Accepted and not read: the password comes from the file `smtp_password` names. |
| `from_address` | string | `noreply@ebpfsentinel.local` | The sender of every mail. |
| `smtp_starttls` | bool | `true` | Upgrade the connection with STARTTLS. |
| `eval_interval_seconds` | u64 | `60` | `1..=3600`. How often the console looks for a notification to send. |

### `sealing`

How the hourly seals of a tenant licensed for `sealed-audit` are kept beyond
the history store. Both keys are optional; the behaviour is described in
[Sealed record](../features/enterprise/regulated-estates.md#sealed-record).

| Field | Type | Default | Validation |
|---|---|---|---|
| `timestamp_authority` | URL | unset | `http` or `https`. An RFC 3161 authority each seal's hash, and nothing else, is sent to. Absent, seals carry no timestamp. |
| `object_lock.endpoint` | URL | (required in the block) | `http(s)://` host of an S3 store, no path, no credentials. |
| `object_lock.region` | string | (required in the block) | Non-empty. The region requests are signed for. |
| `object_lock.bucket` | string | (required in the block) | 3 to 63 lowercase letters, digits, dots or hyphens. A bucket created with Object Lock enabled. |
| `object_lock.prefix` | string | empty | No leading or trailing slash. Each copy is written to `{prefix}/{tenant}/{seq}.json`. |
| `object_lock.path_style` | bool | `false` | `true` addresses the bucket in the path, as MinIO and Ceph usually expect. |
| `object_lock.access_key_id_file` | path | (required in the block) | File holding the access key id; must not be empty. |
| `object_lock.secret_access_key_file` | path | (required in the block) | File holding the secret key; must not be empty. |
| `object_lock.mode` | enum | `compliance` | `compliance` or `governance`. |
| `object_lock.retain_days` | u32 | (required in the block) | `1..=36500`. How long each copy is held. |

### `licence`

| Field | Type | Default | Validation |
|---|---|---|---|
| `renewal_url` | URL | unset | An absolute `https` URL with a host and no credentials. The page the licence screen sends a person to for a renewal: the vendor's portal for a direct customer, the provider's own page for a customer of a provider. Absent, the screen offers no renewal link rather than a wrong one. |

## Secrets handling

- Every secret-bearing field has a `*_file` suffix and points at a path
  on disk - never an inline string, never an env var name.
- Files are read once at startup, body trimmed, stored in
  `secrecy::SecretString`. Zeroised on drop. Never printed by `Debug`.
- The dashboard emits a `tracing::warn!` line at startup when a secret
  file's mode allows group / world read (mode bits below `0o077`).
  Recommend `chmod 0640` (and `chown root:dashboard`).

## Authentication flow

The dashboard implements OpenID Connect Authorization Code + PKCE
end-to-end on the server. Browsers never see an OIDC access or refresh
token - only the dashboard session JWT (HttpOnly + Secure cookie).

| Endpoint | Method | Purpose |
|---|---|---|
| `/auth/login` | GET | Mints PKCE verifier + CSRF state + nonce, sets the signed `pkce_state` cookie (`Path=/auth`, 10 min, HttpOnly, Secure, SameSite=Lax), redirects to the IdP `authorize_url`. Honours `?next=<relative-path>` for post-login redirects (open-redirect-safe). |
| `/auth/callback` | GET | Validates `state`, exchanges code, verifies `id_token`, fetches userinfo (for the `groups` claim), resolves the tenants and the role on each via `tenants[].oidc_groups` / `admin_groups` / `viewer_groups`, and platform administration via `oidc.platform_admin_groups`. An identity provider error is answered as a bare `502 identity provider error`, its detail kept in the server log. On no match → 403 + styled "no tenant assigned" page + `auth.audit` event. On match → mints session JWT, sets `session` cookie (`Path=/`, `oidc.session_ttl_seconds`), redirects to original target. |
| `/auth/logout` | POST | Reads the session sub, drops the stored session and its refresh token, revokes the token it was presented with, clears the `session` cookie, redirects to the IdP `end_session_endpoint` (with `post_logout_redirect_uri` when set) - falls back to `/`. |
| `/auth/refresh` | POST | Reads the session JWT to find the stored refresh token, swaps it at the IdP, resolves the tenants and roles again from the groups the IdP answers now, mints a fresh session JWT, replaces the cookie and revokes the token it replaced. Returns 204 on success or 401 on invalid / expired session. Groups the IdP no longer lists are gone; an answer listing none grants nothing, so the session is dropped, its token revoked, and the answer is 403. |

The session JWT is signed with the active EdDSA key from
the active entry of `jwt.signing_keys[]` (the first non-expired item).
Verification honours every other non-expired entry too, so a rotation
does not log every user out at the swap moment. The same key list backs
the per-tenant agent-JWT minter and the public JWKS endpoint; see the
"JWKS endpoint" and "Key rotation runbook" sections below.

OIDC discovery runs once at startup against `oidc.issuer_url`. A
discovery failure refuses to start the server with a clear error so
configuration mistakes never present a half-functional login screen.

Refresh tokens are held server-side, one session per operator, in the
[state store](#state-store) when one is configured. The token is sealed with
AES-256-GCM under a key derived from `oidc.cookie_signing_key_file`, so the
database never holds a usable refresh token on its own, and rotating that key
signs everyone out. Because every replica reads the same sessions, a refresh
succeeds whichever replica the request lands on, and a session survives a
restart or a rolling upgrade. When a refresh is not possible the session runs
to its expiry and the browser is redirected through your identity provider,
whose own session is what answers it. That redirect is silent while the
provider session is live, which is why the session lifetime here can be short
without asking anyone to sign in again during their working day. The console
takes that redirect itself: the first request answered 401 sends the browser
to `/auth/login` carrying the page it was on, so a session that runs out while
a tab is open comes back on the same screen rather than filling it with
errors.

### Sessions and revocation

Every session token carries an identifier, and the server checks it against a
revocation list on every request, so a token can be withdrawn before it
expires:

- **Signing out** revokes the token the browser presented, as well as dropping
  the stored session. A copy of that token taken off the machine stops working
  with it.
- **Signing an operator out everywhere** is done from **Access > Sessions**,
  which lists the operators holding a session on the tenant. It withdraws every
  token that operator was issued up to that moment, on every device; their next
  sign-in works as usual. It needs the `ManageSessions` permission
  (tenant administrator and above), only operators of the same tenant can be
  targeted, and only a platform administrator can sign out another platform
  administrator. Each sign-out, and each one refused for the target's role
  or a full list, is written to the audit log.
- **Propagation:** a revocation takes effect at once on every replica. The
  replica that files it notifies the others through PostgreSQL
  `LISTEN`/`NOTIFY` in the same transaction, and each one re-reads the list
  when told. Every replica also re-reads it every five seconds whatever it was
  told, so a notification lost with a dropped database connection costs five
  seconds at most.
- **Bound:** the list holds at most 10 000 live entries. Past that a new
  revocation is refused (`409`, `revocation_list_full`) rather than evicting
  an older one, because an evicted entry would bring a withdrawn token back.
  An entry is dropped once the token it names has expired, so the list empties
  itself at the pace of `session_ttl_seconds`.
- Without a state store the list and the sessions live in the process: a
  restart forgets them, so a token revoked before it is accepted again until
  it expires, and replicas do not share them.

## JWKS endpoint

The dashboard publishes its public signing keys at
`GET /.well-known/jwks.json` - RFC 7517 / 8037 shape, one entry per
non-expired key:

```json
{
  "keys": [
    {
      "kty": "OKP",
      "crv": "Ed25519",
      "use": "sig",
      "alg": "EdDSA",
      "kid": "dash-2026-04",
      "x": "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo"
    }
  ]
}
```

The endpoint is unauthenticated, rate-limited to 1 request per second
per client address (see `server.trusted_proxies`), and emits
`Cache-Control: max-age=<jwt.jwks_cache_seconds>` (default 5 min).
Agents fetch it on first contact and re-fetch when a token's `kid`
header is unknown - so a hot-reloaded rotation propagates within the
cache TTL or immediately on first cache miss.

## Key rotation runbook

The rotation procedure is two steps. Both apply via SIGHUP - no
restart required.

### Step 1 - overlap

Append the new key at the **top** of `jwt.signing_keys[]`. Keep the old
entry around with a soon-to-expire `not_after` so existing agent JWTs
keep verifying during the grace window.

```yaml
jwt:
  signing_keys:
    - id: 2026-02
      private_key_file: /run/secrets/jwt-2026-02.pem
      not_after: 2026-12-31T00:00:00Z
    - id: 2026-01
      private_key_file: /run/secrets/jwt-2026-01.pem
      not_after: 2026-02-15T00:00:00Z
```

`kill -HUP <pid>` (or save the YAML - `notify` picks it up) →
`/.well-known/jwks.json` now publishes **both** kids → new tokens are
minted under `2026-02` while in-flight tokens minted under `2026-01`
keep verifying until their `not_after`.

### Step 2 - drop the old key

Once the longest-lived token minted under the old key has expired,
remove the old entry. Same SIGHUP-or-edit reload flow.

```yaml
jwt:
  signing_keys:
    - id: 2026-02
      private_key_file: /run/secrets/jwt-2026-02.pem
      not_after: 2026-12-31T00:00:00Z
```

### Field-level guarantees

- The active mint key is *always* the first non-expired entry. Order
  in YAML matters - top entry is preferred unless its `not_after`
  is in the past.
- Verify-only entries (only `public_key_path` set) are accepted.
  They never mint, but they keep historical tokens verifiable.
- Private bytes are loaded once per reload, never logged, and dropped
  with the previous keyring on the swap. Mode-loose key files emit a
  `tracing::warn!` line at load time.

## Agent pool

The dashboard maintains a license-gated pool of every reachable agent.
The pool ticks every `fleet_discovery.refresh_interval_seconds` (default
60 s) and probes each agent in parallel:

- `GET /api/v1/license` - must answer `200 OK` with a parseable
  license body whose `expired` flag is false. `404` / `401` /
  parse failures → silently skipped (assumed OSS or unhealthy).
- `GET /api/v1/agent/identity` - supplies the `agent_id`,
  `tenant_id`, `operator_managed` flag, and version.

Outcomes per probe:

| Outcome | Action | Metric label |
|---|---|---|
| Healthy | enter the pool | `healthy` |
| License expired | evict (fail-closed) + audit | `license_expired` |
| Skipped (404 / 401 / parse) | exclude from pool | `skipped` |
| Connection error (DNS / TCP / TLS) | exclude from pool | `connect_error` |
| TLS pin mismatch | exclude + bump dedicated counter | `tls_pin_mismatch` |

### Licence and measurement verification

The dashboard does not take an agent's word for its licence. It verifies
the `signed_payload` and both signatures from `GET /api/v1/license`
against the licence public keys it was built with, each pair held under
its key id: a licence naming a key id this build does not carry is
refused with that id, which means the dashboard is older than the key
and needs upgrading, and a licence issued before keys carried an id is
tried against every built-in pair.

Setting `EBPFSENTINEL_MEASUREMENTS` to the path of a signed measurements
manifest adds a second gate: an agent enters the pool only when the
`measurement` it reports is listed in that manifest. The manifest is
signed with the **release** keys, never the licence keys, and those are
compiled in by the release build. A dashboard built without them (a
local `cargo build`) refuses to start when `EBPFSENTINEL_MEASUREMENTS`
is set, rather than gating the pool on a manifest it cannot check. A
manifest that is configured and unreadable or badly signed is fatal for
the same reason. With the variable unset the gate is off and the licence
verification alone admits an agent.

A verified licence still has to belong to the tenant the agent is listed
under: its `org` must equal that tenant's `license_org`. A licence copied
from another customer verifies as well as the customer's own, so the
signature alone says only that we issued it, not to whom. The licence's
`machine_fingerprint` is not compared here: no agent reports the machine it
measured, so the console has nothing to hold it against, and the agent
already refuses at startup a licence bound to another machine.

The console serves Enterprise agents whose licence it verified; an OSS
agent answers no licence and is skipped, never served.

### Agent ceiling

A tenant's quota is one number: its agents. The ceiling is the
`max_agents` of the largest verified, unexpired licence among the
tenant's agents in the pool, never the sum of them, and nothing in the
configuration sets it. The console warns at 80 and 100 percent of the
ceiling (`GET /api/v1/{tenant}/quotas` and the overview's quota
widget read it) and refuses nothing: an agent above the ceiling is still
served. A `quotas` block under a tenant is refused at load.

### Post-quantum key exchange

`server.tls.pq_mode` decides whether the dashboard's own listener advertises
the `X25519MLKEM768` hybrid group, exactly as the agent's `tls.pq_mode` does.

| Mode | Listener | Outbound |
|---|---|---|
| `prefer` (default) | hybrid first, classical fallback | hybrid first, classical fallback |
| `require` | hybrid only, TLS 1.3 only, non-PQ clients rejected | hybrid first, classical fallback |
| `disable` | classical only | classical only |

`require` is an admission policy for the clients that reach the dashboard. The
agents it fans out to, the OIDC provider, ClickHouse and the SMTP relay are
servers configured by somebody else, so outbound keeps a classical fallback
under `require` and requiring the hybrid group of browsers never cuts the
control plane off from the fleet. `disable` is a statement about the hybrid
group itself, so it removes it in both directions.

What each link actually negotiated is counted, rather than what it offered:
`ebpfsentinel_dashboard_tls_handshakes_total{link,group}` increments once per
completed handshake with the group it completed on (`X25519MLKEM768`,
`X25519`, `SECP256R1`). The links are `listener` (the dashboard's own HTTPS
listener), `agents-pinned` (agents with a `tls_pin_sha256`), `history-store`
(ClickHouse) and `outbound` (agents without a pin, the OIDC provider and the
SMTP relay). A link whose count stays on a classical group is a peer that
does not answer the hybrid group. The PostgreSQL state store builds its TLS
client inside its driver and is not counted; it offers the hybrid group first
all the same.

The mode applies only where the dashboard terminates TLS itself. Behind an
ingress or a reverse proxy, the browser's handshake is that proxy's. Full
behaviour, including what a client without hybrid support sees, is in
[Post-Quantum TLS](../features/pq-tls.md).

### TLS pinning

Each `static_agents[].tls_pin_sha256` is the hex-encoded SHA-256 of
the agent's TLS certificate `SubjectPublicKeyInfo` DER. The dashboard
builds a per-agent `reqwest::Client` with a custom rustls
`ServerCertVerifier` that compares the observed leaf cert's SPKI hash
against the pin and rejects on mismatch - defence against MITM even
if the agent's issuing CA is compromised. When no pin is configured,
the client still enforces standard rustls trust-store validation.

To compute the pin from an agent's cert:

```bash
openssl x509 -in agent.crt -pubkey -noout \
  | openssl pkey -pubin -outform DER \
  | openssl dgst -sha256 -hex \
  | awk '{print $2}'
```

### Where the fleet comes from

The agents the dashboard probes are exactly `fleet_discovery.static_agents[]`,
each with the tenant, address, pin and token variable the operator wrote.
Nothing is learnt from a remote list: an agent named by an unauthenticated
answer, carrying the name of an environment variable the console would read
its token from, is an agent the operator never chose. A configuration still
naming `management_cluster_url` is refused at startup as an unknown key.

### Metrics

Three Prometheus families track the pool, all surfaced via
`<observability.metrics_path>`:

- `ebpfsentinel_dashboard_agents_total{tenant}` - gauge of healthy
  agents per tenant.
- `ebpfsentinel_dashboard_agent_probe_failed_total{tenant,reason}` -
  counter of probe failures, labelled by the table above.
- `ebpfsentinel_dashboard_tls_pin_mismatch_total{tenant}` - separate
  counter for the security-critical pin-mismatch case so an alert can
  fire without grepping `reason`.

### Auditor links

A tenant administrator issues an auditor a read-only link from
`POST /api/v1/{tenant}/auditor/tokens` (`IssueAuditorToken`). The link lists
tenants and paths; the caller must hold `IssueAuditorToken` on every tenant
it lists, not only on the tenant in the path, or the answer is 403. With no
path listed the token reads `/compliance`, `/audit-license` and `/alerts`.

The link has the form `https://<console>/auditor/redeem#t=<token>`. The token
rides in the fragment, which a browser never sends to a server, so it stays
out of access logs, proxies and the `Referer` header. The redeem page reads
it and posts it as `{"token": "..."}` to `POST /api/v1/auditor/redeem`, which
answers 204 with the auditor session cookie, or 403 for a token invalid,
expired, revoked or already redeemed. The auditor session reaches only the
listed paths (see [Proxy fan-out](#proxy-fan-out)).

## Proxy fan-out

Every dashboard API call is proxied through `/api/v1/{tenant}/{rest}`.
Three guards run before any agent traffic leaves the box:

1. **Authenticate** - read the `session=…` HttpOnly cookie or the
   `Authorization: Bearer <session-jwt>` header and verify against the
   active session signer.
2. **Tenant scope** - `TenantScope::can_access` rejects any tenant
   not in the user's session-claim `tenants[]` list. A platform
   administrator (`oidc.platform_admin_groups`) bypasses this check; each
   such access is written to the audit log as `admin.override`, never as a
   sign-in. A tenant administrator does not: `acme`'s administrator
   calling `/api/v1/globex/...` gets 403. An auditor session reaches only
   the paths its token lists, matched on whole segments after the tenant
   (`/compliance` admits `/api/v1/acme/compliance/controls`, not
   `/api/v1/acme/compliance-export` nor `/api/v1/acme/alerts`); anything
   else is 403, and an auditor is refused every cross-tenant route.
3. **Resolve** - pull `agents_for_tenant(tenant)` out of the agent
   pool. An empty set returns `503 Service Unavailable` rather than a
   silent no-op.

Routing rules:

| Path shape | Behaviour |
|---|---|
| `agents/{uuid}/<rest>` | Single-agent forward to the agent identified by `{uuid}` (returns `404` when the agent is not in the tenant pool). |
| anything else | Fan out across every healthy agent for the tenant. Top-level JSON arrays are concatenated; objects with an `items` array are merged on `items`. Each merged item is tagged with `agent_id` so the UI can colour-code provenance. |

Fan-out semantics:

- Bounded by `proxy.max_concurrent_fanout` (default 50). Excess
  agents queue.
- Each per-agent call wrapped in `tokio::time::timeout` with
  `proxy.per_agent_timeout_seconds` (default 10).
- Partial failures surface in the response body as
  `meta.failed_agents = [{agent_id, agent_name, reason}]` and the
  HTTP response carries `X-Partial-Response: true`.

### The token the console hands an agent

Every agent call carries a short-lived token the console mints for the tenant
the agent is listed under, in one of the two scopes below. Through the generic
proxy the token carries the role the session holds on that tenant. Calls the
console makes on its own carry the least role the agent serves them to:
`viewer` for every read (rule and feed listings, coverage, configuration,
compliance, posture, process and alert walks, baselines, segments, the
cross-cluster alert view), `operator` for a path trace, and `admin` only for
the writes the agent reserves to it (pushing a configuration section,
stopping an agent, refreshing the threat feeds, the response webhooks, the
remote identities).

An agent that serves several tenants answers a token naming a tenant only on
that tenant's own routes and the reads it narrows to the tenant (alerts and
the audit trail); every node-wide route answers 404. The console therefore
mints in one of two scopes, both for the audience
`agent_audience_pattern` with `{tenant_id}` replaced by the tenant the agent
is listed under, and each cached apart:

- **Tenant scope** - the token carries `tenant_id`. Every call through the
  generic proxy, every alert read (the alert list and walks, the queue across
  tenants, an alert a case keeps, the cross-cluster alert view) and the
  alert and forensics streams the console subscribes to are made in it,
  whoever asks. So are the readings the console takes on its own and keeps on
  one tenant's record (compliance posture, the cryptography trend, the
  exposure diff, control checks): a node another tenant shares answers them
  404 and the reading shows the gap, never the other tenant's share.
- **Node scope** - the token carries no `tenant_id`, so the agent fences it
  to no tenant. The node-wide screens (rules, feeds, coverage, configuration
  and rollouts, stop, baselines, process counts, segments, the service graph,
  webhooks, a case's investigations and forensic evidence, the scanner
  reports across tenants) use it only when the session is a platform
  administrator. A session holding a role on the tenant alone, tenant
  administrator included, keeps the tenant scope. A node shared with another
  tenant answers it with a bare 404, which the console tells apart from a 404
  the agent explains: a call addressed to that one node answers `403`
  `{"error": "held_by_platform"}`, and a merged reading lists the node among
  `failed_agents` with the reason `held_by_platform`. The screen says the
  platform administrator holds the reading (the node's configuration, its
  webhooks, its own audit trail) rather than showing an empty list, a
  default or an error. The console's own exchange of node addresses and peer
  lists, which belongs to the node, is made in the node scope as well.

The role a token carries is the same in either scope. An agent serving one
tenant ignores the claim, so both scopes read the same there.

The pool probe reads each agent's licence and identity with the agent's key
(from `agent_tokens_file`, else the variable `api_token_env` names) and no
minted token; the agent resolves that key to a caller
naming no tenant. Keep the key out of any namespace that names a tenant on
the agent, or a shared node fences the probe and leaves the pool.

Every upstream call carries the inbound `X-Request-Id` header (or a
freshly-minted UUID-v4 when missing). The same id is mirrored onto the
outbound response so the WASM client can correlate logs end-to-end.

### Metrics

Two more Prometheus families track the proxy:

- `ebpfsentinel_dashboard_proxy_requests_total{tenant,method,outcome}`
  - counter, with `outcome` ∈ `single_ok / single_error / fanout_ok /
  fanout_partial / forbidden / no_agents / agent_not_found /
  method_not_allowed`.
- `ebpfsentinel_dashboard_proxy_fanout_partials_total{tenant}` -
  separate counter for the partial-response case so dashboards can
  alert on per-tenant degradation without grepping `outcome`.

## Queue across tenants

An analyst who serves several tenants works one queue rather than switching
tenant once per customer. The **Provider queue** screen reads the alerts and
the cases of every tenant the session reaches, sorts the alerts worst first,
and names the tenant on every row. It can be narrowed to one tenant, and a
picked set of alerts is moved (acknowledged, investigating, resolved) in one
gesture wherever each alert is held.

Nothing is widened by it. The set of tenants is exactly what the
[tenant scope](#proxy-fan-out) of the session reaches: a member reads the
tenants they belong to, an `admin` reads every tenant and each such reach is
recorded as an `auth.audit` event, as it is inside one tenant. A tenant named
outside that set refuses the whole request with `403` before any agent is
asked, so a filter can never quietly widen or narrow what was asked. A change
travels tenant by tenant through the same path a change made inside one
tenant takes: the same per-tenant token, the same author recorded on the
agent that holds the alert.

The routes sit outside `/api/v1/{tenant}/...`, so a tenant named `queue` is
never shadowed by them. They are served while at least one agent of the
estate carries the `multi-tenancy` licence feature; otherwise every queue
route answers `403` with `{"reason": "not_licensed", "feature":
"multi-tenancy"}` before any tenant is read, and the screen is not offered.

| Route | What it does |
|---|---|
| `GET /api/queue/alerts?tenants=a,b&limit=N` | The alerts of each tenant, every tenant reached when `tenants` is left out. Each tenant answers `{tenant, display_name, status, items, failed_agents}`, `status` being `ok`, `partial` when some of its agents did not answer, or `no_agents`; `items` holds each agent's page as the per-tenant alert list returns it. |
| `POST /api/queue/alerts/triage` | One change applied to alerts across tenants: the triage change of the per-tenant route plus `alerts: [{tenant, id}]`. The answer is per tenant, `{tenant, updated, missing, error}`: `missing` lists the alerts no agent of that tenant holds any longer, and `error` says why nothing was changed on that tenant, where nothing was. |
| `GET /api/queue/cases?tenants=a,b` | The cases of each tenant, `{tenant, display_name, cases, error}`. A tenant whose role does not include reading the dashboard is left out when none is named and refused when it is. |

A change every agent refuses, or a body naming no alert, is a `400` and
nothing is written. The case queue answers `503` when no
[history store](#clickhouse-history-store) is configured, since that is where
cases are kept. A tenant read
in part is named on the screen with the agents that did not answer, so a
short queue is never mistaken for a quiet one.

## Policy templates

A provider writes a configuration once and applies it to each tenant with
that tenant's own values. A template is a YAML document over one or more
configuration sections in which `{{name}}` marks a value every tenant gives
for itself; a name is lowercase letters, digits and underscores, at most 64
characters. Only a platform administrator writes, edits or deletes a
template, and every edit names the revision it was read at, so two people
editing one template cannot overwrite each other: the second is refused
with `409`.

Every template route, writing and applying alike, needs at least one agent
of the estate carrying the `multi-tenancy` licence feature, and answers
`403` with `{"reason": "not_licensed", "feature": "multi-tenancy"}` without
it.

Applying is never one write across tenants. For the tenant in scope, an
operator holding the right to push agent configuration keeps the tenant's
values, asks for the comparison and applies:

- the comparison renders the template with the tenant's values and sets it
  beside what one agent of that tenant holds for the same sections, the
  same agent the rollout will use as its canary;
- applying files an ordinary [configuration rollout](#a-rollout-across-a-restart)
  in that tenant's own book, which a second operator approves before the
  canary is written, exactly as a rollout proposed from a configuration
  screen.

Each template lists the tenants the session reaches and where each one
stands: `unapplied`, `pending` while its rollout is open, `current` once the
rollout applied the template's current revision, and `behind` once the
template moved on after it. A tenant the session does not reach is never
listed. Templates and values are kept in the [state store](#state-store), so
they survive a restart where one is configured.

| Route | What it does |
|---|---|
| `GET /api/policy-templates` | Every template, each with `tenants`: the tenants the session reaches that hold values for it, with `values`, `applied_revision`, `rollout`, `rollout_stage` and `standing`. |
| `POST /api/policy-templates` | A new template, `{name, sections, yaml}`; platform administrator only. `400` for a placeholder that is not a name or a section list that is empty. |
| `PUT /api/policy-templates/{id}` | An edit, `{name, sections, yaml, revision}`; platform administrator only. `409` when the revision moved. |
| `DELETE /api/policy-templates/{id}` | Removes a template and every tenant's values; platform administrator only. |
| `PUT /api/v1/{tenant}/policy-templates/{id}/values` | The tenant's values, `{values: {name: value}}`. Nothing is written to an agent. |
| `GET /api/v1/{tenant}/policy-templates/{id}/preview?agent=` | `{revision, agent, rendered, current}`, `current` being null where the agent holds none of the sections. `400` while a value is missing. |
| `POST /api/v1/{tenant}/policy-templates/{id}/apply` | `{reason, canary}` files the rollout and answers it with `201`. |

The three tenant routes take their tenant through the same scope check as
every other `/api/v1/{tenant}/...` route: a tenant outside the session's
reach is `403`, values and apply need the right to push agent configuration,
and the comparison needs the right to read the dashboard. Every write is an
`auth.audit` event naming the template, and applying also records the
rollout it filed. A template belongs to no tenant, so writing, editing or
deleting one, and a refusal to do so, is filed on the
[platform trail](#the-consoles-audit-trail); keeping a tenant's values and
applying are filed on that tenant's trail.

## The console's audit trail

Every act taken through the console, and every refusal of one, is a line on
an audit trail: who, what, on which resource, from which address, and
whether it was done or refused. Each tenant has its own trail, read on
`/audit-license` by whoever holds `ViewAudit` on the tenant and exported as
CSV or JSON by whoever holds `ExportAudit`. An act that belongs to no tenant,
such as writing a [policy template](#policy-templates) every tenant may
apply, is filed on the platform trail, which only a platform administrator
reads, on the same screen and in the same two formats.

| Route | Auth | What it answers |
|---|---|---|
| `GET /api/v1/{tenant}/audit/logs` | session, `ViewAudit` | The tenant's trail, newest first, filtered by `actor` (substring, case ignored), `action` (exact) and `window` (`15m`, `1h`, `24h`, `7d`), at most `limit` rows (default 200, capped at 1000). |
| `GET /api/v1/{tenant}/audit/logs/export?format=` | session, `ExportAudit` | The whole trail as `audit.csv` or `audit.json`. |
| `GET /api/audit/platform/logs` | session, platform administrator | The platform trail, with the same filters and limit. 403 for anybody else. |
| `GET /api/audit/platform/logs/export?format=` | session, platform administrator | The whole platform trail as `platform-audit.csv` or `platform-audit.json`. 403 for anybody else. |

**Bound.** A trail keeps its newest 10 000 lines. Filing one more forgets the
oldest line of that same trail, never a line of another tenant, and the
console counts every line forgotten so. Export the trail on a schedule
shorter than the time your estate takes to write 10 000 lines if you need
more of it. The trail lives in the [state store](#state-store) where one is
configured, and in memory otherwise.

**Metrics.** Two counters on `<observability.metrics_path>` say when the
trail is not the whole story:

- `ebpfsentinel_dashboard_audit_events_evicted_total` - lines forgotten to
  keep a trail within its 10 000. A rising rate means the oldest acts are
  leaving the console faster than your exports take them away.
- `ebpfsentinel_dashboard_audit_events_not_kept_total` - lines the state
  store refused to keep, each also logged at `warn` with the act it
  described. Anything above zero is an act the trail does not hold: alert
  on it.

## Hot-reload

The dashboard reloads its config without dropping connections on either
trigger:

- The YAML file at `--config` is modified (a `notify` watcher rooted at
  the parent directory catches editor saves, kubelet ConfigMap rotations,
  and `cp -f` replacements). Events are debounced 500 ms.
- The process receives `SIGHUP` (`kill -HUP <pid>`).

Both paths run the same pipeline: read → parse → validate → diff → swap.
A failed reload is logged at `error` and the previous snapshot is kept -
the running server never enters a partially-applied state. In-flight
requests keep the snapshot they were dispatched against; new requests
immediately observe the new config.

### Hot-reloadable fields

Every section listed in the schema above is hot-reloadable except the
fields below, which bind to a kernel resource or to the tracing
subscriber initialised once at startup. A change to any of them logs a
warning and is ignored - restart the process to take effect.

| Field | Reason |
|---|---|
| `server.bind` | The listening TCP socket is bound at startup. |
| `observability.log_format` | The tracing subscriber is built once. |
| `observability.metrics_path` | The metrics route is mounted at startup. |
| `state_store.*` | The connection pool is opened and migrated once, before anything is served. |
| `upgrades.api_server` | The Kubernetes client, and the service account token it carries, are built once. |
| `fleet_discovery.agent_tokens_file` | The file is watched from startup; edit it in place, it is re-read on its own. |

Notable fields that **are** hot-reloadable:

- `tenants[]` - adding, removing, or modifying tenants takes effect on
  the next request. Sessions for removed tenants return `404` plus an
  audit event. A tenant added is ingested into the history store from
  that reload on and is covered by the next retention purge; a tenant
  removed stops being ingested.
- `fleet_discovery.static_agents[]` - every reload probes the fleet at
  once rather than at the next refresh tick. An agent a probe admits,
  whether listed by a reload, back from an outage or simply answering after
  the server started, has its alert and forensic streams opened then; an
  agent a probe drops has them closed. Its key is read from
  [`agent_tokens_file`](#agent-keys), which is re-read on its own.
- `oidc.client_secret_file`, every `jwt.signing_keys[].private_key_file`
  / `public_key_path`, and `clickhouse.password_file` are re-read from
  disk on every reload, so secret rotation is just a file replace +
  reload. The signing-key ring rebuilds atomically - old + new entries
  coexist for the rotation grace window.
- `server.tls.cert_path` / `server.tls.key_path` are watched
  independently. A change rebuilds the rustls `ServerConfig` and swaps
  the certificate resolver inside the running acceptor - the listening
  socket stays open.
- `fleet_discovery.*`, `clickhouse.retention_days`, `i18n.*` apply on
  the next reload tick.
- `clusters.*` applies to the next report and the next reading: a cluster
  added is listed as never reported, a token rotated refuses the old one.

A reload emits one structured log line per category that changed
(tenants added / removed / modified, JWT key rotation, OIDC identity
change, ClickHouse retention shift, fleet discovery mode flip) so an
operator can confirm the new config landed.

## ClickHouse history store

When the `clickhouse:` block is present the dashboard connects at startup,
runs an idempotent schema migration (CREATE TABLE IF NOT EXISTS), and
instantiates three `BatchedInserter` instances - one per table (`alerts`,
`forensic_events`, `flow_aggregates_1h`). Inserts are buffered and flushed
either when the batch reaches `batch_size` rows or when `batch_flush_interval_seconds`
elapses, whichever comes first. Shutdown drains the buffer.

A nightly purge job wakes at `purge_hour_utc` and deletes rows older than
`retention_days` per tenant via `ALTER TABLE … DELETE WHERE`.

When the `clickhouse:` block is omitted (or absent), the dashboard runs
with a `NoopStore`: inserts succeed silently and query endpoints return
HTTP 503 with `{"error":"history_disabled","message":"…"}`.

### Prometheus metrics

| Metric | Type | Labels |
|---|---|---|
| `ebpfsentinel_dashboard_clickhouse_inserts_total` | counter | `table` |
| `ebpfsentinel_dashboard_clickhouse_insert_failures_total` | counter | `table` |
| `ebpfsentinel_dashboard_clickhouse_batch_size` | gauge | `table` |
| `ebpfsentinel_dashboard_clickhouse_purge_rows_deleted_total` | counter | `tenant` |

### Schema

The migration creates nine tables (prefixed with `table_prefix`):

- `_meta` - migration version bookkeeping (ReplacingMergeTree)
- `alerts` - per-event alert records partitioned by `(tenant_id, toYYYYMM(occurred_at))`
- `forensic_events` - raw forensic events, same partitioning
- `flow_aggregates_1h` - hourly flow buckets partitioned by `(tenant_id, toYYYYMM(bucket_start))`
  and filled by the console itself: once a minute, on the replica holding
  the lease, it reads every agent's connection table
  (`GET /api/v1/conntrack/connections`, up to 10000 flows per agent) and
  stores what each flow carried since the previous reading, in the hour the
  reading falls in. The top talkers widget, a hunt `from flows` and every
  flow reading of the history answer from these rows. What a reading cannot
  see: a flow that opened and closed between two readings, the traffic a flow
  carried before the console first read its agent (the first reading only
  sets where counting starts, and so does the first reading after a restart
  or a change of lease holder), and the flows of an agent whose connection
  tracking is off.
- `case_events` - the case log, one row per change to a case, append-only. The
  nightly purge does not reach it: a case's timeline is a record, and how long
  it is kept is the operator's decision rather than `retention_days`. See
  [Cases](../features/enterprise/cases.md).
- `suppression_events` - the suppression log, one row when a suppression is
  made and one when it is lifted, append-only and out of the purge's reach
  for the same reason.
- `posture_points` - one compliance reading per tenant, framework and day
  (ReplacingMergeTree, the newest sample of the day wins), kept 456 days by
  the table's own TTL rather than by `retention_days`. See
  [Compliance Reports](../features/enterprise/compliance-reports.md#posture-over-time).
- `crypto_points` - one cryptography reading per tenant, workload and day,
  the estate on an empty workload (ReplacingMergeTree, the newest sample of
  the day wins), kept 456 days by the table's own TTL like the posture. See
  [Compliance Reports](../features/enterprise/compliance-reports.md#over-time).
- `summary_schedules` - one executive summary schedule per tenant
  (ReplacingMergeTree, the newest edit wins).
- `summaries` - every executive summary issued, as it was issued, kept 456
  days by the table's own TTL like the posture it reads. See
  [Compliance Reports](../features/enterprise/compliance-reports.md#executive-summaries).

DDL source files live in `crates/dashboard-server/migrations/`.

## State store

The dashboard keeps two kinds of data. What the agents report - alerts,
flows, posture - is rebuilt by asking them again, and its long-term copy is
the optional ClickHouse store above. What operators did is not: a session,
a revoked token, a preference, a custom board, an auditor token and whether
it was redeemed, a notification and whether it was read, the audit trail, a
generated compliance report, a rollout waiting on its second approver, an
agent stop waiting on a second administrator, the last report each cluster
pushed, the scanner each tenant chose, a TPM enrolment with its boot
reference, readings and uploaded endorsement key roots, a mitigation
promotion and who made it, and the lease deciding which replica runs the
jobs nobody asked for. Nothing can reconstruct those after the process that
held them is gone, so they belong in `state_store`.

The dashboard runs on your own infrastructure, beside your fleet, and the
store is a database you run: nothing the console holds is sent to us.

### Why PostgreSQL

Running more than one replica is what the store is for. A file embedded in each pod would
give each replica its own copy, so a change proposed on one pod could not be
approved on another and an operator would be signed out whenever the load
balancer picked a different one. One PostgreSQL database shared by every
replica is what makes the second person of a two-person rollout land on the
same record as the first.

What it costs: a PostgreSQL database to run, back up and keep reachable from
every replica. The dashboard needs one database and a role owning it; it
creates nothing outside that database. Any managed PostgreSQL works, or the
CloudNativePG operator in the same cluster.

### Startup

- The store is opened before the listener: a configured database that does
  not answer within `connect_timeout_seconds`, or refuses the credentials,
  stops the process with `refusing to start: state store unavailable: cannot
  reach <host>:<port>/<database>: ...`. The server never starts empty in its
  place, because that would silently drop every rollout in flight.
- Migrations run on every start and are embedded in the binary. They take an
  advisory lock, so replicas starting together apply them once and the
  others wait; a migration that has already run is skipped. A database
  migrated by a newer version is refused rather than written to.
- The block is read once. A change to it needs a restart.

### Without a store

With no `state_store` block the server logs `state store: none configured -
sessions and token revocations, preferences, rollouts, policy templates,
boards, auditor tokens, notifications, the audit trail, compliance reports,
stop requests, cluster reports, tenant scanners, TPM enrolments and readings,
and mitigation promotions live in this process: a restart loses them, a
revoked session is honoured again until it expires, and replicas do not
share them` and keeps that state in the process. A restart then costs:

- every sign-out made on the console: the token of an operator signed out is
  accepted again until it expires;
- every TPM enrolment, acknowledged boot, reading and uploaded endorsement
  key root: each node has to be enrolled again before it is attested;
- the record of which mitigation was put in force, by whom and at which
  scope (what a node runs is still read from the node);
- rollouts and stops waiting on their second approver, preferences, boards,
  auditor tokens, notifications, the audit trail, compliance reports, the
  scanner each tenant chose, and each cluster's last report until it reports
  again.

`GET /api/capabilities` answers `"state_store": "memory"` (`"durable"` with a
store), and the sessions, TPM attestation and exploit mitigation screens
print that notice above their content. That is fine for one replica you are
happy to restart; run more than one only with a store. The chart
defaults to one replica and refuses to render more, or autoscaling, while
`stateStore.enabled` is false.

A store that stops answering after startup is reported on the requests that
need it (`503`), never answered from an empty default.

### Running several replicas

1. Create a database and a role owning it on a PostgreSQL 14 or later you
   run: a managed service, the CloudNativePG operator in the same cluster, or
   a VM. The dashboard creates its own tables in it at startup.
2. Put the role's password in a Secret with the key `password`.
3. Install or upgrade the chart with the store on, then scale:

```bash
kubectl -n ebpfsentinel-dashboard create secret generic dashboard-state-store \
  --from-literal=password=<postgres-password>

helm upgrade dashboard oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard \
  -n ebpfsentinel-dashboard --reuse-values \
  --set stateStore.enabled=true \
  --set stateStore.host=postgres.example.com \
  --set stateStore.existingSecret=dashboard-state-store \
  --set replicaCount=3
```

Any host but loopback is reached over verified TLS; set
`stateStore.tlsCaPath` to a CA bundle mounted in the pod when the server's
certificate is not signed by a public root. The chart's NetworkPolicy opens
egress to `networkPolicy.stateStorePort` (5432) when the store is on.

Compliance reports follow the store when `compliance.storage_type` is
`in_memory`, the default: they are kept there for `in_memory_ttl_seconds`
and any replica can serve the download. `filesystem` writes them to
`storage_dir` on one pod's disk, so the chart refuses it with more than one
replica.

What each replica still keeps to itself, by design: the sign-in rate limiter
and the cooldowns on IOC search, rule replay and hunt export, so N replicas
allow up to N times the configured rate; and the cap on hunts running at
once.

### One replica writes what nobody asked for

Every replica serves the console and follows every agent's live stream, so a
browser sees an alert whichever pod it reaches. The jobs that write on
nobody's request run only on the replica holding a lease kept in the store:
the alert and forensic history and its daily purge, the hourly seal, the
control checks, the posture, cryptography and exposure readings, the peer
lists pushed to agents, the upgrade watch, the scheduled summaries and hunts,
and the notification rules with their mail. An agent stopped without
authorisation is seen by every replica's pool and filed by the holder alone.
However many replicas run, the history holds one row per alert and the chain
one seal per period.

The holder renews the lease every 10 seconds for a term of 30. When the
database does not answer, the holder stops those jobs 5 seconds before its
term would end, so they are stopped before another replica can take the
lease; each new holder gets a token above every earlier one, and the seal and
the control checks confirm that token with the store right before they land.
A pod shutting down gives the lease up and the next one takes over within 10
seconds; a pod that dies is replaced within 40. The alerts that arrive during
a handover reach the live streams but not the history.

### A rollout across a restart

A rollout is written to the store when it is proposed and again after every
agent it writes to, so the book the next replica reads is the one the last
replica left, agent by agent. Alongside each rollout the store keeps what
every agent held before it was written, which is what a rollback gives back.
Those documents are the agents' own configuration, so treat the database as
holding it: they are stored apart from the rollout itself and no route ever
serves them.

A replica writing a rollout holds a five-minute lease on it, renewed before
and after each agent. A rollout whose lease lapsed while it was being written
is read as **interrupted**: the process writing it stopped. The screen says
which stage it stopped in and names the agent that was being written at that
moment, because whether that agent took the change is not known. Nothing is
resumed automatically. The one control an interrupted rollout offers is
**Roll back**, which gives every agent it reached what it held before,
including the one in doubt; a rollback that is itself interrupted resumes
where it stopped when pressed again, without writing an agent twice.

A canary counts as having taken the change only when it runs it. An agent
that writes the section into its file but names a setting in
`pending_restart`, or answers `pending` because its reload had not finished,
leaves the rollout **halted** after the canary: the write is kept in
`writes` with what it waits on, `halted_because` names the canary and those
settings, a promotion is refused, and the only control left is **Roll back**.
An agent of the group answering the same way leaves the rollout **partially
applied** rather than applied. The audit line of such a write reads
`pending` instead of `ok`.

When the store does not answer, the rollouts routes return `503` with
`{"code":"unavailable"}` and nothing is changed; the entity page reports its
configuration section as unread rather than as a host with no rollout.

### Backup and restore

The database is ordinary PostgreSQL, so back it up the way you back up any
other:

```bash
pg_dump --format=custom --file=dashboard.dump \
  "host=postgres.example.com dbname=dashboard user=dashboard sslmode=verify-full"
pg_restore --clean --if-exists --dbname=dashboard dashboard.dump
```

What a restore from an older backup costs is what happened since it was
taken: a rollout approved after the dump reads as waiting again, a
preference reverts, and a token revoked after the dump becomes usable again
until its own expiry. Revoke those tokens again after a restore.

### Helm

```yaml
stateStore:
  enabled: true
  host: dashboard-pg-rw.dashboard.svc
  database: dashboard
  user: dashboard
  existingSecret: dashboard-pg-password   # key: password
  tlsCaPath: /etc/ssl/certs/pg-ca.pem
```

The password is mounted at
`/etc/ebpfsentinel-dashboard/secrets/state-store/password`, and the chart's
NetworkPolicy opens egress to `networkPolicy.stateStorePort` (5432).

## SSE pass-through and ingest

The dashboard subscribes to each agent's SSE streams (`/api/v1/alerts/stream`
and `/api/v1/forensics/events/stream`) using per-tenant JWTs minted fresh on
every connect attempt. Events are published to an internal broadcast channel
keyed by `(tenant_id, stream_kind)`.

Browser clients connect to `/api/v1/{tenant}/alerts/stream` or
`/api/v1/{tenant}/forensics/stream`. The endpoint authenticates the
session JWT, enforces tenant scope, then merges the internal broadcast
into a single downstream SSE stream. Each event is wrapped with the
originating `agent_id` so multi-agent tenants can distinguish sources:

```json
{
  "agent_id": "550e8400-e29b-41d4-a716-446655440000",
  "payload": { "severity": "high", "rule_id": "ids-001", "..." : "..." }
}
```

If a slow consumer falls behind the broadcast buffer (4096 events), a
synthetic `lagged` event is emitted with the skipped count so the client
can show a gap banner.

When the `ClickHouse` history store is active, an `IngestActor` taps the
same broadcast and batches events per tenant into `HistoryStore::insert_alerts`
and `HistoryStore::insert_forensic_events`. When the store is `NoopStore`,
the tap is wired but inserts are no-ops - no performance cost beyond the
broadcast subscription.

Upstream reconnection uses exponential backoff (1 s → 2 s → 5 s → 15 s →
60 s cap) with `Last-Event-ID` resume.

### SSE Prometheus metrics

| Metric | Type | Labels |
|---|---|---|
| `ebpfsentinel_dashboard_upstream_sse_connected` | gauge | `tenant`, `agent_id`, `stream` |
| `ebpfsentinel_dashboard_upstream_sse_events_total` | counter | `tenant`, `agent_id`, `stream` |

## Route surface

The server exposes a single Axum router with the following route layout:

| Path | Auth | Handler |
|---|---|---|
| `GET /healthz` | none | Liveness probe - always 200. |
| `GET /readyz` | none | Readiness probe - 200 while running, 503 after SIGTERM (30 s drain). |
| `GET /.well-known/jwks.json` | none | JWKS endpoint (rate-limited 1 req/s per client address). |
| `GET /auth/login` | none | OIDC PKCE redirect to IdP. |
| `GET /auth/callback` | none | OIDC code exchange → session JWT cookie. |
| `POST /auth/logout` | session | Clear session, redirect to IdP end-session. |
| `POST /auth/refresh` | session | Refresh session via IdP refresh token. |
| `GET /api/capabilities` | none | What this server runs with: `history_store` (`enabled` or `disabled`), `state_store` (`durable` with PostgreSQL, `memory` when a restart loses what operators decided, see [Without a store](#without-a-store)) and the licence renewal address. |
| `POST /api/clusters/{cluster}/report` | cluster bearer token | File one cluster's report: `operator_version`, `agents[]` of `{namespace, name, desired, ready}` (at most 1000) and `policies` `{total, not_ready}`; an unknown field is refused. 204; 401 when the token is missing or not this cluster's; 400 when a bound is broken; 503 when the state store did not keep it. See [`clusters`](#clusters-optional). |
| `GET /api/v1/{tenant}/clusters` | session | Every configured cluster serving the tenant, sorted by name, each `reporting`, `stale` or `never_reported` with its last report time and age, operator version, agent resources, nodes desired and ready, and policies total and not ready. 503 when the state store cannot be read. |
| `GET /api/v1/{tenant}/sessions` | session, `ManageSessions` | The operators holding a session on the tenant: subject, email, roles, sign-in and expiry times. 503 when the state store does not answer. |
| `DELETE /api/v1/{tenant}/sessions/{sub}` | session, `ManageSessions` | Sign the operator out everywhere. 204; 404 when they hold no session on the tenant; 403 when the target is a platform administrator and the caller is not; 409 when the revocation list is full; 503 when the state store does not answer. |
| `POST /api/v1/{tenant}/compliance/{framework}/signed-reports` | session, `ViewCompliance` | Render and sign a PDF of an agent's completed report: `report_id`, `org_name`, and `agent` to ask one agent rather than every agent of the tenant. The framework, period and every control's status and evidence count are read off the agent, never off the body. 201 with the signature and the SHA-256 of the PDF; 400 without an organisation or when `report_id` is not a UUID; 404 when no agent of the tenant holds the report; 409 when it is not completed or several agents hold one under that id; 422 when it is of another framework than the path; 503 when there is nowhere to keep the PDF. |
| `GET /api/v1/{tenant}/compliance/signed-reports/{report_id}/pdf` | session, `ViewCompliance` | The signed PDF. 404 when the dashboard does not hold it. |
| `GET /api/v1/{tenant}/compliance/signed-reports/{report_id}/metadata` | session, `ViewCompliance` | Where the signed PDF downloads from, and whether the key that verifies it is published. 404 when the dashboard does not hold it. |
| `GET/POST/PUT/DELETE /api/v1/{tenant}/*` | session | Proxy fan-out to agents for the tenant. |
| `GET /api/v1/{tenant}/alerts/stream` | session | SSE merge from all agents (alerts). |
| `GET /api/v1/{tenant}/forensics/stream` | session | SSE merge from all agents (forensics). |
| `POST /api/v1/{tenant}/rules/replay` | session | Replay an IDS, L7, DLP or IPS rule body (`rule_type`, `rule_body`, `agent_id`) over the last 24 hours of that agent's forensic events in the history store: `total_hits`, a few `samples`, the echoed `agent_id`. No agent replays a rule, so nothing is asked of the agents. 400 for an unknown type or a missing or oversized body, 422 for a field the route does not read; 429 while another replay runs or within 2 s of the last; 503 without a history store; 502 when the store fails. |
| `GET /api/queue/alerts` | session | The alert queue across every tenant the session reaches, or those named in `tenants`. 403 for a tenant outside the scope. See [Queue across tenants](#queue-across-tenants). |
| `POST /api/queue/alerts/triage` | session | One triage change to alerts across tenants, answered per tenant; each agent checks the role exactly as for a change made inside the tenant. 400 when the change is refused. |
| `GET /api/queue/cases` | session | The cases of every tenant the session reaches. 503 without a history store. |
| `GET /api/policy-templates` | session | Every policy template with the standing of each tenant the session reaches. See [Policy templates](#policy-templates). |
| `POST /api/policy-templates`, `PUT`/`DELETE /api/policy-templates/{id}` | session, platform administrator | Write a template; 409 when an edit's revision moved. |
| `PUT /api/v1/{tenant}/policy-templates/{id}/values` | session, push agent configuration | The tenant's values for a template. |
| `GET /api/v1/{tenant}/policy-templates/{id}/preview` | session | The rendered template beside what one agent of the tenant holds. |
| `POST /api/v1/{tenant}/policy-templates/{id}/apply` | session, push agent configuration | Files a configuration rollout in the tenant's book. |
| `GET /api/v1/{tenant}/audit/logs`, `GET /api/v1/{tenant}/audit/logs/export` | session, `ViewAudit` / `ExportAudit` | The tenant's audit trail, listed or as a file. See [The console's audit trail](#the-consoles-audit-trail). |
| `GET /api/audit/platform/logs`, `GET /api/audit/platform/logs/export` | session, platform administrator | The platform audit trail, listed or as a file. |
| `GET /api/v1/{tenant}/enterprise/forensics/captures/{id}/pcapng?agent={id}` | session, analyst or above | Packet capture download, streamed from the one agent that wrote it, never fanned out. 403 below analyst, 400 without `agent`. |
| `GET /api/v1/{tenant}/cases` | session | The tenant's cases, one summary each. 503 without a history store. |
| `POST /api/v1/{tenant}/cases` | session, analyst or above | Open a case over up to 100 alerts. 409 when one of them is already in another case. |
| `GET /api/v1/{tenant}/cases/response-times?from=&to=` | session | Time to acknowledge and time to resolve over the cases first observed in `[from, to)`: mean, median, measured and pending counts, and each case's own two times. 400 when the window does not end after it starts. |
| `GET /api/v1/{tenant}/cases/membership` | session | Which case holds each alert, so the queue can leave them out. |
| `GET /api/v1/{tenant}/cases/{case_id}` | session | One case: its alerts, notes, evidence and timeline. 404 outside the tenant. |
| `GET /api/v1/{tenant}/cases/{case_id}/evidence-pack` | session | The case read against the 24 and 72 hour marks from its first observation: assets, flows, actions, evidence and gaps, each line naming its source record. Deterministic for a given case log. |
| `GET /api/v1/{tenant}/cases/{case_id}/evidence-pack.json` | session | The evidence pack as a JSON file download, the same document the route above answers with. Byte for byte identical across exports of the same case log. |
| `GET /api/v1/{tenant}/cases/{case_id}/evidence-pack.pdf` | session | The evidence pack as an A4 PDF download naming the SHA-256 of the JSON export. No creation date; byte for byte identical across exports of the same case log. |
| `GET /api/v1/{tenant}/cases/{case_id}/response-times` | session | The first observation, acknowledgement and resolution of one case and the two durations between them; a clock still running is absent. 404 outside the tenant. |
| `PATCH /api/v1/{tenant}/cases/{case_id}` | session, analyst or above | Change the title, status, severity or owner; an empty owner unassigns. |
| `POST /api/v1/{tenant}/cases/{case_id}/notes` | session, analyst or above | Append a note of at most 4000 characters. |
| `POST /api/v1/{tenant}/cases/{case_id}/alerts` | session, analyst or above | Add up to 100 alerts, never past 500 in one case. 409 as on open. |
| `DELETE /api/v1/{tenant}/cases/{case_id}/alerts/{agent_id}/{alert_id}` | session, analyst or above | Take one alert out of the case. |
| `POST /api/v1/{tenant}/cases/{case_id}/evidence` | session, analyst or above | Record the context freezes and packet captures the agents hold about the case's alerts. 502 when an agent cannot be read. |
| `POST /api/v1/{tenant}/cases/{case_id}/investigations` | session, analyst or above | Keep one ended investigation in the case, body `{agent_id, investigation_id}`: its bounds, its cost and a copy of its last sample. 409 while it still runs, 404 when the agent holds no such investigation, 502 when the agent cannot be read. |
| `GET /api/v1/{tenant}/suppressions` | session | The tenant's suppressions, live, expiring, expired and lifted, each with its scope, expiry, author, note and originating alert. 503 without a history store. |
| `POST /api/v1/{tenant}/suppressions` | session, analyst or above | Suppress alerts matching a scope of rule, source, destination and workload until an expiry at most 90 days away, with an optional note of at most 1000 characters. 201 with the suppression; 400 with the reason when the scope names nothing, the expiry is past or too far, or 500 are already in force. |
| `DELETE /api/v1/{tenant}/suppressions/{suppression_id}` | session, analyst or above | Lift a suppression before its expiry. 404 outside the tenant; 409 with `{"reason":"suppression_ended"}` when it had already been lifted or had expired. |
| `POST /api/v1/{tenant}/hunts/query` | session, analyst or above | Run a hunt in the [hunting language](../features/enterprise/hunting.md) over `from` and `to`, at most 31 days apart; the tenant is bound by the server. Answers events or counted groups and whether the row limit was reached. 400 with the reason and position when the query is refused, 429 `busy` with two hunts already running for the operator, 504 `timeout` past 10 seconds, 503 without a history store. |
| `POST /api/v1/{tenant}/hunts/export` | session, analyst or above | The same hunt as a `csv` or `json` file under the same limits, audited apart. 429 `rate_limited` within 10 seconds of the operator's last export. |
| `GET /api/v1/{tenant}/hunts/saved` | session, analyst or above | The tenant's saved hunts by name, each with its query, schedule, author and last scheduled run. 503 without a history store. |
| `POST /api/v1/{tenant}/hunts/saved` | session, analyst or above | Save a hunt: a name of at most 80 characters, a query the parser accepts and `every_hours` of 1, 6 or 24, or none to run it by hand. 201 with the hunt; 400 with the reason when refused; 409 `library_full` past 100 hunts. |
| `PUT /api/v1/{tenant}/hunts/saved/{hunt_id}` | session, analyst or above | Change a saved hunt's name, query or schedule. 404 outside the tenant. |
| `DELETE /api/v1/{tenant}/hunts/saved/{hunt_id}` | session, analyst or above | Remove a saved hunt. 404 outside the tenant. |
| `GET /api/v1/{tenant}/entities/{kind}/{value}` | session | Everything that touched one `host` (agent identifier), `address`, `workload` (`namespace/pod`, percent-encoded) or `domain` between `from` (default a day before `to`) and `to` (default now), at most 30 days apart: alerts, flows, DNS, TLS fingerprints, policy decisions and configuration changes, newest first, `limit` events per page (1 to 1000, default 200) and `next_to` for the page after. Each section says whether it was read from the history store or live from the agents, which agents did not answer or held more than one reading walks, or why it could not be read (`history_store_disabled`, `history_store_failed`); without a history store the alerts are still read from the agents. 400 for a value, range or limit refused; 404 for an unknown kind. |
| `GET /api/v1/{tenant}/posture/trend` | session | Every day of the `days` window ending today (7 to 456, default 90), per framework: the score read that day or none where no report was read, then each change between two read days with the controls that improved and regressed and the rollouts written in between. 400 for a window refused; 503 with `{"reason":"history_store_disabled"}` without a history store. |
| `GET /api/v1/{tenant}/crypto/trend` | session | Every day of the `days` window ending today (7 to 456, default 90), for the estate and for each of the 50 busiest workloads: the connections the tenant's agents counted since they started and how many were post-quantum, classical, legacy TLS or clear text, or none where no agent answered that day; `omitted_workloads` counts the rest. 400 for a window refused; 503 with `{"reason":"history_store_disabled"}` without a history store. |
| `GET /api/v1/{tenant}/summaries/schedule` | session | The tenant's executive summary schedule (enabled, `interval_days`, recipients, sections), when the next one is due, and whether a mail relay is configured. 503 without a history store. |
| `PUT /api/v1/{tenant}/summaries/schedule` | session, tenant admin or above | Write the schedule: an interval of 7, 30 or 90 days, at least one of `posture`, `alerts`, `cases` and `gaps`, at most 20 recipient addresses. 400 with the reason when refused. |
| `GET /api/v1/{tenant}/summaries` | session | The 50 newest summaries issued for the tenant, newest first. |
| `POST /api/v1/{tenant}/summaries` | session, tenant admin or above | Issue a summary now over the window since the last one, deliver it like a scheduled one and keep it. 201 with the summary; 502 when the history store cannot be written. |
| `GET /api/v1/{tenant}/summaries/{summary_id}` | session | One summary as it was issued: its window, each section with its source or the reason it was not read, the comparison with the summary before, and what happened to the mail. 404 outside the tenant. |
| `GET /api/v1/{tenant}/mitre/gaps` | session | Every technique of the ATT&CK catalogue the dashboard ships, classified over the tenant's agents (narrowed by `clusters` and `agent`) as `enabled`, `switched_off`, `uncovered` or `unread`, with the components behind each and `totals` over the distinct catalogue techniques. Agents that did not answer are named in `failed_agents`; `totals` is null when none answered. 404 for a cluster or host outside the tenant, 503 with no agent to ask. |
| `GET /api/v1/{tenant}/segments/proposal` | session | Candidate segments read off the most recent learning window holding a flow on each of the tenant's agents (narrowed by `clusters` and `agent`): each segment's workloads, the links that join them, the agents whose flows built it and the shortest of their windows in `window_secs`; each `bridge` with the one link between two segments; `external` destinations no agent saw a workload dial from; `shared_addresses` several workloads dialled from, which join nothing. `window` states the shortest and longest window read and whether any was interrupted or full. Agents with no window are in `agents_without_window`, agents that did not answer in `failed_agents`. Nothing is applied. 404 for a cluster or host outside the tenant, 503 with no agent to ask. |
| `GET /api/v1/{tenant}/segments/policy` | session | The same windows written as workload rules: `rules` (one allow per destination, port and protocol a workload reached, then one refusal per workload, all in `observe` mode), `unrestricted` workloads the 64-rule ceiling or an unnamed destination left out, and the same rules as `agent_config_yaml` and `firewall_policy_yaml`, each opening with the window it was computed from. `replay` asks every observed flow against the proposal (`refused`) and against each agent's deployed workload rules (`changes`), and names in `unevaluable` the deployed rules a window cannot answer for. `diff` compares by rule id, agent by agent. Agents whose rules could not be read are in `rules_unread`. Nothing is applied. 404 for a cluster or host outside the tenant, 503 with no agent to ask. |
| `GET /api/v1/{tenant}/services/graph` | session | Who called whom across the tenant's agents (narrowed by `clusters` and `agent`), merged from each agent's `GET /api/v1/services/graph` over `minutes` (1 to 60, default 15): `nodes` with their `service` name when one agent named the address and their `addresses`, and `edges` with `client`, `server`, `server_port`, `protocol`, the `observed_from` side kept, the counts, and the agents in `seen_by`. An edge seen by several agents keeps the server side over the client side over transit; equal server or client readings add up. An edge carries the kept side's TCP `round_trip` histogram when that side sampled one, the histograms of two agents on the kept side added bucket by bucket. `dropped` sums the requests the agents left out, `agents_asked` counts the agents read and `agents_unread` names those that gave no graph. 400 for a window outside 1 to 60, 404 for a cluster or host outside the tenant, 503 with no agent to ask. |
| `GET /api/v1/{tenant}/vulnerability-databases` | session | Whether the console keeps databases and fetches them online, and each one (`trivy`, `grype`, `kev`) with its build time, its age from that build and whether it is past `stale_after_hours`; absent until one is installed. |
| `PUT /api/v1/{tenant}/vulnerability-databases/{scanner}` | session, platform administrator, or tenant administrator on a single-tenant console | Replace one database with an upload: a scanner's bundle (an uncompressed tar of its publisher's index and the archive it names) or CISA's catalogue as published. Audited. 409 without `vulnerability_scanning`; 404 for a database the console does not keep; 413 past `max_archive_bytes`; 422 when the bundle does not hold what its index names or the catalogue does not read whole, the database in use left untouched. |
| `GET /api/v1/{tenant}/vulnerability-scans` | session | The scanners the console keeps, its default, the tenant's own choice, the scanner its scheduled scans run with, the schedule, and whether the caller may scan or choose. 503 when the state store does not answer. |
| `PUT /api/v1/{tenant}/vulnerability-scans/scanner` | session, tenant administrator or platform administrator | Choose the tenant's scanner, `{"scanner":"grype"}`, or `{"scanner":null}` to return to the default. Audited. 404 for a scanner the console keeps no database for; 409 without `vulnerability_scanning`; 503 when the state store does not answer. |
| `POST /api/v1/{tenant}/vulnerability-scans/{scanner}/{agent}` | session, platform administrator, or tenant administrator on a single-tenant console | Scan one agent now: every package root's bill of materials read from the agent, the scanner run offline against the console's database, each report handed back under `<scanner>-<root>` with the identifiers the exploited catalogue lists. Answers the database's SHA-256 and each root's outcome. Audited. 409 without `vulnerability_scanning`, without a database for the scanner, while the agent is already being scanned or when it reports no root; 404 for an unknown scanner or agent; 429 when `scan.max_concurrent` runs are already going; 502 when the agent cannot be read or refuses a report; 504 past `scan.timeout_seconds`. |
| `GET /metrics` | none | Prometheus metrics (on `observability.prometheus_bind`, default `:9100`). |
| `GET /*` | none | Static assets from `server.static_dir`. Unknown paths serve `index.html` (SPA fallback). |

### Middleware stack

Applied in order (outermost first):

1. **Tracing** - structured request/response spans.
2. **Compression** - gzip response compression.
3. **CORS** - configurable origin allow-list (`server.cors_allow_origins`). Empty = no other origin is allowed: no `Access-Control-Allow-Origin` is sent. A listed origin may send the session cookie and the `Accept`, `Authorization` and `Content-Type` headers.
4. **CSP** - strict `Content-Security-Policy` header on every response. Allows `'self'`, `'wasm-unsafe-eval'` for scripts, `'unsafe-inline'` for styles, `data:` for images. `frame-ancestors 'none'`.

### Graceful shutdown

On SIGINT or SIGTERM the server sets the `shutting_down` flag immediately
so `/readyz` returns 503. A 30 s grace period follows before Axum begins
closing connections, giving the load balancer time to drain.

## Worked examples

The Helm chart renders this file from its values and carries three
starting points, read with
`helm pull oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard --version <version> --untar`:

- `values.yaml` - one tenant, one replica, no state store, no ClickHouse,
  vulnerability scanning with Trivy fetched online.
- `values-airgap.yaml` - a local registry, no ServiceMonitor, no history
  store, vulnerability databases uploaded rather than fetched.
- `values-mssp.yaml` - several tenants, the state store, ClickHouse
  history with 90-day retention, autoscaling, and a ReadWriteMany volume
  for the vulnerability databases.

[Dashboard on Kubernetes](../operations/deployment/dashboard-kubernetes.md)
installs the chart from the identity provider registration to the first
agent.

## With no agent to answer

The console shows what an agent answered and nothing in its place. A
tenant with no healthy agent is answered `503` on every proxied route,
and `analytics/alerts-by-country` is answered `503` while the history
store is off; the screens render empty rather than a reading made up to
fill them. The release image carries no sample data: the fixture data
used for screenshots and recordings is served only by the standalone
mode (`dashboard-server --standalone`), which exists in development
builds alone.
