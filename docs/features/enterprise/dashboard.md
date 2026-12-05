# Dashboard UI

> **Edition: Professional and above** - every paid tier, no licence feature of its own

## Overview

The dashboard is a web console for a fleet of agents: it authenticates an
operator, discovers the agents in scope and proxies every read and every change
to them. It is a separate product from the agent, with its own image, its own
configuration file and its own release:

| Piece | What it is |
|-------|------------|
| `dashboard-server` | Axum service. OIDC login with PKCE, EdDSA JWT sessions on a rotating JWKS, an optional ClickHouse history store, and a YAML configuration hot-reloaded on change |
| Web client | Angular single-page application, served as static assets by the same process, in English, French and German |
| Image | `ghcr.io/ebpfsentinel/ebpfsentinel-dashboard`, multi-arch (`linux/amd64`, `linux/arm64`), tagged with the release version and cosign-signed |
| Helm chart | `oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel-dashboard`, published and signed with the image |

It runs on your own infrastructure, never ours: there is no hosted console. It
reads licensed agents only (`ebpfsentinel-enterprise-agent`), admitting none
without a signed licence token,
and sends us nothing. The only data that ever leaves your network is the
anonymised counters your agents send to the customer portal when you opt in,
and the portal shows you what they were.

What operators do in it - sessions, boards, notifications, the audit trail,
compliance reports, rollouts - lives in a PostgreSQL database you run, which
is what lets it run as several replicas; see
[State store](../../configuration/dashboard.md#state-store).

It is multi-tenant: tenant scope is enforced on the server for
every proxied call rather than in the browser, and agents whose licence does not
carry a feature are filtered out at discovery, so an operator is not shown a
screen that would answer 404.

## What it covers

The console has a screen for the agent's own surface and one for each enterprise
feature that has something to show. [Dashboard screens](../../dashboard/index.md) lists every screen of
the sidebar, its path, what it needs and what it does; by area:

| Sidebar group | Screens |
|------|---------|
| Home | Overview, executive summary, posture, dashboards, inbox |
| Investigate and respond | Alerts, provider queue, [cases, response times and suppressions](cases.md), [hunting](hunting.md), IOC search, [workload investigation](network-forensics.md#from-the-console), network forensics, packet capture, packet trace, automated response, SOAR, alerting |
| Detections | IDS / IPS (rules, IPS tuning, staged rules, process detections), Sigma rules, ransomware (mass encryption), host rules and write refusal, anomalies and ML engines, beaconing, ATT&CK observed and gaps, threat intelligence (feeds, indicators), GeoIP, DNS, TLS intelligence, JA4 fingerprints, DLP rules and coverage, AI and LLM security, agent traffic |
| Network policy | Firewall rules, aliases, interface groups, zones, VLAN / QinQ, Applications (application firewall, protocol policies, application attacks, alert enrichment), post-quantum TLS, segments, policy learning, network policy replay, workload identity, rate limiting, DDoS protection, QoS shaping, NAT, policy routing, load balancer |
| Hosts and workloads | Exposure, listeners, hidden findings, processes and packages, vulnerabilities (this estate, across tenants, mitigations), package reachability, integrity ([file drift](fleet-management.md#file-drift-across-the-fleet)), containers and pod coverage |
| Network | Topology, [service map](../l7-firewall.md#across-the-fleet), flow analytics, TCP latency, conntrack, eBPF programs, kernel features, kernel drop reasons, observers |
| Fleet and governance | Hosts, rollouts, agent versions, policy templates, TPM attestation, clusters, estate graph, tenants, compliance (standing, reports, issued summaries, controls, attestation), change control, audit trail (console actions, agent audit trail, sealed record), analytics, SIEM export, high availability, air-gapped feeds, detection content, tamper protection, licence |
| Access, agent settings and account | Sessions, auditor tokens, configuration, agent management, usage telemetry, agent authentication, portal reporting, agent roles, profile |

Configuration screens lock themselves on an agent reporting
`management.operator_managed: true`, so an agent driven by the
[Kubernetes operator](kubernetes-operator.md) is read-only in the console and the
two cannot drift.

Every key a configuration screen can write, the defaults it seeds an empty
section with included, is one the agent parses: the console's CI resolves
each against the open-source agent's configuration and, under `enterprise`, the
enterprise layer's, and fails on a key either has dropped. Both refuse an
unknown key when the agent starts, so a screen writing one would stop the agent
at its next restart. The ML detection screen offers every key the detectors
read, the per-entity forest pool, its idle time and observation floor, the
adaptive threshold, calibration, explanations and alert grouping included.

## The incident graph

Two screens draw an incident as a graph rather than a list, with one model and
two layouts: the lineage left to right, and the relationships by force.

- **Investigation graph**, opened from a context freeze, under the
  `network-forensics` licence feature. Its nodes are the findings, flows,
  processes and resolved names the freeze copied out, drawn around one node
  and bounded by a node budget and a depth; a node says how many neighbours
  were left out, and a graph cut short says so rather than passing for the
  whole. The row of intents above it highlights what a host rule would name,
  and the detail drawer shows only the panels a source in the freeze filled.
  On a process, **Prevalence in your estate** counts the machines of the
  tenant running that executable now, naming the nodes that could not answer.
  What the graph is built from, its budgets and every panel are in
  [The investigation graph](network-forensics.md#the-investigation-graph).
- **Estate graph**, under the `multi-cluster` licence feature, read
  from the management cluster, for one writer encrypting other hosts' shares. Its nodes are
  hosts: the origin where the writer runs and every host it wrote to, each
  with how long its shares were written to at most. The response it carries
  acts on the origin alone, starts in shadow and is put in force from the
  screen on the reading shown; a writer no member is registered at is named by
  its address and no order is made against it. See
  [Encryption Across the Estate](multicluster.md#encryption-across-the-estate).

What the graph does not draw is stated where it would be looked for: no file
digest, sandbox verdict or malware family, because nothing in a freeze
carries one, no prevalence across other customers' estates, and no thread
injected into another process, which this agent does not trace.

## Accessibility

The console targets WCAG 2.2 Level AA, and the end-to-end suite runs axe-core
against six of its routes in both themes. See
[Dashboard Accessibility](../../operations/dashboard-accessibility.md).

## Configuration

The server reads one YAML file, validates it before use and keeps the previous
configuration when a reload fails validation. Every field, along with the
air-gapped and MSSP variants, is documented in
[Dashboard configuration](../../configuration/dashboard.md).

## Using the API directly

Nothing in the console is privileged: it reads the same endpoints an operator
can. For scripting, or to build a view the console does not have, use the REST
API with the Swagger UI (`http://localhost:8080/swagger-ui/` on the open source
agent, `http://localhost:8444/swagger-ui/` on the enterprise agent), or build
Grafana dashboards from the Prometheus metrics.

## REST API

The dashboard mounts no endpoint on the agent. There is no `dashboard` licence
feature and no route belongs to it: the console is a separate service that reads
the endpoints listed in
[Enterprise REST API](../../api-reference/rest-api-enterprise.md) and serves its
own surface rather than adding to the agent's.
