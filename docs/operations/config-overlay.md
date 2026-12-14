# Configuration overlay

A rule, policy, service, gateway, zone or domain on the DNS blocklist written through
the REST API, the CLI or the console is kept by the agent beside its
configuration file, in the configuration overlay. Every reload and every start
lays the overlay over the file, so what the API wrote survives both, and the
file stays what an operator reads first.

## What the overlay covers

Each entry names one section of the configuration by its dotted path, one entry
of that section, and either the entry as the file would carry it (`put`) or
the fact that the API removed it (`remove`).

| Section | Written by | An entry is told apart by |
|---|---|---|
| `l7.rules` | `POST`, `DELETE /api/v1/firewall/l7-rules` | `id` |
| `ratelimit.rules` | `POST`, `DELETE /api/v1/ratelimit/rules` | `id` |
| `nat.nptv6_rules` | `POST`, `DELETE /api/v1/nat/nptv6` | `id` |
| `ddos.policies` | `POST`, `DELETE /api/v1/ddos/policies` | `id` |
| `dns.blocklist.domains` | `POST`, `DELETE /api/v1/domains/blocklist` | the domain itself |
| `routing.gateways` | `POST`, `DELETE /api/v1/routing/gateways` | `id` |
| `zones.zones` | `POST`, `DELETE /api/v1/zones` | `id` |
| `zones.policies` | `POST`, `DELETE /api/v1/zones/policies` | `from` and `to` |
| `loadbalancer.services` | `POST`, `DELETE /api/v1/lb/services` | `id` |
| `loadbalancer.announce` | `POST /api/v1/lb/vips` | the section as a whole |
| `qos.pipes`, `qos.queues`, `qos.classifiers` | `POST`, `DELETE /api/v1/qos/pipes`, `/queues`, `/classifiers` | `id` |

The answer to each of these writes carries `ebpfsentinel-lifetime: stored`
([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)).
Other writes keep the lifetime that table gives them: firewall rules, for
instance, are kept beside the file's rules by a reload and do not outlive a
restart.

## How the overlay composes with the file

The rule is the same for every section:

- the file's entries come first, in the file's order;
- an overlay entry whose id the file carries replaces that entry where it
  stands;
- an overlay entry whose id the file does not carry is appended, in the order
  the writes were made;
- a removal takes the entry out, whether the file or an earlier write put it
  there. A removal of an id nobody carries any more is skipped, since the file
  may have dropped it since.

The overlay keeps each entry in the configuration's own shape, so a field the
section gains reaches the overlay without a change to it. The composed
configuration goes through the checks the agent runs on a file: an entry the
section no longer reads is skipped and logged at warning level, and when the
composed configuration is refused as a whole the agent runs the file alone,
says so in its log, and keeps the overlay so it can be listed and dropped.

Editing the file does not drop an overlay entry with the same id: the overlay
still replaces it at the next reload, and the agent logs each section the
overlay changes. Writing a section through `PUT /api/v1/config/{section}`
(`ebpfsentinel-agent config set`) does drop the overlay entries under that
section, since the section then says what it holds.

## Where it is kept

The overlay is a file, `config_overlay.redb`, in the directory of the audit
store (`audit.storage_path`). An agent that cannot open it logs why and keeps
API writes until the next reload, as the answer's `until-reload` lifetime says.
The gauge `ebpfsentinel_config_overlay_entries`, labelled by `section`, counts
the entries the overlay holds.

## Reading and dropping it

```bash
# Every entry, then one section
ebpfsentinel-agent config overlay list
ebpfsentinel-agent config overlay list --section ratelimit.rules

# Drop one entry, a section, or everything, then reload
ebpfsentinel-agent config overlay drop --section ratelimit.rules --id api-burst
ebpfsentinel-agent config overlay drop --section ratelimit.rules
ebpfsentinel-agent config overlay drop --all
```

The same through the REST API is `GET` and `DELETE /api/v1/config/overlay`
([reference](../api-reference/rest-api.md#get-apiv1configoverlay)). Dropping an
entry reloads the agent, which then runs what the file says for it; a drop
the reload refuses puts the entries back. In the console, the agent page's
**What the API wrote** tab lists the entries and drops them, one or all, for a
user allowed to push configuration.

## Where the file is the only source

`agent.api_writes: refuse` makes the configuration file the one source of
truth: the routes above answer `409 Conflict` with the code
`API_WRITES_REFUSED` and change nothing, and the change goes in the file
followed by a reload. A reload reads the setting again.

Use it wherever something else renders the file:

- The Kubernetes operator renders `agent.api_writes: refuse` into every agent
  it manages and refuses a `spec.config.raw` that changes it, since a write
  kept on the node would make the agent run something the custom resource
  does not say. Change the resource instead.
- A file kept in Git and rolled out by a configuration tool (Ansible, a
  GitOps controller writing a ConfigMap) is in the same position: set
  `refuse`, or the agent runs what the API wrote on top of what the
  repository says, and a review of the repository does not see it.

Setting `refuse` on an agent whose overlay holds entries does not drop them:
the agent keeps laying them over the file. List them with
`config overlay list` and drop them, or move them into the file first.
