# Alert and case screens

> **Edition: Enterprise** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens a tenant works its alerts from, and the ones that check alerts
reach somebody.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Console notices | `/inbox` | - | What the console raised by itself for the tenant: a licence near its end, a quota nearly spent, degraded hosts, a scheduled hunt that matched, an agent that went silent. A notice is marked read, put off for a while or dismissed. Alerts from the datapath stay in the alert queue |
| Alerts | `/alerts` | - | The live queue, worst first, in pages. Opening an alert shows its flow attribution, MITRE mapping and what the people working the queue decided: status, holder and notes, stored by the agent beside the alert so two consoles read the same queue. From an alert, previous and next follow the queue as its filters leave it, J and K walk it, A acknowledges and E escalates. The queue says how many alerts a suppression set aside and links to `/suppressions` |
| Cases | `/cases` | licence feature `network-forensics` | The cases the tenant is working, open ones worst first: who holds each, how far along it is and how bad it was judged. A case lists the alerts it groups, the evidence they left and its own log, newest first. Response times are at `/cases/response-times`; see [Cases](../features/enterprise/cases.md) |
| Suppressions | `/suppressions` | - | What each suppression sets aside, until when, who made it and why, the ones about to lapse first, with lifted and expired ones kept as the record. Whoever may work cases ends one early |
| Alerting | `/alerting` | - | Every configured alert route replayed over the recorded alerts, so a route whose severity and component filter match nothing is visible. Routes are edited at `/alerting/edit` |
| MITRE ATT&CK | `/mitre` | - | A heat matrix of the techniques this tenant's alerts mapped to in the window, with the count beside each shade. It shows what was raised, not what the product can detect |
| Gaps | `/mitre-gaps` | - | Every technique of the catalogue the console ships against what the estate's agents have switched on, gaps first. Each coverage figure prints the numbers it is made of, and an agent that did not answer is named |
| Workload investigation | `/investigate` | licence feature `network-forensics`, permission `Investigate` | A bounded reading of one workload on one host: the workload by its cgroup number, the kind of reading and how long. Samples land on screen with what taking them cost the host, the reading can be stopped, and once it ends it can be kept in an open case. A link from an alert opens the form filled and starts nothing. Settings are at `/investigate/edit`; see [Network forensics](../features/enterprise/network-forensics.md) |
| Provider queue | `/queue` | licence feature `multi-tenancy` | The queue across every tenant a provider's analyst serves, each row naming its tenant. It narrows to one tenant, moves a picked set of alerts in one gesture, and lists the cases being worked, by tenant. A tenant the console could only partly read is named above the list |
