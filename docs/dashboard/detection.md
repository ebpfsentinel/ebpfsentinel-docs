# Detection screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens that read the detection rules the agents run, and what the
detectors built on them flagged.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Application firewall | `/rules/l7` | - | Application-layer rules by protocol, in evaluation order, the rules that can never fire marked as such. Edited at `/rules/l7/edit` |
| Protocol policies | `/l7-policies` | licence feature `advanced-dlp` | What each protocol's policy decided, split between allowed, flagged and denied, then the reasons behind the ones not allowed. The agent serves a decision history rather than the policy document, so the screen reports enforcement; see [L7 per-protocol policies](../features/enterprise/l7-per-protocol-policies.md) |
| IDS / IPS | `/rules/ids` | - | Detection rules grouped by the protocol they inspect, severest first, with banners for rules asking to block under a service that only detects, rules pinned to one port, and severe rules switched off. Edited at `/rules/ids/edit`; Sigma imports at `/rules/ids/sigma` |
| IPS tuning | `/rules/ips/default` | - | Which rules stop traffic and which only alert, led by the ones alerting without blocking, then the blacklist the agent is dropping right now with how long each block still has to run. Edited at `/rules/ips/default/edit` |
| Staged rules | `/rules/staged` | - | The rules the fleet holds and does not enforce, grouped by the rule set each came from, with banners for those that would have stopped traffic and the detection rules their author marked severe |
| Process detections | `/rules/process` | - | Reverse shells, programs running from memory and shells started by a server, read off the process table of every host, the hosts with one still open first. Its settings are at `/processes/edit` |
| Ransomware | `/ransomware` | - | Where a process encrypting files was stopped, then which hosts are guarded and which are not |
| Write refusal | `/write-refusal` | - | Share writes refused across the estate, a host refusing for real ahead of one only recording what it would refuse. Its settings are at `/host-rules/edit` |
| Sigma rules | `/sigma` | licence feature `sigma-rules` | The Sigma rules each node translated and runs, connection rules and process rules apart, with the nodes running each. A file the agent refused never became a rule and is not listed; see [Sigma rules](../features/enterprise/sigma-rules.md) |
| ML engines | `/ml-detection` | licence feature `ml-detection` | What the model flagged, what it is reacting to, and the rules it proposes. Approving a suggestion turns it into a rule and needs the permission that promotes any other rule. Settings are at `/ml-detection/edit`; see [ML detection](../features/enterprise/ml-detection.md) |
| Beaconing | `/beaconing` | - | TLS clients handshaking with one destination on a clock, each row with its period, its spread and the client JA4, the steadiest first. Configured at `/tls-intel/edit` |
| DLP | `/rules/dlp` | - | What is watched for on the way out, grouped by class of data, thinnest cover first. Edited at `/rules/dlp/edit`; see [DLP](../features/enterprise/dlp.md) |
| DLP coverage | `/rules/dlp/coverage` | licence feature `tls-intelligence` | What is read out of each workload's TLS and what is not, uncovered first, each with the reason and the build id to copy |
| Estate graph | `/estate-graph` | licence feature `multi-cluster` | One writer encrypting other hosts' shares, drawn with the origin and every host it wrote to as nodes. Held in shadow, the response lists what it would have done on the origin, and a tenant administrator (permission `PushAgentConfig`) puts it in force there; any other role reads who may. A promotion that reached no decision is said on the screen and leaves the response in shadow. It never acts on the receiving hosts |
