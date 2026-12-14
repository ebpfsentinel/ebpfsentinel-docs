# Kubernetes Operator

> **Edition: Professional and above** | **License Feature: `kubernetes-operator`**

## Overview

The operator manages eBPFsentinel agents through the Kubernetes API. It
reconciles one `EbpfSentinelAgent` resource and thirty-six policy resources into
a running agent DaemonSet, so a cluster's whole security configuration is
declarative and reviewable in the same place as the rest of its manifests.

It ships as its own binary and one image,
`ghcr.io/ebpfsentinel/ebpfsentinel-operator`, built and signed by the same
release pipeline as the agent, for `amd64` and `arm64`. The image carries every kind, the agent's 21
open source policy kinds and the 15 enterprise ones alike; the licence decides
which of them are reconciled. It is tagged with the release version and
cosign-signed, the same way the
[agent images](../../operations/deployment/docker.md) are, and it needs a
licence to start.

## Licence

The operator does not start without a paid licence carrying the
`kubernetes-operator` feature, which every tier from Professional up includes.
It reads the licence from a Secret in its own namespace -
`ebpfsentinel-license`, key `license`, unless the chart's
`license.existingSecret` and `license.secretKey` name another - and verifies
both signatures, Ed25519 and ML-DSA-65, against the issuer's keys built into
the binary, exactly as the [enterprise agent](license.md) does.

A missing Secret, a document that does not verify, one whose grace window has
closed or one that does not carry the feature all have the same outcome: the
operator logs the reason and exits before any controller starts, the agent
controller included, and Kubernetes restarts it until a licence that admits it
is there. The Secret is read again every five minutes
(`LICENSE_REFRESH_SECONDS`, thirty seconds at the least), so a licence that is
replaced, withdrawn or stops carrying the feature makes a running operator
stand down the same way and come back on what is there now, without anybody
restarting it. A read the API server does not answer is not a verdict: the
operator logs it and asks again at the next interval, and stands down only
after five unanswered reads in a row. Agents already deployed keep running;
nothing reconciles them until the licence is back.

### Expiry and grace

A licence past the date written in it keeps the operator reconciling for
**14 days** more, the same grace window the [agent grants](license.md#expiry-and-grace),
and a warning naming the end of that window is logged every time the Secret is
read. The operator stands down when the window closes, the day the agents it
manages lose their enterprise features, never two weeks before them.

### Revocation

The same Secret can carry the revocation list, the portal's offline bundle,
under the key `revocations` (chart value `license.revocationsKey`,
`LICENSE_REVOCATIONS_KEY` on the Deployment). A licence that a list signed by
the issuer names is refused, the one in the Secret and a renewal taken from an
agent alike, so the operator stops as it does without a licence. Only lists
carrying the issuer's two signatures count, as on the
[agent](license.md#revocation); entries nobody signed withdraw nothing, and a
key that is absent or empty revokes nothing.

### Renewal from the agents

An enterprise agent enrolled with the portal receives its renewed licence on
its own. On every read of the licence the operator asks the enterprise agents
it manages, pod by pod, for the document each runs on
(`GET /api/v1/license/document`, with the same token as its other agent
calls). It verifies both signatures itself and keeps a document only when it
is issued to the same organisation as the licence held, carries the
`kubernetes-operator` feature and runs strictly later than both the
customer's Secret and any renewal already kept: a renewal never downgrades.
It writes that document into a Secret of its own, `ebpfsentinel-license-renewed`
(`LICENSE_RENEWED_SECRET`), under the same key as the customer's Secret,
labelled `ebpfsentinel.io/license-renewal: "true"` and owned by nothing. The
customer's Secret is never written.

The operator then holds the later of the two licences, so writing a renewal
changes the licence it runs on, and it stands down and comes back on it.
Agents in the operator's namespace that name the customer's Secret in their
`EnterpriseSettings` mount the renewed Secret in its place. Agents elsewhere
keep the Secret they name: an enrolled agent renews itself anyway. A licence
installed in the customer's Secret that runs later than the renewal wins
back, and the grace window stays the same whichever Secret the licence came
from.

Every agent resource says which case applies in its `LicenseRenewal`
condition:

| Reason | Status | Meaning |
|---|---|---|
| `RenewedFromAgents` | True | the operator runs on a renewal it took from its agents; the message names the Secret and the date |
| `CustomerSecret` | True | the operator runs on the customer's Secret and an agent answers, so the next renewal is taken over; also the reason before the agents were first asked |
| `ManualRenewalNeeded` | False | renewal from agents is turned off, or no agent answered with a licence because none is enrolled with the portal or the cluster is air-gapped |

The chart value `license.renewFromAgents: false` (`LICENSE_RENEW_FROM_AGENTS=false`
on the operator) turns it off: the renewed Secret is then neither read nor
written.

On an air-gapped cluster, or with renewal turned off, install the renewed
licence by hand, in the customer's Secret, before the grace window closes:

```bash
kubectl -n ebpfsentinel create secret generic ebpfsentinel-license \
    --from-file=license=license.key --dry-run=client -o yaml | kubectl apply -f -
```

The operator reads it within one refresh period and the agents follow.

### Licensed agents

A licence's `max_agents` is a subscription term: the agent reports it at
`GET /api/v1/license` and the portal counts it, and no agent refuses to run
past it. The operator reports it the same way. Every agent resource carries a
`Licensed` condition judging the agents scheduled by every `EbpfSentinelAgent`
resource the operator watches together, never one resource alone, so an
estate split across namespaces is counted whole:

| Reason | Status | Meaning |
|---|---|---|
| `WithinLicensedAgents` | True | the estate schedules no more agents than the licence names; the message gives both numbers |
| `AgentsExceedLicense` | False | the estate schedules more; the message gives the total, the ceiling and the share of this resource |
| `EstateUncounted` | Unknown | the other agent resources could not be read, so the estate was not judged |

A licence naming no ceiling (`max_agents` of 0) carries no `Licensed`
condition on the agent resource. Nothing is withheld either way: the DaemonSet
is rendered and rolled out whatever the condition says.

## How a policy reaches an agent

The agent's configuration document is its only complete configuration channel and
its REST API is a narrow per-item overlay, so the operator does not push policies
over REST. It reads every policy resource whose `spec.target` selects an agent,
folds them into one document, writes that document into a Secret named
`<agent>-config` and mounts it at `/etc/ebpfsentinel/config.yaml`.

A target selects agent resources in one of three ways: `all: true`, a list of
`names`, or a Kubernetes label selector. The selector reads both
`spec.target.labelSelector.matchLabels` and
`spec.target.labelSelector.matchExpressions`, with the operators `In`, `NotIn`,
`Exists` and `DoesNotExist`, and an agent is selected only when every label and
every expression holds. As in Kubernetes, `NotIn` matches an agent that carries
no such label. The same selection decides the rendered document, the policy's
status and the admission check for conflicting policies.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: FirewallPolicy
metadata:
  name: edge-only
spec:
  target:
    labelSelector:
      matchLabels:
        tier: edge
      matchExpressions:
        - key: environment
          operator: NotIn
          values: [staging]
```

The document goes into a Secret rather than a ConfigMap because the agent's own
format takes API keys, the API-key salt, SMTP and feed credentials and
object-store keys as literal values. No policy carries a credential inline: each
names a Secret, and the operator either resolves the value into the document or
mounts the file at `/etc/ebpfsentinel/secrets/<secret>/<key>`, read-only and
unreadable by the group.

A checksum of the rendered document is annotated on the pod template, so editing
a policy rolls the DaemonSet. Each running agent is additionally asked to reload,
and that ask is best effort: a pod that refuses is logged and the reconcile
carries on, because the rollout the checksum triggers applies the document
anyway. An enterprise agent takes the reload on `POST /api/v1/config/reload`, as
on SIGHUP or a change to its file, and applies the community sections of the
document at once; its enterprise sections (tenants, SIEM, federation and the
rest) are read at startup only, so for an enterprise policy the rollout is what
makes it land.

## What the operator says on a resource

Every policy resource carries a `Ready` condition, saying whether every agent
it selects runs it, and a `Conflicted` condition naming each value an agent
dropped in favour of another resource's. `Ready` is `True` only when each
selected agent's document carries the resource at its current generation
(the agent lists it in `status.appliedPolicies` as `Kind/name@generation`),
the agent itself is `Ready` and its `ConfigDrift` is not `True`. Otherwise the
reason says what is left: `RenderPending` while an agent still carries an
earlier generation, the agent's own reason (`NoNodeScheduled`,
`RolloutInProgress`) while its pods are not ready, `ConfigDrift` when one runs
another document; the message names each agent and what it said. `Synced`
says the resource is in every document, whatever the pods run. A change to an
agent resource asks every policy in its namespace to look again, so the
condition follows a rollout as it finishes. An agent resource carries the
same two, about its rollout and about the policies it folded in, and a
`ConfigDrift` condition saying whether every agent runs the configuration
document the operator rendered: `False` when all do, `True` when one runs
another document or had its policy changed through its own API, `Unknown`
when an agent did not say. Each node's answer is under
`status.agentStatuses[].config`, as `state` (`InSync`, `Drifted` or
`Unknown`) and a one-sentence `reason`. What each case means and what to do
about it is in
[Rolling an upgrade out](../../operations/upgrade-rollout.md#what-drift-means).

Beside the conditions, the operator files Kubernetes events on the resource
itself, where `kubectl describe` already looks. A condition says where the
resource stands; an event keeps the order in which it got there. An event is
filed on a change and not on every pass, read off the status the resource
carried before the pass, so a restart or a new leader does not repeat them.

| Reason | Type | When |
|---|---|---|
| `Accepted` | Normal | a new generation of the resource was read and acted on |
| `Programmed` | Normal | every agent the resource selects now runs its current generation: carried in the document, the agent `Ready` and not drifted |
| `Degraded` | Warning | the resource was running everywhere and no longer is; the note carries the `Ready` reason and message |
| `Unselected` | Warning | no agent in the namespace selects the resource |
| `Refused` | Warning | a value the resource sets was dropped for another resource's; the note names both and which one runs |
| `Released` | Normal | an agent resource being deleted had its DaemonSet removed and, with `config.bpfToken.pinLinksOnNode`, its hooks taken off every node, a `TenantPolicy` being deleted had its tenant resumed, or a resource of a kind the licence no longer carries had the operator's finalizers taken off, and is free to go |
| `HooksLeft` | Warning | an agent resource being deleted ran out of its 240 seconds before every node took the agent's hooks off; the resource is released anyway, and the note says to run `ebpfsentinel-agent uninstall` as root on a node whose cleanup pod did not finish |
| `PoliciesSkipped` | Warning | an agent resource left policies out because their engine is set to `false` under `spec.features`, or because it names no `spec.enterprisePort` and so runs the OSS edition, which reads no enterprise kind, or the list of them changed; each such policy's `Ready` reason is `EngineDisabled` or `EditionMismatch` |
| `FieldsIgnored` | Warning | the resource sets a field the agent no longer reads; the note names them and the `FieldsIgnored` condition stays `True` while they are set |
| `ReconcileFailed` | Warning | a pass failed and will be retried, after 5 seconds and then twice as long each time up to 5 minutes; repeats fold into one event series |
| `NotLicensed` | Warning | an enterprise kind the licence does not carry, or a block the resource sets that the licence lacks the feature for; the note names each block and its feature, and the `Licensed` condition stays `False` while they are set |
| `Drifted` | Warning | an agent resource's `ConfigDrift` condition turned `True`; the note names the nodes and why |
| `ActRefused` | Warning | an agent refused to suspend or resume a `TenantPolicy`'s tenant, or to start the capture a `PacketCapture`'s `manual` block asks for; the note names each pod and its answer, and the `ActApplied` condition stays `False` until every agent takes it |

```bash
kubectl describe firewallpolicy edge-baseline
kubectl get events --field-selector involvedObject.name=edge-baseline
```

### A block the licence leaves out

Some kinds no licence gates still carry blocks the agent reads only under a
licence feature. Under a licence without it the agent would pass over the
block, so the operator leaves the block out of the configuration document it
renders and says so on the resource: a `Licensed` condition, `False` with
reason `NotLicensed`, names each block with the feature in brackets, and a
`NotLicensed` event is filed when that list changes.

| Kind | Block | Feature |
|---|---|---|
| `DLPPolicy` | `patterns[custom]`, `tlsProxy`, `l7Advanced` | `advanced-dlp` |
| `DLPPolicy` | `extendedTls` | `advanced-dlp` and `tls-intelligence` |
| `EnterpriseSettings` | `intel` | `threat-intel-platforms` |
| `EnterpriseSettings` | `sigma` | `sigma-rules` |
| `EnterpriseSettings` | `extendedL7` | `extended-l7-protocols` |
| `EnterpriseSettings` | `content`, `hostRules`, `fileWatch` | `content-channel` |
| `EnterpriseSettings` | `tamperProtection` | `tamper-protection` |
| `EnterpriseSettings` | `firewallTiers` | `fleet-management`, and `multi-tenancy` for a `provider` tier |

Everything a block holds is left out with it, and is what the feature sells.
Each field is typed in the [CRD reference](../../api-reference/operator-crds.md):

| Block | Fields |
|---|---|
| `tlsProxy` | `tlsProxy.enabled`, `tlsProxy.caSecretRef`, `tlsProxy.listenPort`, `tlsProxy.bypassDomains`, `tlsProxy.bypassIps`, `tlsProxy.redirect` |
| `l7Advanced` | `l7Advanced.deepInspectRuleIds`, `l7Advanced.customInspectPatterns`, `l7Advanced.tlsPlaintextWorkloads`, `l7Advanced.blockSource` |
| `extendedTls` | `extendedTls.enabled`, `extendedTls.scanIntervalSeconds`, `extendedTls.excludePaths`, `extendedTls.goTls`, `extendedTls.boringsslStatic`, `extendedTls.gnutls`, `extendedTls.nss`, `extendedTls.mbedtls`, `extendedTls.wolfssl`, `extendedTls.s2nTls`, `extendedTls.ktls`, `extendedTls.javaJsse` |
| `intel` | `intel.enabled`, `intel.misp`, `intel.taxii` |
| `sigma` | `sigma.enabled`, `sigma.rules`, `sigma.maxRefusedShare` |
| `extendedL7` | `extendedL7.enabled`, `extendedL7.rules` |
| `content` | `content.enabled`, `content.intervalSeconds` |
| `hostRules` | `hostRules.profiles`, `hostRules.tenants`, `hostRules.exceptions`, `hostRules.exclude`, `hostRules.overrides` |
| `fileWatch` | `fileWatch.profiles`, `fileWatch.exclude`, `fileWatch.refuseWrites`, `fileWatch.expectedBaselinesSecretRef` |
| `tamperProtection` | `tamperProtection.protectedFiles`, `tamperProtection.protectedDirectories`, `tamperProtection.stopKeys` |
| `firewallTiers` | `firewallTiers.name`, `firewallTiers.ownerRole`, `firewallTiers.end` |

`firewallTiers` is named on the condition and still written, because the
agent decides on it itself: without `fleet-management` the firewall rules are
evaluated as one list, and a `provider` tier without `multi-tenancy` keeps the
agent from starting rather than run the provider's rules in an order nobody
agreed to. A licence that gains or loses one of these features restarts the
operator, so the condition always follows the licence installed.

```bash
kubectl get dlppolicy sample-dlp -o jsonpath='{.status.conditions[?(@.type=="Licensed")].message}'
```

`patterns[custom]` is every entry of `DLPPolicy.spec.patterns` the agent
does not ship: an id outside its built-in list, or a built-in id with another
expression. The agent reads those under `advanced-dlp` alone, so without it
the operator leaves them out entry by entry and names `spec.patterns[custom]`
on the condition, while the patterns the agent ships, written with their id
and expression unchanged, still reach the agents under any licence. A pattern
written `enabled: false` is rendered nowhere and asks for nothing.

### Which tag an agent runs

`spec.image.tag` left empty is the release this operator was built with, never
`latest`: the enterprise release for a repository whose last path segment
starts with `ebpfsentinel-enterprise`, the agent release for any other. The
warden image follows the same rule, so upgrading the operator moves agents
naming no tag to its release.

### Running a second tag on some nodes

`spec.image.canary` on an agent resource pins another tag to named nodes,
ahead of `spec.image.tag` or behind it:

```yaml
spec:
  image:
    tag: "1.3.0"
    canary:
      tag: "1.4.0"
      nodes: [edge-01]
```

The operator runs those nodes from a DaemonSet of their own,
`<name>-agent-canary`, with the same pod template and the canary's tag, and
keeps them off the main DaemonSet. A node named that the agent is not
scheduled on runs nothing more than it did; a canary with no node or no tag is
no canary, and the canary DaemonSet is removed. Each node's
`status.agentStatuses[]` entry carries the `version` its agent reports, so the
two tracks can be read side by side. This is the field the dashboard writes
when it rolls a release out; see
[Rolling an upgrade out](../../operations/upgrade-rollout.md).

### What each node agent sees of its pods

A node agent sees the links its chain is attached to and nothing else, so a
pod on the host network, a link kind the attach mode leaves alone or traffic
wrapped in a tunnel on the uplink is something the agent on that node does
not see. Each agent judges this per pod and serves the verdict at
[`GET /api/v1/ebpf/coverage`](../../api-reference/rest-api.md#get-apiv1ebpfcoverage);
the operator reads it on every status poll and writes a summary per node
under `status.agentStatuses[].coverage` on the agent resource:

| Field | Meaning |
|---|---|
| `uncovered` | pods on the node the agent sees in no traffic class |
| `partial` | pods seen in some classes and not in others |
| `full` | pods seen in every class the agent judges |
| `gaps` | up to twenty pods that are not fully seen, as `namespace/name: class (gap), ...` |

The block is absent, rather than zeroed, for a node whose agent answered no
inventory: an agent running outside Kubernetes, or one that did not answer
the poll. Loopback is never seen by a node agent, since it does not leave
the pod, so it is listed as a gap without lowering a pod below `full`.

```bash
kubectl get ebpfsentinelagent agent -o jsonpath='{.status.agentStatuses[*].coverage}'
```

The dashboard's **Pod coverage** screen, under the fleet section, reads the
same verdicts from every agent of the tenant: the pods nothing is seen of
first, the namespaces ranked by their worst pod, the traffic class not seen
and the agent's reason beside it, and the nodes that did not answer named
so the counts are read against them.

## Resources

| Group | Kinds |
|-------|-------|
| The agent itself | `EbpfSentinelAgent` |
| Open source policies | 21 kinds: `AlertPolicy`, `AliasSet`, `ConnectionTrackingConfig`, `DDoSProtection`, `DLPPolicy`, `DNSPolicy`, `FirewallPolicy`, `GeoIPConfig`, `IDSPolicy`, `IPSPolicy`, `InterfaceGroup`, `L7FirewallPolicy`, `LoadBalancerConfig`, `NATPolicy`, `PacketCapture`, `QoSPolicy`, `RateLimitPolicy`, `ResponsePolicy`, `RoutingPolicy`, `ThreatIntelFeed`, `ZonePolicy` |
| Enterprise policies | 15 kinds: `AISecurityPolicy`, `AirGapBundle`, `AnalyticsConfig`, `BehavioralDetection`, `ComplianceReport`, `EnterpriseSettings`, `FederationPolicy`, `FleetConfig`, `ForensicsPolicy`, `HACluster`, `MLDetection`, `RBACConfig`, `SIEMExport`, `TLSIntelligence`, `TenantPolicy` |

One example per kind ships with every release as
`ebpfsentinel-operator-samples.tar.gz`, signed with the rest of the release
(see [Installing](#installing)).

Each enterprise kind is watched only when the licence carries the feature it
needs, so a kind the licence does not admit is left unreconciled rather than
half-applied, and no chart value can turn one on. `EnterpriseSettings` is the one exception: it is where
the licence is named, so it is reconciled without a feature check.

## Installing

The chart is published with every release, next to the agent's, and carries the
release version:

```bash
kubectl create namespace ebpfsentinel
kubectl -n ebpfsentinel create secret generic ebpfsentinel-license \
    --from-file=license=license.key
kubectl -n ebpfsentinel create secret generic ebpfsentinel-api \
    --from-literal=operator-key="$(openssl rand -hex 32)"
helm install ebpfsentinel-operator oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-operator \
    --namespace ebpfsentinel --version <version> \
    --set license.existingSecret=ebpfsentinel-license
```

Two Secrets, each read under one key name everywhere on this page:

| Secret | Key | Read by |
|--------|-----|---------|
| `ebpfsentinel-license` | `license` | the operator (chart values `license.existingSecret`, `license.secretKey`), and the enterprise agents through `EnterpriseSettings.spec.licenseSecretRef` |
| `ebpfsentinel-api` | `operator-key` | the operator, as the credential it presents to every agent (chart values `agentAuth.secretName`, `agentAuth.secretKey`), and each agent, which lists it under `config.auth.apiKeys` |

Releases are listed on the
[releases page](https://github.com/ebpfsentinel/ebpfsentinel-release/releases).

The chart configures the operator and nothing about an agent: every agent-side
setting, open source and enterprise alike, is a custom resource.

Chart values the rest of this page does not name:

| Value | Default | What it does |
|---|---|---|
| `installCRDs` | `true` | Installs the custom resource definitions with the chart. They carry `helm.sh/resource-policy: keep`, so turning this off or uninstalling deletes none of them nor any resource of their kind; `false` when the definitions are applied separately (`config/crd/crds.yaml` of the release), server-side: `kubectl apply --server-side -f crds.yaml`. A client-side apply keeps a last applied copy in an annotation the API server caps at 256 KiB, and the agent's definition comes close; an Argo CD Application installing the chart sets the sync option `ServerSideApply=true` for the same reason. |
| `agentAuth.token` | `""` | The agent credential inline, used only when `agentAuth.secretName` is empty. It lands in the pod specification in clear; for a trial, never in production. |
| `healthPort` | `8081` | Port the operator serves `/healthz`, `/readyz` and `/metrics` on, and the Service and probes point at. |
| `webhook.port` | `9443` | Port the admission webhook listens on inside the pod. |
| `webhook.tls.validityDays` | `365` | Validity of the certificate and authority the chart issues for the webhook. The pair is reused on every upgrade until two thirds of its validity have passed, a mark the chart keeps on its Secret as `ebpfsentinel.io/renew-after`; the first upgrade after that issues a new one, as does deleting the Secret. |
| `podSecurityContext.runAsGroup` | `65532` | Primary group of the operator process, distroless `nonroot`, numeric beside `runAsUser` so the kubelet can check it. |

The agents the operator deploys need Linux 6.18 or later with BTF on every
node they run on, and refuse to start below it. The executables allowed to
reach the network and the kernel route of the write refusal also need the BPF
LSM active at boot, the `lsm=` kernel parameter listing `bpf`, which a kernel
version does not tell. `kubectl get nodes -o wide` shows each node's kernel,
and `ebpfsentinel-agent ebpf host-check`, run on a node of each pool, answers
for the BPF LSM. The chart prints both after an install. See
[Prerequisites](../../getting-started/prerequisites.md).

### Deploying an agent

An `EbpfSentinelAgent` becomes a DaemonSet on every node it tolerates. The
agent binds its API to loopback unless told otherwise, where neither the
kubelet's probes nor the operator reach it, so `config.bindAddress` is
`0.0.0.0`. On a loopback bind in plain HTTP the kubelet probes through the
agent's own command in the container (`ebpfsentinel-agent health --probe live`
or `ready`), since its HTTP probes cannot reach the pod's loopback. A non-loopback address is refused at admission unless the API key
is required (`config.auth`) and the reader says either that the API carries
TLS (`config.serverTls`) or that it does not (`allowPlaintextApi: true`). The
kubelet probes `/healthz` and `/readyz` in TLS when `config.serverTls` is on
and over plain HTTP otherwise; the enterprise listener is probed in TLS when
`EnterpriseSettings` sets `api.tlsSecretRef`. The agent below serves plain HTTP on the node's address, so the
operator's key travels readable on the node network: turning `serverTls` on
with a `secretRef` to a certificate Secret closes that.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  image:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel
    tag: "<version>"
  wardenImage:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel-warden
    tag: "<version>"
  interfaces:
    - eth0
  tolerations:
    - operator: Exists
  config:
    bindAddress: 0.0.0.0
    allowPlaintextApi: true
    auth:
      enabled: true
      apiKeys:
        - name: operator
          role: operator
          secretRef:
            name: ebpfsentinel-api
            key: operator-key
```

`interfaces` names the node interfaces the programs attach to, `eth0` when
the field is left out. `kubectl -n ebpfsentinel get ebpfsentinelagent default`
shows whether the agent is ready and on how many nodes once applied.

### The agent's certificate

Every pod of the DaemonSet serves the same certificate, from the Secret
`config.serverTls.secretRef` names (the enterprise listener: the one
`EnterpriseSettings` names in `api.tlsSecretRef`). The operator dials each pod
at its own address but checks the certificate against one name every pod
shares, so the certificate carries no pod address. That name is
`spec.tls.serverName`, and `<agent>.<namespace>.svc` when the field is left
out: `default.ebpfsentinel.svc` for the agent above. The certificate must carry
it as a DNS subject alternative name, and chain to the authority
`spec.tls.caSecretRef` names (key `spec.tls.caKey`, `ca.crt` by default). The
name is only checked, never looked up, so no Service of that name has to
exist. `spec.tls.insecureSkipVerify` skips the check altogether and is for
development only.

cert-manager issues such a certificate from a CA `Issuer` and writes `ca.crt`
beside `tls.crt` and `tls.key`, so one Secret serves both the agent and the
operator's trust:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: ebpfsentinel-server-tls
  namespace: ebpfsentinel
spec:
  secretName: ebpfsentinel-server-tls
  dnsNames:
    - default.ebpfsentinel.svc
  usages:
    - server auth
    - digital signature
  privateKey:
    algorithm: ECDSA
    size: 256
    rotationPolicy: Always
  issuerRef:
    kind: Issuer
    name: ebpfsentinel-ca
```

```yaml
spec:
  config:
    serverTls:
      enabled: true
      secretRef: ebpfsentinel-server-tls
  tls:
    caSecretRef: ebpfsentinel-server-tls
    caKey: ca.crt
```

The agent reads its listener settings once, at startup, so a document that
turns TLS on or off reaches a pod only when the pod restarts. The operator
stamps the scheme a pod template carries in the annotation
`ebpfsentinel.io/listener-tls`, beside `ebpfsentinel.io/config-checksum`, and
dials every pod in the scheme its own template recorded: during a rollout, the
pods still on the previous template are reached as they still answer.

### Engine switches

`spec.features` holds one switch per engine, and each takes one of three
states. Left unset, the engine starts in its default state below, and a
policy of the kind that configures it is grafted into the rendered document
and can turn it on. Set to `true`, the engine starts on before any policy is
grafted. Set to `false`, the engine stays off whatever a policy says: the operator leaves
every policy of that kind out of the agent's document, files a
`PoliciesSkipped` event and condition on the agent resource naming them, and
gives each such policy a `Ready` condition with the reason `EngineDisabled`.

| Switch | Unset | Policy kind it gates |
|---|---|---|
| `features.firewall` | on | `FirewallPolicy` |
| `features.ids` | on | `IDSPolicy` |
| `features.ips` | on | `IPSPolicy` |
| `features.dns` | on | `DNSPolicy` |
| `features.threatintel` | on | `ThreatIntelFeed` |
| `features.audit` | on | none: the audit trail has no policy kind |
| `features.alerting` | on | `AlertPolicy` |
| `features.dlp` | off | `DLPPolicy` |
| `features.ratelimit` | off | `RateLimitPolicy` |
| `features.ddos` | off | `DDoSProtection` |
| `features.loadbalancer` | off | `LoadBalancerConfig` |
| `features.conntrack` | off | `ConnectionTrackingConfig` |
| `features.l7` | off | `L7FirewallPolicy` |
| `features.nat` | off | `NATPolicy` |
| `features.qos` | off | `QoSPolicy` |
| `features.zones` | off | `ZonePolicy` |
| `features.routing` | off | `RoutingPolicy` |
| `features.geoip` | off | `GeoIPConfig` |
| `features.autoResponse` | off | `ResponsePolicy` |
| `features.autoCapture` | off | `PacketCapture` |

```yaml
spec:
  features:
    dlp: false      # DLPPolicy resources are left out and marked EngineDisabled
    ddos: true      # DDoS mitigation starts on before any DDoSProtection is grafted
```

### Enterprise agents

The enterprise agent is the same resource on the enterprise images, with
`enterprisePort` set: the operator then passes the port to the agent, binds
the enterprise listener to `config.bindAddress`, and points the probes and
its own calls at that port instead of `httpPort`. `8444` is the port the
enterprise agent uses everywhere else. The operator lists the tenants of an
agent only with a key that carries the `admin` role, and the enterprise image
holds more in memory than the open source one:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  image:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel-enterprise
    tag: "<version>"
  wardenImage:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-warden
    tag: "<version>"
  enterprisePort: 8444
  interfaces:
    - eth0
  tolerations:
    - operator: Exists
  config:
    bindAddress: 0.0.0.0
    allowPlaintextApi: true
    auth:
      enabled: true
      apiKeys:
        - name: operator
          role: admin
          secretRef:
            name: ebpfsentinel-api
            key: operator-key
  resources:
    requests:
      memory: 384Mi
    limits:
      memory: 640Mi
---
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  target:
    all: true
  licenseSecretRef:
    name: ebpfsentinel-license
    key: license
```

`EnterpriseSettings` names the licence the agents load, from the Secret
created above, in the namespace of the agents it targets. Every other
enterprise kind is reconciled only when the operator's licence carries its
feature.

The FIPS edition is the same resource with `image.repository` set to
`ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-fips`, built from the same
commit and carrying the same tag; its TLS uses the AWS-LC FIPS module
([FIPS 140-3 module](critical-controls.md#fips-140-3-module)), and it is sold under the licence feature
`fips-module`. The warden opens no TLS connection, so `wardenImage` stays the
standard one.

### The samples

One example per kind, the agent above with every section filled in, ships
as a release asset next to the checksums it is listed in:

```bash
REL=<release>
BASE=https://github.com/ebpfsentinel/ebpfsentinel-release/releases/download/v$REL
curl -fsSLO "$BASE/ebpfsentinel-operator-samples.tar.gz"
curl -fsSLO "$BASE/operator-SHA256SUMS"
curl -fsSLO "$BASE/operator-SHA256SUMS.sig"
curl -fsSLO "$BASE/operator-SHA256SUMS.crt"
cosign verify-blob \
    --certificate operator-SHA256SUMS.crt \
    --signature operator-SHA256SUMS.sig \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/ebpfsentinel/ebpfsentinel-release/\.github/workflows/sign-blob\.yml@refs/tags/v.*$' \
    --certificate-github-workflow-repository ebpfsentinel/ebpfsentinel-release \
    operator-SHA256SUMS
sha256sum --ignore-missing -c operator-SHA256SUMS
tar xzf ebpfsentinel-operator-samples.tar.gz
```

`ebpfsentinel-operator-samples/agent.yaml` is the agent, `oss/` holds one
resource per open source kind and `enterprise/` one per enterprise kind.
They describe one estate rather than unrelated documents: read each before
applying it, since addresses, interfaces and namespaces are examples.

### Reconciling some namespaces only

By default the operator reconciles across the cluster under a ClusterRole,
which lets it read every Secret in the cluster. `watchNamespaces` narrows it:

```bash
helm install ebpfsentinel-operator oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-operator \
    --namespace ebpfsentinel --version <version> \
    --set license.existingSecret=ebpfsentinel-license \
    --set 'watchNamespaces={ebpfsentinel,edge}'
```

The operator then watches those namespaces and no other, and the chart grants
it a Role in each instead of the ClusterRole, plus one Role in its own
namespace that reads the licence Secret and the agent token Secret by name and
nothing beside them. A resource in any other namespace is left alone. Each
namespace listed must exist before the chart is installed.

Narrowed, the operator holds no cluster grant to hand on, so an agent whose
Kubernetes settings read across the cluster - the pod enricher,
`networkPolicy` in `observe` or `enforce`, `clusterIp` - reports
`ClusterReads` False with the name of the `ClusterRole` it could not write,
which an administrator then grants out of band.

### Refused at admission

A resource's own schema refuses what it can see in one object. The chart
also registers a validating admission webhook, served by every operator
replica, which refuses at `kubectl apply` what needs the rest of the cluster
to be known, rather than leaving it to a condition on the resource's status:

- an enterprise kind the licence does not cover, naming the feature it needs;
- a Secret a policy names that does not exist, or that has no key by the
  name the policy reads;
- a value another policy of the same kind already sets differently on some
  of the same agents, naming that policy;
- a `TenantPolicy` id another `TenantPolicy`, created before it, already
  holds on some of the same agents, naming that policy;
- a `LoadBalancerConfig` address pool that overlaps a pool of another policy,
  or takes a name another one already uses.

A refusal names every reason at once. When the webhook could not read what
it needed, a Secret or the policies beside the incoming one, it admits the
resource with a warning saying so, and the reconciler reports the outcome on
the resource as it always has. A delete is never sent to the webhook, so a
resource can always be taken away, whatever else is wrong with it.

`webhook.failurePolicy` decides what the API server does when no replica
answers within `webhook.timeoutSeconds`. It is `Ignore` by default: every
check made at admission is made again by the reconciler, so an unreachable
operator delays a refusal instead of stopping every change to a policy.
`Fail` makes the webhook a gate, at the price of refusing every create and
update of a policy resource while the operator is down.

The chart issues the serving certificate and its authority itself, keeps them
in the Secret `<release>-webhook-tls` and reuses them on every upgrade;
deleting that Secret and upgrading issues a new pair, and the pods roll to
read it. The chart finds that Secret again with a Helm `lookup`, which a
GitOps controller rendering the chart without cluster access (Argo CD, or
`helm template` in a pipeline) never answers: there the chart issues a new pair
on every render and the operator rolls on every sync. Such an install names
where the certificate comes from instead, one of:

- `webhook.tls.certManager.enabled=true`: the chart writes a cert-manager
  `Certificate` for the webhook Service, signed by
  `webhook.tls.certManager.issuerRef` or, left without a name, by a
  self-signed `Issuer` it writes beside it, and the cert-manager CA injector
  fills the webhook's `caBundle`. Needs cert-manager and its cainjector.
- `webhook.tls.existingSecret` and `webhook.tls.caBundle`: a
  `kubernetes.io/tls` Secret issued elsewhere and the authority that signed
  it.

The operator reads the mounted certificate again every minute and serves a
renewed one without a restart. With `watchNamespaces` set, the webhook is
registered for those namespaces only. `webhook.enabled=false` removes it.

### Stopping the agents only in order

With `tamperProtection.enabled` and a licence carrying `tamper-protection`,
the operator writes a `ValidatingAdmissionPolicy` (or, with
`tamperProtection.engine: kyverno`, a Kyverno `ClusterPolicy`) that refuses the ways of
stopping the agents a cluster administrator has without touching a node:
deleting an agent `DaemonSet`, its configuration Secret, its `ServiceAccount`
or its `EbpfSentinelAgent`, narrowing where it runs, changing the image,
placement or features of the `EbpfSentinelAgent`, scaling the operator to
zero, deleting the operator or the namespaces holding them. Only the service
accounts named in `tamperProtection.allowedServiceAccounts` get through. A
`DaemonSet` that disappears anyway is written again and reported, and a node
that loses its agent pod while nobody drains it is raised. Under a licence
without `tamper-protection` the operator writes neither engine's policy and
removes the one it wrote before, logging that nothing is refused.
[Tamper protection on Kubernetes](tamper-protection.md#on-kubernetes)
describes each refusal, the Kyverno variant and what it does not cover.

A protected agent is stopped on one node by a signed document listed under
`spec.stoppedNodes` of its `EbpfSentinelAgent` (`node`, `nonce`, `envelope`).
The operator verifies it against the stop keys named in
`EnterpriseSettings.spec.tamperProtection.stopKeys` (each an `issuer`,
`dashboard` or `break-glass`, and the Secrets holding its two public halves),
hands it to the agent on that node and, once admitted, records it under
`status.stoppedNodes` and keeps the `DaemonSet` off that node until the entry
is removed. An entry that does not verify or that the agent refuses is taken
back out with an `AgentStopRefused` event. The console writes these entries
itself, so its service account belongs in
`tamperProtection.allowedServiceAccounts`;
[Stopping one node's agent](tamper-protection.md#stopping-one-nodes-agent)
gives the details.

### A configuration signed outside the cluster

> **Edition: Critical** | **License Feature: `signed-config`**

An estate that wants every configuration an agent runs signed by a key it
holds sets `spec.signedConfig` on the `EbpfSentinelAgent`: the document, the
signature file `config sign` wrote for it, and where the agent reads the
public keys it verifies the pair with. The operator never signs and holds no
signing key. It applies the document verbatim, byte for byte, with the
signature beside it in the agent's configuration Secret, mounts the keys at
`/etc/ebpfsentinel-trust` and passes `--config-trust /etc/ebpfsentinel-trust`
to the agent and to the `warden-policy` init container, which both load the
document and so both verify it, at start and on every reload.

While `signedConfig` is set the operator renders nothing itself: `config`
and every policy targeting the agent are left out, and the agent's
`status.appliedPolicies` stays empty. A licence without `signed-config`, a
resource naming no `enterprisePort`, an empty document or signature, or a
`trust` naming neither or both of `configMapName` and `secretName` turns the
agent `Ready=False` with reason `RenderFailed` and the reason in the message;
the pods keep the document they run, and the operator never falls back to a
document of its own. Since nothing is rendered, the signed file names every
path it reads, the licence included, and the files behind them reach the pod
through `extraVolumes` and `extraVolumeMounts`.

Sign in the pipeline that holds the private key, and commit the resource it
produces; GitOps then syncs it like any other manifest:

```bash
ebpfsentinel-enterprise-agent config sign --config config.yaml --key signing-key.pem
kubectl -n ebpfsentinel create configmap ebpfsentinel-config-trust \
  --from-file=signing-key.pub --dry-run=client -o yaml > config-trust.yaml
yq '.spec.signedConfig.config = load_str("config.yaml") |
    .spec.signedConfig.signature = load_str("config.yaml.sig")' \
  agent.yaml > signed-agent.yaml
git add config-trust.yaml signed-agent.yaml
```

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  image:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel-enterprise
    tag: "<version>"
  wardenImage:
    repository: ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-warden
    tag: "<version>"
  enterprisePort: 8444
  signedConfig:
    config: |
      agent:
        bind_address: 0.0.0.0
      enterprise:
        license_path: /etc/ebpfsentinel-license/license.key
    signature: |
      {"format": "ebpfsentinel-config-signature/v1", ...}
    trust:
      configMapName: ebpfsentinel-config-trust
  extraVolumes:
    - name: license
      secret:
        secretName: ebpfsentinel-license
        defaultMode: 0440
  extraVolumeMounts:
    - name: license
      mountPath: /etc/ebpfsentinel-license
      readOnly: true
```

Let a tool write the two strings, as above, rather than pasting them: a
block scalar ending in `|-` drops the last newline, and a document that lost
one byte no longer matches its signature. The agent's
[configuration](../../configuration/overview.md) pages describe every key the
document can carry.

### Keys held in an HSM

With `EnterpriseSettings.spec.keyCustody.pkcs11` (licence feature
`customer-keys`), the agent reaches an HSM through `ebpfsentinel-pkcs11-bridge`.
`spec.pkcs11Bridge` on the `EbpfSentinelAgent` runs it as a sidecar of every
agent pod: `module` is the vendor's PKCS#11 module inside the sidecar,
`tokenLabel` the token holding the keys, and `pinSecretRef` the Secret key
holding the token's user PIN, mounted into the sidecar alone. The image
(`repository` and `tag`, by default
`ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-pkcs11-bridge`) carries no
vendor module; build one that adds it, or mount it with `volumeMounts`. The
bridge answers on a socket in a memory volume only the two containers mount,
and the operator fills `keyCustody.pkcs11.socketPath` with it. A
`keyCustody.pkcs11` with no `socketPath` on an agent that declares no
`pkcs11Bridge` is refused when the configuration is rendered.

```yaml
spec:
  pkcs11Bridge:
    module: /opt/hsm/libpkcs11.so
    tokenLabel: ebpfsentinel
    pinSecretRef:
      name: hsm-pin
      key: pin
```

### Running more than one replica

Replicas elect a leader through a `Lease` in the operator's namespace
(chart value `leaderElection.enabled`, on by default). Only the replica
holding it reconciles, and a standby reports itself as such rather than as
a fault: `/readyz` answers `503` with the body `standby`, `200` with
`leading` on the leader, and `ebpfsentinel_operator_leader` is `0` on a
standby and `1` on the leader. The lease lasts 15 seconds and is renewed
every 5; a standby asks for it every 2, so an unplanned handover takes at
most 17 seconds, and a leader that loses the lease exits and comes back as a
standby rather than carrying on beside its successor.

The leader is also the only replica that grants the VIP speaker role of a
`LoadBalancerConfig` whose `vipAnnounce.role` is `elected`. The speaker it
chose is recorded in a `Lease` named `<policy>-vip-speaker` beside the
policy, so a new leader renews the same speaker instead of choosing again,
and a speaker's 30-second grant outlasts the handover, so a leader failover
leaves the addresses answered. The policy's `status.speaker` says who is
speaking, or that the role is fenced until a lost speaker's grant lapses;
[Elected speaker](../../configuration/loadbalancer.md#elected-speaker) gives
the timings.

The leader alone also gives Services of type `LoadBalancer` an address from
the pools a `LoadBalancerConfig` declares, so no address is handed out twice;
[Services of type LoadBalancer](../../configuration/loadbalancer.md#services-of-type-loadbalancer)
covers pools, annotations, conditions and release. The chart values
`serviceLoadBalancer.enabled` (off by default, so a cluster where another
implementation answers for LoadBalancer Services keeps it) and
`serviceLoadBalancer.claimUnclassed` (off by default) decide which Services
it claims, and the operator's role grants it Services, their status and
EndpointSlices for that purpose.

Every replica serves `/metrics` on its health port, `8081`. What each
series means, the alerts the chart ships on them and the switches that turn
on a `ServiceMonitor`, a `PrometheusRule` and a Grafana dashboard are on
[Monitoring the operator](../../operations/operator-monitoring.md).

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_operator_reconcile_total` | Counter | `controller`, `result` | Reconciliation passes, `result` being `success` or `error` |
| `ebpfsentinel_operator_reconcile_errors_total` | Counter | `controller` | Passes that failed and will be retried |
| `ebpfsentinel_operator_reconcile_duration_seconds` | Histogram | `controller`, `result` | How long a pass took |
| `ebpfsentinel_operator_reconcile_in_flight` | Gauge | `controller` | Passes running now |
| `ebpfsentinel_operator_objects` | Gauge | `kind`, `namespace`, `ready` | Resources of each kind by their `Ready` condition: `true`, `false` or `unknown` |
| `ebpfsentinel_operator_leader` | Gauge | - | 1 on the replica that reconciles, 0 on a standby |
| `ebpfsentinel_operator_vip_elected_policies` | Gauge | `namespace` | Load balancer policies whose speaker the operator elects |
| `ebpfsentinel_operator_vip_speaking_policies` | Gauge | `namespace` | Of those, the ones with an agent answering for their VIPs |
| `ebpfsentinel_operator_vip_speaker_handovers_total` | Counter | `namespace`, `policy` | Times the speaker role went to a different agent |
| `ebpfsentinel_operator_lb_pool_addresses` | Gauge | `namespace` | Addresses in the accepted Service address pools |
| `ebpfsentinel_operator_lb_allocated_addresses` | Gauge | `namespace` | Of those, the ones held by a Service |
| `ebpfsentinel_operator_lb_pending_services` | Gauge | `namespace` | Services of type LoadBalancer claimed and given no address |
| `ebpfsentinel_operator_bgp_sessions` | Gauge | `namespace`, `state` | BGP sessions of the selected agents, by state, `Unknown` for an agent that could not be read |

### BGP announcement

A `LoadBalancerConfig` whose `vipAnnounce` carries a `bgp` block announces
its VIPs over BGP as well as over ARP. The agent drives BIRD 2, a routing
daemon run beside it, rather than speaking BGP itself, and the operator runs
that daemon when the agent resource names its image. No BIRD image is
published under this project's name, so the image is required and has no
default: use the one your estate already trusts.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
spec:
  bgpDaemon:
    repository: registry.example.com/bird
    tag: "2.17"
---
apiVersion: ebpfsentinel.io/v1
kind: LoadBalancerConfig
spec:
  vipAnnounce:
    role: elected
    interface: eth0
    vips:
      - name: web
        address: 192.0.2.10
    bgp:
      localAsn: 64512
      peers:
        - name: tor1
          address: 10.0.0.1
          asn: 64513
          passwordSecretRef:
            name: tor-md5
            key: password
```

With `bgpDaemon` set, each agent pod gains a `bird` container that starts on
a two-line base configuration from the agent's configuration Secret, binds
the BGP port and drops to the agent's user, and shares an `emptyDir` at
`/run/bird` with the agent for the control socket and the configuration the
agent writes. A peer password names a Secret and reaches the agent as a
mounted file, never as a value in the rendered document.

Every 10 seconds the leader reads each selected agent's sessions and writes
them to the policy's `status.bgp`, one row per pod and peer with the state,
since when, and the last error; an agent that could not be read is one row
in state `Unknown` saying why. The status is written only when it changed.
[BGP announcement](../../configuration/loadbalancer.md#bgp-announcement)
covers what the agent asks of BIRD, and
[Bare-Metal Load Balancer](bare-metal-load-balancer.md) puts pools,
announcement and failover together.

### Workload rules by name

A `FirewallPolicy` rule carries a `workload` block, the matchers of the
[workload firewall](../../configuration/workload-firewall.md), and may name
its destinations with `fqdn`; the resolvers whose answers are believed and
the grace kept past each record's TTL sit in `workloadDns` beside the rules.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: FirewallPolicy
spec:
  workloadDns:
    resolvers:
      - 10.96.0.10
    graceSecs: 30
  rules:
    - id: allow-payments-to-psp
      action: allow
      protocol: tcp
      destinationPort:
        start: 443
        end: 443
      workload:
        container: payments
        mode: observe
        fqdn:
          - api.psp.example
          - "*.cdn.psp.example"
```

Every 15 seconds the leader asks each selected agent what such a rule has
resolved and writes the sum to the policy's `status.fqdn`: per rule, how many
names are currently resolved and how many agents were asked and answered, and
per name its state (`Resolved`, `Lapsed` once every address expired,
`NeverResolved` for a pattern nothing matched), the addresses it opens, the
agents opening them and when it was last refreshed. A pattern nothing
resolved is a row of its own, because a rule allowing a name nobody resolves
is usually a typo. "Never resolved" means never on the agents that answered,
which is why both counts are on the row. The status is written only when it
changed, and dropped once the policy no longer names a destination by name.

### Where a layer-7 rule is enforced

An agent refuses some layer-7 denies on the connection's first segment, in
the kernel, before the request reaches the server, and judges every other
rule once it has read the request
([Layer-7 firewall](../l7-firewall.md)). Which rules are which depends on the
whole list the agent holds and on whether its kernel classifier is attached,
so every 30 seconds the leader asks each agent an `L7FirewallPolicy` selects
and writes the answer to the policy's `status.l7Rules`: per enabled rule,
`enforcedAt` (`before_server` when every agent that listed the rule enforces
it there, `after_request` as soon as one does not), how many agents enforce
it before the server, and how many were asked and answered. `enforcedAt` is
absent while no agent has listed the rule, typically before the document
reaches them. The status is written only when it changed, and dropped once
the policy is disabled or holds no enabled rule.

```bash
kubectl get l7firewallpolicy edge-l7 -o jsonpath='{.status.l7Rules}'
```

### Workload rules by pod, namespace and service account

A `workload` block may also name pods by label with `podSelector`, their
namespaces by label with `namespaceSelector`, and the service account they run
as with `serviceAccount`. The selectors reach the agents as written, and each
agent resolves them against the pods of its own node as its pod and namespace
watches report them: a pod created, relabelled or deleted, or a namespace
relabelled, changes what the rule covers within about a second, without the
operator rendering anything or the DaemonSet rolling.

Every 30 seconds the leader counts the running pods each such rule selects
and writes them to the policy's `status.workloads`, one row per rule with
`selectedPods`. A rule selecting no running pod is still accepted, since the
pods it names may be about to arrive, and it sets the condition
`WorkloadsSelected` to `False` with the reason `SelectorMatchesNothing` and
the rule named in the message; `True` says every such rule selects at least
one. Narrowed to a list of namespaces with `watchNamespaces`, the operator
counts only the pods in those namespaces, and since a `Role` cannot grant
read access to namespaces, a rule naming `namespaceSelector` gets no count, a
`reason` on its row, and the condition `Unknown`; the agents still resolve it.
The cluster-wide `ClusterRole` grants `list` on `namespaces` for this.

The fields are spelt the way a `NetworkPolicy` spells them, and the agent's
reference for the matchers states the two places they mean something
different: a selector left out narrows nothing, and `{}` selects every pod.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: FirewallPolicy
metadata:
  name: allow-api
  namespace: payments
spec:
  target:
    all: true
  rules:
    - id: allow-api-to-database
      action: allow
      protocol: tcp
      destination: 10.96.14.7/32
      destinationPort: {start: 5432, end: 5432}
      priority: 45
      workload:
        podSelector:
          matchLabels: {app.kubernetes.io/name: api}
        namespaceSelector:
          matchLabels: {kubernetes.io/metadata.name: payments}
        serviceAccount: api
        mode: enforce
```

```sh
kubectl get firewallpolicy allow-api -o jsonpath='{.status.workloads}'
kubectl get firewallpolicy allow-api \
  -o jsonpath='{.status.conditions[?(@.type=="WorkloadsSelected")]}'
```

### Workload rules by lineage, digest and remote workload

A `workload` block also carries the rest of the
[workload firewall](../../configuration/workload-firewall.md) matchers, each
reaching the agent unchanged:

- `parent` names the executable the task's direct parent runs, and
  `ancestor` an executable any of its ancestors runs, both absolute paths.
  The two are exclusive, and a resource naming both is refused at admission
  ([selecting by what a task was started under](../../configuration/workload-firewall.md#selecting-by-what-a-task-was-started-under)).
- `exeHash` names the executable's bytes rather than its path, as
  `sha256:<64 hex>` or `fsverity-sha256:<64 hex>`
  ([a digest is not forgeable](../../configuration/workload-firewall.md#an-executable-path-is-forgeable-a-digest-is-not)).
- `peer` names the destination by the workload behind it instead of by
  address: `kind` (`host`, `container`, `pod` or `guest`), `container`,
  `podSelector`, `namespaceSelector`, `serviceAccount` or `guest`. It replaces
  `destination`, `destinationAlias` and `fqdn` on the same rule, needs a
  `tcp`, `udp` or `any` protocol, and a `guest` is not combined with a
  container or pod matcher; each of those is refused at admission
  ([destinations by remote workload](../../configuration/workload-firewall.md#destinations-by-remote-workload)).
- `cgroupLabel` names the task by the value of the `user.ebpfsentinel.workload`
  extended attribute on its own cgroup directory, at most 63 bytes. It is read
  in the kernel where the kernel offers `bpf_cgroup_read_xattr` and by the
  agent otherwise; the capability `cgroup_labels` says which, per host
  ([a label on the cgroup](../../configuration/workload-firewall.md#a-label-on-the-cgroup)).

A firewall rule also takes `mode: shadow`, which decides nothing and counts
what the rule would have decided
([shadow mode](../../configuration/firewall.md#shadow-mode)). A shadow rule
carrying a `workload`, a `dscpMark` or a `maxStates` is refused at admission,
since each of those acts on traffic.

```yaml
rules:
  - id: deny-curl-under-nginx
    action: deny
    protocol: tcp
    workload:
      exe: /usr/bin/curl
      ancestor: /usr/sbin/nginx
      mode: enforce
  - id: allow-api-to-ledger
    action: allow
    protocol: tcp
    destinationPort: {start: 8443, end: 8443}
    workload:
      serviceAccount: api
      mode: enforce
      peer:
        kind: pod
        podSelector:
          matchLabels: {app.kubernetes.io/name: ledger}
  - id: watch-legacy-subnet
    action: deny
    destination: 10.250.0.0/16
    mode: shadow
```

An `IDSPolicy` rule takes a `workload` block too, which inspects only the
traffic of the pods, containers, units, cgroups or guest it names
([workload scope](../../configuration/ids.md#workload-scope)). It carries
`unit`, `cgroup`, `container`, `podSelector`, `namespaceSelector`,
`serviceAccount` and `guest`, where a guest is named alone; it is refused at
admission beside `interfaces`, and on a rule carrying a `pattern`, which is
matched where the link a packet crossed is not known.

### The process table

`spec.config.processTable` sets the table of live processes each agent keeps
and the reverse shell, fileless binary and unexpected server descendant
detections read off it ([process table](../../configuration/process-table.md)):
`enabled`, `capacity` (256 to 262144), `captureCommandLine`, `kernelDigest`
(each executable's SHA-256 taken from IMA at the exec, where the BPF LSM and
IMA are active, the agent hashing the file otherwise), and under
`detections` the `enabled` switch, `intervalSecs`, one switch per detection
in `kinds`, the `interpreters`, `servers` and `expected` lists, and
`killProcess`. Every field left out keeps the agent's default, and
`killProcess` is refused at admission unless `response.killProcess.enabled`
is set. A `pod` profile agent does not watch the node's processes, so the
block is not rendered for one.

The guest naming directories (`container.guests`) and the Podman and LXC
enrichers are not typed on the resource and are set through
`spec.config.raw` where needed: they read a hypervisor's or a container
host's records on the node, which a Kubernetes node does not keep, and a
`KubeVirt` guest is named from its launcher pod's labels by the Kubernetes
enricher instead ([guest naming](../../configuration/container.md#guest-naming)).

### Namespaces a tenant holds

A tenant's `id` is a DNS label: lowercase letters, digits and hyphens, at
most 63, starting and ending with a letter or digit, so it also fits the
container label the agent attributes workloads by and the path of the
routes that suspend and resume it. Anything else is refused before it is
stored. Two `TenantPolicy` resources claiming one id on the same agent are
never merged: the one created first is served, and the later one is refused
by the admission webhook, or, with the webhook out of reach, left out of the
agent's configuration with `Ready` `False`, reason `Conflicted`, and the
holder named in the message. It suspends and resumes nothing while it is
left out, since the id belongs to the other one.

A `TenantPolicy` names its namespaces one by one with `namespaces`, selects
them by label with `namespaceSelector`, or both. Every 30 seconds the leader
resolves each tenant's selector against the namespaces that exist and writes
the result to `status.tenantNamespaces.mapped`, and the agents serve that
list: a customer namespace created with the right labels is onboarded at the
next reading, without a resource being edited.

A namespace two tenants claim, whether by name or by label, is given to
neither. It is listed under `status.tenantNamespaces.refused` on both, with
the other claimant named as `namespace/name`, and the condition
`NamespacesMapped` turns `False` with the reason `NamespaceCollision` until
one of them lets go. `True` says every namespace the tenant claims is its own.
Narrowed to a list of namespaces with `watchNamespaces`, the operator cannot
read namespaces, so a tenant keeps the namespaces it names, the selector is
left unresolved with a `reason`, and the condition is `Unknown`.

`state: suspended` suspends the tenant on every agent the policy reaches,
and `state: active`, the default, resumes it. The state is written into the
configuration the agents load as well, so a pod that restarts comes back with
the tenant as the policy says rather than running it. The `ActApplied`
condition says whether every agent took the change: `False`, with the reason
`ActRefused` and each refusing pod in the message, until the next pass
succeeds. With no running agent pod to ask, the condition is absent rather
than `True`: the state then rides the rendered configuration alone, and no
agent has answered anything yet.

A `TenantPolicy` carries a finalizer. Deleting it resumes the tenant on every
agent it reaches before the resource goes, so a deleted policy never leaves a
tenant suspended with nothing left to say so. An agent that no longer knows
the tenant counts as done; any other refusal keeps the resource until the next
attempt succeeds. Once the licence no longer carries `TenantPolicy`, or any
other enterprise kind, nothing of it runs on an agent: deleting such a
resource takes the operator's finalizers off and lets it go, and any other
controller's finalizer stays.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: TenantPolicy
metadata:
  name: acme
  namespace: tenants
spec:
  target:
    all: true
  id: "1"
  name: acme
  namespaces:
    - acme-legacy
  namespaceSelector:
    matchLabels:
      ebpfsentinel.io/customer: acme
```

```sh
kubectl get tenantpolicy -A
kubectl get tenantpolicy acme -n tenants -o jsonpath='{.status.tenantNamespaces}'
```

### The container runtime the agents read

Attributing a container's traffic to a tenant reads the container's labels
from the node's runtime, and the agent pod mounts each runtime socket the
rendered document names, read-only:

- with `multiTenancy.cgroupAttribution.enabled` on `EnterpriseSettings`, the
  directory of every socket in `criSockets`, which defaults to containerd's
  `/run/containerd/containerd.sock` and CRI-O's `/run/crio/crio.sock`. A
  directory the node does not have is created empty under `/run`, a tmpfs,
  and the agent reports that socket as absent, so one list serves a fleet
  running both. List only the runtime the fleet runs to keep the other's
  directory off its nodes, and a socket elsewhere, k3s's
  `/run/k3s/containerd/containerd.sock` for one, by its own path;
- with `container.docker.enabled` on the agent resource, the socket
  `container.docker.socket` names, which then has to exist on every node the
  agents run on.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
metadata:
  name: settings
spec:
  target:
    all: true
  licenseSecretRef:
    name: ebpfsentinel-license
    key: license
  multiTenancy:
    cgroupAttribution:
      enabled: true
      criSockets:
        - /run/containerd/containerd.sock
```

### Executables allowed to reach the network

A `FirewallPolicy` may carry `networkExecutables`, the list of executables
that alone open an internet socket on the nodes it targets, decided in the
kernel at the socket call. **It needs the BPF LSM active at boot on each
node**, which is the `lsm=` boot parameter and not a kernel version, so run
`ebpfsentinel-agent ebpf host-check` on a node of each pool before relying on
it. Where the module is off, an observing list is skipped and the agent says
why, and an enforcing list stops the agent from starting, which the DaemonSet
reports as a pod that never becomes ready.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: FirewallPolicy
metadata:
  name: egress-binaries
spec:
  target:
    all: true
  networkExecutables:
    enabled: true
    mode: observe          # observe, then enforce
    executables:
      - /usr/bin/curl
      - /usr/sbin/sshd
```

The paths are resolved in the agent's own mount view, so a binary inside a
pod's image is not covered by naming its path. See
[Executables allowed to reach the network](../../configuration/workload-firewall.md#executables-allowed-to-reach-the-network).

### The write refusal

An `EbpfSentinelAgent` may carry `config.writeRefusal`, which refuses a writer
in the kernel past a count under the data paths, or at its first write under
the system paths when it is not expected there. **Refusing needs the BPF LSM
active at boot on each node**, which is the `lsm=` boot parameter and not a
kernel version; without it a fanotify permission group refuses on a bounded set
of paths, and with neither the node detects and stops a run instead of refusing
it. Run `ebpfsentinel-agent ebpf host-check` on a node of each pool before
relying on it. The files written before the threshold are lost in every case,
and the refusal fails open: an agent that stops leaves its node writable at
once.

```yaml
spec:
  config:
    writeRefusal:
      enabled: true
      mode: shadow           # shadow, then enforce
      paths:
        - /srv/data
      threshold: 50
      windowSecs: 10
      countBy: cgroup
```

One document is rendered for every node of a resource, so the operator cannot
hold the refusal back from one node and not another. It reads each node's own
answer instead: `status.agentStatuses[].writeRefusal` carries whether that node
refuses, through which route, and why not when it does not, and a resource
asking for `enforce` on a node that refuses nothing raises a
`WriteRefusalNotHeld` warning event naming that node and its reason. See
[Write refusal](../../configuration/file-watch.md#write-refusal).

### Firewall rules in tiers

`EnterpriseSettings` declares the
[firewall tiers](fleet-management.md#firewall-policy-in-tiers) in
`firewallTiers`, in evaluation order, and a `FirewallPolicy` places its rules in
one through `tier`. A policy naming no tier, or `default`, stays in the
community list:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
spec:
  firewallTiers:
    - name: provider
      ownerRole: mssp-provider
    - name: default
---
apiVersion: ebpfsentinel.io/v1
kind: FirewallPolicy
metadata:
  name: provider-baseline
  namespace: mssp-system
spec:
  tier: provider
  rules:
    - id: deny-known-bad-range
      priority: 10
      action: deny
      protocol: any
      source: 203.0.113.0/24
```

A rule naming a tier `firewallTiers` does not declare is refused when the
configuration is rendered, since nothing says where it would be evaluated. The
`provider` tier belongs to the service provider: admission refuses a
`FirewallPolicy` naming it in any namespace a `TenantPolicy` holds, so a
customer cannot place a rule there from their own namespaces.

### Stopping the process behind a blocked flow

An `IPSPolicy` rule in `block` mode may carry `killProcess: true`, which also
stops the process that owns a flow the rule blocks. The agent refuses the
whole configuration unless the agent resource turns the capability on, node
pool by node pool, under `config.response.killProcess`:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
spec:
  config:
    response:
      killProcess:
        enabled: true
        protectedCommands:
          - postgres
```

Process 1, the container runtimes, the kubelet and the agent are never
signalled, `protectedCommands` only adds to that list, and a stopped process
does not come back. See
[Stopping the process behind a blocked flow](../../configuration/ips.md#stopping-the-process-behind-a-blocked-flow).

`windowMs` is how long the probe keeps a stop request open, two seconds
unless set, and `protectedPids` adds thread group ids the probe itself
refuses to signal, for a host process an estate cannot name by command.

### Fences around automated response

What automated response may never touch is set on the node, never on a
policy, so a rule posted over the REST API cannot shorten it. The open source
agent's quarantine sits beside the process kill on the agent resource:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
spec:
  config:
    response:
      quarantine:
        enabled: true
        windowSecs: 900
        maxWindowSecs: 86400
        protectedPaths:
          - /kubepods.slice/kubepods-burstable.slice
```

A `windowSecs` longer than `maxWindowSecs` is refused at admission, as the
agent would refuse it. The enterprise layer's never-act list and approval
threshold sit on `EnterpriseSettings`:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
spec:
  response:
    enabled: true
    neverAct:
      - id: management-network
        cidr: 10.0.0.0/24
      - id: ledger-database
        namespace: ledger
    approval:
      minSeverity: critical
      timeoutSecs: 900
      onTimeout: refuse
```

Every field an entry names must hold for the same alert, and a fact the alert
does not carry does not match, so a management network is protected by
`cidr`, which every alert carries. An entry naming nothing, or two entries
sharing an `id`, are refused at admission. An action at or above
`minSeverity` waits for a person; `onTimeout: refuse` drops it when nobody
answers within `timeoutSecs`.

A response rule's own `killProcess`, `quarantine`, `dryRun` and action budget
are not fields of the `ResponsePolicy` resource: the enterprise agent reads
them from rules created through its REST API and keeps them in its state
file, not in its configuration, so there is nothing for a resource to render
them into. `ResponsePolicy` renders the open source agent's block and
throttle rules.

### Per-entity baselines

`MLDetection` sizes the per-entity forests under `rcf`:

```yaml
spec:
  rcf:
    enabled: true
    poolCapacity: 128
    entityIdleSecs: 10800
    groupAlerts: true
    calibrationCapacity: 4096
```

`poolCapacity` is how many entities hold a forest at once, the least recently
seen being evicted beyond it, and each forest costs memory on every node, so
size it from the per-forest cost the agent reports. `minObservations`,
`adaptiveThreshold` and the explanation settings are tuning a cluster rarely
changes on day one and are set through `spec.config.raw` when they are.

### Starting a packet capture

`PacketCapture` holds two things. `autoCapture` is the standing rule that an
alert of a given severity opens a capture on its own, written into the
configuration the agents load. `manual` asks for one capture now:

```yaml
spec:
  target:
    all: true
  manual:
    filter: host 10.0.4.12 and port 443
    durationSecs: 60
    snapLength: 1500
```

A capture is an action rather than a state, so the operator asks each running
agent the resource selects for it and records, under `status.captures`, the
node, the pod, the capture's identifier and the file the agent writes. It is
asked once per node for each generation of the resource: a later pass skips a
node already recorded and a pod that restarts does not capture again, while
editing the resource asks every node again. Without `interface` the capture
listens on every interface of the node and the filter is what narrows it.
The `ActApplied` condition says whether every agent started its capture; one
that refused is asked again on the next pass. Deleting the resource leaves
running captures to end at their duration; `ebpfsentinel-agent capture list`
and `capture stop` on the node, or the console, read and stop them.

### Packet capture on a preserved timeline

`ForensicsPolicy` takes a `capture` block that keeps a ring of recent frames
per interface and writes the flow's frames around a preserved timeline as one
pcapng file:

```yaml
spec:
  capture:
    enabled: true
    interfaces:
      - eth0
    ringMaxBytes: 67108864
    preWindowSecs: 10
    postWindowSecs: 5
    retentionHours: 72
```

An enabled capture naming no interface, a window of zero seconds on both
sides, or a `postWindowSecs` above 300 is refused at admission. Each ring is
held in the agent's memory for every listed interface. The default directory
sits in the agent's state directory, which the operator mounts from the node;
a `directory` anywhere else needs a volume of its own.

### Watching the node's files

`config.fileWatch` follows changes under the node paths it names, and
`config.shareWrites` follows the SMB writes the node pushes to file servers:

```yaml
spec:
  config:
    fileWatch:
      enabled: true
      filesystems:
        - /etc/kubernetes
      paths:
        - /etc/kubernetes/manifests
      massEncryption:
        mode: shadow          # shadow, then enforce
    shareWrites:
      enabled: true
      windowSecs: 300
      minNewPeers: 5
```

The watch reports a change once it is on disk and never holds the write back;
refusing a write is `writeRefusal`. The warden opens the watch, so the
operator mounts each entry of `filesystems` read-only into the warden at the
node's own path, and adds `DAC_READ_SEARCH` to the warden's capabilities, only
while the watch is enabled. An enabled watch naming no filesystem is refused at admission, and so
is `/`: inside a pod `/` is the warden's own image, not the node's. A path in
`paths` must sit on one of the listed filesystems to be seen. `massEncryption.stop`
is refused unless the mode is `enforce`, `response.killProcess.enabled` is on
and the process table is not switched off, which is what the agent refuses at
startup. See [File watch](../../configuration/file-watch.md) and
[Share writes](../../configuration/share-writes.md).

The baseline ceilings are typed as `maxHashBytes` and `maxBaselines`.
Canary files are `spec.config.fileWatch.canaries` (`enabled`, `directories`,
`names`, `exempt`). Planting writes into the node's own directories, so each
directory named there, and only those, is mounted writable into the warden at
the same path; the other filesystems stay read-only. A canary directory must
exist on the node, which otherwise keeps the pod from starting there, and the
directories are named rather than left to the agent's defaults because the
operator mounts only what a resource names. At most 512 canaries in all,
every name in every directory, refused at admission above that.

### How much of a TLS record DLP reads

`DLPPolicy.spec.recordBytes`, from 4,096 to 16,384, is the most plaintext one
DLP event carries. Where the kernel offers `bpf_probe_read_user_dynptr` the
probes copy the whole record up to that size, otherwise 4,096 bytes of each
buffer whatever the field says; the capability `dlp_whole_record` says which,
per host ([record size](../../configuration/dlp.md#record-size)).

### Steering workloads into the inspection proxy

A `DLPPolicy` carrying `tlsProxy` may add a `redirect`, which hands the TCP
connections of the chosen workloads to the proxy at `connect()`:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: DLPPolicy
metadata:
  name: storefront-dlp
  namespace: storefront
spec:
  tlsProxy:
    enabled: true
    caSecretRef:
      name: ebpfsentinel-tls-ca
    listenPort: 8443
    redirect:
      selectors:
        - namespace: storefront
        - action: exclude
          exe: /usr/bin/pg_dump
      ports:
        - 443
      listenerIpv4: 169.254.20.10
      dryRun: true
```

A redirect without `enabled`, one selecting no cgroup and no workload, one
with no listener address, or one whose listener is a loopback or unspecified
address is refused at admission. One document is rendered for every node of
the resource, so the listener address must be one every selected node holds,
a link-local address assigned on each node for instance; an address held by
one node only steers every other node's connections nowhere. Start with
`dryRun: true`, which reports the pods that would be redirected and those that
would refuse the session, then remove it. See
[Redirecting chosen workloads to the proxy](dlp.md#redirecting-chosen-workloads-to-the-proxy).

### Deep inspection scope and source blocks

`l7Advanced` names the workloads whose received TLS plaintext is
deep-inspected and blocks the source of a match for a while:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: DLPPolicy
metadata:
  name: checkout-dlp
  namespace: storefront
spec:
  l7Advanced:
    tlsPlaintextWorkloads:
      - name: checkout-nginx
        exe: /usr/sbin/nginx
    blockSource:
      minSeverity: critical
      durationSecs: 600
      maxActive: 1024
      allow:
        - 10.0.0.0/8
```

A plaintext workload is decided per captured buffer, so it names a container,
a cgroup or an executable, and never a namespace or a pod, which a buffer does
not carry; one naming none of the three is refused. `durationSecs` runs up to
one day and `maxActive` up to 65536. See
[TLS plaintext workload selector](l7-deep-inspection.md#tls-plaintext-workload-selector)
and [Source block](l7-deep-inspection.md#source-block).

### Node counters, inventory and the port promise

The node observers that answer from the kernel's own counters are typed under
`config`, with the protocol a port promises:

```yaml
spec:
  config:
    kernelDrops:
      enabled: true
      pollIntervalSecs: 10
    tcpHealth:
      enabled: true
      sendLatency: true
      resetScan:
        enabled: true
        windowSecs: 60
        resets: 200
    networkInventory:
      enabled: true
      intervalSecs: 60
    portMismatch:
      ignorePorts:
        - 443           # sslh answers SSH and TLS on one port
    shippedHostRules: true
```

`tcpHealth.sendLatency` times each write from the kernel's transmit
timestamps; a kernel refusing the `sock_ops` program leaves every other
counter running and says why under the capability `tcp_send_timestamps`.
Every interval runs from one second to one hour. `portMismatch.ignorePorts`
takes only the ports a protocol is expected on, and a port outside that list
is refused at admission, since the agent would refuse it at startup.
`shippedHostRules` loads the rules the agent carries in its image; it reads
the process table, so it is refused with the process table switched off and
on an agent whose pod profile turns the table off. See
[Kernel drops](../../configuration/kernel-drops.md),
[TCP health](../../configuration/tcp-health.md),
[Network inventory](../../configuration/network-inventory.md),
[Protocol on the wrong port](../../configuration/l7.md#protocol-on-the-wrong-port)
and [Shipped rules](../../configuration/host-rules.md#shipped-rules).

`hostRules` takes the estate's own rules, rendered under `host_rules.rules`.
The agent keys a rule's matchers by field and suffix, with values of the
field's type, which a structural schema cannot carry; here each matcher is an
entry naming its `field`, its `test` (`in`, the default, `notIn`, `matches`,
`regex`, `gt`, `lt`, `eqField`, `neField`) and its values in exactly one of
`text` (text, paths, digests, addresses), `integers`, `boolean` or
`otherField`:

```yaml
spec:
  config:
    processTable:
      enabled: true
    hostRules:
      - id: shell-then-connect
        severity: critical
        workload:
          podSelector:
            matchLabels: {app: web}
        when:
          intent: process.starts
          matchers:
            - field: exe
              test: matches
              text: ["/bin/*sh"]
        followedBy:
          within: 30s
          intent: process.connects
          matchers:
            - field: remote_port
              test: notIn
              integers: [53, 443]
      - id: connect-fan-out
        when:
          intent: process.connects
          count: {min: 50, within: 10s, distinct: remote_address}
```

A step names one `intent` or lists alternatives under `anyOf`, never both;
`count` sits beside the matchers of the first step only. An agent resource
carries at most 256 rules, a step at most 16 alternatives and 16 matchers,
so the API server can bound the cost of checking them. The API server
refuses a matcher with no value or two kinds of value, `gt` or `lt` without
exactly one integer, and `eqField` or `neField` without `otherField`. It also
refuses two matchers of one list with the same `field` and `test`, in each of
`hostRules[].when.matchers`, `hostRules[].when.anyOf[].matchers`,
`hostRules[].followedBy.matchers` and `hostRules[].followedBy.anyOf[].matchers`:
the agent reads one value list per field and test, so the second would replace
the first and the rule would hold on events the author excluded. Write the
values in one matcher instead (`text: ["/tmp/*", "*/curl"]` is either glob),
or test the field two ways (`matches` and `notIn` on `exe` are two keys). The
agent refuses at load a field the intention does not carry or a value of the
wrong type, as it does for a rule written in its own grammar. Like
`shippedHostRules`, the rules are refused on a `pod` profile agent.

`then` takes `alert`, `killProcess` and `refuse`. `refuse` has the kernel
refuse the act itself: refused in the kernel where `bpf` is in `lsm=`;
elsewhere the process is stopped after the act when `response.killProcess` is
enabled, and the rule alerts only when it is not. The agent refuses `refuse`
beside `followedBy`, since a sequence is decided after its first act.
`ebpfsentinel-agent ebpf host-check` answers for the host.

A rule of the [exploit mitigations](exploit-mitigations.md) set arrives in
shadow. `EnterpriseSettings` puts it in force under `hostRules.overrides`,
rendered under `enterprise.host_rules.overrides`; each `id` starts with
`mitigation-`:

```yaml
spec:
  hostRules:
    overrides:
      - id: mitigation-copy-fail
        mode: enforce
```

### Learning, hidden entries, packages and flow records

Four more node sections are typed under `config`. The first three are on in
the agent unless switched off, so a resource names them only to change a
bound; flow records are off until `enabled`:

```yaml
spec:
  config:
    learning:
      maxEdges: 16384          # 64 to 131072
      sampleIntervalSecs: 10   # 1 to 300
    hiddenChecks:
      ports:
        intervalSecs: 300      # 60 to 86400
        wellKnown: true
        extraPorts: [31337]
      processes:
        intervalSecs: 900      # 60 to 86400
        pidsPerSecond: 100000
    packageInventory:
      intervalSecs: 900        # 60 to 86400
    flowExport:
      enabled: true
      ipfix:
        enabled: true
        targets:
          - address: collector.observability.svc:4739
            transport: udp
      syslog:
        enabled: true
        targets:
          - address: syslog.observability.svc:6514
            transport: tls
        caSecretRef:
          name: syslog-ca
          key: ca.crt
      jsonLines:
        enabled: true
        fileName: flows.jsonl
```

Two fields differ from the agent's file. The authority a `tls` syslog or CEF
target is verified against is a Secret key the operator mounts and renders as
`ca_cert`; a `tls` target without `caSecretRef` is refused at admission, and
IPFIX takes no `tls` target at all. The JSON lines file is a `fileName` inside
the agent's state directory on the node (`/var/lib/ebpfsentinel`), so a
resource never names a path on the host. `flowExport.otlp` sends to the
collector an `AlertPolicy`'s `otlp` block names, and the agent refuses it
without one. A port sweep with `wellKnown: false` and no `extraPorts` is
refused at admission, since it would probe nothing. See
[Learning mode](../../configuration/learning.md),
[Hidden checks](../../configuration/hidden-checks.md),
[Package inventory](../../configuration/package-inventory.md) and
[Flow export](../../configuration/flow-export.md).

`EnterpriseSettings` carries `investigation`, the bounds on the investigations
an operator runs against one workload on a node:

```yaml
spec:
  investigation:
    enabled: true
    maxDurationSecs: 600
    maxRunning: 2
```

See [Investigations](../../configuration/enterprise.md#investigations).

### Rates held per workload

A `QoSPolicy` may hold the egress of chosen workloads to a rate, each cgroup
on its own, whatever pipe the traffic leaves by:

```yaml
spec:
  cgroupShaping:
    - id: batch-egress
      workload:
        namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: batch
      rate: 200mbps
```

The rate is written with its unit, `kbps`, `mbps` or `gbps`, and the agent
refuses one below 8000 bits per second. A rate belongs to a cgroup, so the
workload names a unit, a cgroup, a container, pods, namespaces or a service
account, and never a virtual machine; `horizonMs` runs up to 60000. The `fq`
qdisc must sit on the interfaces the traffic leaves by. See
[Per-workload shaping](../../configuration/qos.md#per-workload-shaping).

### Set through the overlay only

These sections are not typed, and are set through `spec.config.raw`:

- `flow_export`: each sink carries a collector address and certificate
  paths, which differ per cluster rather than per policy.
- The Suricata ruleset import under `ids`: a ruleset is a file the agent reads
  at load, so it arrives with a volume of its own.
- The CrowdSec bouncer under `threatintel`: it talks to a local API with a key
  or a password written inline; the operator keeps the agent's configuration
  in a Secret, so the credential is not exposed in a ConfigMap.
- `enterprise.intel` TAXII and MISP feeds: their credentials are inline, a MISP
  key is a file path, and the feed's position marker needs a writable path that
  survives a restart.
- `firewall.dns_clients`: each client takes the full workload block, which
  belongs to a firewall rule rather than to the agent's settings.

The overlay cannot open `agent.config_writes`: an agent the operator manages
refuses configuration written over its own API, because the next reconcile
would put the rendered document back and silently revert the write. An
overlay setting it to anything but `refused` fails the render: the agents
keep the document they run, and the event on the agent resource names
`spec.config.raw` and `agent.config_writes`.

The same holds for the rules written over the agent's API: the operator
renders `agent.api_writes: refuse`, so a rule, policy or service created
through the agent's REST API or CLI answers `409 Conflict` instead of being
kept in the agent's [configuration overlay](../../operations/config-overlay.md),
where it would make the agent run what the resource does not say. An overlay
setting `agent.api_writes` to anything but `refuse` fails the render the same
way. Change the resource instead.

### Inside selected pods

Where the node agent's coverage verdict names a pod it misses for a reason only
an agent inside the pod closes, a second resource runs the same agent under
[`profile: pod`](../../configuration/agent.md#pod-profile) beside the first:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: agent-in-pods
spec:
  profile: pod
  podSelector:
    namespaces: [shop]
    matchLabels:
      app: cart
  config:
    container:
      kubernetes:
        enabled: true
```

It is a DaemonSet of its own. `interfaces` is not read, the node sections are
left out of its configuration, and a policy that would write one of them into
it (a `FirewallPolicy`, a `QoSPolicy`, a `NATPolicy` and the rest) fails the
render with the policy's name, rather than every pod refusing the file at boot.
A `pod` profile with no `podSelector`, one without
`config.container.kubernetes.enabled` to read its pods from, or a
`podSelector` on a `node` profile, is refused the same way. The chain is put
inside each pod by the warden sidecar the DaemonSet already carries, which
holds `SYS_ADMIN` among its default capabilities for exactly that.

Every agent pod, under either profile, mounts the node directory
`/run/ebpfsentinel-claims`, handed to the agent's uid by a `claims-dir` init
container, and its configuration names it as `agent.pod_claims_dir`. Through
it the node agent stands back from the link of each pod the `pod` profile
agent holds the chain inside, so a flow between two pods of the node is read
once; the rule and its limits are under
[One flow, counted once](../../configuration/agent.md#one-flow-counted-once).

### Enforcing the cluster's NetworkPolicy

On a CNI that enforces no `NetworkPolicy`, the agents can carry the policies
out on the pods of their own node:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: agent
spec:
  config:
    container:
      kubernetes:
        enabled: true
        networkPolicy:
          mode: observe
```

The operator only renders the mode. Each agent watches the policies, pods,
namespaces, services and endpoint slices itself and compiles them for its
node, so a pod starting or stopping changes no configuration Secret and rolls
no agent. The agent refuses to start in `enforce` when it cannot read them,
so the operator grants its ServiceAccount `list` and `watch` on `pods`,
`namespaces` and `services`, on `networkpolicies` in `networking.k8s.io` and on
`endpointslices` in `discovery.k8s.io`, through a `ClusterRole` and binding
named `ebpfsentinel-agent-<namespace>-<name>`. The pod metadata enricher alone
gets `pods` and `namespaces`. Both objects are deleted when the mode goes back
to `off` and when the resource is deleted, and the resource's `ClusterReads`
condition says whether the grant is held. See
[Kubernetes NetworkPolicy](../network-policy.md) for the semantics and the
counters.

#### When the CNI already enforces

Two enforcers reading the same policy differently is an outage nobody can
debug, so the operator looks at what else runs on the nodes before it renders
`enforce`. It lists the cluster's `DaemonSet`s and recognises a CNI by the
container carrying its policy engine:

| Recognised as enforcing | Recognised as enforcing nothing |
|-------------------------|---------------------------------|
| Cilium (`cilium-agent`), including GKE Dataplane V2 (`anetd`) | Flannel alone (`kube-flannel`) |
| Calico and Canal (`calico-node`) | AWS VPC CNI without its policy agent turned on |
| Antrea (`antrea-agent`) | |
| kube-router (`kube-router`) | |
| Weave Net (`weave-npc`) | |
| kube-network-policies (`kube-network-policies`) | |
| Azure Network Policy Manager (`azure-npm`) | |
| AWS VPC CNI with `aws-network-policy-agent` run with `--enable-network-policy=true` | |

Anything else is unknown, and so is a cluster whose `DaemonSet`s the operator
may not list, which is the case when `watchNamespaces` narrows it to a Role
per namespace. The decision:

| Mode asked | CNI | Mode rendered | `reason` |
|------------|-----|---------------|----------|
| `off` | not looked at | `off` | none, no status block |
| `observe` | any | `observe` | `ObserveOnly` |
| `enforce` | enforces nothing | `enforce` | `NoOtherEnforcer` |
| `enforce` | enforces, or unknown | `observe` | `CniEnforces` or `CniUnknown` |
| `enforce` with `alongsideCni: true` | enforces, or unknown | `enforce` | `AlongsideCni` |

`observe` is allowed beside anything because it counts and refuses nothing.
Set `alongsideCni: true` only when you mean both enforcers to run, for
example to enforce on the agent's side while a CNI migration is in progress:

```yaml
        networkPolicy:
          mode: enforce
          alongsideCni: true
```

The decision is on the resource's status, under `status.networkPolicy`
(`requested`, `effective`, `cniState`, `cni`, `reason`, `message`), and in a
`NetworkPolicy` condition that is `False` when the mode rendered is not the
one asked for. A downgrade also raises one `NetworkPolicyNotEnforced` warning
event, repeated only when its reason changes:

```bash
kubectl get ebpfsentinelagent agent -o jsonpath='{.status.networkPolicy}'
```

#### Importing policies written for Cilium

An estate leaving Cilium for a CNI that enforces nothing carries its policies
as `CiliumNetworkPolicy` objects, which nothing reads once Cilium is gone. The
operator image translates them into `NetworkPolicy`, the kind the agent
enforces, and writes down everything it could not carry. It is an offline
step: it reads a file, needs no cluster access and no licence, and applies
nothing.

```bash
kubectl get ciliumnetworkpolicies -A -o yaml > cilium.yaml
docker run --rm -i ghcr.io/ebpfsentinel/ebpfsentinel-operator:<version> \
  import - < cilium.yaml > imported.yaml
```

The translated policies go to standard output, one document each, labelled
`app.kubernetes.io/managed-by: ebpfsentinel-import` and annotated
`ebpfsentinel.io/imported-from` with the object they came from; a policy with
several `specs` becomes one `NetworkPolicy` per spec, suffixed `-0`, `-1`.
The report goes to standard error, one line per object and one per field,
with the reason:

```text
CiliumNetworkPolicy/shop/api  partial
  refused  spec.egress[0].toFQDNs  a NetworkPolicy has no host names; write the destination as a firewall workload rule by name, or as CIDRs
```

The command exits `2` when anything was refused, so a pipeline cannot apply a
partial import without having seen it. Each object is `translated`,
`partial`, `refused`, or `as written` for a `NetworkPolicy` already in the
input, which is checked against the agent's limits and noted rather than
rewritten.

**A refusal never widens a policy.** A peer that cannot be carried is dropped
from its rule, which allows less. A restriction that cannot be carried, such
as a layer 7 rule on a port, drops the whole rule, because the port without
it would allow more. A rule left with no peer at all is dropped rather than
written as "every peer", and the direction stays isolated.

| In the Cilium policy | What the import does |
|---|---|
| `endpointSelector`, `fromEndpoints`, `toEndpoints` | Pod and namespace selectors; `k8s:` and `any:` prefixes stripped, `io.kubernetes.pod.namespace` and `io.cilium.k8s.namespace.labels.*` read as namespace labels |
| `fromCIDR`, `toCIDR`, `fromCIDRSet`, `toCIDRSet` | `ipBlock`, with `except` |
| `toPorts` with ports only | `ports`, with `endPort`; `ANY` written as TCP, UDP and SCTP |
| Entity `all` / `cluster` | Every peer / every namespace |
| Entity `host`, `remote-node`, `fromNodes`, `toNodes` | Nothing written, noted: node addresses are always open on the agent |
| An empty rule `{}` | Nothing written, noted: it allows nothing in Cilium and would allow everything in a `NetworkPolicy` |
| `toFQDNs` | Refused: a `NetworkPolicy` has no names. A [workload rule by name](#workload-rules-by-name) carries it |
| Entity `world` and the other reserved entities, `cidrGroupRef`, `toGroups`, `toServices` | Refused: the addresses are Cilium's to resolve |
| `ingressDeny`, `egressDeny` | Refused: a `NetworkPolicy` only allows |
| `enableDefaultDeny` set to `false` | That direction refused: a rule that allows without isolating has no equivalent |
| `toPorts` with `rules`, `serverNames`, TLS or `listener`; `icmps`; `fromRequires`, `toRequires`; `authentication` | The rule refused |
| `nodeSelector`, `CiliumClusterwideNetworkPolicy`, labels Cilium derives (`io.cilium.k8s.policy.*`, `reserved:`) | The policy or the peer refused |

Read the report before applying anything. A policy partly imported is a hole
the operator can believe is covered, which is why the import says so
rather than staying quiet.

### Resolving cluster addresses for chosen pods

The agents can send the connections some pods make to a Service cluster
address straight to a ready backend at `connect()`, every other pod keeping
kube-proxy, which stays installed. It is not a kube-proxy replacement; see
[Cluster address resolution](../cluster-ip.md) for what it leaves to
kube-proxy.

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EbpfSentinelAgent
metadata:
  name: agent
spec:
  config:
    container:
      kubernetes:
        enabled: true
        clusterIp:
          enabled: true
          workloads:
            - pods:
                matchLabels: {app: checkout}
              namespaces:
                matchLabels: {kubernetes.io/metadata.name: shop}
```

The operator renders the selectors as written and grants the agent's
ServiceAccount `list` and `watch` on `pods`, `namespaces` and `services`, and
on `endpointslices` in `discovery.k8s.io`, through the same per-resource
`ClusterRole` as the `NetworkPolicy` translation. Leave it off beside
Cilium running as the kube-proxy replacement, which already resolves every
pod's cluster addresses at `connect()`. Beside Cilium with kube-proxy and
beside Calico, the coexistence lanes check that a pod not named keeps going
through kube-proxy while a named one is resolved by the agent.

### Uninstalling

`helm uninstall` removes the operator and nothing it rendered: an agent
DaemonSet belongs to its `EbpfSentinelAgent`, so the agents keep running
with the configuration they last had. Delete the agent resources first,
while the operator still runs to remove their finalizer, when the agents
should go too:

```bash
kubectl delete ebpfsentinelagents --all --all-namespaces --wait
```

An agent pins its links on the node's bpffs (`config.bpfToken.pinLinksOnNode`)
so its hooks outlive a crash, which also means deleting its DaemonSet alone
would leave every node enforcing with no agent. Deleting an agent resource
therefore runs a cleanup: the operator deletes the agent's DaemonSet, then
applies a short-lived DaemonSet named `<agent>-uninstall`, scheduled like the
agent, whose pod on each node runs `ebpfsentinel-agent uninstall` against the
node's bpffs. Once every node has finished, the operator deletes it, files
`Released` and takes the finalizer off. A node that has not finished within 240
seconds gets a `HooksLeft` warning naming the command to run there, and the
resource goes anyway, so a broken node never holds a deletion forever.

With tamper protection on, both steps are refused to everyone but the named
service accounts, so run them as one:

```bash
kubectl --as=system:serviceaccount:ops:break-glass delete ebpfsentinelagents --all --all-namespaces --wait
helm uninstall ebpfsentinel-operator -n ebpfsentinel --kube-as-user system:serviceaccount:ops:break-glass
kubectl delete validatingadmissionpolicybinding,validatingadmissionpolicy ebpfsentinel-tamper-protection
```

Under the Kyverno engine the last step is
`kubectl delete clusterpolicy ebpfsentinel-tamper-protection`.

`helm uninstall` leaves the custom resource definitions in place, so every resource written against them survives: each
definition carries `helm.sh/resource-policy: keep`. Deleting a definition
deletes every resource of its kind, which is why it is a step of its own:

```bash
kubectl get crd -o name | grep ebpfsentinel.io | xargs kubectl delete
```

## Reporting to a console

An estate running several clusters can follow them from one dashboard. Each
cluster's operator posts, every minute and from the replica holding the
lease, what that cluster runs: each `EbpfSentinelAgent` with its desired and
ready nodes, how many policies there are and how many are not ready, and its
own version. Nothing a policy says leaves the cluster. The operator pushes
rather than being read, so the dashboard holds no credential for any
cluster's API server and a cluster behind a firewall reaches it like any other
HTTPS service.

Reporting is sold with federation: the operator reports only under a licence
carrying `multi-cluster` (Enterprise tier and up). Under a licence without it,
a console named in the chart is not refused, the cluster reconciles as before,
nothing is sent, and the operator log names the missing feature. A licence
that gains the feature is followed like any other licence change: the
operator stands down and comes back reporting.

Each cluster has a token of its own, held in a Secret in the operator's
namespace, and the dashboard files the report under the cluster that token
belongs to, so one cluster can never report as another. The dashboard side,
and how to generate the token and its digest, is
[`clusters`](../../configuration/dashboard.md#clusters-optional).

```yaml
console:
  url: https://dashboard.example.com
  cluster: eu-west-1
  tokenSecret:
    name: console-token
    key: token
```

| Value | Meaning |
|---|---|
| `console.url` | The dashboard's base URL. `https://` only; empty turns reporting off. |
| `console.cluster` | This cluster's name on the dashboard: lowercase letters, digits and hyphens. |
| `console.tokenSecret.name`, `console.tokenSecret.key` | The Secret holding this cluster's token and its key (default `token`), mounted read-only into the operator. |

A URL that is not `https://`, a missing cluster name or a missing token
refuses the chart, and the operator refuses to start, since a cluster that
never reports would read on the dashboard as one never installed. A refused
report is logged with its status, and a `401` means the token is not the one
the dashboard holds for this cluster. A cluster silent for longer than the
dashboard's `stale_after_seconds` is shown as stopped reporting, never dropped
from the list.

## Reporting to the vendor portal

An enterprise estate reports itself to the customer portal through
`spec.portal` on the `EnterpriseSettings` resource that names its licence. Two
credentials are involved and they are kept apart on purpose: the **join secret**
says the deployment exists and is what the subscription is measured against,
and the **ingest secret** sends counters, which is a choice made and unmade
separately. Both are minted on the deployment's page in the portal and shown
once.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `false` | Turns the report on. Off, nothing is sent and the portal does not count this estate |
| `baseUrl` | string | - | Where the portal answers. HTTPS unless it is loopback |
| `joinSecretRef` | `{name, key}` | - | Secret holding the deployment's join secret |
| `agentName` | string | host name | What each machine calls itself in the fleet list. Set it only where the host name changes on every restart, because a new name enrols a new agent |
| `statePath` | string | `/var/lib/ebpfsentinel/portal/enrolment.json` | Where the per-agent credential handed back at enrolment is kept |
| `caCertSecretRef` | `{name, key}` | - | Secret holding an extra PEM to trust, for an estate egressing through an inspecting proxy. Added to the system roots, never replacing them |
| `telemetryEnabled` | bool | `false` | Sends counters as well as saying the machine exists |
| `ingestSecretRef` | `{name, key}` | - | Secret holding the deployment's ingest secret. Neither the licence key nor the join secret |
| `telemetryIntervalSeconds` | integer | 300 | Seconds between two batches of counters, held between a minute and a day by the agent |

Create the two Secrets from a silent prompt, so the value lands in neither the
shell history nor the process list:

```bash
read -rsp 'Join secret: ' JOIN && printf '%s' "$JOIN" | \
  kubectl -n ebpfsentinel create secret generic ebpfsentinel-portal-join \
    --from-file=join-secret=/dev/stdin && unset JOIN

read -rsp 'Ingest secret: ' INGEST && printf '%s' "$INGEST" | \
  kubectl -n ebpfsentinel create secret generic ebpfsentinel-portal-ingest \
    --from-file=ingest-secret=/dev/stdin && unset INGEST
```

Then name them:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  target:
    all: true
  licenseSecretRef:
    name: ebpfsentinel-license
    key: license
  portal:
    enabled: true
    baseUrl: https://portal.ebpfsentinel.io
    joinSecretRef:
      name: ebpfsentinel-portal-join
      key: join-secret
    telemetryEnabled: true
    ingestSecretRef:
      name: ebpfsentinel-portal-ingest
      key: ingest-secret
```

Leave `telemetryEnabled` off and `ingestSecretRef` out to be counted without
sending counters; turn telemetry on for the deployment in the portal first, since
the portal refuses to mint an ingest secret while it is off.

The operator resolves `joinSecretRef` and `ingestSecretRef` into the agent's
configuration document, which is itself the `<agent>-config` Secret described
above, and mounts `caCertSecretRef` as a file. Rotating either secret is
therefore a Secret edit followed by the rollout the checksum triggers. Several
join secrets can be live at once in the portal, so mint the new one, update the
Secret, let the DaemonSet roll, then withdraw the old one.

The enrolment state under `statePath` defaults to a path below
`/var/lib/ebpfsentinel`, which the operator mounts from a node directory per
resource (`/var/lib/ebpfsentinel/k8s/<namespace>/<name>` unless
`spec.host.statePath` names another), so it survives a pod restart and goes
only with that directory or a `statePath` set outside it. Losing it is not a new machine: an agent that joins again
under the same name is the same agent with a fresh credential, and with the
node's network namespace joined, which is the default, the name is the node's
own. It does need the join secret to still be live, so a Secret pointing at a
withdrawn join secret leaves a restarted pod unable to report.

The fields behave exactly as the agent's own
[vendor portal reporting](../../configuration/enterprise.md#vendor-portal-reporting)
section, and the whole path from purchase to machines reporting is walked in
[From purchase to reporting agents](../../getting-started/from-purchase-to-reporting-agents.md).

### Detection content from the portal

Once the estate reports, `spec.content` on the same resource asks the portal
for the detection content published for it:

```yaml
apiVersion: ebpfsentinel.io/v1
kind: EnterpriseSettings
metadata:
  name: default
  namespace: ebpfsentinel
spec:
  portal:
    enabled: true
    # ...
  content:
    enabled: true
    intervalSeconds: 3600
```

`content.enabled` without `portal.enabled` is refused at admission, since the
reporting relationship is the address and the credential the content is asked
with. `intervalSeconds` runs from 15 to 86400 and is six hours when unset;
each node spreads its first fetch of a cycle over a share of the interval. The
content in force and the version it replaced are kept under the agent's state
directory, which the operator mounts from the node, so a restarted pod starts
from the content it had. See [Content channel](content-channel.md).

## Deploying without the operator

The operator is not required. An agent runs as a plain DaemonSet with a
ConfigMap, managed through the REST API or the CLI; see
[Kubernetes Deployment](../../operations/deployment/kubernetes.md). What the
operator adds is that the desired state is Kubernetes resources rather than a
file somebody edits on a node.

## REST API

The operator mounts no endpoint on the agent. The `kubernetes-operator` licence
feature gates no agent route either, only the operator's own startup: the
operator is a separate binary
that drives agents through the endpoints listed in
[Enterprise REST API](../../api-reference/rest-api-enterprise.md) and through
the Kubernetes API, and it serves its own surface rather than adding to the
agent's.

## Dashboard integration

Every document rendered by the operator forces `management.operator_managed: true` in the agent config so the dashboard can lock its config-edit UI on operator-managed agents:

- `management.operator_managed` is set to `true` unconditionally - any user value supplied through the `EbpfSentinelAgent` resource's `spec.config.management` overlay is overridden, and the override is recorded as a `Warning` Kubernetes event with reason `OperatorManagedForced`. Audit it with `kubectl get events --field-selector reason=OperatorManagedForced`.
- `management.operator_endpoint` defaults to the operator's in-cluster service URL (`https://<svc>.<ns>.svc:<port>`). When the user provides a value in `spec.config.management.operatorEndpoint`, it is passed through verbatim so air-gapped or proxied deployments can deep-link the dashboard to a custom URL.

See the top-level `operatorEndpoint` in `charts/ebpfsentinel-operator/values.yaml` to override the default endpoint via Helm. Left empty, it is derived from the operator's own Service.
