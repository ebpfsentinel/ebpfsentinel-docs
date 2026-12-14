# Agent configuration screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

These screens each edit one section of an agent's configuration. The same
editor sits behind every settings path ending in `edit` that the other screens link to.

## How every configuration screen works

- A configuration belongs to one agent, so the screen opens on the agent it
  is reading and offers the estate's list to move between them. The section
  shows as a form or as YAML.
- The document is owned by the agent's own configuration file, or by the
  operator's CRD under Kubernetes, so copying and downloading it is always
  offered.
- Writing it back is offered where three things hold at once: the caller has
  `PushAgentConfig`, the agent was started with writes allowed, and the agent
  validates the change. Otherwise the agent refuses the write and the screen
  shows the refusal in the agent's words, which name the setting or line to
  change.
- A write goes to that agent alone. A change meant for a group is proposed
  instead: once a second operator agrees, it reaches one canary first, then
  the rest, from [Rollouts](fleet.md).
- An agent driven by a CRD takes the write and loses it at the next
  reconcile, and the screen says so before the write. See
  [Kubernetes operator](../features/enterprise/kubernetes-operator.md).
- When the agent could not be asked for its section, the screen says so
  rather than showing the console's defaults as the running configuration.

## The screens

| Screen | Path | Needs | Section | What it sets |
|--------|------|-------|---------|--------------|
| Configuration | `/configuration` | - | - | Every part of how the agents run: where it is written, how far it reaches and whether the hosts agree. A row opens its editor |
| AI and LLM security | `/ai-security` | licence feature `ai-llm-security` | `enterprise.ai_security` | Shadow AI detection, AI-aware DLP, exfiltration thresholds, encrypted DNS policy and custom providers. A state tab shows what the host runs now (the providers it recognises, the uses it saw, the prompt patterns, the busiest sources, the encrypted resolvers reached, the policy over agents calling models), each part changed there by whoever may push configuration; see [AI security](../features/enterprise/ai-security.md) |
| DNS entropy | `/dns-intel/entropy` | licence feature `ml-detection`, permission `PushAgentConfig` | `enterprise.dns_entropy` | Names that read as generated rather than typed, and labels long enough to carry data |
| Agent audit trail | `/agent-audit` | permission `PushAgentConfig` | `audit` | What the agent records about the acts taken against it, and how long it keeps them |
| Agent management | `/agent-management` | permission `PushAgentConfig` | `management` | Who reconciles this agent's configuration, and where that is done |
| Outbound reach | `/telemetry` | permission `PushAgentConfig` | `telemetry`, `egress` | Whether this agent sends the anonymous heartbeat and where it keeps the identifier it reports under; the private and internal destinations the agent may reach on its own (an internal MISP, a feed mirror, a mail relay) and the proxy its outbound clients go through, see [Egress](../configuration/egress.md) |
| Multi-cluster | `/federation/edit` | licence feature `multi-cluster` | `enterprise.multi_cluster` | Federated management: policy distribution, health monitoring and alert aggregation; see [Multi-cluster](../features/enterprise/multicluster.md) |
| Agent roles editor | `/agent-roles/edit` | licence feature `advanced-rbac` | `enterprise.advanced_rbac` | Custom roles, each with its grants and parent, on top of the built-in ones; see [Advanced RBAC](../features/enterprise/advanced-rbac.md) |
| Agent roles | `/agent-roles` | licence feature `advanced-rbac` | - | The roles every host decides its own API calls against, across the estate, the hosts carrying the most roles of their own first; choosing a host opens its roles and assignments. Roles are written at `/agent-roles/edit`, under Agent settings: they govern the agents' API, not who signs in to the console |
| Agent authentication | `/agent-auth` | permission `PushAgentConfig` | `auth` | Who may call the agent and how the agent recognises them: API keys with their role and namespaces, and the token settings |
| Tenants | `/tenants` | licence feature `multi-tenancy`, permission `PushAgentConfig` | `enterprise.tenants` | How this agent splits its estate (by interface, subnet or namespace) and what each tenant may use; see [Multi-tenancy](../features/enterprise/multitenancy.md) |
| Air-gapped feeds | `/airgap` | licence feature `air-gap`, permission `PushAgentConfig` | `enterprise.air_gap` | Threat feeds brought in on a disk, and how stale one may be before it is reported. A state tab shows the features air-gap mode switched off, the outbound attempts it refused, and the bundles imported with the age of the last; the node imports from its bundle directory, and can be asked first how old a bundle's feeds are; see [Air gap](../features/enterprise/airgap.md) |
| Detection content | `/content` | licence feature `content-channel`, permission `PushAgentConfig` | `enterprise.content` | Whether this node fetches signed detection content from the portal, how often, and where it keeps it. A state tab shows each set in force with its version, publication date, entry count and pin; a set is pinned, released or rolled back there, and a bundle copied onto the node is imported or only verified first; see [Content channel](../features/enterprise/content-channel.md) |
| Tamper protection | `/tamper-protection` | licence feature `tamper-protection`, permission `PushAgentConfig` | `enterprise.tamper_protection` | Who may stop the agent on this node (the stop keys) and what the kernel holds against everyone else; see [Tamper protection](../features/enterprise/tamper-protection.md) |
| High availability | `/ha` | licence feature `high-availability` | `enterprise.ha` | Leader-based clustering and state replication, with the interfaces each node holds. A state tab shows the node's role and term, each peer with whether the health check reaches it and which interfaces it holds, and the categories still catching up; on the leader, whoever may push configuration hands leadership over after a second click; see [High availability](../features/enterprise/high-availability.md) |
| Portal reporting | `/portal-reporting` | permission `PushAgentConfig` | `enterprise.portal` | What this deployment tells the customer portal about itself, and whether it sends usage counters as well; see [From purchase to reporting agents](../getting-started/from-purchase-to-reporting-agents.md) |
