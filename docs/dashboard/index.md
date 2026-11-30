# Dashboard screens

> **Edition: Enterprise** - screens of the [dashboard](../features/enterprise/dashboard.md)

These pages list every screen the console's sidebar opens, by the path the
address bar shows, and what each one does. A screen is grouped with the
others of its subject:

| Page | Screens |
|------|---------|
| [Overview](overview.md) | Overview, boards, executive summary, posture, analytics |
| [Alerts and cases](alerting.md) | Inbox, alerts, cases, suppressions, alert routes, MITRE, investigation, the provider queue |
| [Network](network.md) | Firewall, workload identity, aliases, zones, segments, rate limits, DDoS, QoS, NAT, routing, load balancer |
| [Detection](detection.md) | L7, IDS, IPS and staged rules, Sigma, ML detection, beaconing, DLP, the estate graph |
| [Intelligence](intelligence.md) | L7 enrichment and inspection, DNS, JA4, TLS, threat intelligence, GeoIP, IOC search, post-quantum TLS |
| [Hunting](hunting.md) | Queries over the history store |
| [Response](response.md) | Response policies, SOAR webhooks, SIEM export |
| [Governance](governance.md) | Forensics, compliance, summaries, control assurance, attestation, seals, audit log |
| [Traffic](traffic.md) | AI agent traffic, capture, packet trace, connection tracking, maps of flows and services, vulnerabilities, exposure |
| [Fleet](fleet.md) | Hosts, kernel features, rollouts, upgrades, policy templates, containers, clusters, host findings |
| [Access and licence](access.md) | Sessions, auditor tokens, profile, licence |
| [Agent configuration](configuration.md) | The screens that edit one section of an agent's configuration |

## What decides whether a screen is listed

A screen that needs a licence feature is listed only when an agent in scope
reports that feature, and a screen that needs a permission only when the
operator's role grants it. Each page names both where a screen has them; a
screen naming neither is listed for every operator. Screens that read the
history store say so on screen when the console runs without one; see
[ClickHouse history store](../configuration/dashboard.md#clickhouse-history-store).

## Editors

Many screens read what the agents run and link to an editor at the same path
followed by `edit` (the QoS screen links to `/qos/edit`). Every editor works
the way the [agent configuration](configuration.md) screens do: one agent at a
time, the agent's own refusal shown in its words, and a change for a group of
agents proposed as a rollout.
