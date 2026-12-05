# Dashboard screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

These pages list every screen the console's sidebar opens, by the path the
address bar shows, and what each one does. A screen is grouped with the
others of its subject:

| Page | Screens |
|------|---------|
| [Overview](overview.md) | Overview, boards, executive summary, posture, analytics |
| [Alerts and cases](alerting.md) | Inbox, alerts, cases, suppressions, alert routes, ATT&CK observed and gaps, investigation, the provider queue |
| [Network](network.md) | Firewall, workload identity, aliases, zones, segments, rate limits, DDoS, QoS, NAT, routing, load balancer |
| [Detection](detection.md) | Application firewall, protocol policies, IDS, IPS and staged rules, Sigma, ML engines, beaconing, DLP, the estate graph |
| [Intelligence](intelligence.md) | Alert enrichment, application attacks, DNS, JA4, TLS, threat intelligence, GeoIP, IOC search, post-quantum TLS |
| [Hunting](hunting.md) | Queries over the history store |
| [Response](response.md) | Response policies, SOAR webhooks, SIEM export |
| [Governance](governance.md) | Forensics, compliance, summaries, control assurance, attestation, seals, audit log |
| [Traffic](traffic.md) | AI agent traffic, capture, packet trace, connection tracking, maps of flows and services, vulnerabilities, exposure |
| [Fleet](fleet.md) | Hosts, kernel features, rollouts, upgrades, policy templates, containers, clusters, host findings |
| [Access and licence](access.md) | Sessions, auditor tokens, profile, licence |
| [Agent configuration](configuration.md) | The screens that edit one section of an agent's configuration |

## The rail

The rail on the left groups the screens by the job somebody opens them for:
**Home**, **Investigate and respond**, **Detections**, **Network policy**,
**Hosts and workloads**, **Network** and **Fleet and governance**. Its top
holds the tenant in scope and the search (**Ctrl K**), its foot the menu
carrying your name: profile, language, theme and sign out, and the console's
own settings, **Access** and **Agent settings**, which the rail does not
draw. Every group starts open; a group you fold stays folded in this
browser, except the group holding the screen on display. A screen with related views shows them as
one row of tabs under its heading (the firewall's rules, aliases, interface
groups, zones and VLANs), and every tab keeps its own address, so a link saved
before still lands. The line above a heading says which group a screen sits
in, and the **(i)** beside the heading folds out what the screen is for.

## What decides whether a screen is listed

A screen that needs a permission is listed only when the operator's role
grants it. A screen that needs a licence feature is always listed, and opens
when at least one agent in scope reports that feature in a valid licence.
When none does, the rail and the tabs draw a lock beside its name, and the
screen opens on a framed lock saying which licence feature opens it, with a
link to the licence screen; nothing is asked of the agents for it. Each page
names both where a screen has them; a screen naming neither is listed and
opens for every operator. Screens that read the
history store say so on screen when the console runs without one; see
[ClickHouse history store](../configuration/dashboard.md#clickhouse-history-store).

## Editors

Many screens read what the agents run and link to an editor at the same path
followed by `edit` (the QoS screen links to `/qos/edit`). Every editor works
the way the [agent configuration](configuration.md) screens do: one agent at a
time, the agent's own refusal shown in its words, and a change for a group of
agents proposed as a rollout.
