# Network screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens that read the packet policy the agents run: rules, the sets and
zones they match, and the shaping, translation and balancing around them.
Each reads what the agent reports, not the file it was written in.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Firewall | `/firewall` | - | The rule set in evaluation order, beside the load and attach state of the eBPF programs carrying it, since a rule enforces nothing when its program is not loaded. Rules are edited at `/firewall/rules`, provider tiers at `/firewall/tiers` on a licence carrying `fleet-management`, and `/trace` asks why one packet is dropped. Shadow rules on one host, what each would have done beside the rules in force, are put in force after a second press naming what the rule will do |
| Workload identity | `/workload-identity` | - | Which executables may reach the network. The rules are decided by the BPF LSM, so a node booted without `bpf` in `lsm=` holds them and enforces none; the screen says which case the chosen node is in, and `ebpfsentinel-agent ebpf host-check` answers on the host itself |
| Aliases | `/aliases` | - | The named sets rules match against, led by an alias the configuration defines and the agent did not load, and a rule naming an alias that does not exist. Edited at `/aliases/edit` |
| Interface groups | `/interface-groups` | - | The interface sets rules are scoped to, led by a rule scoped to a missing group, a group with no member, and an interface in no group. Edited at `/interface-groups/edit` |
| Zones | `/zones` | - | Every direction between two zones: the policies stated, and first the crossings nobody stated, which fall back to the source zone's default. Edited at `/zones/edit` |
| VLAN / QinQ | `/vlan` | - | The 802.1Q tags the firewall and QoS rules tell apart: rules naming no VLAN (every segment of a trunk), `vlan_id: 0` (untagged traffic alone), and a tag only one section names. Edited through `/firewall/rules` |
| Segments | `/segments` | - | Groups of workloads read off the flows the agents observed over a stated window, the replay of the proposed policy against the rules deployed, and the proposed rules to download. Nothing on this screen writes: a rollout goes through the firewall editor |
| Plan check | `/segments/plan` | permission `ViewCompliance`, licence carrying `compliance-reports` | A segmentation plan (zones, allowed flows) checked by one chosen host against the flows it observed, the same check as `ebpfsentinel-enterprise-agent compliance segmentation --file <PATH>`. Filed with the segments it describes; it writes nothing |
| Policy learning | `/learning` | - | The observation windows open across the estate, the hosts whose window refused destinations or missed part of its time first; choosing a host opens its windows below. Its settings are at `/learning/edit` |
| Network policy replay | `/netpol-replay` | - (replaying: permission `PushAgentConfig`) | Proposed network policies replayed against one node's traffic, pod by pod. The replay writes nothing, but the console sends it through the agent-configuration grant, so only a tenant administrator asks one; any other role reads that on the screen instead of a button |
| Rate limiting | `/ratelimit` | - | The hosts singled out of the section defaults, tightest first, each with its sustained rate against the widest one configured and how long a spike its burst absorbs. Edited at `/ratelimit/edit` |
| DDoS protection | `/ddos` | - | Live attacks beside the thresholds that declared them, and the history of past ones. Edited at `/ddos/edit` |
| QoS shaping | `/qos` | - | Classifiers, queues and the pipes that cap them, drawn as a tree, chains switched off included. Edited at `/qos/edit` |
| NAT | `/nat` | - | Translation rules split by direction, each in evaluation order, and the IPv6 prefix mappings. Edited at `/nat/edit` |
| Policy routing | `/routing` | - | Gateways in failover order with the destinations riding on each, the first usable one marked as the route in force, then the routing policies in the order the kernel tries them, each with what it selects, where it sends and whether it is in force or withdrawn. Edited at `/routing/edit` |
| Load balancer | `/loadbalancer` | - | Services and their backends, each backend with the share its weight calls for beside the share of live connections it takes. Edited at `/loadbalancer/edit` |

A rule proposed from a node's own observation opens in the firewall editor
with its diff against what the node runs, what the observation window could
not see and a replay against recorded traffic; taking it fills the editor
and writes nothing. See [Learning a first policy](../tutorials/first-policy-from-observation.md).
