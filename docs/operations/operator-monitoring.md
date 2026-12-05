# Monitoring the operator

The [Kubernetes operator](../features/enterprise/kubernetes-operator.md)
turns resources into agent configuration. When it stops, nothing breaks at
once: every agent keeps running the document it was last given. What stops
is change. A policy edited after that point reaches no node, and nothing on
the node says so. This page covers the few signals that show that state, and
the alerts the chart ships on them.

## Where the figures come from

Every replica serves Prometheus text on its health port, `8081`, at
`/metrics`, the standby included. The standby's leader gauge is what shows a
missing leader or two of them.

```bash
kubectl -n ebpfsentinel port-forward deploy/ebpfsentinel-operator 8081
curl -s localhost:8081/metrics | grep -v '^#'
```

| Metric | Type | Labels | What it answers |
|--------|------|--------|-----------------|
| `ebpfsentinel_operator_leader` | Gauge | - | Is this replica the one reconciling (1) or a standby (0)? |
| `ebpfsentinel_operator_reconcile_total` | Counter | `controller`, `result` | How many passes ran, and how they ended (`success` or `error`) |
| `ebpfsentinel_operator_reconcile_errors_total` | Counter | `controller` | How many passes failed and were requeued |
| `ebpfsentinel_operator_reconcile_duration_seconds` | Histogram | `controller`, `result` | How long a pass takes |
| `ebpfsentinel_operator_reconcile_in_flight` | Gauge | `controller` | How many passes are running right now |
| `ebpfsentinel_operator_objects` | Gauge | `kind`, `namespace`, `ready` | How many resources of each kind are ready, not ready, or not yet reported |
| `ebpfsentinel_operator_agent_workload_recreated_total` | Counter | `namespace`, `agent` | How many times an agent `DaemonSet` was found gone after the operator had written it, and written again |
| `ebpfsentinel_operator_agent_pod_lost_total` | Counter | `namespace`, `agent` | How many times a schedulable node lost its agent pod while nobody drained it (with tamper protection on) |
| `ebpfsentinel_operator_agent_stopped_without_authorisation_total` | Counter | `namespace`, `agent` | How many times an agent container ended without a signed stop and was restarted (with tamper protection on) |
| `ebpfsentinel_operator_tamper_policy_restored_total` | Counter | - | How many times the tamper protection admission policy was found deleted or edited, and put back |
| `ebpfsentinel_operator_tls_handshakes_total` | Counter | `link`, `group` | Which key exchange each TLS handshake negotiated: `link` is `outbound` (the API server, the agents, the console) or `webhook` (the admission listener), `group` the IANA name, `X25519MLKEM768` being the hybrid post-quantum one |

`controller` is the kind a controller reconciles, such as `FirewallPolicy`,
or `ebpfsentinelagent` for the agent controller. `namespace` on the object
census is the watched namespace, and is empty when the operator watches the
whole cluster. The census is read from the operator's own cache every thirty
seconds, so it costs the API server nothing.

The load balancer figures (VIP speakers, Service address pools, BGP sessions)
are listed with the
[feature they describe](../features/enterprise/kubernetes-operator.md#resources).

There is no queue-depth series. The controller runtime the operator is built
on does not expose its scheduling queue, so a figure under that name would
be an estimate. `reconcile_in_flight` is the honest substitute: a value that
stays at its ceiling while `reconcile_duration_seconds` climbs means passes
are waiting on each other.

Every link the operator dials or serves offers `X25519MLKEM768` first, with
`X25519` and `secp256r1` behind it for a peer that has no hybrid group. A
series appears once its link has completed one handshake, and it counts what
was negotiated rather than what was offered: a classical `group` on
`outbound` names an API server or an agent that answered without the hybrid
group.

## What a healthy loop looks like

- `sum(ebpfsentinel_operator_leader)` is exactly 1 per installation, and the
  replicas scraped match the chart's `replicaCount`. Only the leader is Ready:
  above one replica the Deployment never reads as fully available, so a health
  check waiting for every replica waits forever. Above one, with `affinity`
  left empty, the chart asks the replicas onto different nodes.
- `reconcile_total` moves steadily for every controller that has resources,
  even when nobody edits anything, because each resource is requeued on a
  timer after every pass. A flat line on the leader for a kind that has
  resources is a loop that stopped, not a quiet cluster.
- `result="error"` is zero most of the time. A single error that clears on
  the next pass is a conflict with another writer and needs nothing.
- The 99th percentile pass stays well under a second. The agent controller
  is the slowest, because it renders the whole configuration document.
- `reconcile_in_flight` goes up and comes back to zero. It never sits at a
  fixed value.
- `ebpfsentinel_operator_objects{ready="false"}` is zero, or shows resources
  being rolled out that become ready within a few minutes. `ready="unknown"`
  is a resource the operator has not reconciled yet, and is only seen just
  after a start.

## Which alert to act on first

The alerts are ordered by what they hide. When several fire at once, work
down this list. Each one below it can be a consequence of the ones above.

1. **EbpfSentinelOperatorNoLeader** or **EbpfSentinelOperatorSplitLeadership**:
   until exactly one replica reconciles, every other figure describes
   either nothing or a race.
2. **EbpfSentinelOperatorReconcileErrors**: failing passes leave resources
   not ready, so fix the error before reading the census.
3. **EbpfSentinelOperatorReconcileSlow**: slowness is usually the API
   server, and shows up in every other controller in the cluster as well.
4. **EbpfSentinelResourcesNotReady**: with the loop healthy, this is about
   the resources themselves, which is a question for their authors more
   than for the operator.

## The dashboard

The chart ships a Grafana dashboard as a ConfigMap, for the Grafana sidecar
that loads dashboards by label (the one in the `kube-prometheus-stack` and
`grafana` charts):

```yaml
metrics:
  grafanaDashboard:
    enabled: true
    label: grafana_dashboard   # the label your sidecar watches
    labelValue: "1"
    namespace: ""              # set when the sidecar reads another namespace
    annotations:
      grafana_folder: eBPFsentinel  # if your sidecar files by annotation
```

It has three rows, read top to bottom:

- **Is anything reconciling**: leaders, replicas scraped, failed passes in
  the last fifteen minutes, resources not ready, and which replica held the
  lease over time.
- **The reconcile loop**: passes per second by controller and outcome, error
  ratio, 99th percentile duration and passes in flight, with the alert
  thresholds stated in each panel's description.
- **What the loop runs on**: resources by `Ready` state, and a table of the
  kinds and watched namespaces that have resources not ready.

The dashboard selects its data source and the operator's namespace at the
top, and every panel is filtered on that namespace, so one Grafana can show
several installations one at a time. It reads the scraped `namespace` and
`pod` labels, which a ServiceMonitor adds. A collector that scrapes by pod
annotation has to add them as well.

## Scraping with the Prometheus Operator

Two chart values, both off by default because both need the
`monitoring.coreos.com` CRDs:

```yaml
service:
  create: true            # the ServiceMonitor scrapes this Service
metrics:
  serviceMonitor:
    enabled: true
    interval: 30s
    scrapeTimeout: 10s
    labels:
      release: prometheus # whatever your Prometheus serviceMonitorSelector wants
  prometheusRule:
    enabled: true
    labels:
      release: prometheus # whatever its ruleSelector wants
```

The `ServiceMonitor` without `service.create` is refused at render time
instead of producing a monitor that selects nothing.

The ServiceMonitor leaves `honorLabels` at its default, so the target's own
`namespace` label (the namespace the operator runs in) is the one every
series carries, and the census's watched namespace is renamed
`exported_namespace`. The shipped rules filter on the first, so two
operators installed in two namespaces each raise their own alerts.

A collector that reads pod annotations rather than ServiceMonitors needs
neither value: point it at port `8081`, path `/metrics`, through
`podAnnotations`.

## The alerts

Nine rules, one for each condition that needs a person, rather than one per
metric. Each carries a `runbook_url` pointing at its section below.

### EbpfSentinelOperatorNoLeader

**Critical, after 5 minutes.** No replica reports holding the lease, or no
replica is scraped at all. Nothing is reconciled: agents keep their last
document, and edits wait.

- `kubectl -n ebpfsentinel get pods -l app.kubernetes.io/name=ebpfsentinel-operator`.
  A pod in `CrashLoopBackOff` whose log names the licence is an expired
  licence, or one without `kubernetes-operator`.
- `kubectl -n ebpfsentinel get lease` shows who last held it and
  when. A holder that no longer exists gives way once the lease lapses.
- A running pod that never takes the lease cannot reach the API server.
  Its log says so.

### EbpfSentinelOperatorSplitLeadership

**Critical, after 2 minutes.** Two replicas each believe they hold the lease.
Both write every agent's configuration, and each undoes the other's write.

- The usual cause is a clock skewed by more than the lease duration on one
  node. Check `chronyc tracking` or the node's equivalent.
- Delete the pod on the skewed node. The survivor keeps the lease, and the
  replacement waits as a standby.

### EbpfSentinelOperatorReconcileErrors

**Warning, after 15 minutes above 10% of passes.** One controller fails more
than one pass in ten. Every failed pass files a `ReconcileFailed` event on
the resource it was reconciling, carrying the error:

```bash
kubectl get events -A --field-selector reason=ReconcileFailed
```

- An error naming a Secret is a reference to a Secret or key that does not
  exist. Fix the resource or create the Secret.
- An error naming an agent's address is an agent the operator cannot reach.
  Check the agent pod and any network policy between the two namespaces.
- `forbidden` is an RBAC rule missing for the scope the chart was installed
  with. Compare `watchNamespaces` with the namespaces the resources are in.

### EbpfSentinelOperatorReconcileSlow

**Warning, after 15 minutes above 5 seconds at the 99th percentile.** A pass
normally finishes in well under a second. Slow passes mean slow answers from
the API server, which other controllers will be seeing too, or from agents.

- Compare with `reconcile_in_flight` for the same controller. A ceiling there
  means work is queuing behind the slow passes.
- `apiserver_request_duration_seconds` on the control plane tells the two
  causes apart.

### EbpfSentinelResourcesNotReady

**Warning, after 30 minutes.** Resources of one kind have stayed not ready
for half an hour. The operator is running, but what an author asked for is
not running everywhere they asked. The resource's conditions and events say
why:

```bash
kubectl get firewallpolicies -A -o wide
kubectl describe firewallpolicy edge-baseline
```

- `NoMatchingAgents`: no agent in the namespace selects the resource.
- `RenderPending` that never clears: an agent is not picking up its new
  configuration. Check the agent pod for a reload failure.
- `Refused` events: another resource sets the same value and wins.
  [What the operator says on a resource](../features/enterprise/kubernetes-operator.md#what-the-operator-says-on-a-resource)
  covers each reason.

### EbpfSentinelAgentWorkloadRecreated

**Critical, at once.** An agent `DaemonSet` the operator had written was gone,
and the operator wrote it again. Until its pods were ready, the agent's nodes
ran without one. With tamper protection on, only a named service account or
a removal under the API server gets there.

```bash
kubectl get events -A --field-selector reason=AgentWorkloadRecreated
```

- The API server's audit log names who deleted the `DaemonSet`. A delete
  that is absent from it was made in etcd.
- Without tamper protection, any administrator can do it:
  [turn it on](../features/enterprise/tamper-protection.md#on-kubernetes).

### EbpfSentinelAgentPodLost

**Critical, at once.** A node that held an agent pod no longer does, nothing
rolled the agents in between, and the node is neither cordoned nor being
removed. A drain does not raise it; a pod deleted, evicted by hand or killed
with its node left schedulable does.

```bash
kubectl get events -A --field-selector reason=AgentPodLostWithoutDrain
```

- The event names the node. The `DaemonSet` puts a pod back on it; a pod that
  does not come back points at the node itself, its taints or its kubelet.
- On the node, the agent's run record says whether the last run ended on a
  signed stop or on a signal
  ([Stopping a protected agent](../features/enterprise/tamper-protection.md#stopping-a-protected-agent)).

### EbpfSentinelAgentStoppedWithoutAuthorisation

**Critical, at once.** An agent container ended on something other than the
exit a signed stop ends with, and the kubelet restarted it: a kill, a crash or
an out-of-memory. A signed stop does not raise it.

```bash
kubectl get events -A --field-selector reason=AgentStoppedWithoutAuthorisation
```

- The event names the pod, the node, the exit code and the last attempt the
  agent refused before it ended, as the agent published it on
  `/api/v1/agent/tamper`.
- Exit 137 is a `SIGKILL`, from a person or from the out-of-memory killer; the
  node's kernel log tells the two apart.
- The restart count each pass saw, and the last refused attempt, are kept on
  the agent resource under `status.agentStatuses[].tamper`, so an operator
  restarted or a new leader compares the next restart against them rather
  than starting over.
- See [Silence](../features/enterprise/tamper-protection.md#silence) for who
  else raises the same silence.

### EbpfSentinelTamperPolicyRestored

**Critical, at once.** The admission policy that refuses stopping the agents,
or its binding, was deleted or edited by someone other than the operator,
and the operator put it back. Between the two, the refusals were off.

```bash
kubectl get events -A --field-selector reason=TamperPolicyRestored
```

- The API server's audit log names who changed
  `validatingadmissionpolicies` or `validatingadmissionpolicybindings`.
- Check what was done in the gap: the other two alerts above, and the
  agents' own events.
