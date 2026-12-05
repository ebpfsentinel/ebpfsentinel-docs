# Dashboard on Kubernetes

The dashboard is the web console in front of a fleet of agents: it signs
operators in through the organisation's own identity provider, maps their
groups to tenants, and fans each request out to the agents of the tenant.
It ships as the image `ghcr.io/ebpfsentinel/ebpfsentinel-dashboard` and the
Helm chart `oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard`, both
published with every release on the
[releases page](https://github.com/ebpfsentinel/ebpfsentinel-release/releases).
The chart's version is the release version and names the image of the same
version.

Every key of the configuration the chart renders is described in
[Dashboard configuration](../../configuration/dashboard.md).

## What to prepare

- An OpenID Connect provider (Keycloak, Dex, Entra ID, Okta or any other)
  where the dashboard can be registered as a confidential client.
- The address operators open the console at, for instance
  `https://dashboard.example.com`, and an Ingress controller or load
  balancer serving it over TLS.
- `openssl`, `kubectl` and Helm 3.12 or later, against Kubernetes 1.30 or
  later (the chart's `kubeVersion`, the floor the agent charts declare too).
- A StorageClass for the vulnerability databases' volume (10Gi, the
  cluster's default unless named; ReadWriteMany above one replica), unless
  vulnerability scanning is turned off
  ([Vulnerability scanning](#vulnerability-scanning)).

## 1. Register the dashboard with the identity provider

Create a confidential client using the authorization code flow with PKCE:

| Setting | Value |
|---------|-------|
| Client ID | `ebpfsentinel-dashboard`, or any name, given to the chart as `oidc.clientId` |
| Redirect URI | `<publicUrl>/auth/callback`, for instance `https://dashboard.example.com/auth/callback` |
| Post-logout redirect URI | optional, given to the chart as `oidc.postLogoutRedirectUri` |
| Scopes | `openid profile email groups` |

The dashboard builds the redirect URI from `publicUrl` alone, so the value
registered at the provider and `publicUrl` must name the same scheme, host
and port. The groups the provider puts in the `groups` claim are what
`tenants[].oidc_groups` and `tenants[].admin_groups` match: a person in none
of them is refused with a page saying no tenant is assigned.

Keep the client secret the provider issues for the next step.

## 2. Create the Secrets

```bash
kubectl create namespace ebpfsentinel-dashboard

kubectl -n ebpfsentinel-dashboard create secret generic dashboard-oidc \
    --from-literal=oidc_client_secret='<client secret from the provider>' \
    --from-literal=cookie_signing_key="$(openssl rand -base64 32)"

openssl genpkey -algorithm ed25519 -out dash-1.ed25519.pem
kubectl -n ebpfsentinel-dashboard create secret generic dashboard-jwt \
    --from-file=dash-1.ed25519.pem
```

| Secret | Keys | Chart value |
|--------|------|-------------|
| `dashboard-oidc` | `oidc_client_secret`, `cookie_signing_key` | `oidc.existingSecret` |
| `dashboard-jwt` | one `<id>.ed25519.pem` per signing key | `jwt.existingSecret` |

The chart mounts each key as a file. The `<id>` part of a key name is the
`id` of an entry under `jwt.signingKeys`, so `dash-1.ed25519.pem` above is
read for the key `dash-1`. Without `existingSecret` the chart renders the
Secret itself from inline values, which puts the secret in the values file:
use the Secrets above instead.

## 3. Write the values

```yaml title="dashboard-values.yaml"
publicUrl: https://dashboard.example.com

oidc:
  issuerUrl: https://login.example.com/realms/ebpfsentinel
  clientId: ebpfsentinel-dashboard
  existingSecret: dashboard-oidc

jwt:
  existingSecret: dashboard-jwt
  signingKeys:
    - id: dash-1
      notAfter: "2027-12-31T00:00:00Z"

tenants:
  - id: default
    display_name: Default
    agent_pool: default
    oidc_groups: [dashboard-users]
    admin_groups: [dashboard-admins]
    # The organisation your licences are issued to; an agent whose licence
    # names another stays out of the pool.
    license_org: Example Corp

ingress:
  enabled: true
  className: nginx
  hosts:
    - host: dashboard.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: dashboard-tls
      hosts:
        - dashboard.example.com
```

`issuerUrl` must be `https://`. `notAfter` is when the key stops signing;
[Key rotation runbook](../../configuration/dashboard.md#key-rotation-runbook)
covers adding the next one before it.

## 4. Install

```bash
helm install dashboard oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard \
    --namespace ebpfsentinel-dashboard --version <version> \
    -f dashboard-values.yaml --wait
helm test dashboard -n ebpfsentinel-dashboard
```

`helm test` runs a pod that asks the service for `/healthz` and `/readyz`.
Opening `publicUrl` then sends the browser to the identity provider and back
to `/auth/callback`.

`helm show values oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard --version <version>`
prints every value with its comment. The chart also carries two overlays,
read with `helm pull oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard --version <version> --untar`:
`values-airgap.yaml` (a local registry, no ServiceMonitor, no ClickHouse,
vulnerability databases uploaded rather than fetched) and `values-mssp.yaml`
(several tenants, the state store, ClickHouse, autoscaling, a ReadWriteMany
volume for the vulnerability databases on the StorageClass `shared-file`).
Both name example hosts and classes to replace before use.

## 5. Connect agents

The dashboard reaches each agent's REST API over HTTPS with an API key the
agent lists under `auth.api_keys` (`config.auth.apiKeys` on an
`EbpfSentinelAgent`), sent as `X-API-Key`. An agent URL that is not
`https://` is refused at startup, so the agent serves its API with TLS
([TLS](../../configuration/tls.md), `config.serverTls` on an
`EbpfSentinelAgent`). Put the key in a Secret, hand it to the pod as an
environment variable, and name the variable on the agent entry:

```bash
kubectl -n ebpfsentinel-dashboard create secret generic dashboard-agent-keys \
    --from-literal=edge='<API key the agents list>'
```

```yaml
# added to dashboard-values.yaml
extraEnv:
  - name: AGENT_KEY_EDGE
    valueFrom:
      secretKeyRef:
        name: dashboard-agent-keys
        key: edge

fleetDiscovery:
  mode: static
  staticAgents:
    - tenant: default
      name: node-a
      base_url: https://10.0.0.11:8444
      api_token_env: AGENT_KEY_EDGE
```

`8444` is the enterprise agent's port; an open source agent answers on its
`httpPort`, `8080` unless set. The chart's NetworkPolicy lets the pod reach
agents on `networkPolicy.agentPort` (`8444`) only, so set it to the port
the agents answer on, or add a rule under `networkPolicy.extraEgress`.
`tls_pin_sha256` on an entry pins the agent's public key, described in
[TLS pinning](../../configuration/dashboard.md#tls-pinning).

Apply a change with:

```bash
helm upgrade dashboard oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard \
    --namespace ebpfsentinel-dashboard --version <version> \
    -f dashboard-values.yaml
```

## More than one replica

Sessions, revocations and everything operators did live in the pod's memory
unless `stateStore` names a PostgreSQL database, and the chart refuses
`replicaCount` above 1 or autoscaling without it. See
[State store](../../configuration/dashboard.md#state-store).

Every replica also mounts the one vulnerability database volume, so more
than one replica needs it ReadWriteMany (see below).

## Vulnerability scanning

As installed, the console scans the agents' packages itself, as Harbor does
with Trivy. It keeps Trivy's vulnerability database on a volume of its own,
fetched from Aqua's publication (`ghcr.io/aquasecurity/trivy-db:2`, its layers
served by `pkg-containers.githubusercontent.com`) every six hours, its digest
checked before it replaces the one in use, and CISA's catalogue of known
exploited vulnerabilities from `www.cisa.gov` beside it. Every agent is
scanned once a day with Trivy, the scanner of every tenant that chose none,
and again whenever a newer database arrives. A scan reads the local copy
offline: no scan calls anything outside the deployment, and no host's package
inventory leaves it. The chart's NetworkPolicy already admits HTTPS to the
publishers' hosts. What a scan does with its report is on
[Reachable Vulnerabilities](../../features/enterprise/reachable-vulnerabilities.md#scanning-from-the-console).

| Value | Default | What it does |
|---|---|---|
| `vulnerabilityScanning.enabled` | `true` | `false` and the console keeps no database and scans nothing, and the chart creates no volume; reports an agent was handed directly are still shown. |
| `vulnerabilityScanning.scanners` | `[trivy]` | The scanners whose database is kept. Add `grype` to keep Grype's too, fetched daily from `grype.anchore.io` and taking about as much room again. |
| `vulnerabilityScanning.online` | `true` | `false` in an air gap: nothing is fetched, each database arrives by upload. |
| `vulnerabilityScanning.defaultScanner` | `trivy` | The scanner of every tenant that chose none, one of `scanners`. |
| `vulnerabilityScanning.intervalSeconds` | `86400` | Seconds between two scans of every agent, 3600 to 604800. `0` turns the schedule off: the console then scans when asked and when a database changes. |
| `vulnerabilityScanning.maxConcurrent` | `2` | Scanner runs at once across every agent, 1 to 16. |
| `vulnerabilityScanning.timeoutSeconds` | `900` | Wall time one scanner run may take, 60 to 3000 seconds. |
| `vulnerabilityScanning.databases` | `{}` | Per database (`trivy`, `grype`, `kev`), `interval_seconds` between two fetches and `stale_after_hours` past which it is shown stale. Empty keeps the console's defaults: Trivy and CISA every six hours, Grype daily, stale after three days. |
| `vulnerabilityScanning.dbDir` | `/var/lib/dashboard/vulnerability-db` | Where the databases are kept inside the pod. |
| `vulnerabilityScanning.persistence.existingClaim` | `""` | A PersistentVolumeClaim of yours to mount instead of the one the chart creates, writable by uid 65532 and, with more than one replica, mountable by every one of them. |
| `vulnerabilityScanning.persistence.size` | `10Gi` | Size of the claim the chart creates. |
| `vulnerabilityScanning.persistence.storageClassName` | `""` | Empty uses the cluster's default StorageClass. |
| `vulnerabilityScanning.persistence.accessMode` | `ReadWriteOnce` | With `existingClaim`, the claim's own mode. |
| `vulnerabilityScanning.persistence.annotations` | `{}` | Annotations on the claim the chart creates. |

**Size.** Trivy's database is near 2 GiB once uncompressed. A newer one is
built beside it before the swap and the replaced one is kept an hour for the
scans still reading it, so three copies can sit on the volume at once, with
the downloaded archive and each run's working files: hence 10Gi. Add as much
again with Grype.

**Replicas.** Every replica mounts the same volume, so the default
`ReadWriteOnce` holds one replica. The chart refuses `replicaCount` above 1
or autoscaling unless `persistence.accessMode` is `ReadWriteMany`, on a
StorageClass that offers it (NFS, CephFS, a cloud file share), as
`values-mssp.yaml` sets. On any other mode the pod rolls with the Recreate
strategy, since a new pod on another node could not mount the volume while
the old one holds it.

**Memory.** The scanner runs share the pod's memory: a Trivy run takes a
few hundred MiB and `maxConcurrent` of them may run at once, so the chart
requests 256Mi and limits the pod to 1Gi. Without scanning, 256Mi is
enough.

**Uninstall.** Uninstalling removes the claim the chart created with the
release: the databases are a cache the next install fetches again. An air
gap that wants to keep its uploads names an `existingClaim`, or adds
`helm.sh/resource-policy: keep` to `persistence.annotations`.

**Air gap.** Set `vulnerabilityScanning.online: false`, as
`values-airgap.yaml` does; that overlay also calls Trivy's database and the
catalogue stale 192 hours after their build, to fit a weekly upload. Each
database then arrives by upload with an administrator's session, built on a
machine that reaches the publisher as
[An air-gapped console](../../features/enterprise/reachable-vulnerabilities.md#an-air-gapped-console)
describes:

```bash
curl -X PUT --data-binary @trivy-bundle.tar \
  https://dashboard.example.com/api/v1/<tenant>/vulnerability-databases/trivy
curl -X PUT --data-binary @known_exploited_vulnerabilities.json \
  https://dashboard.example.com/api/v1/<tenant>/vulnerability-databases/kev
```

## Other values

The values the steps above do not set, with what the chart does with each.

| Value | Default | What it does |
|---|---|---|
| `corsAllowOrigins` | `[]` | Origins a browser may call the API from. Empty means same origin only, which is right when the SPA and the API share `publicUrl`. |
| `trustedProxies` | private ranges | Proxies whose `X-Forwarded-For` names the client, for the per-client limits on sign-in, JWKS, CSP reports and the agent proxy. Narrow it to the ingress controller's pod CIDR; `[]` when nothing fronts the console, or every browser shares the ingress pod's bucket. |
| `requestTimeoutSeconds` | `30` | Hard timeout on a call proxied to an agent. |
| `logLevel` | `info` | `trace`, `debug`, `info`, `warn` or `error`. |
| `fleetDiscovery.mode` | `static` | The only mode: agents are those listed under `fleetDiscovery.staticAgents` (step 5); the console never learns an agent from a peer that answered, and refuses to start on any other mode. |
| `fleetDiscovery.staticAgents` | `[]` | The agents, one entry each (step 5). |
| `fleetDiscovery.refreshIntervalSeconds` | `60` | How often every listed agent is probed again for health and licence, 5 to 3600. An agent added or removed is followed on the next probe. |
| `fleetDiscovery.agentTokens.existingSecret` | `""` | A Secret holding the keys the console reaches its agents with, under `fleetDiscovery.agentTokens.key`: a YAML map of tenant to agent name to the key that agent printed at its first start. Mounted as a directory, so a key added is read without rolling a pod. Set, `api_token_env` becomes optional on `staticAgents`. |
| `fleetDiscovery.agentTokens.key` | `agent-tokens.yaml` | The key of that Secret holding the map. |
| `licence.renewalUrl` | `""` | The page the licence screen links its days-left figure to: your subscription page on the portal, or wherever your provider takes renewals. An absolute `https` URL; empty, the figure links nowhere. |
| `keyCustody.pkcs11Bridge.enabled` | `false` | Runs `ebpfsentinel-pkcs11-bridge` as a sidecar and writes `key_custody.pkcs11` pointing at its socket, so seals and case evidence use keys held in an HSM (licence feature `customer-keys`). Needs `module`, `tokenLabel` and `pinSecret.name`; the PIN Secret is mounted into the sidecar alone. The image carries no vendor module: mount it with `keyCustody.pkcs11Bridge.volumes` and `volumeMounts`. `signKey` and `evidenceKey` (`ebpfsentinel-seal`, `ebpfsentinel-evidence`) are the labels of the keys on the token. |
| `compliance.signingKeySecret` | `""` | Secret holding `signing.pem`, the key signing compliance PDFs. Empty, reports are not signed. With `compliance.signingKeyPem` set, the chart creates the Secret under that name. |
| `compliance.signingKeyPem` | `""` | Inline PEM for the Secret above. For a trial; production names a Secret it did not write. |
| `compliance.existingSecret` | `""` | A Secret you created holding `signing.pem`, mounted instead of one the chart writes. |
| `compliance.storageType` | `in_memory` | `in_memory` keeps a report in the state store (or the pod's memory without one) for `compliance.inMemoryTtlSeconds`; `filesystem` writes it under `compliance.storageDir` on one pod's disk, and the chart refuses it with more than one replica. |
| `compliance.storageDir` | `/tmp/compliance` | Directory for `filesystem` storage. |
| `compliance.inMemoryTtlSeconds` | `3600` | How long an `in_memory` report stays downloadable. |
| `monitoring.enabled` | `true` | Renders a Prometheus Operator `ServiceMonitor` for `/metrics`. |
| `monitoring.labels` | `{}` | Labels on the `ServiceMonitor`, for a Prometheus selecting monitors by label. |
| `monitoring.interval` | `30s` | Scrape interval. |
| `monitoring.scrapeTimeout` | `10s` | Scrape timeout. |
| `monitoring.auth.mode` | `bearer` | `bearer` generates a token, mounts it into the pod and points the `ServiceMonitor` at it. `none` serves `/metrics` unauthenticated and the server warns at every start. |
| `monitoring.auth.existingSecret` | `""` | A Secret holding key `token`, used instead of the generated one. |
| `pdb.enabled` | `true` | Renders a `PodDisruptionBudget` once there is more than one replica or autoscaling is on; never for a single pod, which a budget would make undrainable. |
| `pdb.minAvailable` | `2` | Pods kept during a voluntary disruption. |
| `autoscaling.enabled` | `false` | Renders a `HorizontalPodAutoscaler` in place of `replicaCount`. Needs `stateStore` ([More than one replica](#more-than-one-replica)). |
| `autoscaling.minReplicas` | `3` | Floor of the autoscaler. |
| `autoscaling.maxReplicas` | `10` | Ceiling of the autoscaler. |
| `autoscaling.targetCPUUtilizationPercentage` | `70` | Average CPU the autoscaler aims for. |
| `autoscaling.targetRequestsPerSecond` | `""` | Average HTTP requests per second per pod, as a second target. Needs `prometheus-adapter` serving the custom metric; empty, CPU alone. |
| `podSecurityContext.runAsNonRoot` | `true` | The pod refuses to start as root. |
| `podSecurityContext.runAsUser` | `65532` | The distroless image's non-root user. |
| `podSecurityContext.fsGroup` | `65532` | Group owning mounted volumes, so the Secrets and `compliance.storageDir` are readable. |
| `podSecurityContext.seccompProfile.type` | `RuntimeDefault` | The container runtime's default seccomp filter. |
| `securityContext.allowPrivilegeEscalation` | `false` | No process in the container gains privileges. |
| `securityContext.readOnlyRootFilesystem` | `true` | The image is read-only; only mounted volumes are writable. |
| `securityContext.runAsNonRoot` | `true` | As above, on the container. |
| `securityContext.runAsUser` | `65532` | As above, on the container. |
| `securityContext.capabilities.drop` | `[ALL]` | The server holds no Linux capability. |
