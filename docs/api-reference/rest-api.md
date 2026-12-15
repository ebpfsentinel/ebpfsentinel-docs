# REST API Reference

This page describes the **open-source agent**. The enterprise agent is a
separate binary listening on a port of its own, and its surface is
documented in [Enterprise REST API](rest-api-enterprise.md).

Base URL: `http://localhost:8080` (or `https://` with TLS enabled)

## Rate limiting

Requests are charged to a per-IP token bucket, and which bucket depends on
what is being called rather than on who is calling.

| Group | Sustained | Burst | Configurable |
|-------|-----------|-------|--------------|
| `/healthz`, `/readyz` | not limited | - | No |
| `/metrics` | 30 requests/minute per IP | 10 | No |
| Read routes under `/api/v1/` | `read_per_minute`, default 200/minute per IP | `read_burst`, default 200 | Yes, in [`agent.api_rate_limit`](../configuration/agent.md#api-rate-limits) |
| Write routes under `/api/v1/` | `write_per_second`, default 1/second per IP | `write_burst`, default 60 | Yes, in [`agent.api_rate_limit`](../configuration/agent.md#api-rate-limits) |
| Every `/api/v1/` route, when `auth.enabled` | 600 requests/minute per IP | 30 | No |

The probes are unlimited on purpose: a kubelet that cannot get a readiness
answer restarts a healthy agent.

A route counts as a write when it changes state **or reaches out to the
network**, whatever it costs the agent to serve. `POST /api/v1/threatintel/feeds/refresh`
is the case that matters: it starts an outbound download of every enabled
feed, so it is throttled as a write and additionally runs single-flight,
answering `409 Conflict` with the code `API-057` to a caller
arriving while a cycle is already fetching.

Over the burst, the request answers `429 Too Many Requests` with a
`Retry-After` header in seconds. **Loopback is exempt from the write limit
by default** through `exempt_loopback`, so local CLI tooling is never
throttled; the read, metrics and auth-enabled limits have no exemption. A
peer whose address the server cannot determine is keyed under one shared
bucket rather than waved through.

The enterprise agent listens on a port of its own and limits it its own
way, reading the same `agent.api_rate_limit` block so both ports
are tuned once. See
[Rate limiting](rest-api-enterprise.md#rate-limiting) for what differs.

## Public Endpoints

No authentication required.

### GET /healthz

Liveness probe.

```bash
curl http://localhost:8080/healthz
```

```json
{"status": "ok"}
```

### GET /readyz

Readiness probe. Returns eBPF program load status.

```bash
curl http://localhost:8080/readyz
```

```json
{"status": "ready", "ebpf_loaded": true}
```

A `not_ready` answer says why. Two optional lists appear only when non-empty,
and each one is a different problem:

```json
{
  "status": "not_ready",
  "ebpf_loaded": false,
  "attach_blocked": [
    "xdp-firewall on eth0: interface eth0 already has an XDP program attached (id 42, native). It is held by a BPF link, so only the process owning that link can replace it. The kernel allows one XDP program per interface, so this one cannot attach on top."
  ]
}
```

- `attach_blocked` - the program loaded but could not reach the wire. This is
  the nested-XDP case under Docker and Kubernetes, where the container runtime's
  own program owns the interface. It is a property of the host, not a fault in
  the agent, and no restart will clear it.
- `kernel_helpers_missing` - the kernel does not offer something a program
  needs, so the agent refused to load it. See
  `/api/v1/ebpf/kernel-features`.
- `datapath_stalled_secs` - the programs are loaded and attached, and the task
  that drains their ring buffers has stopped: this many seconds since its last
  pass, where a pass happens every 10 ms whether or not traffic arrived. It is a
  wedged agent rather than a quiet network, so a restart is the fix, and on a
  systemd host the same reading withholds the watchdog keep-alive and the
  restart happens by itself.

Neither list present, and `ebpf_loaded: false`, means the agent simply has not
finished loading yet.

One further list, `flow_sinks_unhealthy`, names flow-export sinks that cannot
reach their destination. It is reported and does not change `status`: a dead
SIEM must not evict a node that is still enforcing traffic. See
[Flow Export Configuration](../configuration/flow-export.md).

## Protected Endpoints

Authentication is on unless the configuration turns it off, so these routes
answer `401` without a credential. Present it as `Authorization: Bearer <key>`
or `X-API-Key: <key>`; either header takes an API key, a JWT or an OIDC token,
since the value is handed to whichever providers are configured rather than
sorted by its shape.

With no method named under `auth:`, the key is the one the agent drew for
itself at first start and kept at `auth.bootstrap_key_path`, `0600` inside a
`0700` directory. The examples below read it from the environment:

```bash
export EBPFSENTINEL_TOKEN=$(sudo cat /var/lib/ebpfsentinel/auth/api-key)
```

`ebpfsentinel-agent` reads the same variable, and takes `--token` instead. See
[Authentication](../configuration/auth.md).

A write refuses a field it does not know: a request body carrying a key the
route does not read, a misspelt `dstport` for `dst_port` say, answers
`422 Unprocessable Entity` naming the key, and nothing is changed. Without
this the rule would be created without the field.

### Errors

A refusal is a problem document (RFC 9457) served as
`application/problem+json`:

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/API-013",
  "title": "Rule not found",
  "status": 404,
  "detail": "rule fw-9 not found",
  "code": "API-013"
}
```

`code` is stable: it is never renumbered, and a code that stops being used is
retired rather than given to another refusal. `type` is the page that explains
it, `title` the catalogue's name for it and `detail` what this request did
wrong. A configuration refusal adds `errors`, one entry per reason with its own
`CFG` code, `type`, `message` and, where known, `path`, `line` and `column`.
A script reads `code`; `detail` is for a person and its wording may change. A
`500` says only that something failed inside the agent, under `API-007`; the
agent's log carries the same code beside the cause.

Every refusal the framework itself writes - a body that is not JSON, a route
that does not exist, a method the route does not take - arrives in the same
shape, with the framework's sentence as `detail`.

| Code | Status | Meaning |
|---|---|---|
| `API-001` | 401 | Authentication required |
| `API-002` | 403 | Role does not allow this call |
| `API-003` | 403 | Namespace outside the caller's scope |
| `API-004` | 403 | Traffic outside the caller's namespaces |
| `API-005` | 403 | Permission denied |
| `API-006` | 429 | Too many requests |
| `API-007` | 500 | Internal error |
| `API-008` | 503 | Agent not ready |
| `API-009` | 404 | Section not enabled on this agent |
| `API-010` | 400 | Request refused by validation |
| `API-011` | 400 | Malformed request |
| `API-012` | 404 | Resource not found |
| `API-013` | 404 | Rule not found |
| `API-014` | 409 | Rule already exists |
| `API-015` | 400 | Invalid rule |
| `API-016` | 404 | Alert not found |
| `API-017` | 400 | Invalid triage |
| `API-018` | 400 | Invalid status |
| `API-019` | 400 | Invalid severity |
| `API-020` | 404 | Learning session not found |
| `API-021` | 409 | Learning session already running |
| `API-022` | 400 | Invalid learning request |
| `API-023` | 404 | Zone not found |
| `API-024` | 404 | Zone policy not found |
| `API-025` | 409 | Zone conflict |
| `API-026` | 400 | Invalid zone |
| `API-027` | 404 | Gateway not found |
| `API-028` | 409 | Gateway conflict |
| `API-029` | 400 | Invalid gateway identifier |
| `API-030` | 400 | Invalid routing policy |
| `API-031` | 404 | Capture not found |
| `API-032` | 409 | Capture conflict |
| `API-033` | 404 | IPS rule not found |
| `API-034` | 404 | Blacklist entry not found |
| `API-035` | 400 | Blacklist entry refused |
| `API-036` | 507 | Blacklist entry not installed |
| `API-037` | 404 | Pattern not found |
| `API-038` | 400 | Invalid pattern |
| `API-039` | 404 | Process not found |
| `API-040` | 404 | Response not found |
| `API-041` | 404 | Root not found |
| `API-042` | 404 | Overlay entry not found |
| `API-043` | 400 | Overlay target required |
| `API-044` | 400 | Invalid address |
| `API-045` | 400 | Invalid prefix |
| `API-046` | 400 | Invalid scope |
| `API-047` | 400 | Invalid window |
| `API-048` | 400 | Invalid trace request |
| `API-049` | 400 | Invalid policy identifier |
| `API-050` | 400 | Invalid nonce |
| `API-051` | 400 | Invalid manifests |
| `API-052` | 400 | Invalid credential |
| `API-053` | 400 | Enforcement failed |
| `API-054` | 400 | External alias update refused |
| `API-055` | 400 | Unknown format |
| `API-056` | 400 | Workload not named |
| `API-057` | 409 | Refresh in progress |
| `API-058` | 409 | No configuration file |
| `API-059` | 422 | Configuration document refused |
| `API-060` | 409 | API writes refused by the configuration |
| `API-061` | 409 | Conflict with the current state |
| `API-062` | 422 | Request refused by a check |

### Lifetime of a write

The configuration file is what a restart reads, and what a reload
(`POST /api/v1/config/reload` or `SIGHUP`) reads again. A write through the
API changes the running agent; whether that change outlives a reload or a
restart depends on the route, and the answer says which. Every accepted write
(any `2xx` to a `POST`, `PUT`, `PATCH` or `DELETE`) carries one header:

```text
ebpfsentinel-lifetime: until-restart
```

A refused write changed nothing and carries no header. The OpenAPI document
declares the header on the success answers of every write route.

| Value | Meaning |
|---|---|
| `until-reload` | The next configuration reload puts back what the configuration file says, and so does a restart. |
| `until-restart` | A configuration reload keeps it; a restart drops it and starts from the configuration file. |
| `until-expiry` | Written down with its time to live: a reload keeps it, a restart puts it back for the time it has left when the agent has a storage path, and it ends when its time runs out. |
| `stored` | Written to the agent's store: a reload and a restart both keep it. |
| `config-file` | Written to the configuration file: a reload and a restart both apply it. |
| `none` | An action that leaves no setting behind. |

| Route | Lifetime | Note |
|---|---|---|
| `POST /api/v1/firewall/rules` | `until-restart` | The rule answers with `origin: "api"` and a reload keeps it beside the file's rules. A file rule with the same `id` replaces it at the next reload. |
| `DELETE /api/v1/firewall/rules/{id}` | `until-reload` or `until-restart` | Answered per rule: `until-reload` for a rule the file gave, which comes back at the next reload; `until-restart` for a rule the API wrote, which neither a reload nor a restart brings back. |
| `POST`, `DELETE /api/v1/firewall/l7-rules` | `stored` | Kept in the [configuration overlay](../operations/config-overlay.md). |
| `PATCH /api/v1/ips/rules/{id}` | `until-reload` | |
| `POST /api/v1/ips/blacklist` | `until-expiry` | |
| `DELETE /api/v1/ips/blacklist/{ip}` | `stored` | |
| `POST`, `DELETE /api/v1/ratelimit/rules` | `stored` | Kept in the configuration overlay. |
| `POST`, `DELETE /api/v1/nat/nptv6` | `stored` | Kept in the configuration overlay. |
| `PUT /api/v1/aliases/{id}/content` | `until-restart` | The content stays while the alias stays external. |
| `POST`, `DELETE /api/v1/ddos/policies` | `stored` | Kept in the configuration overlay. |
| `POST`, `DELETE /api/v1/domains/blocklist` | `stored` | Kept in the configuration overlay. |
| `POST`, `DELETE /api/v1/routing/gateways` | `stored` | Kept in the configuration overlay. |
| `POST`, `DELETE /api/v1/zones` and `/api/v1/zones/policies` | `stored` | Kept in the configuration overlay. |
| `POST`, `DELETE /api/v1/lb/services`, `POST /api/v1/lb/vips` | `stored` | Kept in the configuration overlay. |
| `POST /api/v1/lb/vips/grant` | `until-restart` | The grant also ends when its seconds run out, and a reload that changes the elected role takes it back. |
| `POST`, `DELETE /api/v1/qos/pipes`, `/api/v1/qos/queues`, `/api/v1/qos/classifiers` | `stored` | Kept in the configuration overlay. |
| `POST /api/v1/responses/manual` | `until-expiry` | |
| `DELETE /api/v1/responses/{id}` | `stored` | |
| `POST /api/v1/alerts/{id}/false-positive`, `PATCH /api/v1/alerts/{id}/triage`, `POST /api/v1/alerts/triage` | `stored` | |
| `POST /api/v1/learning/sessions`, `POST /api/v1/learning/sessions/{id}/stop` | `stored` | |
| `POST /api/v1/captures/manual` | `until-restart` | A capture also ends at its duration. |
| `PUT /api/v1/config/{section}` | `config-file` | The overlay entries under the section are dropped: the file now says what the section holds. |
| `DELETE /api/v1/config/overlay` | `stored` | The dropped entries stay dropped. |
| `POST /api/v1/config/{section}/validate` | `none` | Nothing is written. |
| `DELETE /api/v1/captures/{id}`, `POST /api/v1/trace`, `POST /api/v1/netpol/replay`, `POST /api/v1/conntrack/flush`, `DELETE /api/v1/dns/cache`, `POST /api/v1/threatintel/feeds/refresh`, `POST /api/v1/config/reload`, `POST /api/v1/agent/stop` | `none` | |

A rule, policy, service or domain written through the routes marked
"Kept in the configuration overlay" is written to the agent's store and laid
over the configuration file by every reload and every start, so it outlives
both. The answer says `until-reload` instead where the agent has no storage
path, or where the file's section could not carry the entry. An agent set to
`agent.api_writes: refuse` answers those routes `409 Conflict` and changes
nothing: its configuration file is the only source, as on an agent the
Kubernetes operator renders. See [Configuration overlay](../operations/config-overlay.md)
for how the overlay composes with the file, how to read it and how to drop it.

A change meant to live in the configuration file itself goes through
`PUT /api/v1/config/{section}` or an edit of the file followed by a reload.

### Agent

#### GET /api/v1/agent/status

Agent status including version, uptime, loaded features, and what the agent
sees of the containers on this node.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/agent/status
```

```json
{
  "status": "running",
  "version": "0.1.0",
  "uptime_seconds": 1234,
  "ebpf_loaded": true,
  "rule_count": 12,
  "firewall_enabled": true,
  "firewall_mode": "block",
  "container_coverage": {
    "proc_root": "/host/proc",
    "host_proc": true,
    "resolver": true,
    "docker": "on",
    "podman": "on",
    "lxc": "on",
    "kubernetes": "off_not_in_cluster",
    "podman_runtimes": [
      { "uid": null, "socket": "/run/podman/podman.sock", "reach": "reachable" },
      { "uid": 1000, "socket": "/run/user/1000/podman/podman.sock", "reach": "no_socket" }
    ]
  },
  "config": {
    "document_sha256": "9f2c...e41a",
    "loaded_at": 1793000000,
    "runtime_writes": 1,
    "last_runtime_write": {
      "method": "POST",
      "path": "/api/v1/firewall/rules",
      "subject": "ci-pipeline",
      "at": 1793000420
    }
  }
}
```

`config` says which configuration document the agent runs and what changed
its policy since. `document_sha256` is the SHA-256 of the document's bytes as
last loaded, null before the first load, so whoever wrote the document can
compare it with the digest of what they wrote. `runtime_writes` counts the
policy writes the API accepted outside that document since the process
started, with the last one beside it; triage, a feed refresh, a reload, a
capture and other writes that change no policy the document owns are not
counted. `subject` names who sent the last write: the subject of the token,
or the name of the API key; it is absent when the API runs without
authentication. A reload does not reset the count and a restart does. The operator
reads this block to report drift, see
[Rolling an upgrade out](../operations/upgrade-rollout.md#what-drift-means).

`container_coverage` is a verdict rather than a copy of the configuration: it
reports the procfs the agent actually reads, whether that procfs is the node's
(`host_proc`, which is what covers a neighbouring container without sharing the
pid namespace), whether the cgroup resolver is running, and where each metadata
enricher ended up.

| Enricher value | Meaning |
|----------------|---------|
| `on` | Running: alerts carry the workload's name, image and labels |
| `off_no_socket` | Enabled, but the runtime socket is not there; alerts keep the container id and lose the names |
| `off_not_in_cluster` | Enabled, but no Kubernetes API is reachable from this process |
| `off_unavailable` | Enabled and reachable, and the client could not be built |
| `off_by_configuration` | Turned off in the configuration |
| `off_not_built` | This build does not carry the enricher |
| `starting` | The agent has not finished building its enrichers yet |

`podman_runtimes` lists every Podman runtime the agent has gone to since it
started: `uid` is null for the rootful one and the owning user for a rootless
one, and `reach` says whether its containers are named.

| `reach` | Meaning |
|---------|---------|
| `reachable` | The runtime answers; its containers carry their name, image and labels |
| `no_socket` | No socket at that path: the user's `podman.socket` is not enabled, or the path is not mounted |
| `refused` | The socket refused the agent, which reads it only as root or as the owning user |
| `unavailable` | The socket accepted nothing in time |
| `rootless_off` | A rootless container was seen with `container.podman.rootless` off |

The list is empty until a Podman container is first seen, and with the
enricher off.

The same values back the container rows of the
[deployment matrix](../features/deployment-matrix.md#what-the-node-itself-reports),
so the page and the node can be compared.

#### POST /api/v1/agent/stop

Stop the agent and keep it stopped. The request is recorded under the
caller's name with its reason, the agent shuts down in order and exits with
status `79`, which its service unit does not restart. The answer leaves before
the shutdown starts. A stop by any other means is raised as an alert at the
next start. `503` where nothing wired the stop (an agent embedded in another
process).

```bash
curl -X POST -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"reason": "kernel upgrade"}' \
  http://localhost:8080/api/v1/agent/stop
```

```json
{ "status": "stopping", "exit_code": 79 }
```

In a container, whose runtime restarts on any exit status, the stop is armed
instead: the agent keeps running, and the runtime's own stop inside the window
is recorded as this one (see
[Docker](../operations/deployment/docker.md#docker-cannot-prevent-a-stop)).

```json
{ "status": "armed", "window_seconds": 300 }
```

#### GET /api/v1/agent/identity

Agent identity metadata. Surfaces the operator-managed flag and the
optional operator UI deep-link URL configured under the top-level
`management:` block. Hot-reloadable: a config reload that toggles either
field is reflected on the next call without restart.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/agent/identity
```

```json
{
  "version": "0.1.0",
  "hostname": "agent-01",
  "uptime_seconds": 1234,
  "operator_managed": true,
  "operator_endpoint": "https://operator.example.com:9443/ui"
}
```

`operator_endpoint` is omitted from the JSON when unset. Defaults are
`operator_managed = false` and `operator_endpoint = null`.

#### GET /api/v1/config

Current configuration (secrets sanitized).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/config
```

#### POST /api/v1/config/reload

Trigger configuration reload. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/config/reload
```

The file is first put through the checks the agent runs at start, so a file
the agent would not boot on answers `400` with its configuration code (`CFG-003`
to `CFG-007`) before the reload runs. The answer then waits for the reload task: `ok` once the agent runs
the file, `400 CFG-008` with the reason when the reload refused it
(the agent keeps the configuration it was running), and `pending` when the
reload had not finished in time.

```json
{
  "status": "ok",
  "message": "configuration reloaded; alerting take effect at the next restart",
  "pending_restart": ["alerting"]
}
```

`pending_restart` names what the file changes since the agent started that a
reload does not apply: a block by its key (`alerting`), a key inside a
reloaded block by its dotted path (`qos.enabled`), a kernel table sized at
start by the setting that sizes it. It is empty when the agent runs
everything the file says, and while the answer is `pending`. See
[Hot Reload](../operations/hot-reload.md#not-reloaded).

#### PUT /api/v1/config/{section}

Write one section of the agent's configuration file and reload. Requires
`admin` role, and is refused unless `agent.config_writes` is `allowed`.

The body carries the section as a YAML document rooted at its own key, which
is how the dashboard's configuration screens render a section, so a section
read, edited and sent back needs no reshaping:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X PUT http://localhost:8080/api/v1/config/ids \
  -H 'Content-Type: application/json' \
  -d '{"yaml": "ids:\n  enabled: true\n"}'
```

The merged document goes through the checks the agent runs at start before it
replaces anything (`400` with its `CFG` code otherwise: a rule scoped to an
interface the agent does not watch parses, and is still refused here), and it
lands by rename, so a rejected edit leaves the file exactly as it was and an
accepted one is never half-written. Writes are taken one at a time: a second
write waits for the first to land and be answered. The answer is the reload
answer above: `ok`, `pending`, or `400 CFG-008` when the reload refused
the file the write just landed, with `pending_restart` naming what waits for
a restart.

Secrets do not round-trip as such. `GET /api/v1/config` masks every secret as
`***`, and a URL that can carry a token in its path or query (a threat feed,
a DNS blocklist feed, an alias source, an alerting webhook) as its scheme and
host followed by `/***`, for example `https://feeds.example.com/***`.
Wherever the submitted document still holds a mask, the value already on disk
is kept:

- a URL mask is restored only when the file holds a URL with that scheme and
  host at the same place; another host is refused;
- an item of a list (a feed, an alerting route) is matched to the file by its
  `id`, or by its `name` when it has no `id`, never by its position, so
  removing or reordering an item cannot hand one item's secret to another.
  An item with no key, or whose key names no item or several, keeps no
  secret.

A mask the file cannot answer is refused with `400 CFG-011`, naming
the key, rather than guessed at or written as asterisks; the way to change a
secret is to write it out.

An accepted write also drops every entry of the
[configuration overlay](../operations/config-overlay.md) under that section:
the section now says what it holds, and an entry the API wrote earlier is not
laid over it again.

#### GET /api/v1/config/overlay

What the API wrote over the configuration file and keeps across reloads and
restarts. Requires `viewer` role. `section` narrows the answer to one section
by its dotted path, `tenant` to the writes made for one tenant.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/config/overlay?section=ratelimit.rules"
```

```json
{
  "api_writes": "overlay",
  "stored": true,
  "entries": [
    {
      "section": "ratelimit.rules",
      "id": "api-burst",
      "change": "put",
      "entry": {"id": "api-burst", "rate": 200, "burst": 400, "algorithm": "token_bucket"},
      "written_at_ns": 1796000000000000000,
      "author": "ops@example.com"
    }
  ]
}
```

`api_writes` is the agent's `agent.api_writes`; `stored` is `false` on an
agent with no storage path, where nothing is kept and a write lasts until the
next reload. An entry is a `put` (the entry as the file would carry it, a
string for a value list such as `dns.blocklist.domains`) or a `remove` (the
id the API took out of the file's list). An unknown section answers
`400 CFG-009`.

#### DELETE /api/v1/config/overlay

Drop entries from the overlay and reload, so the agent runs again what the
file says for them. Requires `admin` role. Name one entry
(`section` and `id`), a whole section (`section`), or every entry
(`all=true`):

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE \
  "http://localhost:8080/api/v1/config/overlay?section=ratelimit.rules&id=api-burst"
```

The answer, `200`, lists the entries dropped under `dropped` and the reload
under `reload` (`ok`, or `pending` when it had not finished in time). Naming
nothing, or an `id` without its `section`, answers
`400 API-043`; an unknown section `400 CFG-009`; an
entry the overlay does not hold `404 API-042`; an agent with
no storage path `503`. When the reload refuses the result, the entries are
put back and the answer is `400 CFG-008`.

#### POST /api/v1/config/{section}/validate

Check one section the way `PUT /api/v1/config/{section}` would, and write
nothing. Requires `admin` role, and is answered where `agent.config_writes` is
`refused`, since it changes nothing. The body is the same as the write's:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/config/firewall/validate \
  -H 'Content-Type: application/json' \
  -d '{"yaml": "firewall:\n  rules:\n    - id: r1\n      priority: high\n      action: deny\n"}'
```

The section is merged into the file on disk and the result goes through the
checks the agent runs at start, then is dropped: nothing is staged, written or
reloaded. A section that would be taken answers `200 {"valid": true}`. One that
would be refused answers `422` with every reason under `errors`, each
with its `code` (`CFG-003` YAML that does not parse, `CFG-004` unknown key,
`CFG-005` wrong type, `CFG-006` refused value, `CFG-007` missing key, `CFG-009`
unknown section, `CFG-010` section missing from the text, `CFG-011` mask with
nothing behind it), the `type` page that explains it, its `message`, and where known the dotted
`path` of the key and the `line` and `column` of that key in the text sent:

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/CFG-005",
  "title": "Value of the wrong type",
  "status": 422,
  "detail": "configuration rejected: YAML parse error: firewall.rules[0].priority: invalid type: string \"high\", expected u32",
  "code": "CFG-005",
  "errors": [
    {"type": "https://docs.ebpfsentinel.io/errors/CFG-005", "code": "CFG-005", "message": "configuration rejected: YAML parse error: firewall.rules[0].priority: invalid type: string \"high\", expected u32", "path": "firewall.rules[0].priority", "line": 4, "column": 17}
  ]
}
```

An unknown section answers `404 CFG-009`, and an agent started without
a configuration file `409 API-058`. A text that does not parse carries
the line and column where parsing stopped and no `path`.

#### GET /api/v1/config/{section}/schema

The JSON Schema (draft 2020-12) of one section, with the definitions it refers
to under `$defs`. Requires `viewer` role. It is read off the same types the
agent parses the file into, so a key it lists is a key the agent reads, with
the sentence that documents it as `description`. A section whose content the
agent keeps as raw YAML is the schema that accepts anything. An unknown section
answers `404 CFG-009`.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/config/ids/schema
```

#### GET /api/v1/ebpf/status

Per-program eBPF load status, plus any attach the kernel refused.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/status
```

```json
{
  "programs": [{"name": "xdp-firewall", "loaded": true}],
  "attach_blocked": [
    {
      "program": "xdp-firewall",
      "interface": "eth0",
      "reason": "interface eth0 already has an XDP program attached (id 42, native). The kernel allows one XDP program per interface, so this one cannot attach on top.",
      "nested_xdp": true
    }
  ]
}
```

`loaded` and attached are different states: a program can be in the kernel and
still not see a packet because its hook was taken. `attach_blocked` is omitted
when empty, and `nested_xdp: true` marks the case where another XDP program owns
the interface.

A program that is not loaded carries the code of its last failure, the page that
explains it and the loader's words, and each refused attach carries `EBPF-005`:

```json
{"name": "xdp-firewall", "loaded": false, "error_code": "EBPF-005",
 "doc": "https://docs.ebpfsentinel.io/errors/EBPF-005",
 "error": "interface eth0 already has an XDP program attached (id 42, native). ..."}
```

| Code | Failure |
|---|---|
| `EBPF-001` | The object file could not be read from the eBPF directory |
| `EBPF-002` | The program calls a helper this kernel does not offer for its type |
| `EBPF-003` | The verifier refused the program |
| `EBPF-004` | The kernel refused to create one of its maps |
| `EBPF-005` | The kernel refused the attach to its hook |
| `EBPF-006` | The program calls kfuncs of a kernel module that is not loaded |
| `EBPF-007` | The warden's guard refused a load that was not signed |
| `EBPF-008` | The object did not parse or relocate against this kernel |
| `EBPF-009` | Any other failure while loading or wiring the program |

The same failures are listed under `load_failures` in
`/api/v1/ebpf/kernel-features`, and the agent logs each one once as
`eBPF program not loaded` with `error.code` and `error.doc`.

#### GET /api/v1/ebpf/kernel-features

What the running kernel offers the eBPF programs, measured once at startup and
cached. `missing_required` is the actionable field: any entry there names an
object the agent refuses to load, and it also holds `/readyz` at `not_ready`.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/kernel-features
```

```json
{
  "probed": true,
  "load_mode": "privileged",
  "program_types": [{"program_type": "xdp", "supported": true}],
  "helpers": [{"program_type": "xdp", "helper": "bpf_map_lookup_elem", "supported": true}],
  "missing_required": []
}
```

`probed: false` means nothing was measured, not that a feature is absent - the
probe needs `CAP_BPF`, which the default BPF-token load path deliberately does
not hold. In that case `reason` explains why and `missing_required` is empty.
Only helpers are probed; kfuncs and map types carry no probe and stay covered by
the documented kernel floor.

Two lists say what loaded with less than it was built for. `degraded_programs`
names each program loaded with an optional kfunc switched off because the module
that registers it was absent (`fou`, `xfrm_interface`), with the kfuncs, the
reason, and `declared`: `false` when the kernel's BTF does not name the kfunc at
all, `true` when it does and the kernel still refused the program calling it. `weakened_rules` names each configured rule
that loses something by it, with the area it belongs to; a reload recomputes it.
Both are empty on a host that loaded everything. A program stays degraded until
the agent restarts with the module loaded:

```json
"degraded_programs": [
  {
    "program": "tc_nat_egress",
    "kfuncs": ["bpf_skb_set_fou_encap"],
    "declared": false,
    "reason": "the kernel BTF does not declare `bpf_skb_set_fou_encap`"
  }
],
"weakened_rules": [
  {
    "area": "nat",
    "detail": "NAT rule via-fou adds a FOU header, but this kernel has no bpf_skb_set_fou_encap (load the fou module, then restart the agent): the rule translates without the encapsulation"
  }
]
```

Four blocks beside the probe say what actually attached on this host rather
than what the kernel claims to support: `attribution`, `process_tracing`,
`workload_firewall` and `process_signal`, each carrying `attached` and the
reason where nothing did, plus the hooks that took. They are read from the
attach itself, because a kernel offering a program type can still refuse the
attach.

`workload_firewall` carries `dns_rule` while
[`firewall.dns_clients`](../configuration/workload-firewall.md#processes-allowed-to-resolve)
is on, and `null` otherwise: the mode, the ports the rule is decided on (53 and
853), the resolvers as CIDRs, how many workloads may resolve anywhere, and
`not_covered`, one sentence for each thing a rule on those ports does not
decide. It is published in the same answer as what the rule allows, so a policy
on two ports never reads as a policy on DNS as a whole:

```json
"dns_rule": {
  "mode": "observe",
  "ports": [53, 853],
  "resolvers": ["127.0.0.53/32", "10.96.0.10/32"],
  "clients": 1,
  "not_covered": [
    "DNS over HTTPS is HTTPS on port 443, decided by the rules on that port and not by this block",
    "a query handed to a proxy leaves the node as the proxy's own connection, so this block decides the proxy and not the process that asked it",
    "a resolver listening on a port other than 53 or 853 is not recognised as one",
    "a listed resolver forwards whatever names it is asked, so what goes out through it is decided by the resolver and not by this block"
  ]
}
```

A fifth, `quarantine`, carries no attach of its own: it rides the workload
firewall's hooks, so what it reports is whether the capability is armed on this
node rather than whether anything attached.

`process_signal` is the one capability that can stop a running program, so it
reports its blast radius with its state:

```json
{
  "process_signal": {
    "attached": true,
    "reason": null,
    "signal": 9,
    "window_ms": 2000,
    "protected": 15,
    "immediate": true,
    "immediate_reason": null
  }
}
```

`signal` is the signal a kill would send. `immediate: true` says the kernel
lets the agent name its target (`bpf_send_signal_task`, found from Linux 6.13
by loading a program rather than by reading the version), so the signal lands
at once, even on a process computing without a single system call. Where it
is `false`, `immediate_reason` says why in one sentence and the signal waits
for the target's next system call: `window_ms` is then how long the kernel
keeps looking, and a target that makes no system call inside that window is
reported as a survivor rather than assumed dead. `protected` counts
the process ids the kernel refuses to signal whatever a rule asks, and is never
zero while the capability is on, since the agent itself is one of them.
`attached: false` is the answer on every node that did not turn the capability
on, which is the default. See
[Response Configuration](../configuration/response.md).

`quarantine` reports the capability that cuts a workload off the network while
leaving it running:

```json
{
  "quarantine": {
    "armed": true,
    "reason": null,
    "window_ms": 900000,
    "tears_down_flows": true,
    "protected": 13
  }
}
```

`window_ms` is how long a quarantine lasts when the rule names no duration.
`tears_down_flows` is the field to read before believing a workload is
contained: `false` means it can open nothing new and keeps every connection it
already had. `protected` counts the cgroups the agent refuses to quarantine
whatever a rule asks, and is never zero while the capability is on, since the
agent's own cgroup is one of them. `armed: false` is the answer on every node
that did not turn the capability on, which is the default, and `reason` says
which of the three it is: off in the configuration, the workload firewall's
object carrying no quarantine map, or its hooks not attached.

`bpf_lsm` says whether a program attached at a Linux security module hook can
load on this host. It is read from the host rather than from any attach, so it
answers before anything that needs it is configured:

```json
{
  "bpf_lsm": {
    "active": false,
    "built": true,
    "modules": ["lockdown", "capability", "landlock", "yama", "apparmor"],
    "reason": "bpf is not among the active security modules",
    "remedy": "add bpf to the lsm= kernel boot parameter, keeping the modules already active, and reboot: lsm=lockdown,landlock,yama,apparmor,bpf"
  }
}
```

`active` is the one to read: `true` only when `bpf` is among the active
security modules in `/sys/kernel/security/lsm`. `built` comes from the kernel's
own BTF and is `null` when that could not be read, which proves nothing either
way; `false` means no boot parameter can help and `remedy` says so. A kernel
built with it but booted without it, which is the common case, gets the exact
`lsm=` value to set, keeping the modules already active. The same answer is
available on a host where no agent runs yet, from
[`ebpf host-check`](../cli-reference/index.md#ebpf).

`bpf_prog_signing` says whether the kernel checks the signature of a BPF
program at load. Start-up asks it by loading a two-instruction program with a
signature and a keyring named in the load: a kernel without those fields
refuses them outright, and any other answer, including a rejected signature,
comes from a kernel that read them. The kernel version is never consulted.

```json
{
  "bpf_prog_signing": {
    "probed": true,
    "verifies": true,
    "reason": null
  }
}
```

`verifies` is `true` on a kernel built with signature verification and `false`
on one without it, with `reason` saying so. `probed: false` means start-up did
not ask, and `verifies` then claims nothing. The same answer is the
`bpf_prog_signing` entry of the `capabilities` block, and the `signing` block
of [`GET /api/v1/crypto/posture`](#get-apiv1cryptoposture) restates it beside
the BPF LSM fact.

`network_executables` says what became of the list of executables allowed to
reach the network:

```json
{
  "network_executables": {
    "attached": false,
    "enforcing": false,
    "executables": 0,
    "reason": "turned off in the configuration"
  }
}
```

`attached` is `true` once both hooks are attached and the set is written;
`executables` counts the files in it, the agent's own included. When it is not
attached, `reason` says why: off in the configuration, the BPF LSM not active
on the host, or the load or attach that failed.

`self_protection` says whether another process can take the agent's programs
off the path:

```json
{
  "self_protection": {
    "protected": true,
    "maps": 312,
    "links": 41,
    "tasks": 2,
    "reason": null
  }
}
```

`protected` is `true` once both hooks are attached and the agent's own maps and
links are in the sets; `tasks` counts the thread groups let through, the agent
and its warden when it runs rootless. A node without the BPF LSM answers
`protected: false` with the reason, rather than nothing. What the guard covers
and what it does not is on
[Foreign eBPF Programs](../features/foreign-programs.md#the-agents-own-objects).

`preload` says whether the agent has handed the programs that read the kernel
to its warden, and which programs the warden holds for it:

```json
{
  "preload": {
    "handed_over": true,
    "held": ["crypto_call", "process_exec", "ssl_write"],
    "reason": null
  }
}
```

Under a warden the agent loads every tracepoint, kprobe, uprobe and LSM object
before it reads any input and hands the tracepoint, kprobe and uprobe programs
to the warden; `held` lists them. Without a warden `handed_over` is `false` and
`reason` says so. How the hand-over works is on
[BPF Token](../operations/deployment/bpf-token.md#load-before-input-hand-over).

`file_kfuncs` says whether the kfuncs that read a task's executable, a path and
an extended attribute are usable on this host, and which condition failed where
one is not:

```json
{
  "file_kfuncs": {
    "probed": true,
    "sleepable_lsm": true,
    "sleepable_reason": null,
    "kfuncs": [
      { "name": "bpf_get_task_exe_file", "declared": true, "usable": true, "reason": null },
      { "name": "bpf_put_file", "declared": true, "usable": true, "reason": null },
      { "name": "bpf_path_d_path", "declared": true, "usable": true, "reason": null },
      { "name": "bpf_get_dentry_xattr", "declared": false, "usable": false,
        "reason": "this kernel does not declare it" }
    ],
    "remedy": "run a kernel that declares every file kfunc; the version alone does not guarantee it, so read this report again on the new kernel"
  }
}
```

`declared` comes from the kernel's BTF, `sleepable_lsm` from loading a
sleepable LSM program at startup, and a kfunc is `usable` only where both hold
and the BPF LSM is active. `sleepable_lsm` is `null` when the probe could not
load anything for lack of privilege, which says nothing about the kernel. How
the three questions are asked is on the
[compatibility page](../operations/compatibility.md#probed-rather-than-read-from-the-version).

`kfunc_features` carries the kernel facts a shipped program rests on, each with
the kfuncs it needs and the program it serves:

```json
{
  "kfunc_features": {
    "probed": true,
    "features": [
      { "name": "copy_from_user_str",
        "consumer": "the real argument vector of a process, read at exec",
        "kfuncs": [ { "name": "bpf_copy_from_user_task_str", "declared": true } ],
        "load_tested": true, "usable": true, "reason": null }
    ]
  }
}
```

`usable` is `true` only where a load confirmed it and `false` where the kernel
does not declare a kfunc or refused the program. It is `null` when nothing could
confirm it either way: an entry read from the BTF alone (`load_tested: false`),
a load refused for lack of privilege, or a BTF that could not be read.

`capabilities` is the one answer an estate compares host by host: every
capability above the kernel floor, active or not, read from the blocks above
rather than asked again. `active` is decided from what the probes and attaches
saw on this host and never from the kernel version, so two nodes on the same
version can answer differently. An inactive entry carries `cause`, one of
`not_declared`, `lsm_inactive`, `not_probed` or `refused`, a `reason` sentence,
the `fallback` that runs instead and, where a change on the host would help, a
`hint`: the `lsm=` boot parameter to set. Every entry rests on something the
kernel floor already guarantees exists, so no hint names a kernel to install. A
capability the probe could not ask for lack of privilege carries no hint,
because no kernel would change that answer. The same identifiers label the
`ebpfsentinel_kernel_capability_active` gauge.

```json
{
  "capabilities": [
    { "id": "attribution",
      "unlocks": "the workload that opened a socket, named on every flow",
      "active": true, "cause": null, "reason": null, "since": "6.18",
      "fallback": "flows carry no workload name and everything else is unchanged",
      "hint": null },
    { "id": "write_refusal",
      "unlocks": "a write-open refused past a count, before a byte is written",
      "active": false, "cause": "lsm_inactive",
      "reason": "the BPF LSM is not among the active security modules",
      "since": "6.18",
      "fallback": "a fanotify permission group refuses on at most 4,096 marked inodes, and where that cannot run the mass encryption detection and its stop remain",
      "hint": "add bpf to the lsm= kernel boot parameter, keeping the modules already active, and reboot: lsm=landlock,lockdown,yama,integrity,apparmor,bpf" }
  ]
}
```

#### GET /api/v1/ebpf/coverage

What the agent sees of each pod scheduled on its node, computed from the links
its chain is actually on rather than from what the configuration asked for.
Each pod carries the links found leading into it and one entry per traffic
class: `north_south` (outside the cluster), `east_west_across_nodes`,
`east_west_on_node` and `loopback`. A class that is not observed carries a
`gap` code and a `reason` sentence; an observed one carries neither, and an
attached interface carries no `refusal`. Pods come uncovered first.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/coverage
```

```json
{
  "uplinks_attached": true,
  "encapsulated": false,
  "links_without_pod": 0,
  "uncovered": 0,
  "partial": 1,
  "full": 1,
  "pod_profile_recommended": 1,
  "pods": [
    {
      "uid": "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab",
      "name": "db-0",
      "namespace": "shop",
      "host_network": false,
      "level": "partial",
      "pod_profile_recommended": true,
      "interfaces": [
        {"name": "lxc8a1", "kind": "veth", "attached": false,
         "refusal": "attach_mode_skips_kind",
         "reason": "attach mode netkit leaves the pod's link kind alone"}
      ],
      "classes": [
        {"class": "north_south", "observed": true},
        {"class": "east_west_across_nodes", "observed": true},
        {"class": "east_west_on_node", "observed": false,
         "gap": "attach_mode_skips_kind",
         "reason": "attach mode netkit leaves the pod's link kind alone",
         "closed_by_pod_profile": true},
        {"class": "loopback", "observed": false,
         "gap": "loopback_stays_in_pod",
         "reason": "loopback inside the pod never crosses a link on the host",
         "closed_by_pod_profile": true}
      ]
    }
  ]
}
```

`level` is `none`, `partial` or `full` and leaves loopback out, because no node
agent sees it. The gap codes are stable:

| Code | Meaning |
|------|---------|
| `loopback_stays_in_pod` | Traffic between a pod's own containers never crosses a host link. |
| `host_network_stays_on_host` | A host-network pod has no link of its own; traffic to a pod on the same node stays on the host's stack. |
| `no_link_found` | No link leading into this pod was found on the host. |
| `link_kind_unknown` | The pod's link is of a kind the agent does not attach to. |
| `attach_mode_skips_kind` | `agent.attach_mode` leaves this link kind alone. |
| `programs_refused` | Only some programs of the chain went on the link; the kernel or a program ahead of the agent refused the rest. |
| `no_uplink_attached` | Neither the pod's link nor the node's configured interfaces carry the chain. |
| `encapsulated_on_uplink` | Only the uplink carries it, and the node wraps traffic between nodes in an outer header (VXLAN, Geneve, WireGuard, IP-in-IP, GRE). |

An interface entry can also carry `inspected_inside`, which is never a gap: a
`pod` profile agent holds the chain inside that pod, so the node agent stands
back from the host side of its link, and the pod is at `full` with its
loopback observed (see
[One flow, counted once](../configuration/agent.md#one-flow-counted-once)).

A class with a gap also carries `closed_by_pod_profile`: whether an agent
running under [`profile: pod`](../configuration/agent.md#pod-profile) inside
that pod would observe it. Every gap but `host_network_stays_on_host` is,
because a host-network pod has no namespace of its own. A pod's
`pod_profile_recommended` is true when a class other than loopback has such a
gap, and the top-level `pod_profile_recommended` counts those pods; loopback
alone never recommends the profile, since it would buy that and nothing else.

The pods are those the Kubernetes enricher watches on this node, so a
`container.kubernetes.label_filter` that excludes a pod also leaves it out
here. Without the enricher there is no pod to judge and the route answers
`404` with `API-009`.

Why each gap exists and what lifts it is on
[what a node agent sees](../architecture/node-agent-visibility.md).

#### GET /api/v1/ebpf/guests

The virtual machines whose tap or macvtap devices are on this host, each
named from the record its hypervisor keeps: the Proxmox configuration file of
a `tap<vmid>i<n>` device, the status file of the libvirt domain listing
the device among its interfaces, or the labels of the KubeVirt `virt-launcher`
pod the link leads into. The records are read when the route is
asked, never cached. A device no record names carries an `unnamed` code and a
`reason` sentence instead of a `guest`, and is never given a placeholder
name. A `tun` device is not a guest and is not listed.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/guests
```

```json
{
  "named": 1,
  "unnamed": 1,
  "guests": [
    {"interface": "tap101i0", "ifindex": 14, "kind": "tap", "attached": true,
     "guest": {"name": "web-01", "id": "101", "source": "proxmox",
               "tags": ["prod", "eu-west"]},
     "protection": {"covered": ["network"], "not_covered": ["process", "dlp"],
                    "reason": "network only: the guest runs its own kernel, ..."}},
    {"interface": "vnet9", "ifindex": 17, "kind": "tap", "attached": true,
     "unnamed": "no_record",
     "reason": "no libvirt domain and no Proxmox virtual machine names this device; it may belong to a hypervisor the agent does not read",
     "protection": {"covered": ["network"], "not_covered": ["process", "dlp"],
                    "reason": "network only: the guest runs its own kernel, ..."}}
  ]
}
```

`kind` is `tap` or `macvtap`, or `veth` for a KubeVirt launcher pod's link;
`source` is `proxmox`, `libvirt` or `kubevirt`, and `id` is the VMID, the
domain's UUID or the KubeVirt instance's UID. A KubeVirt guest's `name` is
`<namespace>/<vm>`. The `unnamed` codes are stable:

| Code | Meaning |
|------|---------|
| `no_source` | Both `container.guests` directories are empty in the configuration. |
| `no_record` | No libvirt domain and no Proxmox virtual machine names this device. |
| `record_without_name` | The Proxmox configuration for this VMID carries no `name`, or the KubeVirt launcher pod carries neither `vm.kubevirt.io/name` nor `kubevirt.io/domain`. |
| `record_unreadable` | A record that could name the device could not be read. |

`protection` says what the agent protects of the guest from the host, and why
no more: `covered` is `["network"]` once every program of the chain is on the
device and empty before, and `not_covered` always lists `process` and `dlp`,
plus `network` while the device is not attached. A guest runs its own kernel,
so its processes, sockets and TLS sessions are inside it, and the host sees
only the packets on its device; an [IDS rule](../configuration/ids.md#guests)
naming the guest is decided there.

The list comes from the link watcher, which runs once a TC program is loaded
and not under the `pod` profile; otherwise the route answers `404` with
`API-009`. See
[Container Awareness Configuration](../configuration/container.md#guest-naming).

#### GET /api/v1/ebpf/uprobes

The DLP uprobe set the agent currently holds links for. An empty `probes` list is a real answer, and always the same one: no TLS payload is being read. It covers a DLP module that is not loaded, a library scan that resolved nothing, and a datapath that has been detached.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/uprobes
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `libraries` | integer | Distinct libraries carrying probes |
| `probes` | array | Every probe, ordered by inode then symbol so two runs diff cleanly |

Each entry of `probes`:

| Field | Type | Description |
|-------|------|-------------|
| `lib` | string | Library basename |
| `path` | string | Path the link was created against, as the loader saw it |
| `dev` | integer | Block device of the probed file |
| `ino` | integer | Inode of the probed file. With `dev`, the identity two runs are compared on: the same path can name a different file after a package upgrade |
| `program` | string | Loader name of the eBPF program behind the probe |
| `symbol` | string | Exported symbol the probe sits on |
| `offset` | integer | File offset the link was created at. A changed offset for an unchanged inode is a resolution regression, not a new build |
| `retprobe` | boolean | The probe fires on return rather than on entry |
| `brokered` | boolean | `BPF_LINK_CREATE` was issued by the warden (rootless posture) rather than by the agent itself |
| `sticky` | boolean | The attachment survives a reconcile that finds no process mapping the inode, the cold-start system-library fallback |

#### GET /api/v1/ebpf/drop-reasons

Why the kernel dropped packets since the agent started counting, by the reason
the kernel gave and the interface the packet was on, busiest first. See
[Kernel Drop Reasons](../features/kernel-drops.md) for what is counted and what
each reason means.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/drop-reasons
```

```json
{
  "counting": true,
  "total": 1222,
  "uncounted": 0,
  "drops": [
    {
      "reason": "NO_SOCKET",
      "interface": "eth0",
      "packets": 1204,
      "description": "Nothing listens on the destination port, or the socket closed before the packet arrived."
    },
    { "reason": "SUBSYS_MAC80211_UNUSABLE", "interface": "none", "packets": 18 }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `counting` | boolean | The tracepoint is attached and the counts are being read |
| `reason` | string | Why nothing is counted, present only when `counting` is false |
| `total` | integer | Drops counted under a reason and interface |
| `uncounted` | integer | Drops seen but not counted because the table of pairs was full |
| `last_error` | string | The last failed read of the counters, absent when the last one succeeded |
| `drops` | array | One entry per reason and interface |

`interface` is the device's name, `if<index>` when the packet kept only the
index it arrived on, and `none` when it had neither. `description` is absent for
a reason the agent does not describe; the count is still there.

#### GET /api/v1/ebpf/foreign-programs

The eBPF programs on the network path that the agent did not load, as of the
last reading, where each one runs and which processes hold it. See
[Foreign eBPF Programs](../features/foreign-programs.md) for what is read and
what is not seen.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/foreign-programs
```

```json
{
  "reading": true,
  "source": "warden",
  "scanned_at_ns": 1761900000000000000,
  "own_programs": 14,
  "programs": [
    {
      "prog_id": 812,
      "prog_type": "sched_cls",
      "name": "cil_from_netdev",
      "tag": "0a1b2c3d4e5f6071",
      "hook": "tcx_ingress",
      "place": "tcx_ingress on eth0",
      "link_id": 14,
      "ifindex": 2,
      "interface": "eth0",
      "position": 0,
      "created_by_uid": 0,
      "holders": [
        { "pid": 1312, "executable": "/usr/bin/cilium-agent", "pod": "kube-system/cilium-x7k2p" }
      ]
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The inventory is being read |
| `source` | string | `warden` or `local`, absent when the inventory is off |
| `scanned_at_ns` | integer | When the last reading was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last reading failed, absent when it succeeded; the programs are then those of the reading before |
| `own_programs` | integer | How many programs on the network path are the agent's own |
| `programs` | array | One entry per program the agent did not load |

`hook` is one of `xdp`, `tc_ingress`, `tc_egress`, `tcx_ingress`, `tcx_egress`,
`netkit_primary`, `netkit_peer`, `cgroup`, `netfilter`, `netns` or `unplaced`.
`interface` is present only when the host's interface of that index carries the
program; an `ifindex` without it belongs to another network namespace.
`position` is where the program runs among those on the same hook of the same
host interface, the first being `0`, for the `tc_*`, `tcx_*` and `netkit_*`
hooks. `cgroup_id` and `detail` say where a cgroup, netfilter or namespace
program sits. `holders` is empty when only a pin or an attachment keeps the program
alive.

#### GET /api/v1/ebpf/raw-sockets

The packet sockets open on the node as of the last reading, who holds each one
and what filter is attached to it. See [Packet Sockets](../features/raw-sockets.md)
for what is read and what is not seen.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/raw-sockets
```

```json
{
  "reading": true,
  "source": "local",
  "scanned_at_ns": 1761900000000000000,
  "sockets": [
    {
      "inode": 48213,
      "kind": "raw",
      "protocol": "all",
      "interface": "any",
      "uid": 0,
      "netns": 4026531840,
      "host_netns": true,
      "pid": 1834,
      "executable": "/usr/sbin/tcpdump",
      "filter": "classic",
      "filter_instructions": 12
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The inventory is being read |
| `source` | string | `warden` or `local`, absent when the inventory is off |
| `scanned_at_ns` | integer | When the last reading was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last reading failed, absent when it succeeded; the sockets are then those of the reading before |
| `sockets` | array | One entry per packet socket |

Each socket carries `kind` (`raw` with link-layer headers, `dgram` without),
`protocol` (`all` for every one), `interface` (`any` when bound to none), `uid`,
`netns` and `host_netns`, and where they resolved `pid`, `executable`,
`container` and `pod` as `namespace/name`. `filter` is `classic` with
`filter_instructions` when a filter is attached, `absent` when none is, and
`unknown` when the kernel withheld the answer.

#### GET /api/v1/ebpf/hidden-ports

The last comparison of the socket listings with a bind probe, in every network
namespace: what explained each refused bind, the namespaces that could not be
entered, and the ports nothing explained. See [Hidden Ports](../features/hidden-ports.md)
for the benign causes and what is not seen.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/hidden-ports
```

```json
{
  "reading": true,
  "source": "warden",
  "probed_ports": 1024,
  "scanned_at_ns": 1761900000000000000,
  "counts": {
    "namespaces": 3,
    "unreachable_namespaces": 0,
    "probed": 12288,
    "unprobed": 0,
    "refused": 41,
    "explained_by_listener": 37,
    "explained_by_time_wait": 3,
    "explained_by_other_socket": 1,
    "unconfirmed": 0,
    "hidden": 0
  },
  "hidden": [],
  "unreachable": []
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The sweep runs |
| `source` | string | `warden` or `local`, absent when the sweep is off |
| `probed_ports` | integer | How many ports each namespace is probed on |
| `scanned_at_ns` | integer | When the last sweep was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last sweep failed, absent when it succeeded; the result is then the sweep before |
| `counts` | object | How the sweep reached its result, one counter per explanation |
| `hidden` | array | One entry per hidden port: `netns`, `host_netns`, `transport` (`tcp` or `udp`), `address` (`0.0.0.0` or `::`) and `port` |
| `unreachable` | array | One entry per namespace that could not be entered: `netns` and `reason` |

#### GET /api/v1/ebpf/hidden-processes

The last comparison of the listing of `/proc` with a null signal sent across the
pid space: what explained each pid that answered and was not listed, and the
processes nothing explained. See [Hidden Processes](../features/hidden-processes.md)
for the benign causes and what is not seen.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ebpf/hidden-processes
```

```json
{
  "reading": true,
  "source": "warden",
  "pids_per_second": 100000,
  "scanned_at_ns": 1761900000000000000,
  "counts": {
    "pid_space": 4194304,
    "probed": 4194303,
    "listed": 412,
    "answered_unlisted": 1873,
    "explained_by_thread": 1870,
    "explained_by_exit": 2,
    "unconfirmed": 1,
    "reused": 0,
    "hidden": 0
  },
  "hidden": []
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The sweep runs |
| `source` | string | `warden` or `local`, absent when the sweep is off |
| `pids_per_second` | integer | The pace asked for |
| `scanned_at_ns` | integer | When the last sweep was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last sweep failed or was not taken, absent when it succeeded; the result is then the sweep before |
| `counts` | object | How the sweep reached its result, one counter per explanation |
| `hidden` | array | One entry per hidden process: `pid` and, where it could be read, `comm` |

### Host Rules

#### GET /api/v1/host-rules

The loaded host rules, whether this host can match each and how many events
matched since the start. See
[Host Rules Configuration](../configuration/host-rules.md) for the grammar.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/host-rules
```

```json
{
  "matched": 3,
  "shadow_since_ns": 1793520000000000000,
  "dropped": 0,
  "pending": 1,
  "pending_refused": 0,
  "counting": 3,
  "counting_refused": 0,
  "exempted": 0,
  "exceptions": [],
  "rules": [
    {
      "id": "shell-under-web-server",
      "severity": "high",
      "then": ["alert", "kill_process"],
      "state": "applicable",
      "intents": [{ "name": "process.starts", "state": "applicable" }],
      "mode": "shadow",
      "shadow": {
        "events": 3,
        "workloads": [{ "workload": "3f9c2a71d0e4", "events": 3 }],
        "unsampled": 0
      },
      "spec": {
        "id": "shell-under-web-server",
        "severity": "high",
        "workload": { "ancestor": "/usr/sbin/nginx" },
        "when": { "process.starts": { "exe": ["/bin/sh", "/bin/bash"] } },
        "then": ["alert", "kill_process"]
      }
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `matched` | integer | Events that matched a rule, in force or in shadow |
| `shadow_since_ns` | integer | When the shadow readings started, nanoseconds since the epoch: the agent's start |
| `dropped` | integer | Of the matches of rules in force, alerts lost to a full alert queue |
| `pending` | integer | First steps of sequences waiting for their second |
| `pending_refused` | integer | First steps not held because the set of waiting ones was full |
| `counting` | integer | Groups a count is running for |
| `counting_refused` | integer | Events not counted because the groups or the events held were at their bound |
| `exempted` | integer | Matches an exception left alone: no alert, no shadow reading, not counted in `matched` |
| `exceptions` | array | The exceptions in force, each with `id`, the `rules` it silences (every rule when empty) and the `workload` it names. Set by the enterprise agent; always empty on the community one |
| `rules` | array | One entry per rule, in file order |

Each rule carries `id`, `description` when it has one, `severity`, `then`,
`state` (`applicable`, `partially_applicable` or `not_applicable`), `intents`,
each with `name`, `state` and the `reason` when it is not served, `mode`
(`shadow` or `enforce`), and `spec`, the rule as it was written. A rule in
shadow also carries `shadow`: the `events` it would have acted on, those
events by `workload` (its container, else its cgroup, else its systemd unit,
`null` for none), at most 32 named, and `unsampled`, the events about any
other. A node with the process table off answers an empty
list.

#### GET /api/v1/host-rules/refusals

Which mechanism decides the rules a host may refuse, and what each of them
did since the start. `route` is `lsm` where the BPF LSM refuses before the
act, `tracepoint` where the `sys_enter` fallback reports after it, `none`
where nothing in the kernel reads the rules; `reason` says why the kernel
refuses nothing, and `fallback` is `kill_process` where a match in force
stops the process after the act, `none` where it alerts only. Per rule,
`refused` counts acts refused in force, `would_have` those it would have
refused (in shadow, or made before the kernel could refuse them) and `lost`
the alerts lost to a full queue. See [Host Rules](../features/host-rules.md).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/host-rules/refusals
```

```json
{
  "route": "lsm",
  "attached": true,
  "reason": null,
  "fallback": null,
  "rules": [
    { "id": "shell-under-web-server", "refused": 3, "would_have": 0, "lost": 0 }
  ]
}
```

#### GET /api/v1/host-rules/intents

Every intention a host rule may name, the fields it carries with their types,
the hook serving it and whether this host serves it. See
[Host Rules](../features/host-rules.md) for what each source is.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/host-rules/intents
```

```json
{
  "kernel": "6.18",
  "applicable": 2,
  "intents": [
    {
      "name": "process.connects",
      "family": "process",
      "hook": "cgroup connect4 and connect6",
      "sources": ["socket_attribution"],
      "min_kernel": "4.17",
      "state": "not_applicable",
      "reason": "no source in this build delivers `process.connects` events to host rules",
      "fields": [
        { "name": "exe", "type": "path", "doc": "executable of the process" },
        { "name": "remote_port", "type": "port", "doc": "port of the peer" }
      ]
    },
    {
      "name": "file.changes",
      "family": "file",
      "hook": "fanotify FAN_MODIFY on the watched mounts",
      "sources": ["file_watch"],
      "min_kernel": "5.1",
      "state": "not_applicable",
      "reason": "file_watch: the file watch is not enabled",
      "fields": [
        { "name": "path", "type": "path", "doc": "path of the file" }
      ]
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `kernel` | string | The running kernel as `major.minor`, absent when it could not be read |
| `applicable` | integer | How many intentions this host serves |
| `intents` | array | One entry per intention, in catalogue order |

Each intention carries `name`, `family` (`process`, `file`, `posture` or
`surface`), `hook`, the `sources` it needs, `min_kernel`, `fallback` where one
exists, `state` (`applicable` or `not_applicable`), `reason` when it is not
applicable, one sentence per missing source, and its `fields`, each with
`name`, `type` (`text`, `path`, `integer`, `port`, `address`, `boolean` or
`hash`) and `doc`.

#### GET /api/v1/host-rules/mass-encryption

The [mass encryption](../features/mass-encryption.md) verdict: its mode and,
in shadow, the verdicts it reached without raising them.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/host-rules/mass-encryption
```

```json
{
  "enabled": true,
  "mode": "shadow",
  "shadow": {
    "events": 1,
    "workloads": [{ "workload": "backup.service", "events": 1 }],
    "unsampled": 0
  },
  "recent": [
    {
      "at_ns": 81234567890123,
      "pid": 4242,
      "exe": "/usr/local/bin/sync-tool",
      "workload": "backup.service",
      "message": "mass encryption by /usr/local/bin/sync-tool (pid 4242) on one strong and two supporting signals: mass_rename (pid 4242): 50 files renamed to .lockd in 3 s, ..."
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | boolean | Whether the verdict is evaluated here; the file watch feeds it, so it is off where the watch is |
| `mode` | string | `shadow`, counting verdicts and raising nothing, or `enforce`, raising the alert; absent where the verdict is off |
| `shadow` | object | Verdicts reached in shadow since the agent started: `events`, `workloads` (at most 32, each with `workload` and `events`) and `unsampled`, those about any other workload |
| `recent` | array | The last sixteen verdicts reached in shadow, newest last, each with `at_ns` (boot-time nanoseconds), `pid`, `exe`, `workload` and the alert's `message` |

#### GET /api/v1/host-rules/write-refusal

The [write refusal](../configuration/file-watch.md#write-refusal): its mode
and, in shadow, the writers that reached the threshold, counted by workload
rather than refused or raised.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/host-rules/write-refusal
```

```json
{
  "enabled": true,
  "mode": "shadow",
  "counting_since_ns": 812345678901,
  "shadow": {
    "events": 2,
    "workloads": [{ "workload": "/system.slice/backup.service", "events": 2 }],
    "unsampled": 0
  },
  "recent": [
    {
      "at_ns": 812399000000,
      "pid": 4121,
      "exe": "/usr/bin/restic",
      "workload": "/system.slice/backup.service",
      "message": "write refusal would refuse pid 4121 opening for writing `chunk-0100` under `/srv/data`: write 100 inside the window, and every one after it until the window ends"
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | boolean | Whether a refusal runs here, on either route |
| `mode` | string | `shadow`, counting and refusing nothing, or `enforce`; absent where no refusal runs |
| `counting_since_ns` | integer | When this reading started, boot-time nanoseconds; a promotion names it |
| `shadow` | object | Writers that reached the threshold in shadow: `events`, `workloads` (each with `workload`, the writer's cgroup, and `events`) and `unsampled` |
| `recent` | array | The last sixteen, newest last, each with `at_ns`, `pid`, `exe`, `workload` and the alert's `message` |

### Surface

#### GET /api/v1/surface/packages

What the dpkg, rpm and Alpine databases say is installed, root by root: the
host's own and every container's, and the modules every running Go program
says it was built from. See
[Installed Packages](../features/installed-packages.md) for what is read and
what is not.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/surface/packages
```

```json
{
  "reading": true,
  "source": "warden",
  "scanned_at_ns": 1761900000000000000,
  "roots_not_read": 0,
  "roots": [
    {
      "kind": "host",
      "pid": 1,
      "distribution": { "id": "debian", "version_id": "13" },
      "databases": [
        {
          "manager": "dpkg",
          "path": "/var/lib/dpkg/status",
          "packages": [
            { "name": "libc6", "version": "2.41-12+deb13u4", "arch": "amd64", "state": "installed", "files": 285 }
          ]
        }
      ]
    },
    {
      "kind": "container",
      "container_id": "3f2a9c01b7e4d5a8c6f0e1b2a3d4c5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2",
      "runtime": "containerd",
      "pid": 5120,
      "databases": [
        {
          "manager": "rpm",
          "path": "/var/lib/rpm/Packages",
          "unreadable": "the rpm database is in its Berkeley DB format, which is not read",
          "packages": []
        }
      ]
    }
  ],
  "executables_examined": 212,
  "go_executables_not_read": 0,
  "go_executables": [
    {
      "kind": "host",
      "path": "/usr/bin/containerd",
      "pids": [811],
      "go_version": "go1.24.4",
      "main_package": "github.com/containerd/containerd/v2/cmd/containerd",
      "modules": [
        { "path": "github.com/containerd/containerd/v2", "version": "v2.1.3", "main": true },
        { "path": "golang.org/x/sys", "version": "v0.33.0", "main": false }
      ]
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The inventory is read |
| `source` | string | `warden` or `local`, absent when the inventory is off |
| `scanned_at_ns` | integer | When the last reading was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last reading failed, absent when it succeeded; the result is then the reading before |
| `roots_not_read` | integer | Roots found beyond the 1024 one reading covers |
| `roots` | array | One entry per filesystem root: `kind` (`host`, `container` or `other`), `container_id` and `runtime` for a container, `pid`, `distribution`, `error` when the root could not be read, and `databases` |
| `roots[].distribution` | object | What the root's `os-release` names (`/etc/os-release`, else `/usr/lib/os-release`): `id` and `version_id`, the latter absent for a rolling distribution; absent when the root has no such file or it names no valid `ID` |
| `roots[].databases` | array | One entry per database found: `manager` (`dpkg`, `rpm` or `apk`), `path`, `unreadable` with the reason when it was not read, and `packages` |
| `roots[].databases[].packages` | array | `name`, `version` as the database writes it, `arch`, `state` (`installed` or `partial`) and `files`, the number of files it owns, absent when no file list was read |
| `executables_examined` | integer | Distinct running executables looked at for Go build information, Go or not |
| `go_executables_not_read` | integer | Go programs found beyond the 12 MiB one reading covers |
| `go_executables` | array | One entry per running Go executable: `kind`, `container_id` and `runtime` of the root of its lowest process, `path` inside it, up to sixteen `pids`, `unreadable` with the reason when its build information was not read, `go_version`, `main_package` and `modules` |
| `go_executables[].modules` | array | The main module first (`main: true`), then every dependency: `path`, `version` (`(devel)` for a working tree) and `replaced_by`, `path version` of what a `replace` directive put in its place |

No field names a vulnerability, a severity or a score.

#### GET /api/v1/surface/packages/{pid}/sbom

One root of the last reading as a software bill of materials a scanner
reads: CycloneDX 1.6 JSON (the default) or SPDX 2.3 JSON. `pid` is the
`pid` a root carries in `GET /api/v1/surface/packages`. See
[Installed Packages](../features/installed-packages.md#software-bill-of-materials).

| Parameter | In | Description |
|-----------|----|-------------|
| `pid` | path | The process the root was read through |
| `format` | query | `cyclonedx` (default) or `spdx` |

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  "http://localhost:8080/api/v1/surface/packages/5120/sbom?format=cyclonedx"
```

```json
{
  "bomFormat": "CycloneDX",
  "specVersion": "1.6",
  "serialNumber": "urn:uuid:019a3b4c-5d6e-7f80-9102-a3b4c5d6e7f8",
  "version": 1,
  "metadata": {
    "timestamp": "2025-10-31T08:40:00.000Z",
    "tools": { "components": [{ "type": "application", "name": "ebpfsentinel-agent", "version": "0.1.0" }] },
    "component": { "type": "container", "bom-ref": "root-5120", "name": "3f2a9c01b7e4d5a8c6f0e1b2a3d4c5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2" }
  },
  "components": [
    { "type": "operating-system", "bom-ref": "operating-system", "name": "debian", "version": "12" },
    {
      "type": "library",
      "bom-ref": "pkg:deb/debian/openssl@3.0.11-1~deb12u2?arch=amd64&distro=debian-12",
      "name": "openssl",
      "version": "3.0.11-1~deb12u2",
      "purl": "pkg:deb/debian/openssl@3.0.11-1~deb12u2?arch=amd64&distro=debian-12"
    }
  ],
  "dependencies": [
    { "ref": "root-5120", "dependsOn": ["operating-system"] },
    { "ref": "operating-system", "dependsOn": ["pkg:deb/debian/openssl@3.0.11-1~deb12u2?arch=amd64&distro=debian-12"] }
  ]
}
```

Every package carries its package URL: `deb`, `rpm` or `apk` under the
distribution's `id`, with `arch` and `distro` (`id-version_id`) qualifiers;
an rpm epoch moves to an `epoch` qualifier, a dpkg epoch stays in the
version. A root whose `os-release` names no distribution gets package URLs
with neither namespace nor `distro`, which a scanner may not match. Every
module a Go executable running in the root states is listed as a
`pkg:golang` component depending from the root. The SPDX document carries the
same content: the root and the operating system as packages, every other
package with its package URL as a `purl` external reference, and the
relationships `DESCRIBES` and `CONTAINS`.

| Status | Code | When |
|--------|------|------|
| 400 | `API-055` | `format` is neither `cyclonedx` nor `spdx` |
| 404 | `API-041` | No root of the last reading was read through this process |
| 503 | | The package inventory is off |

No field names a vulnerability, a severity or a score: matching packages
against advisories is the scanner's work.

#### GET /api/v1/surface/loaded

Every file live processes map executable, once per root, with the package
owning it in that root. See
[Installed Packages](../features/installed-packages.md#loaded-files).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/surface/loaded
```

```json
{
  "reading": true,
  "scanned_at_ns": 1761900000000000000,
  "processes_listed": 214,
  "processes_reread": 3,
  "processes_not_read": 0,
  "objects_not_listed": 0,
  "objects": [
    {
      "kind": "host",
      "root_pid": 1,
      "path": "/usr/lib/x86_64-linux-gnu/libc.so.6",
      "deleted": false,
      "owner": { "manager": "dpkg", "name": "libc6", "version": "2.41-12+deb13u4" },
      "pids": [1, 402, 811],
      "processes": 187
    },
    {
      "kind": "host",
      "root_pid": 1,
      "path": "/opt/app/bin/server",
      "deleted": false,
      "pids": [2210],
      "processes": 1
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The inventory is read |
| `scanned_at_ns` | integer | When the last reading was made, nanoseconds since the epoch, `0` before the first |
| `last_error` | string | Why the last reading failed, absent when it succeeded |
| `processes_listed` | integer | Processes the reading listed |
| `processes_reread` | integer | Processes whose mappings were read again since the reading before, because they started or their stamp moved |
| `processes_not_read` | integer | Processes whose mappings could not be read, or that were left beyond the limit |
| `objects_not_listed` | integer | Files beyond the 65,536 one reading lists |
| `objects` | array | One entry per file and root: `kind` (`host`, `container`, `other`, or `unread` when the process's root was not read), `container_id` and `runtime` for a container, `root_pid`, `path` inside that root, `deleted` when it was unlinked since it was mapped, `owner` (`manager`, `name`, `version`) when a database in that root lists it, up to sixteen `pids` and `processes`, how many map it in all |

No field names a vulnerability, a severity or a score.

#### GET /api/v1/surface/listening

Every listener on the node with the packages its process maps, the
connections it took and who the policy lets reach it. See
[Installed Packages](../features/installed-packages.md#listening-sockets-and-what-is-behind-them).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/surface/listening
```

```json
{
  "listeners_read": true,
  "inventory_read": true,
  "scanned_at_ns": 1761900000000000000,
  "listeners": [
    {
      "address": "0.0.0.0",
      "port": 443,
      "protocol": "tcp",
      "scope": "all_addresses",
      "pid": 2210,
      "executable": "/usr/sbin/nginx",
      "class": "exposed_used",
      "origin": "anywhere",
      "accepted": 1823,
      "mapped_read": true,
      "packages": [
        { "manager": "dpkg", "name": "libc6", "version": "2.41-12+deb13u4" },
        { "manager": "dpkg", "name": "nginx", "version": "1.26.3-3+deb13u1" }
      ],
      "unowned": []
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `listeners_read` | boolean | The socket hooks are attached; when not, the node's listeners are unknown |
| `inventory_read` | boolean | The package inventory is read |
| `scanned_at_ns` | integer | When the mapped files were last read, nanoseconds since the epoch, `0` before the first |
| `listeners` | array | One entry per listener: `address`, `port`, `protocol`, `scope`, `pid`, `executable`, `container` and `pod` as on the listeners route |
| `listeners[].class` | string | `exposed_used`, `exposed_unused`, `exposed_unmeasured`, `closed_by_policy` or `loopback_only` |
| `listeners[].origin` | string | `anywhere`, `private_only` when every source let through is private, carrier-grade or link-local, `blocked` or `loopback` |
| `listeners[].allowed_from` | array | The sources let through, absent when any or none are |
| `listeners[].accepted` | integer | TCP connections accepted since the hooks attached, absent for UDP |
| `listeners[].mapped_read` | boolean | Whether the files its process maps were read; when not, `packages` and `unowned` are unknown rather than empty |
| `listeners[].packages` | array | Each package owning a file the process maps, once: `manager`, `name`, `version` |
| `listeners[].unowned` | array | Files the process maps that no database in its root lists |

No field names a vulnerability, a severity or a score.

#### GET /api/v1/surface

This host's own surface in one reading: what is installed, what runs and maps
it, what listens, what is reachable and what the policy already blocks. See
[Installed Packages](../features/installed-packages.md#the-surface-of-this-host).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/surface
```

```json
{
  "inventory_read": true,
  "listeners_read": true,
  "scanned_at_ns": 1761900000000000000,
  "installed": { "roots": 3, "roots_not_read": 0, "packages": 412, "go_programs": 1 },
  "runs": {
    "processes": 214, "processes_not_read": 0,
    "files_mapped": 1360, "files_not_listed": 0, "files_unowned": 2, "files_deleted": 0,
    "packages_mapped": 61, "packages_not_mapped": 351
  },
  "listens": {
    "sockets": 5, "took_traffic": 1, "took_no_traffic": 2, "unmeasured": 1,
    "anywhere": 2, "private_only": 1, "blocked": 1, "loopback": 1
  },
  "reachable": [],
  "blocked": []
}
```

| Field | Type | Description |
|-------|------|-------------|
| `inventory_read` | boolean | The package inventory is read |
| `listeners_read` | boolean | The socket hooks are attached; when not, every `listens` count is `0` and unknown |
| `scanned_at_ns` | integer | When the inventory was last read, nanoseconds since the epoch, `0` before the first |
| `installed` | object | `roots` read, `roots_not_read`, `packages` their databases list, and running `go_programs` |
| `runs` | object | `processes` listed and `processes_not_read`; `files_mapped` once per root, `files_not_listed` beyond the limit, `files_unowned` and `files_deleted`; `packages_mapped`, the installed packages owning a mapped file, and `packages_not_mapped`, those owning none |
| `listens` | object | `sockets`; `took_traffic`, `took_no_traffic` and `unmeasured` for UDP; `anywhere`, `private_only`, `blocked` and `loopback` by who may reach them |
| `reachable` | array | Each listener reachable from anywhere or from private ranges only, in the shape of `GET /api/v1/surface/listening` |
| `blocked` | array | Each listener the policy drops every packet for, in the same shape |

No field names a vulnerability, a severity, a score or a ranking.

### Exposure

#### GET /api/v1/exposure/listeners

The sockets the node accepts traffic on, each with the workload that bound it,
the sources the packet firewall lets through and the connections accepted,
every address first. See [Listening Sockets](../features/listening-sockets.md)
for how the table is filled and what it does not see.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/exposure/listeners
```

```json
{
  "reading": true,
  "listeners": [
    {
      "address": "0.0.0.0",
      "port": 6379,
      "protocol": "tcp",
      "scope": "all_addresses",
      "sockets": 1,
      "pid": 2210,
      "uid": 999,
      "executable": "/usr/bin/redis-server",
      "container": "redis",
      "pod": "cache/redis-0",
      "bound_at_boot_ns": 1834000000000,
      "class": "exposed_unused",
      "reachable": true,
      "allowed_from": ["10.0.0.0/8"],
      "decided_by": "rule",
      "rule": "drop-rest (deny)",
      "accepted": 0
    }
  ]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `reading` | boolean | The socket hooks are attached; `false` means the listeners are unknown, not absent |
| `listeners` | array | One entry per address, port, protocol and process |

Each listener carries `address`, `port`, `protocol` (`tcp` or `udp`), `scope`
(`all_addresses`, `address` or `loopback`), `sockets` (more than one for a
server spread over `SO_REUSEPORT`), the `pid` that bound it and
`bound_at_boot_ns`, the earliest bind in nanoseconds since boot, and where they
resolved `uid`, `executable`, `container`, `pod` as `namespace/name` and the
systemd `unit`.

| Field | Type | Description |
|-------|------|-------------|
| `class` | string | `exposed_used`, `exposed_unused`, `exposed_unmeasured`, `closed_by_policy` or `loopback_only` |
| `reachable` | boolean | The packet firewall lets traffic from off the node through to it |
| `allowed_from` | array | The sources let through when only some are; absent means every source when `reachable` |
| `decided_by` | string | `rule`, `default_policy`, `firewall_not_enforcing` (disabled or alert mode) or `loopback` |
| `rule` | string | The deciding rule and its action, when `decided_by` is `rule` |
| `accepted` | integer | TCP connections accepted since the hooks attached; absent for UDP |
| `last_accepted_boot_ns` | integer | The last of them, in nanoseconds since boot |

### Firewall

#### GET /api/v1/firewall/rules

List all firewall rules. A workload rule carries a `workload` block naming its matchers (`exe`, `unit`, `cgroup`, `container`, `kubernetes: true` when it selects pods, namespaces or a service account, `parent` or `ancestor` when it is decided on the processes the task was started under, and `fqdn`) and its `mode`, `observe` or `enforce`. Every rule carries `origin`: `config` for a rule the configuration file gave, `api` for one written through `POST /api/v1/firewall/rules`.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/rules
```

#### POST /api/v1/firewall/rules

Create a firewall rule. The answer, `201`, carries the rule with `origin: "api"` and the header `ebpfsentinel-lifetime: until-restart`: a configuration reload keeps the rule beside the file's rules, a restart starts from the file without it. When the file later names a rule with the same `id`, the next reload installs the file's rule and drops this one. See [Lifetime of a write](#lifetime-of-a-write).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/firewall/rules \
  -H "Content-Type: application/json" \
  -d '{"id":"block-telnet","priority":5,"action":"deny","protocol":"tcp","dst_port":23}'
```

#### DELETE /api/v1/firewall/rules/{id}

Delete a firewall rule by ID. Returns 403 for system rules (e.g., anti-lockout rules). A rule the configuration file gave comes back at the next reload, and the `204` carries `ebpfsentinel-lifetime: until-reload`; a rule the API wrote stays gone, and the `204` carries `ebpfsentinel-lifetime: until-restart`.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/firewall/rules/block-telnet
```

#### GET /api/v1/firewall/workload/labels

The containers whose `io.ebpfsentinel.policy.*` labels carry policy, with
`container.docker.label_policy` on. Each entry gives the container's id and
name, the mode its labels asked for, the identifiers of the workload rules
they became in the order the kernel walks them, and every label refused. A
container with any refused label has an empty `rules` list: it is policed by
all of its labels or by none. A container that would take the node past the
64 workload rules the kernel walks is refused whole, with the problem
reported against the label prefix. `503` when the workload firewall is not
loaded.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/workload/labels
```

```json
{
  "containers": [
    {
      "container_id": "4f1c2a9b8e7d6c5b4a3928170615f4e3d2c1b0a99887766554433221100ffeed",
      "container_name": "web",
      "mode": "enforce",
      "rules": [
        "label-4f1c2a9b8e7d-allow-0",
        "label-4f1c2a9b8e7d-allow-1",
        "label-4f1c2a9b8e7d-default-0"
      ],
      "problems": []
    }
  ]
}
```

#### GET /api/v1/firewall/workload/fqdn

What every workload rule naming its destinations by name has resolved on
this node. Each pattern lists the names it matched, newest first, with how
many addresses each currently opens, for how many workloads, when the last
answer naming it arrived and when its last address lapses. A name whose
addresses have all lapsed keeps its row with no `expires_at`, and a pattern
that nothing has resolved since the policy was published lists no name at
all: that is usually a typo. Timestamps are Unix seconds. `503` when the
workload firewall is not loaded.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/workload/fqdn
```

```json
{
  "rules": [
    {
      "rule": "allow-payments-to-psp",
      "patterns": [
        {
          "pattern": "api.psp.example",
          "names": [
            {
              "name": "api.psp.example",
              "addresses": 2,
              "workloads": 1,
              "refreshed_at": 1792310400,
              "expires_at": 1792310730
            }
          ]
        },
        { "pattern": "*.cdn.psp.exmaple", "names": [] }
      ]
    }
  ]
}
```

#### GET /api/v1/firewall/shadow

What each rule in shadow mode would have done since `counting_since_ns`, the
moment the set of shadow rules last changed. `would` is the rule's action on
the wire, `changed_packets` and `changed_flows` count what the rules in force
decided otherwise, and `sample` holds the most recent flows matched, newest
first, each with the verdict the rules in force gave it. `installed` is
`false` for a rule past the limit of 64 per address family, disabled or
outside its schedule. `flows` is a floor, since the flow table is bounded.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/shadow
```

```json
{
  "counting_since_ns": 1792310400000000000,
  "rules": [
    {
      "rule_id": "tighten-ssh",
      "action": "deny",
      "would": "deny",
      "installed": true,
      "packets": 312,
      "flows": 9,
      "changed_packets": 312,
      "changed_flows": 9,
      "sample": [
        {
          "src_ip": "198.51.100.7",
          "dst_ip": "10.0.0.5",
          "src_port": 51022,
          "dst_port": 22,
          "protocol": 6,
          "live_verdict": "allow",
          "packets": 41,
          "first_seen_ns": 1792310412000000000,
          "last_seen_ns": 1792310470000000000
        }
      ]
    }
  ]
}
```

#### GET /api/v1/firewall/workload/rules

The workload rules in force, in the
order the kernel walks them, each with what it has refused since the policy
was published. A disabled rule is absent rather than listed at zero: it
occupies no slot, so the kernel keeps no counter for it. `503` when the
workload firewall is not loaded, which is not the same answer as a policy
with no rules in it.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/workload/rules
```

```json
{
  "enforcing": true,
  "rules": [
    {
      "rule": "allow-curl-registry",
      "allows": true,
      "mode": "enforce",
      "selector": "executable /usr/bin/curl",
      "destination": "to 10.0.0.7 port 443 over tcp",
      "denials": 0
    },
    {
      "rule": "default-deny",
      "allows": false,
      "mode": "enforce",
      "selector": "executable /usr/bin/curl",
      "destination": "to anywhere",
      "denials": 14
    }
  ]
}
```

A rule whose destination is a workload on another node, under
`workload.peer`, also carries `decided_at`: `both` when the node a TCP
connection arrives at decides it too, `source` when only the node it leaves
can, with the reason under `source_only_reason`. Both fields are absent from
every other rule, and the same two ride each rule of the reach answer below.

#### GET /api/v1/firewall/workload/reach

What the workload policy lets one workload reach. Name the workload with
`pid`, or with any of `exe`, `unit`, `container_id` and `container_name`.
A `pid` is resolved through the agent's process table, so the answer is about
the task actually running rather than about the facts the caller typed;
naming no workload at all is a `400`, not an answer about every rule.

Every rule naming the workload comes back, in the order the kernel walks
them, because the rule an operator is looking for is usually the one above
the one they wrote: the first rule admitting a destination decides, so a rule
low in the list is one something above it may never reach.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  "http://localhost:8080/api/v1/firewall/workload/reach?pid=4312"
```

```json
{
  "exe": "/usr/bin/curl",
  "unit": "backup.service",
  "cgroup": "/system.slice/backup.service",
  "container_id": null,
  "container_name": null,
  "enforcing": true,
  "rules": [
    {
      "rule": "allow-curl-registry",
      "allows": true,
      "mode": "enforce",
      "selector": "executable /usr/bin/curl",
      "destination": "to 10.0.0.7 port 443 over tcp",
      "denials": 0
    }
  ]
}
```

### Flow Export

#### GET /api/v1/flows/export

Flow record export status: the flow table's counters, the configured bounds and
one entry per sink. Answers `404` with `API-009` when flow export
is not enabled, which is a different answer from an exporter that has sent
nothing.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/flows/export
```

```json
{
  "enabled": true,
  "observed": 184203,
  "exported": 184120,
  "sampled_out": 0,
  "evicted": 0,
  "restarted": 83,
  "queue_drops": 0,
  "active_timeout_secs": 60,
  "idle_timeout_secs": 15,
  "sampling": 1,
  "table_capacity": 65536,
  "queue_depth": 4096,
  "batch_size": 256,
  "sinks": [
    {
      "name": "ipfix-udp-10.0.0.9:4739",
      "healthy": true,
      "records_sent": 184120,
      "records_failed": 0,
      "consecutive_failures": 0
    }
  ]
}
```

An unhealthy sink also appears in `/readyz` under `flow_sinks_unhealthy`, where
it is reported and does not hold readiness back.

### Learning Mode

#### POST /api/v1/learning/sessions

Open an observation window. `scope` is `{"kind":"node"}`, `{"kind":"cgroup","path":"/sys/fs/cgroup/..."}`
or `{"kind":"workloads","selectors":[{"unit":"nginx.service"}]}`, and defaults to
the whole node; `duration_secs` is how long to watch for. Answers `409` when a
window is already open, `400` for a scope or a duration the node cannot honour,
and `404` with `API-009` when learning mode is turned off.

```bash
curl -X POST -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"scope":{"kind":"node"},"duration_secs":3600}' \
  http://localhost:8080/api/v1/learning/sessions
```

```json
{
  "id": "learn-1760000000",
  "status": "running",
  "scope": {"kind": "node"},
  "scope_description": "every workload on this node",
  "requested_duration_secs": 3600,
  "started_at_ns": 1760000000000000000,
  "elapsed_secs": 42,
  "gap_secs": 0,
  "remaining_secs": 3558,
  "edges": 7,
  "capacity": 8192,
  "dropped_edges": 0,
  "observations": 128,
  "unattributed": 3,
  "out_of_scope": 0,
  "continuous": true
}
```

`gap_secs` and `continuous` are what say whether the agent was up for the whole
window, and `dropped_edges` above zero means the window reached `capacity` and
the aggregate it holds is incomplete.

#### GET /api/v1/learning/sessions

The windows this node holds, newest first.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/learning/sessions
```

#### GET /api/v1/learning/sessions/{id}

One window, in the shape above. `404` for an unknown id, and the same answer
when learning mode is off.

#### POST /api/v1/learning/sessions/{id}/stop

Close a window before its duration runs out. Answers the window as it stands
with `status` closed, `400` when it was already closed.

```bash
curl -X POST -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/learning/sessions/learn-1760000000/stop
```

#### GET /api/v1/learning/sessions/{id}/policy

The allow-list the window describes, written in the agent's own rule schema.
The document can be asked for while the window is still open, which is how an
operator decides whether it has run long enough. Nothing is applied: every rule
comes out in `observe` mode, and the document is applied the day somebody puts
it in the agent's configuration.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/learning/sessions/learn-1760000000/policy
```

```json
{
  "session": {"id": "learn-1760000000", "status": "completed", "edges": 7},
  "yaml": "# What this node reached, written as the rules that would allow it.\n...",
  "workloads": 2,
  "rules": 9,
  "collapsed_rules": 1,
  "skipped_edges": 0
}
```

`session` is the window in the shape above, so a reader sees the figures the
document was rendered from without a second call. `collapsed_rules` counts the
rules whose destination was widened from addresses to a prefix, and each of
those names in a comment the addresses it was built from. `skipped_edges`
counts destinations no rule could be written for, because their workload
cannot be named by a selector.

#### GET /api/v1/learning/sessions/{id}/edges

Every destination the window recorded, with the workload that reached it, and
the local addresses each workload dialled from. This is the raw reading the
dashboard joins across nodes to propose segments: a destination one node
reached is recognised as a workload because another node saw that workload
dial from the address. At most 16 addresses are kept per workload, and only
for a workload that reached something; loopback and unspecified addresses are
never kept. Answers `404` when the window does not exist or learning mode is
off.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/learning/sessions/learn-1760000000/edges
```

```json
{
  "session": {"id": "learn-1760000000", "status": "completed", "edges": 2},
  "edges": [
    {
      "workload": {"kind": "container", "value": "storefront"},
      "destination": "10.42.0.13",
      "port": 6379,
      "protocol": "tcp",
      "first_seen_ns": 1760000000000000000,
      "last_seen_ns": 1760250000000000000,
      "observations": 8064
    }
  ],
  "addresses": [
    {"workload": {"kind": "container", "value": "storefront"}, "addresses": ["10.42.0.11"]}
  ]
}
```

`workload.kind` is `container`, `unit` or `executable`, the three names a
workload rule can select by.

#### GET /api/v1/learning/sessions/{id}/segmentation

The rules that keep each container on the node's Docker bridge networks to the
peers the window saw it reach: Docker's embedded resolver on user-defined
networks, the bridge's gateway, each observed peer by address and port range,
then a deny for the rest of the bridge's subnet. Rules take priorities from 100,
ahead of the allow-list's, and every one comes out in `observe` mode.

The bridges are read from the Docker socket at the request. Answers `404` when
the window does not exist or learning mode is off, and `503` when
`container.docker.enabled` is off or the socket did not answer.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  http://localhost:8080/api/v1/learning/sessions/learn-1760000000/segmentation
```

```json
{
  "session": {"id": "learn-1760000000", "status": "completed", "edges": 7},
  "yaml": "# The containers on this node's bridges, kept to the peers they reached.\n...",
  "bridges": 1,
  "containers": 2,
  "rules": 9,
  "peer_rules": 1,
  "unlearned": ["cron"],
  "unnamed": []
}
```

`unlearned` names the containers on a bridge the window never saw, which are
given no rule rather than cut from every peer. `unnamed` names the containers
seen under a name no rule can select them by.

### Connection Tracking

#### GET /api/v1/conntrack/status

Conntrack status: enabled flag, active connection count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/conntrack/status
```

```json
{"enabled": true, "connection_count": 1842}
```

#### GET /api/v1/conntrack/events

Server-Sent Events stream of conntrack lifecycle events (new/update/destroy). Diffs `/proc/net/nf_conntrack` snapshots.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -N http://localhost:8080/api/v1/conntrack/events
```

```
data: {"event_type":"new","protocol":"tcp","src":"10.0.0.1:54321","dst":"10.0.0.2:443"}

data: {"event_type":"destroy","protocol":"tcp","src":"10.0.0.1:54321","dst":"10.0.0.2:443"}
```

#### GET /api/v1/conntrack/connections

List active connections in the conntrack table. A connection the node could
attribute carries [the workload block](#the-workload-block); one it only
forwarded carries none.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/conntrack/connections
```

#### POST /api/v1/conntrack/flush

Flush the connection tracking table. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/conntrack/flush
```

### NetworkPolicy

#### POST /api/v1/netpol/replay

What proposed Kubernetes `NetworkPolicy` manifests would have refused among
the connections this node tracks, by pod. Changes nothing: the proposal is
compiled beside the policies in force and every tracked connection is put to
both. `manifests` is a YAML stream of `networking.k8s.io/v1` `NetworkPolicy`
objects, a `List` read item by item; a manifest with the namespace and name of
a policy in force replaces it and any other is added. `limit` is how many
tracked connections to read, 10000 by default and at most 100000.

Answers `400` with `API-051` and the reason when a document is not a
namespaced `NetworkPolicy`, and `404` when network policy is `off` on the node,
the cluster could not be read, or connection tracking is off.

```bash
curl -X POST -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(jq -Rs '{manifests: .}' policies.yaml)" \
  http://localhost:8080/api/v1/netpol/replay
```

```json
{
  "flows": 412,
  "judged": 388,
  "newly_refused": 14,
  "still_refused": 3,
  "workloads": [
    {
      "namespace": "shop",
      "pod": "api-7d9f",
      "refused": [
        {"direction": "ingress", "peer": "10.244.2.9", "protocol": 6, "port": 8080, "already_refused": false, "flows": 14},
        {"direction": "ingress", "peer": "10.244.3.4", "protocol": 6, "port": 9090, "already_refused": true, "flows": 3}
      ]
    }
  ]
}
```

`judged` counts the connections with a known pod at one end at least, the only
ones a policy can decide, so `judged: 0` means nothing was checked rather than
that nothing would be refused. `newly_refused` is what applying the proposal
would break; `still_refused` is refused by the policies in force already. An
egress row's `peer` is the address the pod connected to, a Service address
included; an ingress row's is the source the pod was reached from.

### Packet Trace

#### POST /api/v1/trace

What the loaded programs decide for one packet. A packet is crafted from the
five-tuple and run through the programs of one direction in the order their
hooks run them, with no interface and no traffic: every program reads its maps
and skips its writes, so a trace changes no state. See
[Packet Trace](../features/packet-trace.md).

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `src_ip` | string | No | Source address; left out when `workload` names the source |
| `dst_ip` | string | Yes | Destination address, IPv4 or IPv6 |
| `src_port` | integer | No | Source port; zero or absent picks an ephemeral port. Ignored for ICMP |
| `dst_port` | integer | No | Destination port, required for TCP and UDP |
| `protocol` | string | Yes | `tcp`, `udp` or `icmp` |
| `direction` | string | No | `ingress` (default) or `egress` |
| `workload` | string | No | A pod as `namespace/name`, whose address becomes the source |

```bash
curl -X POST -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"src_ip": "203.0.113.9", "dst_ip": "10.0.0.2", "dst_port": 443, "protocol": "tcp"}' \
  http://localhost:8080/api/v1/trace
```

```json
{
  "src_ip": "203.0.113.9",
  "dst_ip": "10.0.0.2",
  "src_port": 40000,
  "dst_port": 443,
  "protocol": "tcp",
  "direction": "ingress",
  "stages": [
    {"stage": "rate_limit", "hook": "xdp", "verdict": "pass", "reason": "default", "rule_id": null, "rule": null, "detail": null},
    {"stage": "firewall", "hook": "xdp", "verdict": "drop", "reason": "rule", "rule_id": 3, "rule": "deny-https", "detail": null}
  ],
  "stopped_at": "firewall",
  "verdict": "drop",
  "state_dependent": [],
  "not_loaded": ["tc_qos_ingress"]
}
```

Each stage carries its `hook` (`xdp`, `tc_ingress` or `tc_egress`), its
`verdict` (`pass`, `log`, `drop`, `reject`, `bounce`, `redirect`, `abort` or
`other`) and its `reason` (`default`, `rule`, `established`, `rate`, `list`,
`malformed`, `disabled`, `rewrite` or `unrecorded`). `stopped_at` is absent
when the packet went through, and `verdict` is then `pass`.
`state_dependent` lists the stages whose verdict holds for this packet now and
not for every packet of the five-tuple, each with the state it depends on in
`depends_on`. `not_loaded` lists the programs of this direction the node has
not loaded, which the trace could not ask.

Answers `400` with `API-048` when the request does not describe one
packet or the workload has no address, `404` with `API-009` when
no eBPF program is loaded on the node, and `503` when the kernel refused to
run the programs.

### L7 Firewall

#### GET /api/v1/firewall/l7-rules

List all L7 firewall rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/firewall/l7-rules
```

#### POST /api/v1/firewall/l7-rules

Create an L7 rule. Requires `admin` role: an L7 rule carries no namespace and
applies to every flow the node parses.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/firewall/l7-rules \
  -H "Content-Type: application/json" \
  -d '{"id":"block-admin","priority":10,"action":"deny","protocol":"http","path":"/admin"}'
```

#### DELETE /api/v1/firewall/l7-rules/{id}

Delete an L7 rule. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/firewall/l7-rules/block-admin
```

#### GET /api/v1/services/graph

Who called whom over the last minutes, read from the L7 requests this node
parsed. `minutes` runs from 1 to 60 and defaults to 15. See
[L7 Firewall](../features/l7-firewall.md#service-map) for how an edge is
counted and bounded.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/services/graph?minutes=15"
```

```json
{
  "minutes": 15,
  "dropped": 0,
  "max_edges_per_minute": 4096,
  "edges": [
    {
      "client": { "service": "shop/web", "address": "10.0.1.4" },
      "server": { "address": "10.0.3.2" },
      "server_port": 6379,
      "protocol": "redis",
      "observed_from": "client",
      "requests": 4800,
      "errors": 0,
      "unanswered": 0,
      "answered": 4800,
      "duration_ns_sum": 1920000000,
      "round_trip": {
        "buckets": [0, 0, 2, 18, 40, 12, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0],
        "first_bound_us": 64,
        "sum_us": 36400,
        "count": 76
      }
    }
  ]
}
```

`service` is absent when the process at that end does not run on this node.
`observed_from` is `server`, `client` or `transit`. `duration_ns_sum` divided by
`answered` is the mean time to an answer. `round_trip` is present when the
observed side's kernel sampled TCP round trips for that pair of addresses and
port over the window: bucket `i` holds the samples at or under
`first_bound_us << i` microseconds, and the last bucket everything beyond.
A transit edge never carries one.

### IDS

#### GET /api/v1/ids/status

IDS status: enabled flag, mode, and rule count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ids/status
```

#### GET /api/v1/ids/rules

List all IDS detection rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ids/rules
```

A rule scoped to containers, pods or units carries a `workload` field holding
its selector as one line; a rule that applies to every workload has none.

#### GET /api/v1/ids/suricata/report

What each Suricata ruleset under `ids.suricata` compiled to. The rules it
compiled already appear in `GET /api/v1/ids/rules`; this is what was left out.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ids/suricata/report
```

```json
{
  "rulesets": [
    {
      "source": "/etc/ebpfsentinel/suricata/emerging-scan.rules",
      "total": 412,
      "compiled": 296,
      "native_rules": 341,
      "disabled": 37,
      "refused_share": 0.281,
      "refused_by_keyword": [{ "keyword": "flowbits", "count": 71 }],
      "refused": [
        { "sid": 2001219, "line": 88, "keyword": "flowbits", "reason": "State carried from one rule to another is not kept." }
      ]
    }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `total` | Enabled rules in the file, compiled or not |
| `compiled` | Rules compiled; `total - compiled` were refused |
| `native_rules` | Detection rules they became, one per port a rule names |
| `disabled` | Rules commented out in the file, not read |
| `refused_share` | Refused over enabled, from 0 to 1 |
| `refused_by_keyword` | Refusals counted by the keyword that caused them, most frequent first |
| `refused` | Every refused rule; `sid` is absent when the rule was refused before its sid was read |

An agent importing no ruleset answers `{"rulesets": []}`.

### IPS

#### GET /api/v1/ips/rules

List IDS/IPS rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ips/rules
```

#### PATCH /api/v1/ips/rules/{id}

Update IPS rule mode.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X PATCH http://localhost:8080/api/v1/ips/rules/detect-sqli \
  -H "Content-Type: application/json" \
  -d '{"mode":"block"}'
```

#### GET /api/v1/ips/blacklist

List blacklisted IPs.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ips/blacklist
```

#### POST /api/v1/ips/blacklist

Manually add an IP to the IPS blacklist. Drives the same path the DNS-blocklist and reputation auto-block features already use, so the entry is visible through `GET /api/v1/ips/blacklist` and is subject to the policy's TTL cap and expiry sweeper. Returns `201` on success, `400` for an unparseable address, a whitelisted or already blacklisted address or a full blacklist, and `507` with code `API-036` when the IPS is in block mode and the kernel refused the host route (a full LPM trie, for instance): the entry is then not in the blacklist either, so in block mode a `201` means the kernel holds the route that drops the source. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/ips/blacklist \
  -H "Content-Type: application/json" \
  -d '{"ip":"198.51.100.7","reason":"manual-soc","ttl_secs":3600}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `ip` | string | Yes | IP address to blacklist (IPv4 or IPv6) |
| `reason` | string | No | Human-readable reason. Defaults to `manual-api` |
| `ttl_secs` | integer | No | TTL in seconds. Defaults to, and is capped at, the policy's maximum blacklist duration |

Response:

| Field | Type | Description |
|-------|------|-------------|
| `ip` | string | The address that was blacklisted |
| `reason` | string | Reason recorded against the entry |
| `ttl_remaining_secs` | integer | Seconds left before the sweeper expires the entry |

#### DELETE /api/v1/ips/blacklist/{ip}

Remove an IP from the IPS blacklist. Returns `204` on success, `400` for an unparseable address and `404` when the address is not blacklisted. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/ips/blacklist/198.51.100.7
```

#### GET /api/v1/ips/domain-blocks

List domain-based IP blocks (IPs blocked due to DNS-driven IPS).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ips/domain-blocks
```

### Rate Limiting

#### GET /api/v1/ratelimit/rules

List rate limit rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ratelimit/rules
```

#### POST /api/v1/ratelimit/rules

Create a rate limit rule for one source host. Requires `admin` role. `src_ip` is required (a bare address or a `/32`); `action` defaults to `drop`, `algorithm` to `token_bucket` and `enabled` to `true`. An unknown field is refused.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/ratelimit/rules \
  -H "Content-Type: application/json" \
  -d '{"id":"rl-scanner","rate":1000,"burst":2000,"src_ip":"203.0.113.7","algorithm":"token_bucket"}'
```

#### DELETE /api/v1/ratelimit/rules/{id}

Delete a rate limit rule. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/ratelimit/rules/rl-scanner
```

### Threat Intelligence

#### GET /api/v1/threatintel/status

Feed status (last refresh, IOC count).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/threatintel/status
```

#### GET /api/v1/threatintel/iocs

List loaded IOCs.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/threatintel/iocs
```

#### GET /api/v1/threatintel/feeds

List configured feeds.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/threatintel/feeds
```

#### GET /api/v1/threatintel/urls

List malicious URL indicators ingested from CTI feeds. The threat-intel engine is IP-only, so URL indicators are surfaced from the service's retained snapshot rather than from a kernel map.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/threatintel/urls
```

Response: an array of

| Field | Type | Description |
|-------|------|-------------|
| `url` | string | The indicator |
| `feed_id` | string | Feed the indicator came from |
| `confidence` | integer | Feed-reported confidence |
| `threat_type` | string | Feed-reported classification |

#### POST /api/v1/threatintel/feeds/refresh

Trigger an immediate re-fetch of every enabled threat-intel feed. Returns `409` when a refresh is already running and `503` when feeds are not enabled in the agent configuration.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/threatintel/feeds/refresh \
  -H "Content-Type: application/json" \
  -d '{}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `feed_id` | string | No | Feed to refresh. Accepted for forward compatibility; the fetcher refreshes every enabled feed in a single cycle |

Response:

| Field | Type | Description |
|-------|------|-------------|
| `status` | string | Outcome of the trigger |
| `message` | string | Human-readable detail |

### GeoIP

#### GET /api/v1/geoip/status

GeoIP enrichment status.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/geoip/status
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | boolean | Whether GeoIP enrichment is enabled in the agent configuration |
| `ready` | boolean | Whether an mmdb-backed lookup database is loaded and ready |

#### GET /api/v1/geoip/lookup

Resolve one IP address to its GeoIP record. Returns `400` for an unparseable address and `404` when GeoIP is not available.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/geoip/lookup?ip=203.0.113.9"
```

**Query parameters:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `ip` | string | Yes | IP address to resolve (IPv4 or IPv6) |

Response:

| Field | Type | Description |
|-------|------|-------------|
| `ip` | string | The address that was resolved |
| `country_code` | string \| null | ISO country code, `null` when the database has no entry |
| `country_name` | string \| null | Country name, `null` when the database has no entry |
| `city` | string \| null | City name, `null` when the database carries no city data |
| `asn` | integer \| null | Autonomous system number, `null` when no ASN database is loaded |
| `as_org` | string \| null | Autonomous system organisation, `null` when no ASN database is loaded |

### Alerts

#### GET /api/v1/alerts

List stored alerts, newest first. Every parameter is optional; a parameter
the route does not know, or a severity or status it cannot read, answers
`400 Bad Request` rather than being ignored.

| Parameter | Type | Description |
|-----------|------|-------------|
| `component` | string | Only alerts of this component (`ids`, `ips`, `dlp`, `threatintel`, ...) |
| `min_severity` | string | Only alerts at or above this severity: `low`, `medium`, `high` or `critical` |
| `rule_id` | string | Only alerts of this rule (exact match) |
| `false_positive` | boolean | Only alerts marked (`true`) or not marked (`false`) as false positives |
| `from` | integer | Start of the time range, nanoseconds since the epoch, inclusive |
| `to` | integer | End of the time range, nanoseconds since the epoch, inclusive |
| `tactic` | string | Only alerts mapped to this MITRE ATT&CK tactic (`exfiltration`, `impact`, ...) |
| `technique` | string | Only alerts mapped to this MITRE ATT&CK technique (`T1041`, ...) |
| `status` | string | Only alerts in this triage status: `open`, `acknowledged`, `investigating` or `resolved` |
| `assignee` | string | Only alerts held by this assignee (exact match) |
| `unassigned` | boolean | `true` keeps only the alerts nobody holds |
| `limit` | integer | Most entries returned, default 100, at most 1000 |
| `offset` | integer | Entries skipped before the first returned, default 0 |

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/alerts?component=ids&min_severity=high&limit=50"
```

#### The workload block

An alert and a connection each carry an optional `workload` object naming the
process that opened the flow. It is written only where the node resolved one,
and it is absent rather than zeroed everywhere else, so a reader never has to
tell a real pid 0 from a failed lookup.

| Field | Type | When it is there |
|-------|------|------------------|
| `pid` | integer | Always, in a block that exists. A block is never written for pid 0 |
| `source` | string | Always: `socket`, `flow` or `process`, how the process was reached |
| `exe` | string | The executable path, where the process table read one |
| `exe_hash` | string | Digest of the executable: `fsverity-sha256:<hex>` where the kernel measured a file with fs-verity on, `sha256:<hex>` where the agent read its contents. Absent where the agent could not open the file |
| `command_line` | string | The command line with its recognised secrets removed, only where `process_table.capture_command_line` is on and the line was read ([what is removed](../configuration/process-table.md#what-is-removed-before-the-line-is-kept)) |
| `uid` | integer | The real uid of the task when the socket was opened |
| `cgroup` | integer | cgroup v2 id, as the kernel numbers it |
| `container` | string | Container id, for a process in one |
| `image` | string | Container image, where a runtime enricher could read it |
| `pod` | string | Pod name, on a Kubernetes node |
| `namespace` | string | Namespace, on a Kubernetes node |
| `service_account` | string | Service account of the pod, where the enricher read one |
| `unit` | string | systemd unit, for a host process placed in one |
| `ancestry` | object | The processes above this one, where the process table holds its parent: `ancestors` (parent first, at most eight, each with `pid`, `exe` where a path was read, `name`, `uid`, `start_ns` where the kernel read it and `exited`), `truncated` (the chain goes on past the eighth) and `incomplete` (it stops at an ancestor the table no longer holds rather than at the root) |
| `peer` | object | The workload at the other end, where its address is on another node of the fleet and the node holds a list of remote identities (see below). Only the enterprise agent receives that list, so an open-source agent never writes it |

`source` is the strength of the join and not a detail:

| `source` | What it means |
|---|---|
| `socket` | The socket cookie on the event was found in the kernel's socket table. The task named is the task that owns that socket |
| `flow` | No cookie was available, so the five-tuple was matched against the index the socket hooks keep. A tuple can be reused after a socket closes, so this is a correlation |
| `process` | The event already named a process and the rest was filled in from the process table, which is how a DLP write arrives |

The whole block is absent for a flow the node only forwarded, for a socket
opened before the hooks attached, for a socket opened outside the agent's
cgroup, and on a host where the attach was refused. Whether the hooks attached on this host is in
[`ebpf kernel-features`](../cli-reference/index.md), and the table they fill is
sized in [the attribution configuration](../configuration/attribution.md).

The `peer` half is of another kind. Everything else in the block is this
node's own reading; the peer is what the node holding the remote address
published about it, relayed by the console in the list each enterprise node receives on
[`PUT /api/v1/agent/remote-identities`](rest-api-enterprise.md), a route of
the enterprise agent (licence feature `fleet-management`). The open-source
agent has no such route and nothing else writes its list, so on an
open-source agent `peer` is never present. Nothing on the wire carried it, so it
is a corroboration and says so: its own `source` is always `remote_list`, and
`list_version` names the list it came from, because a list older than a pod's
move names the pod that left. It is written only inside a block that exists,
so a forwarded flow carries no peer either, and it is absent where the other
end is on this node, outside the fleet, or behind a source NAT that hid it.

| Field | Type | When it is there |
|-------|------|------------------|
| `peer.address` | string | Always: the remote address the name belongs to |
| `peer.source` | string | Always `remote_list` |
| `peer.node` | string | Always: the node holding the address, as the console knows it |
| `peer.kind` | string | Always: `host`, `container`, `pod` or `guest` |
| `peer.list_version` | string | Always: the version of the list the name was read from |
| `peer.container`, `peer.image`, `peer.pod`, `peer.namespace`, `peer.service_account`, `peer.guest` | string | Where that node published one |

```json
{
  "pid": 8831,
  "source": "socket",
  "exe": "/usr/local/bin/exporter",
  "uid": 1000,
  "container": "ac19f0",
  "image": "ghcr.io/acme/exporter:1.4",
  "pod": "exporter-7f9c",
  "namespace": "payments"
}
```

#### GET /api/v1/alerts/{id}

Read one stored alert by identifier. Returns `404` when no alert carries that
identifier and `503` when no alert store is configured. The body is the same
alert shape `GET /api/v1/alerts` returns for a row.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/alerts/alert-001
```

#### PATCH /api/v1/alerts/{id}/triage

Change one alert's status or assignee, or append a note to it. A field left out
of the body stays as it was, and `"assignee": null` takes the alert off whoever
held it, so the two are different requests rather than one.

| Field | Type | Notes |
|-------|------|-------|
| `status` | string | `open`, `acknowledged`, `investigating` or `resolved` |
| `assignee` | string or `null` | At most 128 characters. `null` unassigns |
| `note` | string | Appended, never replacing. At most 4096 characters, and an alert holds at most 200 |
| `author` | string | Who is writing, when a console writes on a person's behalf. Defaults to the authenticated identity |

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X PATCH http://localhost:8080/api/v1/alerts/alert-001/triage \
  -H "Content-Type: application/json" \
  -d '{"status":"investigating","assignee":"soc-l2","note":"same scanner as last week"}'
```

Returns the alert's whole triage after the change: `alert_id`, `status`,
`assignee`, `updated_ns`, and `notes`, each note carrying `author`, `via` (the
identity the agent authenticated the write under, which is why a forged
`author` is still attributable), `at_ns` and `text`. `400` on an unknown
status, an empty change, or a value past one of the ceilings above; `404` when
no alert carries that identifier; `503` when no alert store is configured.

#### POST /api/v1/alerts/triage

Apply one change to many alerts. The body is the same as above plus `ids`, at
most 1000 of them.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/alerts/triage \
  -H "Content-Type: application/json" \
  -d '{"ids":["alert-001","alert-002"],"status":"resolved"}'
```

Returns `updated`, the identifiers the change was applied to, and `missing`,
the ones the store no longer holds. A missing alert is reported rather than
failing the call, so a console triaging a list it read a moment ago gets the
rest of the work done.

#### POST /api/v1/alerts/{id}/false-positive

Mark an alert as false positive.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/alerts/alert-001/false-positive
```

#### GET /api/v1/alerts/stream

Server-Sent Events live alert feed. Each frame carries `id: <alert-id>`,
`event: alert`, and `data: <json>` matching the `Alert` schema returned
by `GET /api/v1/alerts`. The connection emits a `:keepalive` comment every
15 seconds so HTTP/1.1 intermediaries do not idle-close the stream.

Server-side filters are applied to every alert before it is forwarded.
Clients reconnecting with `Last-Event-ID: <last-id>` receive every alert
emitted after that id from the in-memory replay buffer (≤ 5 000 entries)
without duplication. If `Last-Event-ID` is unknown to the buffer (the
client missed too much), the stream resumes live without backfill - the
client should refetch via `GET /api/v1/alerts`.

| Parameter | Type | Description |
|-----------|------|-------------|
| `severity_min` | string | Minimum severity (`low` \| `medium` \| `high` \| `critical`). |
| `component` | string | Component to receive (case-insensitive exact match). |
| `mitre_tactic` | string | MITRE ATT&CK tactic (case-insensitive). |

Response headers:

- `Content-Type: text/event-stream`
- `Cache-Control: no-cache`
- `Connection: keep-alive`

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -N -H 'Accept: text/event-stream' \
    "http://localhost:8080/api/v1/alerts/stream?severity_min=high&component=ids"
```

```text
:keepalive

id: 1700000000000-ids-001
event: alert
data: {"id":"1700000000000-ids-001","component":"ids","severity":"high",...}
```

Reconnect with the last id seen by the client:

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -N -H 'Accept: text/event-stream' \
    -H 'Last-Event-ID: 1700000000000-ids-001' \
    "http://localhost:8080/api/v1/alerts/stream"
```

The Prometheus gauge `ebpfsentinel_alerts_sse_subscribers` exposes the
current subscriber count and is incremented / decremented by the handler
on connect / disconnect.

### Audit

#### GET /api/v1/audit/logs

List audit log entries. Supports query parameters:

| Parameter | Type | Description |
|-----------|------|-------------|
| `component` | string | Filter by component |
| `limit` | integer | Maximum results |

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/audit/logs?component=firewall&limit=20"
```

#### GET /api/v1/audit/rules/{id}/history

Rule change history for a specific rule, newest version first. Each version
names the channel it came through in `actor` and, for a change sent through an
authenticated API, the identity that sent it in `subject` (the subject of the
token, or the name of the API key). See [Audit Trail](../features/audit.md).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/audit/rules/fw-001/history
```

### DDoS Protection

#### GET /api/v1/ddos/status

DDoS protection status: enabled flag, active attack count, total mitigated, policy count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ddos/status
```

```json
{"enabled": true, "active_attacks": 0, "total_mitigated": 42, "policy_count": 3}
```

#### GET /api/v1/ddos/attacks

List active DDoS attacks currently being tracked.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ddos/attacks
```

#### GET /api/v1/ddos/attacks/history

List historical (mitigated/expired) DDoS attacks. Supports `?limit=` query parameter.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/ddos/attacks/history?limit=50"
```

#### GET /api/v1/ddos/policies

List all DDoS detection/mitigation policies.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/ddos/policies
```

#### POST /api/v1/ddos/policies

Create a DDoS policy. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/ddos/policies \
  -H "Content-Type: application/json" \
  -d '{
    "id": "syn-flood-block",
    "attack_type": "syn_flood",
    "detection_threshold_pps": 5000,
    "mitigation_action": "block",
    "auto_block_duration_secs": 300,
    "enabled": true
  }'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique policy identifier |
| `attack_type` | string | Yes | `syn_flood`, `udp_amplification`, `icmp_flood`, `rst_flood`, `fin_flood`, `ack_flood`, `volumetric` |
| `detection_threshold_pps` | integer | Yes | Packets per second to trigger detection (must be > 0) |
| `mitigation_action` | string | No | `alert` (default), `throttle`, `block` |
| `auto_block_duration_secs` | integer | No | Seconds to block source (0 = indefinite, default: 0) |
| `enabled` | boolean | No | Enable the policy (default: true) |

#### DELETE /api/v1/ddos/policies/{id}

Delete a DDoS policy by ID. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/ddos/policies/syn-flood-block
```

### Load Balancer

#### GET /api/v1/lb/status

Load balancer status: enabled flag, service count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/lb/status
```

```json
{"enabled": true, "service_count": 3}
```

#### GET /api/v1/lb/services

List all load balancer services.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/lb/services
```

#### GET /api/v1/lb/services/{id}

Get service detail including backends, health status, and active connections.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/lb/services/lb-https
```

#### POST /api/v1/lb/services

Create a load balancer service. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/lb/services \
  -H "Content-Type: application/json" \
  -d '{
    "id": "lb-api",
    "name": "api-pool",
    "protocol": "tcp",
    "listen_port": 8080,
    "algorithm": "least_conn",
    "backends": [
      {"id": "api-1", "addr": "10.0.1.20", "port": 8080, "weight": 1},
      {"id": "api-2", "addr": "10.0.1.21", "port": 8080, "weight": 1}
    ]
  }'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique service identifier (max 64 chars) |
| `name` | string | Yes | Human-readable name |
| `protocol` | string | Yes | `tcp`, `udp`, `tls_passthrough` |
| `listen_addr` | string | No | Destination address the service answers on (IPv4 or IPv6); omitted, every address on the port |
| `listen_port` | integer | Yes | Frontend port (1-65535) |
| `algorithm` | string | Yes | `round_robin`, `weighted`, `ip_hash`, `least_conn` |
| `backends` | array | Yes | At least one backend (`id`, `addr`, `port`, `weight`) |

Answers `409` with `API-014` when the identifier is taken, or when another service already listens on the same protocol, address and port: the data plane holds one service per key, so the second would replace the first. `tcp` and `tls_passthrough` count as one protocol.

#### DELETE /api/v1/lb/services/{id}

Delete a load balancer service by ID. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/lb/services/lb-api
```

#### GET /api/v1/lb/vips

Return the L2 VIP announcer status (active role, bound interface, configured VIPs, and per-VIP gratuitous-ARP / ARP-reply counters). Returns `404` when the announcer is not enabled in the agent configuration.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/lb/vips
```

Response shape:

```json
{
  "role": "primary",
  "interface": "eth0",
  "is_speaker": true,
  "grant_remaining_ms": 27400,
  "bindings_count": 2,
  "vips": [
    { "name": "web", "addr": "192.0.2.10", "arp_replies": 42, "self_announced": true }
  ]
}
```

`grant_remaining_ms` is present only while an `elected` node holds a grant, and says how long it keeps answering without a renewal.

#### POST /api/v1/lb/vips

Apply a VIP announce configuration (role, interface, VIP list). Requires `admin` role. The agent validates the config (interface MTU, VIP uniqueness, role compatibility with `l2dsr` same-segment backends) and reconciles kernel maps + gratuitous ARP under the announcer reload lock.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/lb/vips \
  -H 'Content-Type: application/json' \
  -d '{
    "role": "primary",
    "interface": "eth0",
    "vips": [{ "name": "web", "addr": "192.0.2.10" }]
  }'
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `role` | string | No | `disabled`, `primary`, `standby` or `elected`. Defaults to `disabled`. |
| `interface` | string | Yes | NIC the announcer binds (must match an enabled XDP iface). |
| `vips` | array | Yes | List of `{ name, addr }`. `addr` must be an IPv4 or IPv6 literal. |

#### POST /api/v1/lb/vips/grant

Grant an `elected` node the speaker role for a number of seconds, or release it with `0`. Requires `admin` role. The node answers ARP from the moment the grant is taken and falls silent on its own when it runs out, checked every second on its own clock; a renewal replaces the remaining time. Refused with `400` when the role is not `elected` or the grant exceeds 300 seconds. Only a change of role is written to the audit log, not every renewal.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/lb/vips/grant \
  -H 'Content-Type: application/json' \
  -d '{ "seconds": 30 }'
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `seconds` | integer | Yes | `0` to `300`. `0` releases the role at once. |

Under Kubernetes the operator is what calls this; see [Elected speaker](../configuration/loadbalancer.md#elected-speaker).

#### GET /api/v1/lb/vips/bgp

BGP announcement of the VIPs: whether it is on, whether this node currently exports routes for them, and each session as the BIRD daemon reports it. Read every 5 seconds by the agent's own supervisor, so the answer is at most that old. `error` carries why the last push to, or read of, the daemon failed, and is absent once it succeeds again.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/lb/vips/bgp
```

Response:

```json
{
  "enabled": true,
  "exporting": true,
  "sessions": [
    { "peer": "tor1", "state": "Established", "since": "2026-10-24 10:00:00" },
    { "peer": "tor2", "state": "Active", "since": "2026-10-24 10:00:03", "last_error": "Socket: Connection refused" }
  ]
}
```

`state` is the BGP state (`Idle`, `Connect`, `Active`, `OpenSent`, `OpenConfirm`, `Established`), or `Down` when the session is administratively off. See [BGP announcement](../configuration/loadbalancer.md#bgp-announcement).

### DNS Intelligence

#### GET /api/v1/dns/status

DNS intelligence subsystem status: whether the cache and blocklist are enabled, and what the blocklist has done since start.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dns/status
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `enabled` | boolean | Whether DNS intelligence (cache and blocklist) is enabled |
| `blocklist_pattern_count` | integer | Blocklist patterns currently loaded |
| `blocklist_domains_blocked` | integer | Domains matched against the blocklist since start |
| `blocklist_ips_injected` | integer | IPs pushed into the IPS blacklist by a blocklist match |

#### GET /api/v1/dns/cache

List DNS cache entries. Supports `?domain=example.com` filter.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dns/cache
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/dns/cache?domain=example.com"
```

#### DELETE /api/v1/dns/cache

Flush DNS cache.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/dns/cache
```

#### GET /api/v1/dns/stats

DNS cache and blocklist statistics.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dns/stats
```

#### GET /api/v1/dns/blocklist

List loaded blocklist rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dns/blocklist
```

### Domain Reputation

#### GET /api/v1/domains/reputation

Query domain reputations. Supports `?domain=` and `?min_score=` filters.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/domains/reputation
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" "http://localhost:8080/api/v1/domains/reputation?domain=suspicious.com&min_score=0.5"
```

#### POST /api/v1/domains/blocklist

Add domain to runtime blocklist.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/domains/blocklist \
  -H "Content-Type: application/json" \
  -d '{"domain":"malware.example.com"}'
```

#### DELETE /api/v1/domains/blocklist/{domain}

Remove domain from blocklist.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/domains/blocklist/malware.example.com
```

### NAT

#### GET /api/v1/nat/status

NAT status: enabled flag and rule count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/nat/status
```

```json
{"enabled": true, "rule_count": 5}
```

#### GET /api/v1/nat/rules

List all NAT rules (SNAT and DNAT combined, with direction field).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/nat/rules
```

### Policy Routing

#### GET /api/v1/routing/status

Routing status: enabled flag and gateway count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/routing/status
```

```json
{"enabled": true, "gateway_count": 2}
```

#### GET /api/v1/routing/gateways

List gateways with current health status.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/routing/gateways
```

```json
[
  {"id": 1, "name": "wan1", "interface": "eth0", "gateway_ip": "192.168.1.1", "priority": 10, "enabled": true, "status": "healthy"},
  {"id": 2, "name": "wan2", "interface": "eth1", "gateway_ip": "10.0.0.1", "priority": 20, "enabled": true, "status": "down"}
]
```

#### POST /api/v1/routing/gateways

Add a routing gateway. Requires `admin` role, since a route changes the whole node. The agent assigns the identifier itself, taking the lowest free one, so the body carries none and two gateways may share a name or a next hop. Returns `201` on success and `409` only when all 256 identifiers are in use.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/routing/gateways \
  -H "Content-Type: application/json" \
  -d '{"name":"wan3","ip":"192.0.2.1","interface":"eth2","weight":30,"enabled":true,"health_check_interval_secs":10}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Gateway name |
| `ip` | string | Yes | Gateway IPv4 address |
| `interface` | string | No | Egress interface. Defaults to empty, inheriting the agent's primary |
| `weight` | integer | No | Routing weight, mapped to failover priority (lower is preferred) |
| `enabled` | boolean | No | Whether the gateway is eligible for selection |
| `health_check_interval_secs` | integer | No | Health-check probe interval in seconds. When set, an ICMP probe against `8.8.8.8` is configured, with the default 5-second timeout and the default thresholds of 3 failures down and 2 successes up. The configuration file is where a probe target of your own is named |

The gateway joins the probe rotation as soon as it is created, probed on its own interval and out of its own `interface`.

Response: the created gateway, in the same shape `GET /api/v1/routing/gateways` returns.

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Gateway identifier, rendered as a string for stable API addressing |
| `name` | string | Gateway name |
| `interface` | string | Egress interface |
| `gateway_ip` | string | Gateway IPv4 address |
| `priority` | integer | Failover priority (lower is preferred) |
| `weight` | integer | Alias of `priority`, exposed as a routing weight |
| `enabled` | boolean | Whether the gateway is eligible for selection |
| `status` | string | Health-check observed status (`healthy`, `down`) |
| `health_status` | string | Alias of `status` for clients expecting a `health_status` field |

#### DELETE /api/v1/routing/gateways/{id}

Remove a routing gateway. Requires `admin` role. Returns `204` on success, `400` when the identifier is not a number in 0-255, and `404` when no gateway carries it.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/routing/gateways/1
```

#### GET /api/v1/routing/routes

The default route currently in effect. Returns an empty list when no gateway is usable.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/routing/routes
```

```json
[{"destination": "0.0.0.0/0", "gateway_id": "1", "gateway_ip": "192.168.1.1"}]
```

#### GET /api/v1/routing/policies

The routing policies the configuration holds, what each compiles into at the gateways' current health, and whether the kernel holds it. Policies are written by the configuration file and a reload, never by the API.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/routing/policies
```

```json
{
  "policies": [
    {"id": "branch", "priority": 10, "source": "10.20.0.0/16", "zone": null, "fwmark": null, "dscp": null,
     "gateway_id": "2", "table": null, "enabled": true, "state": "in_force", "rules": 1}
  ],
  "written": true,
  "error": null
}
```

| Field | Type | Description |
|-------|------|-------------|
| `policies[].state` | string | `in_force`, `withdrawn` (its gateway is down or disabled, or its zone holds no interface: the traffic follows the elected default route) or `disabled` |
| `policies[].rules` | integer | Kernel rules the policy compiles into: one, or one per interface of its zone |
| `written` | boolean | Whether the rules the kernel holds are the ones listed |
| `error` | string | Why the last write failed (a rootless agent, a missing `CAP_NET_ADMIN`), until one succeeds |

### Zone Segmentation

#### GET /api/v1/zones/status

Zone status: enabled flag, zone count, and policy count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/zones/status
```

```json
{"enabled": true, "zone_count": 3, "policy_count": 6}
```

#### GET /api/v1/zones

List all zones with their interfaces and default policies.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/zones
```

#### GET /api/v1/zones/policies

List all inter-zone traffic policies.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/zones/policies
```

#### POST /api/v1/zones

Create a zone. `interfaces` and `default_policy` are optional; a zone with no
interface carries no traffic, and an absent `default_policy` denies. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/zones \
  -H 'Content-Type: application/json' \
  -d '{"name": "dmz", "interfaces": ["eth3"], "default_policy": "deny"}'
```

#### DELETE /api/v1/zones/{id}

Remove a zone by name. Interfaces of the removed zone become unzoned. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/zones/dmz
```

#### POST /api/v1/zones/policies

Create an inter-zone policy. Policies are directional. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/zones/policies \
  -H 'Content-Type: application/json' \
  -d '{"source_zone": "lan", "dest_zone": "dmz", "action": "allow"}'
```

```json
{"id": "lan__dmz", "from": "lan", "to": "dmz", "policy": "allow", "action": "allow"}
```

#### DELETE /api/v1/zones/policies/{id}

Remove an inter-zone policy. The id is `{from}__{to}`. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/zones/policies/lan__dmz
```

### Aliases

#### GET /api/v1/aliases/status

Alias count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/aliases/status
```

```json
{"alias_count": 12}
```

#### PUT /api/v1/aliases/{id}/content

Set content for an external alias. Only works for aliases with `type: external`. Needs the admin role: the alias feeds the kernel IP set that node-wide firewall rules match against, so its content changes what those rules let through. The addresses are loaded into the kernel IPv4 IP set the referencing firewall rules match against; members that are not IPv4 host addresses are reported in the agent log and stay out of the set.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X PUT http://localhost:8080/api/v1/aliases/external_blocklist/content \
  -H "Content-Type: application/json" \
  -d '{"ips": ["192.168.0.10/32", "10.0.0.0/8"]}'
```

```json
{"status": "ok", "alias": "external_blocklist", "ips_loaded": 2, "kernel_set_entries": 1}
```

`ips_loaded` is how many members the alias now holds for rules resolved in userspace; `kernel_set_entries` is how many of them the kernel IP set matches on (IPv4 host addresses only). A content with an invalid address, or for an alias that is not external, answers 400. A kernel IP set that refuses the load answers 500 and the content pushed before stays in place.

### DLP

#### GET /api/v1/dlp/status

DLP status: enabled flag and pattern count.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dlp/status
```

#### GET /api/v1/dlp/patterns

List loaded DLP detection patterns.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dlp/patterns
```

#### GET /api/v1/dlp/scope

Which workloads the probes read plaintext from right now: the effective scope
rather than the configured one. `404` when DLP is switched off.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/dlp/scope
```

```json
{
  "mode": "workloads",
  "enabled": true,
  "selectors": 3,
  "allowed_cgroups": 2,
  "in_scope": [
    {
      "cgroup": "/kubepods/besteffort/pod3f2a/payments-api",
      "cgroup_id": 10421,
      "tenant": "payments",
      "namespace": "payments",
      "pod": "api-7c9f",
      "container": "api",
      "unit": null,
      "exe": "/usr/bin/envoy",
      "rule": "payments"
    }
  ],
  "excluded": [
    {
      "cgroup": "/kubepods/besteffort/pod91bd/vault-agent",
      "cgroup_id": 11207,
      "tenant": "payments",
      "namespace": "payments",
      "pod": "vault-agent-2d41",
      "container": "vault-agent",
      "unit": null,
      "exe": "/bin/vault",
      "rule": "no-vault"
    }
  ],
  "unmatched": [
    {
      "rule": "analytics",
      "selector": "pod=analytics-api",
      "action": "include",
      "reason": "no workload carries pod analytics-api"
    }
  ],
  "unselected": 42,
  "refreshed_unix": 1760000000
}
```

`mode: all` means every task the agent has a probe on is read, and `in_scope`
is then empty because no list decides. `unmatched` is the finding the route
exists for: a rule that named no workload is DLP reading nothing for it, and a
configuration file reports that rule as switched on. `unselected` counts the
workloads the agent saw that no rule named, and `refreshed_unix` is when the
selectors were last resolved, `0` for never.

### QoS / Traffic Shaping

#### GET /api/v1/qos/status

QoS status: enabled flag, pipe/queue/classifier counts.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/qos/status
```

#### GET /api/v1/qos/shaping

Per-workload shaping: whether the loaded program carries the shaping tables (`supported`), whether a rule is in force on at least one interface (`active`), the configured rules, each attached interface with its root qdisc and whether it honours a departure time (`honoured`), and each cgroup held to a rate with its byte, packet and horizon-drop counters and the rate it achieved over the last read interval (`achieved_bps`, absent until two reads exist). Shaping acts only on interfaces where `honoured` is true: `fq` at the root, or `mq` with `fq` under every queue. Answers 404 when the agent runs without eBPF.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/qos/shaping
```

```json
{
  "supported": true,
  "active": true,
  "rules": [
    { "id": "batch-jobs", "rate_bps": 50000000, "horizon_ms": 2000, "unit": "batch.service", "kubernetes": false }
  ],
  "interfaces": [
    { "name": "eth0", "ifindex": 2, "root_qdisc": "fq", "honoured": true }
  ],
  "cgroups": [
    {
      "cgroup_id": 8812,
      "rule_id": "batch-jobs",
      "rate_bps": 50000000,
      "cgroup": "/system.slice/batch.service",
      "bytes": 912384000,
      "packets": 624512,
      "dropped_horizon": 0,
      "achieved_bps": 49870000
    }
  ]
}
```

#### GET /api/v1/qos/pipes

List all QoS pipes.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/qos/pipes
```

#### POST /api/v1/qos/pipes

Create a QoS pipe. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/qos/pipes \
  -H "Content-Type: application/json" \
  -d '{"id":"pipe-1","rate_bps":10000000,"burst_bytes":65536}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique pipe identifier (max 64 chars) |
| `rate_bps` | integer | Yes | Bandwidth limit in bits per second, enforced by a token bucket; `0` leaves the pipe unlimited |
| `burst_bytes` | integer | No | Token bucket depth in bytes (default: `65536`). A rate-limited pipe with `0` is refused with 400, since a bucket that holds no token drops every packet |
| `direction` | string | No | Hook the pipe shapes: `ingress`, `egress` or `both` (default: `egress`) |
| `delay_ms` | integer | No | Added latency, paced on egress through the `fq` qdisc (default: `0`) |
| `loss_pct` | number | No | Random packet loss, `0.0` to `100.0` (default: `0.0`) |

#### DELETE /api/v1/qos/pipes/{id}

Delete a QoS pipe. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/qos/pipes/pipe-1
```

#### GET /api/v1/qos/queues

List all QoS queues.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/qos/queues
```

#### POST /api/v1/qos/queues

Create a QoS queue. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/qos/queues \
  -H "Content-Type: application/json" \
  -d '{"id":"q-web","pipe_id":"p-wan","weight":3}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique queue identifier (max 64 chars) |
| `pipe_id` | string | Yes | Parent pipe identifier |
| `weight` | u16 | No | Relative share of the pipe once it is saturated, at least 1 (default 1). A weight of 0 is refused with 400 |

#### DELETE /api/v1/qos/queues/{id}

Delete a QoS queue. Requires `admin` role.

#### GET /api/v1/qos/classifiers

List all QoS classifiers.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/qos/classifiers
```

#### POST /api/v1/qos/classifiers

Create a QoS classifier. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/qos/classifiers \
  -H "Content-Type: application/json" \
  -d '{
    "id": "cls-https",
    "queue_id": "q-web",
    "priority": 10,
    "match_rule": {
      "dst_port": 443,
      "protocol": 6
    }
  }'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | Yes | Unique classifier identifier (max 64 chars) |
| `queue_id` | string | Yes | Target queue identifier |
| `priority` | integer | No | Priority (lower = higher, default: 100) |
| `match_rule` | object | No | Traffic match criteria (see below) |

**`match_rule` fields (all optional, defaults to match-all):**

| Field | Type | Description |
|-------|------|-------------|
| `src_ip` | string | Source IP or CIDR |
| `dst_ip` | string | Destination IP or CIDR |
| `src_port` | integer | Source port (0 = any) |
| `dst_port` | integer | Destination port (0 = any) |
| `protocol` | integer | IP protocol number (6=TCP, 17=UDP, 0=any) |
| `dscp` | integer | DSCP value (0 = any) |
| `vlan_id` | integer | VLAN ID (0--4094). Omit to match any VLAN, `0` matches untagged traffic only |

#### DELETE /api/v1/qos/classifiers/{id}

Delete a QoS classifier. Requires `admin` role.

### NPTv6

#### GET /api/v1/nat/nptv6

List all NPTv6 prefix translation rules.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/nat/nptv6
```

#### POST /api/v1/nat/nptv6

Create an NPTv6 rule. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/nat/nptv6 \
  -H "Content-Type: application/json" \
  -d '{"id":"site-a","internal_prefix":"fd00:1::","external_prefix":"2001:db8:1::","prefix_len":48}'
```

#### DELETE /api/v1/nat/nptv6/{id}

Delete an NPTv6 rule. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/nat/nptv6/site-a
```

### MITRE ATT&CK

#### GET /api/v1/mitre/coverage

MITRE ATT&CK technique coverage map based on active features.

`techniques` holds the mappings of the components that are running. `switched_off` holds the mappings this agent carries whose component is switched off; it is kept apart so that nothing reading the response counts a switched-off component as coverage.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/mitre/coverage
```

### JA4 Fingerprints

#### GET /api/v1/fingerprints/summary

JA4 client TLS fingerprint cache summary. Returns the current cached entry count, maximum size, TTL, and whether the cache is backed by a persistent store (see [L7 configuration](../configuration/l7.md#fingerprint-persistence)).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/fingerprints/summary
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `cached_count` | integer | Current number of cached JA4 entries |
| `max_size` | integer | Maximum cache size before LRU eviction |
| `ttl_seconds` | integer | Entry TTL in seconds |
| `persistent` | boolean | `true` when `l7.fingerprints.persistence_path` is set |

### Processes

The process table is attribution and never enforcement: it names a pid, it
blocks nothing. It is filled by two tracepoints, `sched_process_exec` and
`sched_process_exit`, so an entry appears when a program execs and is removed
when it exits rather than aged out. See [process table
configuration](../configuration/process-table.md).

Both routes answer `503` with `the process table is not running on this agent`
when the table is turned off or the kernel refused the tracepoints. An empty
list would be a node running nothing, which is never true.

#### GET /api/v1/processes

The processes the agent currently knows about, newest first.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/processes
```

**Query parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `exe` | string | Only the processes whose executable is this path, compared exactly. A process whose executable could not be read never matches. `stats` and `tracing` still describe the whole table |

**Response:**

| Field | Type | Description |
|-------|------|-------------|
| `tracing` | object | Whether the tracepoints attached, which ones, and why not |
| `stats` | object | Capacity and what the bound has cost so far |
| `processes` | array | One object per live process, newest first |

`tracing`:

| Field | Type | Description |
|-------|------|-------------|
| `attached` | boolean | The exec, fork and exit tracepoints are attached and the table is being filled |
| `tracepoints` | array | The tracepoint names that attached, in attach order |
| `reason` | string? | Why the table is off or empty, in one sentence. Absent when attached |
| `command_line` | boolean | `true` when the agent is configured to keep command lines |
| `command_line_kernel` | boolean | `true` when the kernel copies each started process's arguments at exec; `false` when they are read from `/proc/<pid>/cmdline` once the exec is seen |
| `command_line_reason` | string? | Why the kernel does not copy them, in one sentence. Absent when it does or when command lines are not kept |
| `lineage` | boolean | `true` when the kernel reads each process's parent and start time itself, from the running kernel's BTF |
| `lineage_reason` | string? | Why it does not, in one sentence. The parent then comes from `/proc` and the start times are absent |

`stats`:

| Field | Type | Description |
|-------|------|-------------|
| `capacity` | integer | Maximum number of entries, from `process_table.capacity` |
| `entries` | integer | How many are held right now |
| `recorded` | integer | Execs recorded since start |
| `replaced` | integer | Execs that overwrote an entry for a pid already held |
| `evicted` | integer | Entries dropped because the table was full |
| `purged` | integer | Entries removed by an exit, which is the normal path |
| `missing_exit` | integer | Exits for a pid the table did not hold, or for an earlier process on a pid since reused |
| `forks` | integer | Forks recorded since start, each a process that had not exec'd yet |
| `ancestors` | integer | Exited processes kept because something they started still runs |
| `ancestor_capacity` | integer | The most of those kept, a quarter of `capacity` |
| `ancestors_evicted` | integer | Exited ancestors dropped at that bound. Non-zero means some chains end early |

Each entry of `processes`:

| Field | Type | Description |
|-------|------|-------------|
| `pid` | integer | The process id |
| `parent_pid` | integer? | The parent, read by the kernel at the exec or fork, or from `/proc/<pid>/status` where `lineage` is off. Absent where neither could read it |
| `parent_start_ns` | integer? | When the parent started, on the kernel's boot clock. With `parent_pid`, a name a reused pid cannot take |
| `start_ns` | integer? | When this process started, on the kernel's boot clock. It is an identity, compared only with another `start_ns` or `parent_start_ns`, never with `started_at_ns` |
| `comm` | string | The kernel's 16-byte command name |
| `identity` | object | `kind` is `path` or `unknown`, `path` carries the executable path where there is one, and `exe_hash` the digest of that file where the agent could open it (`sha256:<hex>` or `fsverity-sha256:<hex>`) |
| `command_line` | string? | The command line with its recognised secrets removed, only when `process_table.capture_command_line` is on ([what is removed](../configuration/process-table.md#what-is-removed-before-the-line-is-kept)) |
| `uid` | integer | Effective user id at exec |
| `gid` | integer | Effective group id at exec |
| `cgroup_id` | integer | The kernel cgroup id of the task |
| `container` | object? | `id`, `runtime`, and `name` and `image` where the runtime answered. Absent for a host process |
| `started_at_ns` | integer | When the exec happened, or the fork for a process that has not exec'd, in nanoseconds since the Unix epoch, the clock file and alert timestamps are on |

`identity.kind` is what makes the strength of the name explicit. A path is
forgeable: a process can be started from a binary that has since been replaced
or deleted. `identity.exe_hash` names the bytes rather than the place, and is
absent where the file could not be opened, which is how a rule naming a digest
knows not to match. `unknown` means the path could not be read at all, and the entry
carries only `comm`, which is 16 bytes the task can set itself.

#### GET /api/v1/processes/{pid}

One process by pid. The body is one entry of the array above, plus its
ancestry:

| Field | Type | Description |
|-------|------|-------------|
| `ancestry.ancestors` | array | At most eight, parent first: `pid`, `start_ns`, `comm`, `identity`, `uid`, and `exited_at_ns` for an ancestor that has exited and is kept because this process descends from it |
| `ancestry.incomplete` | boolean | The chain stops at an ancestor that was named and that the table no longer holds, rather than at the root |
| `ancestry.truncated` | boolean | The chain goes on past the eighth ancestor, which is not shown |

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/processes/4242
```

`404` with code `process_not_found` where the table holds no such pid, which is
every pid that exited and every pid that execed before the tracepoints
attached.

### Responses

#### GET /api/v1/responses

List active response actions (blocks and throttles).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/responses
```

**Response:**

| Field | Type | Description |
|-------|------|-------------|
| `actions` | array | The containments in force, one object each |
| `active_count` | integer | How many of them there are |

Only what is in force is listed: an action that was revoked or whose TTL has
elapsed is absent rather than listed as lifted. Each object carries `id`,
`action_type`, `target`, `ttl_secs`, `remaining_secs`, `rule_id`, `revoked`
and, on a throttle, `rate_pps`. `remaining_secs` is whole seconds, so an
action with under a second left answers `0` and is still in force.

#### POST /api/v1/responses/manual

Create a time-bounded response action. Requires `admin` role, since a
containment is not namespaced.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/responses/manual \
  -H "Content-Type: application/json" \
  -d '{"action":"block_ip","target":"203.0.113.42","ttl":"1h"}'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `action` | string | Yes | `block_ip` or `throttle_ip` |
| `target` | string | Yes | Target host address (e.g. `1.2.3.4` or `2001:db8::1`); a prefix is refused |
| `ttl` | string | Yes | Duration string: `30s`, `5m`, `1h`, `1d`, or bare seconds |
| `rate_pps` | integer | No | Rate limit in packets/sec, required above zero for `throttle_ip` |

A `block_ip` adds the target to the IPS blacklist and covers both IP families.
A `throttle_ip` installs a token bucket in the XDP rate limiter keyed by the
target host, an IPv4 `/32` or an IPv6 `/128`, so it covers both families too.

#### DELETE /api/v1/responses/{id}

Revoke a response action early, which lifts the blacklist entry or the token
bucket immediately instead of waiting for the TTL. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/responses/resp-001
```

Answers `200` with the action as it stood when it was lifted, `revoked` set,
rather than an empty body. An identifier the agent does not hold answers
`404`, so a lift that reached nothing is never read as one that happened.

### Captures

#### GET /api/v1/captures

List all packet capture sessions.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/captures
```

Sessions this process started, plus the capture files an earlier run left in
`/var/lib/ebpfsentinel/captures/`, which are listed as `interrupted` with the
size of their file and an empty filter.

#### POST /api/v1/captures/manual

Start a time-bounded packet capture. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST http://localhost:8080/api/v1/captures/manual \
  -H "Content-Type: application/json" \
  -d '{
    "filter": "host 1.2.3.4 and port 443",
    "duration_seconds": 60,
    "snap_length": 1500,
    "interface": "eth0"
  }'
```

**Request body:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `filter` | string | Yes | BPF filter expression (max 2048 chars) |
| `duration_seconds` | integer | Yes | Capture duration in seconds |
| `snap_length` | integer | No | Max bytes per packet (default: 1500) |
| `interface` | string | No | Network interface (default: first configured, or `any`) |

#### DELETE /api/v1/captures/{id}

Stop a running capture. Requires `admin` role.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X DELETE http://localhost:8080/api/v1/captures/cap-001
```

The session answers `stopped` at once, and the reader observes the stop within
50 milliseconds: the capture file is closed, the packet count and file size are
recorded against the session, and the capture slot is free for the next start
rather than held until `duration_secs` would have elapsed. A stop also arrives
when the agent itself is asked to stop, and a session ended that way reads
`interrupted` instead of `stopped`.

### TLS

#### GET /api/v1/tls/status

Report the negotiated TLS key-exchange group for the connection carrying this request, so an operator can confirm a post-quantum hybrid handshake against a live connection rather than against the configuration.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" https://localhost:8443/api/v1/tls/status
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `tls` | boolean | Whether this request arrived over TLS |
| `negotiated_group` | string \| null | Negotiated TLS 1.3 key-exchange named group (for example `X25519MLKEM768`, `X25519`, `secp256r1`), `null` when the request did not arrive over TLS |
| `post_quantum` | boolean | `true` when the negotiated group is the post-quantum hybrid (`X25519MLKEM768`) |

#### GET /api/v1/tls/handshakes

What the TLS handshakes seen on the node negotiated, newest first: the
version, the cipher suite, the key exchange group and, in TLS 1.2, the server
certificate's validity. See [Network Cryptography](../features/network-cryptography.md).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  "https://localhost:8443/api/v1/tls/handshakes?limit=50"
```

Query parameters:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `limit` | integer | `100` | Most handshakes to return, at most the log's capacity |

Response:

| Field | Type | Description |
|-------|------|-------------|
| `recording` | boolean | Whether this agent reads TLS handshakes |
| `capacity` | integer | How many handshakes the log keeps before dropping the oldest |
| `handshakes[].client`, `client_port` | string, integer | The side that opened the connection |
| `handshakes[].server`, `server_port` | string, integer | The side that answered it |
| `handshakes[].observed_at_ns` | integer | When the server's flight was read, in nanoseconds since the epoch |
| `handshakes[].version` | integer | Negotiated version as the wire carries it (`772` is TLS 1.3, `771` TLS 1.2) |
| `handshakes[].version_name` | string | Its name, absent for a value the agent does not name |
| `handshakes[].cipher`, `cipher_name` | integer, string | Selected cipher suite and its IANA name |
| `handshakes[].group`, `group_name` | integer, string | Selected key exchange group and its IANA name, absent when the exchange has none or it was not captured |
| `handshakes[].key_exchange` | string | `post_quantum_hybrid`, `post_quantum`, `classical`, `rsa_key_transport` or `unknown` |
| `handshakes[].posture` | string | `post_quantum`, `classical` or `legacy_tls` (below TLS 1.2) |
| `handshakes[].certificate.state` | string | `read`, `not_observable` (TLS 1.3) or `not_captured` |
| `handshakes[].certificate.not_before`, `not_after` | integer | Validity window in seconds since the epoch, present only when `state` is `read` |

#### GET /api/v1/tls/posture

The cryptographic posture of each edge between two workloads since the agent
started: how many connections ran over a post-quantum group, a classical
exchange, a version below TLS 1.2, or in clear text, with the clear-text
protocols named. See [Network Cryptography](../features/network-cryptography.md#each-edges-posture).
Answers `404` with `API-009` while the L7 dispatcher is not
running.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  https://localhost:8443/api/v1/tls/posture
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `totals` | object | The node's connections, every edge summed, in the shape of the counts below |
| `evicted_edges` | integer | Edges dropped, least recently seen first, to make room for new ones |
| `edges[].client`, `server` | object | `service` when the end runs on this node, and `address` |
| `edges[].server_port` | integer | The port the server answered on |
| `edges[].first_seen_ns`, `last_seen_ns` | integer | When the first and the last connection were counted, in nanoseconds since the epoch |
| `connections` | integer | Every connection counted |
| `post_quantum`, `classical`, `legacy_tls` | integer | Connections by what their handshake negotiated |
| `clear_text` | integer | Connections whose requests were read in clear text |
| `clear_text_protocols` | object | Clear-text connections by protocol: `http`, `ldap`, `smtp`, `redis`, `postgres` |
| `shares.post_quantum`, `classical`, `legacy_tls`, `clear_text` | number | Each class's share of `connections`, from 0 to 1 |
| `edges[].suites[]` | array | What the edge's connections negotiated, most connections first: `version` and `version_name`, `cipher` and `cipher_name`, `group` and `group_name` when the exchange carried one, and `connections` |
| `edges[].unlisted_suites` | integer | Connections whose suite fell outside the sixteen an edge keeps |

Edges are listed with the most connections first, and the counts sit beside
the edge's own fields.

#### GET /api/v1/crypto/posture

The agent's own links, not the traffic it watches: each TLS link it opened or
accepted, the key exchange policy the link was built with, and the group it
last negotiated. See [TLS configuration](../configuration/tls.md#outbound-links).

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  https://localhost:8443/api/v1/crypto/posture
```

Response:

| Field | Type | Description |
|-------|------|-------------|
| `outbound_mode` | string | The policy the agent's own clients dial with: `prefer`, `require` or `disable` |
| `all_required` | boolean | `true` when the outbound policy and every link with a recorded policy require the hybrid group |
| `links[].link` | string | `api`, `grpc`, `outbound`, `flow-export`, `otlp`, `kubernetes`, or a link the enterprise layer adds (`ha-peer`, `federation`, `siem-syslog`, ...) |
| `links[].mode` | string | The policy the link was built with, `null` when none was recorded |
| `links[].last_group` | string | The group the last handshake completed on, `null` before the first |
| `links[].last_post_quantum` | boolean | Whether that group carries a post-quantum component |
| `links[].last_at_unix` | integer | When it completed, in seconds since the epoch |
| `links[].groups[]` | array | Every group the link completed a handshake on: `group`, `post_quantum`, `handshakes` |
| `signing.kernel_verifies_signatures` | boolean | The kernel checks a BPF program's signature against a keyring at load, as start-up asked it; `false` where it does not and where nothing was asked |
| `signing.bpf_lsm_active` | boolean | The BPF LSM is among the active security modules |
| `signing.state` | string | What the agent does about program signatures: `enforced` (the kernel verifies signatures, the BPF LSM is active, and the warden's guard refuses every load through the token not signed against its keyring), `verified_not_enforced` (the programs load through loaders signed at build, checked by the kernel against the warden's keyring, and nothing refuses an unsigned load through the token), `unsigned` (the kernel could check, and the programs load without a signature: no keyring was handed over, or every loader was refused), `unsupported` (the kernel does not verify program signatures) or `not_probed` (start-up has not asked the kernel) |
| `signing.load_guard_attached` | boolean | The warden reported its guard on program loads attached; `true` only with `state` `enforced` |
| `signing.keyring_serial` | integer | The serial of the keyring the kernel checked the signed loaders against; `null` unless `state` is `enforced` or `verified_not_enforced` |
| `signing.certificate_sha256` | string | SHA-256 of the DER certificate the loaders verify against, the digest the release's measurements record as `loader_certificate_sha256`; `null` unless `state` is `enforced` or `verified_not_enforced` |
| `signing.signed_programs` | integer | Programs loaded through a signed loader |
| `signing.unsigned_programs` | integer | Programs loaded unsigned while the kernel could have checked them |
| `signing.refused_programs` | integer | Programs with no signed loader that the warden's guard refused when the agent fell back to an unsigned load |
| `signing.not_enforced_because` | string | The first condition `enforced` lacks: the kernel, `bpf` in the `lsm=` boot list, the keyring, or the warden's reason for leaving its guard out; `null` when `enforced` |
| `signing.reason` | string | The state in one sentence |
| `tokens[].source` | string | The key source tokens are verified against: `jwt-jwks` (`auth.jwt.jwks_url`), `jwt-pem` (`auth.jwt.public_key_path`) or `oidc` (`auth.oidc`); `tokens` is empty when the agent verifies no token (authentication off, or API keys alone) |
| `tokens[].configured` | string | `auth.pq_tokens` as configured: `prefer`, `require` or `disable` |
| `tokens[].effective` | string | The policy in force: `prefer` is `require` while the key set publishes an ML-DSA-65 key |
| `tokens[].ml_dsa_key_published` | boolean | The key set holds an ML-DSA-65 key: an `AKP` entry in the JWKS, or `auth.jwt.ml_dsa_public_key_path` beside a static key. Read as the set stands now, so a rotation shows on the next call |
| `tokens[].reason` | string | The policy in one sentence |

```json
{
  "outbound_mode": "prefer",
  "all_required": false,
  "links": [],
  "signing": {
    "kernel_verifies_signatures": true,
    "bpf_lsm_active": true,
    "state": "enforced",
    "load_guard_attached": true,
    "keyring_serial": 637284519,
    "certificate_sha256": "3c9a1f0e2b7d4c6a8e5f1b3d7a9c2e4f6b8d0a1c3e5f7b9d2a4c6e8f0b1d3a5c",
    "signed_programs": 41,
    "unsigned_programs": 0,
    "refused_programs": 0,
    "not_enforced_because": null,
    "reason": "every load through the token is checked by the kernel against the warden's keyring, and the warden's guard refuses one that is not signed"
  },
  "tokens": [
    {
      "source": "jwt-jwks",
      "configured": "prefer",
      "effective": "require",
      "ml_dsa_key_published": true,
      "reason": "required because the key set publishes an ML-DSA-65 key: a token without a cosignature that verifies is refused"
    }
  ]
}
```

`kernel_verifies_signatures` depends on the kernel the node booted: it is
`true` only on a kernel built with BPF program signature verification. Check a
host with `GET /api/v1/ebpf/kernel-features` (the `bpf_prog_signing` block) or
`ebpfsentinel-agent ebpf kernel-features`. `state` reads `enforced` only on a
kernel that verifies signatures, booted with `bpf` in its `lsm=` list, where
the warden reports its guard on program loads attached; elsewhere a signed
load reads `verified_not_enforced`, since it says the kernel checked the
loader that created the program, not that an unsigned load through the token
is refused. Compare `certificate_sha256` with the measurements of the release
you installed ([Security Model](../architecture/security-model.md#signed-program-loaders)).

### Attestation

Evidence for a verifier that is not the node, read from the node's TPM by the
warden. Each route answers `503` with a `reason` while `attestation.tpm` is off
or the TPM is not ready, and `502` when the TPM refused. No licence is checked.
See [TPM Evidence](../features/tpm-evidence.md) for what a verifier does with
the answer.

#### GET /api/v1/attestation/quote

A quote signed by the attestation key over the verifier's nonce, with the logs
its PCRs replay from and a page of IMA's measurement list. `nonce` is 32 bytes
as 64 hexadecimal characters (`400` otherwise); `ima_from` is the `next` of
the previous page, `0` by default.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  "http://localhost:8080/api/v1/attestation/quote?nonce=$(openssl rand -hex 32)"
```

```json
{
  "attest": "/1RDR4AYACIAC...",
  "signature": "ABgACwAg...",
  "ak_public": "ACMACwAFBHIAAAAQ...",
  "pcr": 13,
  "pcr_values": { "0": "3d45...", "13": "9a1f..." },
  "measurement_log": "eyJraW5kIjoic3RhcnQi...",
  "uefi_log": "AAAAAAMAAAAA...",
  "systemd_log": null,
  "ima_log": { "from": 0, "next": 48213, "truncated": false, "bytes": "CgAAAJ..." },
  "guard": "Attached",
  "boot_id": "6f1c3c0e-2b7d-4c1e-9d55-0e8f6a4b1c22"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `attest` | string | The `TPMS_ATTEST` the TPM signed, base64 |
| `signature` | string | The attestation key's `TPMT_SIGNATURE` over `attest`, base64 |
| `ak_public` | string | The attestation key's public area (`TPMT_PUBLIC`), base64 |
| `pcr` | integer | The PCR program loads are measured into |
| `pcr_values` | object | Every quoted PCR's SHA-256 value, hexadecimal, keyed by index: 0 to 7, 9, 10 and `pcr` |
| `measurement_log` | string | The warden's measurement log, which replays `pcr`, base64 |
| `uefi_log` | string | The firmware's event log, base64, `null` where the kernel exposes none |
| `systemd_log` | string | systemd's `tpm2-measure.log`, base64, `null` where the host keeps none |
| `ima_log` | object | `from`, `next`, `truncated` and `bytes` (base64) of a page of IMA's binary list |
| `guard` | string or object | `"Attached"`, or `{"Absent": {"reason": "..."}}` when the guard on program loads is not attached |
| `boot_id` | string | The kernel's boot identifier |

#### GET /api/v1/attestation/enrolment

The keys a verifier enrols the node with: the attestation key's public area and
name, the endorsement key's public area, the template it was made from
(`RsaL1` or `EccL2`) and its certificate, `null` where the TPM holds none.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/api/v1/attestation/enrolment
```

#### POST /api/v1/attestation/activate-credential

Hands the TPM a credential the verifier sealed to the endorsement key and the
attestation key's name, and returns the secret, which only the TPM holding both
releases. Both fields are standard base64.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" -X POST \
  -H "Content-Type: application/json" \
  -d '{"credential_blob": "ACQAIP8...", "encrypted_secret": "AQBf3m..."}' \
  http://localhost:8080/api/v1/attestation/activate-credential
```

The answer is `{"secret": "<base64>"}`.

### Metrics

#### GET /metrics

Prometheus metrics endpoint. See [Prometheus Metrics](prometheus-metrics.md) for the full catalog.

```bash
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" http://localhost:8080/metrics
```

`/metrics` follows `auth.metrics_auth_required`, which is `true` by default:
with authentication on, a scraper needs a credential. Set it to `false` to
leave the counters open, which is what the Helm chart does so a ServiceMonitor
keeps working without holding the agent's key.

## Endpoint Summary

In the Auth column, `Yes` means any authenticated role, viewer included;
`Yes (write)` means `operator` or `admin`, an operator held to its namespaces
where the resource has one; `Yes (admin)` means `admin` alone, because the write
changes the whole node. A viewer is refused every write with `403`. The agent
reads one table for the write roles, and this column is checked against it.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/healthz` | No | Liveness probe |
| GET | `/readyz` | No | Readiness probe |
| GET | `/metrics` | Yes | Prometheus metrics |
| GET | `/api/v1/agent/status` | Yes | Agent status |
| POST | `/api/v1/agent/stop` | Yes (admin) | Stop the agent and keep it stopped |
| GET | `/api/v1/agent/identity` | Yes | Operator-managed metadata (hot-reloadable) |
| GET | `/api/v1/firewall/rules` | Yes | List firewall rules |
| POST | `/api/v1/firewall/rules` | Yes (write) | Create firewall rule |
| DELETE | `/api/v1/firewall/rules/{id}` | Yes (write) | Delete firewall rule (403 for system rules) |
| GET | `/api/v1/firewall/shadow` | Yes | What each shadow rule would have allowed or denied |
| GET | `/api/v1/firewall/workload/rules` | Yes | Workload rules in force and what each has refused |
| GET | `/api/v1/firewall/workload/fqdn` | Yes | What each workload rule by name has resolved |
| GET | `/api/v1/firewall/workload/labels` | Yes | Containers whose labels carry policy, and any label refused |
| GET | `/api/v1/firewall/workload/reach` | Yes | What one named workload is allowed to reach |
| GET | `/api/v1/ids/status` | Yes | IDS status |
| GET | `/api/v1/ids/rules` | Yes | List IDS rules |
| GET | `/api/v1/ids/suricata/report` | Yes | What the imported Suricata rulesets compiled to |
| GET | `/api/v1/flows/export` | Yes | Flow export status, table counters and sink health |
| GET | `/api/v1/services/graph` | Yes | Who called whom over the last 1 to 60 minutes, from L7 requests |
| POST | `/api/v1/learning/sessions` | Yes (write) | Open an observation window |
| GET | `/api/v1/learning/sessions` | Yes | The observation windows this node holds |
| GET | `/api/v1/learning/sessions/{id}` | Yes | One observation window |
| POST | `/api/v1/learning/sessions/{id}/stop` | Yes (write) | Close an observation window |
| GET | `/api/v1/learning/sessions/{id}/policy` | Yes | The allow-list a window describes |
| GET | `/api/v1/learning/sessions/{id}/segmentation` | Yes | The bridge segmentation a window describes |
| GET | `/api/v1/learning/sessions/{id}/edges` | Yes | The destinations a window recorded and the addresses each workload dialled from |
| GET | `/api/v1/conntrack/status` | Yes | Conntrack status |
| GET | `/api/v1/conntrack/connections` | Yes | List active connections |
| GET | `/api/v1/conntrack/events` | Yes | SSE stream of conntrack events |
| POST | `/api/v1/conntrack/flush` | Yes (admin) | Flush connection table |
| POST | `/api/v1/netpol/replay` | Yes (write) | What proposed NetworkPolicy manifests would have refused |
| POST | `/api/v1/trace` | Yes (write) | What the loaded programs decide for one crafted packet |
| GET | `/api/v1/firewall/l7-rules` | Yes | List L7 rules |
| POST | `/api/v1/firewall/l7-rules` | Yes (admin) | Create L7 rule |
| DELETE | `/api/v1/firewall/l7-rules/{id}` | Yes (admin) | Delete L7 rule |
| GET | `/api/v1/ips/rules` | Yes | List IPS rules |
| PATCH | `/api/v1/ips/rules/{id}` | Yes (write) | Update IPS rule mode |
| GET | `/api/v1/ips/blacklist` | Yes | List blacklisted IPs |
| POST | `/api/v1/ips/blacklist` | Yes (admin) | Add an IP to the blacklist |
| DELETE | `/api/v1/ips/blacklist/{ip}` | Yes (admin) | Remove an IP from the blacklist |
| GET | `/api/v1/ips/domain-blocks` | Yes | List domain-based IP blocks |
| GET | `/api/v1/ratelimit/rules` | Yes | List rate limit rules |
| POST | `/api/v1/ratelimit/rules` | Yes (admin) | Create rate limit rule |
| DELETE | `/api/v1/ratelimit/rules/{id}` | Yes (admin) | Delete rate limit rule |
| GET | `/api/v1/threatintel/status` | Yes | Feed status |
| GET | `/api/v1/threatintel/iocs` | Yes | List IOCs |
| GET | `/api/v1/threatintel/feeds` | Yes | List feeds |
| GET | `/api/v1/threatintel/urls` | Yes | List malicious URL indicators |
| POST | `/api/v1/threatintel/feeds/refresh` | Yes (write) | Trigger a feed refresh |
| GET | `/api/v1/geoip/status` | Yes | GeoIP enrichment status |
| GET | `/api/v1/geoip/lookup` | Yes | Resolve an IP to its GeoIP record |
| GET | `/api/v1/alerts` | Yes | List alerts |
| GET | `/api/v1/alerts/{id}` | Yes | Read one alert |
| GET | `/api/v1/alerts/stream` | Yes | SSE live alert feed (`Last-Event-ID` resume) |
| POST | `/api/v1/alerts/{id}/false-positive` | Yes (write) | Mark false positive |
| PATCH | `/api/v1/alerts/{id}/triage` | Yes (write) | Set status or assignee, append a note |
| POST | `/api/v1/alerts/triage` | Yes (write) | Apply one triage change to many alerts |
| GET | `/api/v1/audit/logs` | Yes | List audit logs |
| GET | `/api/v1/audit/rules/{id}/history` | Yes | Rule change history |
| GET | `/api/v1/ddos/status` | Yes | DDoS protection status |
| GET | `/api/v1/ddos/attacks` | Yes | Active DDoS attacks |
| GET | `/api/v1/ddos/attacks/history` | Yes | Historical DDoS attacks |
| GET | `/api/v1/ddos/policies` | Yes | List DDoS policies |
| POST | `/api/v1/ddos/policies` | Yes (admin) | Create DDoS policy |
| DELETE | `/api/v1/ddos/policies/{id}` | Yes (admin) | Delete DDoS policy |
| GET | `/api/v1/lb/status` | Yes | Load balancer status |
| GET | `/api/v1/lb/services` | Yes | List LB services |
| GET | `/api/v1/lb/services/{id}` | Yes | LB service detail |
| POST | `/api/v1/lb/services` | Yes (admin) | Create LB service |
| DELETE | `/api/v1/lb/services/{id}` | Yes (admin) | Delete LB service |
| GET | `/api/v1/lb/vips` | Yes | L2 VIP announcer status |
| POST | `/api/v1/lb/vips` | Yes (admin) | Apply VIP announce config |
| POST | `/api/v1/lb/vips/grant` | Yes (admin) | Grant or release the speaker role of an `elected` node |
| GET | `/api/v1/lb/vips/bgp` | Yes | BGP sessions announcing the VIPs |
| GET | `/api/v1/dns/status` | Yes | DNS intelligence status |
| GET | `/api/v1/dns/cache` | Yes | DNS cache entries |
| DELETE | `/api/v1/dns/cache` | Yes (write) | Flush DNS cache |
| GET | `/api/v1/dns/stats` | Yes | DNS statistics |
| GET | `/api/v1/dns/blocklist` | Yes | DNS blocklist rules |
| GET | `/api/v1/domains/reputation` | Yes | Domain reputations |
| POST | `/api/v1/domains/blocklist` | Yes (write) | Add to blocklist |
| DELETE | `/api/v1/domains/blocklist/{domain}` | Yes (write) | Remove from blocklist |
| GET | `/api/v1/config` | Yes | Current config |
| POST | `/api/v1/config/reload` | Yes (admin) | Trigger reload |
| PUT | `/api/v1/config/{section}` | Yes (admin) | Write one config section and reload |
| GET | `/api/v1/config/overlay` | Yes | What the API wrote over the configuration file |
| DELETE | `/api/v1/config/overlay` | Yes (admin) | Drop overlay entries and reload |
| POST | `/api/v1/config/{section}/validate` | Yes (admin) | Check one config section without writing it |
| GET | `/api/v1/config/{section}/schema` | Yes | JSON Schema of one config section |
| GET | `/api/v1/ebpf/status` | Yes | eBPF program status |
| GET | `/api/v1/ebpf/kernel-features` | Yes | Probed kernel helper support |
| GET | `/api/v1/ebpf/coverage` | Yes | What the agent sees of each pod on this node |
| GET | `/api/v1/ebpf/guests` | Yes | The virtual machines whose tap or macvtap devices are on this host |
| GET | `/api/v1/ebpf/uprobes` | Yes | Attached DLP uprobes with resolved offsets |
| GET | `/api/v1/ebpf/drop-reasons` | Yes | Packets the kernel dropped, by reason and interface |
| GET | `/api/v1/ebpf/foreign-programs` | Yes | eBPF programs on the network path that the agent did not load |
| GET | `/api/v1/ebpf/raw-sockets` | Yes | Packet sockets open on the node, their holder and filter |
| GET | `/api/v1/ebpf/hidden-ports` | Yes | Ports that refuse a bind and appear in no socket listing |
| GET | `/api/v1/ebpf/hidden-processes` | Yes | Processes that answer a signal and that `/proc` does not list |
| GET | `/api/v1/host-rules` | Yes | Loaded host rules, whether this host can match each, and the match counters |
| GET | `/api/v1/host-rules/refusals` | Yes | Which mechanism refuses host rules on this host, and per rule the acts refused, those it would have refused and the alerts lost |
| GET | `/api/v1/host-rules/intents` | Yes | Every intention a host rule may name, its fields, the hook serving it and whether this host serves it |
| GET | `/api/v1/host-rules/mass-encryption` | Yes | The mass encryption verdict's mode and the verdicts it reached in shadow, by workload |
| GET | `/api/v1/host-rules/write-refusal` | Yes | The write refusal's mode, when its reading started and the writes it would have refused in shadow, by workload |
| GET | `/api/v1/surface` | Yes | This host's surface: what is installed, what runs, what listens, what is reachable and what the policy blocks |
| GET | `/api/v1/surface/packages` | Yes | What the dpkg, rpm and Alpine databases say is installed, in the host's root and every container's, and the modules every running Go program was built from |
| GET | `/api/v1/surface/packages/{pid}/sbom` | Yes | One root's packages and Go modules as a CycloneDX 1.6 or SPDX 2.3 document, each package URL naming the distribution |
| GET | `/api/v1/surface/loaded` | Yes | Every file live processes map executable, once per root, and the package owning it |
| GET | `/api/v1/surface/listening` | Yes | Every listener with the packages its process maps, the traffic it took and who may reach it |
| GET | `/api/v1/exposure/listeners` | Yes | Sockets the node accepts traffic on, the workload that bound each, who may reach it and whether anybody did |
| GET | `/api/v1/nat/status` | Yes | NAT status |
| GET | `/api/v1/nat/rules` | Yes | List NAT rules |
| GET | `/api/v1/routing/status` | Yes | Routing status |
| GET | `/api/v1/routing/gateways` | Yes | List gateways with health status |
| POST | `/api/v1/routing/gateways` | Yes (admin) | Add a routing gateway |
| DELETE | `/api/v1/routing/gateways/{id}` | Yes (admin) | Remove a routing gateway |
| GET | `/api/v1/routing/routes` | Yes | Default route currently in effect |
| GET | `/api/v1/routing/policies` | Yes | Routing policies, their state, and whether the kernel holds them |
| GET | `/api/v1/zones/status` | Yes | Zone status |
| GET | `/api/v1/zones` | Yes | List zones |
| GET | `/api/v1/zones/policies` | Yes | List inter-zone policies |
| POST | `/api/v1/zones` | Yes (admin) | Create a zone |
| DELETE | `/api/v1/zones/{id}` | Yes (admin) | Remove a zone |
| POST | `/api/v1/zones/policies` | Yes (admin) | Create an inter-zone policy |
| DELETE | `/api/v1/zones/policies/{id}` | Yes (admin) | Remove an inter-zone policy |
| GET | `/api/v1/aliases/status` | Yes | Alias count |
| PUT | `/api/v1/aliases/{id}/content` | Yes (admin) | Set external alias content |
| GET | `/api/v1/dlp/status` | Yes | DLP status |
| GET | `/api/v1/dlp/patterns` | Yes | List DLP patterns |
| GET | `/api/v1/dlp/scope` | Yes | Workloads the probes read plaintext from |
| GET | `/api/v1/qos/status` | Yes | QoS status |
| GET | `/api/v1/qos/shaping` | Yes | Per-workload shaping state and achieved rates |
| GET | `/api/v1/qos/pipes` | Yes | List QoS pipes |
| POST | `/api/v1/qos/pipes` | Yes (admin) | Create QoS pipe |
| DELETE | `/api/v1/qos/pipes/{id}` | Yes (admin) | Delete QoS pipe |
| GET | `/api/v1/qos/queues` | Yes | List QoS queues |
| POST | `/api/v1/qos/queues` | Yes (admin) | Create QoS queue |
| DELETE | `/api/v1/qos/queues/{id}` | Yes (admin) | Delete QoS queue |
| GET | `/api/v1/qos/classifiers` | Yes | List QoS classifiers |
| POST | `/api/v1/qos/classifiers` | Yes (admin) | Create QoS classifier |
| DELETE | `/api/v1/qos/classifiers/{id}` | Yes (admin) | Delete QoS classifier |
| GET | `/api/v1/nat/nptv6` | Yes | List NPTv6 rules |
| POST | `/api/v1/nat/nptv6` | Yes (admin) | Create NPTv6 rule |
| DELETE | `/api/v1/nat/nptv6/{id}` | Yes (admin) | Delete NPTv6 rule |
| GET | `/api/v1/mitre/coverage` | Yes | MITRE ATT&CK technique coverage map |
| GET | `/api/v1/fingerprints/summary` | Yes | JA4 client fingerprint cache summary |
| GET | `/api/v1/processes` | Yes | The process table, newest first |
| GET | `/api/v1/processes/{pid}` | Yes | One process by pid |
| GET | `/api/v1/responses` | Yes | List active auto-response actions |
| POST | `/api/v1/responses/manual` | Yes (admin) | Create manual response action (block/throttle) |
| DELETE | `/api/v1/responses/{id}` | Yes (admin) | Revoke a response action |
| GET | `/api/v1/captures` | Yes | List packet capture sessions |
| POST | `/api/v1/captures/manual` | Yes (admin) | Start a manual packet capture |
| DELETE | `/api/v1/captures/{id}` | Yes (admin) | Stop a running capture |
| GET | `/api/v1/attestation/quote` | Yes | A TPM quote over the verifier's nonce, with the logs its PCRs replay from |
| GET | `/api/v1/attestation/enrolment` | Yes | The attestation and endorsement keys a verifier enrols the node with |
| POST | `/api/v1/attestation/activate-credential` | Yes (admin) | The secret a verifier sealed to this node's TPM |
| GET | `/api/v1/tls/status` | Yes | Negotiated TLS key-exchange group for this connection |
| GET | `/api/v1/tls/handshakes` | Yes | What recent TLS handshakes on the node negotiated |
| GET | `/api/v1/tls/posture` | Yes | The cryptographic posture of each edge between workloads |
| GET | `/api/v1/crypto/posture` | Yes | The key exchange policy of each of the agent's own links and the group each last negotiated, whether the kernel verifies the agent's programs, and the token cosignature policy in force per key source |

## Enterprise Endpoints

The enterprise agent serves a surface of its own on the enterprise API port
(default `8444`), including the fleet management, network forensics and
multi-cluster federation endpoints that used to be listed here. Every one of
them, with the role and the license feature each requires, is documented in
[Enterprise REST API](rest-api-enterprise.md).
