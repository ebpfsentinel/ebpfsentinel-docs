# CLI Reference

```
ebpfsentinel-agent [OPTIONS] [COMMAND]
```

## Global Options

| Flag | Description | Default |
|------|-------------|---------|
| `-c, --config <PATH>` | Config file path | `/etc/ebpfsentinel/config.yaml` |
| `-l, --log-level <LEVEL>` | Override log level: error, warn, info, debug, trace | From config |
| `--log-format <FORMAT>` | Log format: json or text | From config |
| `--token <TOKEN>` | Credential for the authenticated endpoints, which is all of `/api/v1` | `$EBPFSENTINEL_TOKEN`, then the key at `auth.bootstrap_key_path` |
| `-o, --output <FORMAT>` | Output format: table or json (global) | `table` |

### Connection Options

These flags are per-subcommand (placed after the command name):

| Flag | Description | Default |
|------|-------------|---------|
| `--host <HOST>` | Remote agent host | `localhost` |
| `--port <PORT>` | Remote agent port | `8080` |

## Commands

### version

Display version and build information.

```bash
ebpfsentinel-agent version
```

### uninstall

Take the agent's XDP, TC and cgroup hooks off this node. They are pinned on the
host bpffs so they keep enforcing after the agent stops, crashes or is killed;
this removes the link pins, and the map pins with them. Through the warden when
one is named, directly otherwise. A running agent keeps its hooks until it
stops. See [Enforcement After the Agent Exits](../operations/enforcement-after-exit.md).

```bash
ebpfsentinel-agent uninstall
ebpfsentinel-agent uninstall --warden-sock /run/ebpfsentinel/warden.sock
```

| Option | Default | Description |
|--------|---------|-------------|
| `--warden-sock` | `$EBPFSENTINEL_WARDEN_SOCK` | The warden holding the pins for a rootless agent |

### warden-policy

Write the policy the warden serves this configuration with: which privileged
operations it answers, fenced by the gateways, VIPs, ports and paths the
configuration names. The deployment runs it before the warden starts, from the
file the agent reads (`--config`), and starts the warden with
`serve <socket> --policy <file>`. See
[The agent and the warden](../security/agent-and-warden.md).

```bash
ebpfsentinel-agent --config /etc/ebpfsentinel/config.yaml warden-policy --output-file /run/ebpfsentinel/warden-policy.json
ebpfsentinel-agent --config /etc/ebpfsentinel/config.yaml warden-policy
```

| Option | Default | Description |
|--------|---------|-------------|
| `--output-file`, `-f` | standard output | File the policy is written to, replaced in one rename. Not `--output`, which is the global output format |

### watch

Real-time alert stream - like `tail -f` for security events. Consumes the agent's
Server-Sent Events feed, so an alert appears as the agent raises it rather than at
the next poll, and displays it with ANSI severity coloring.

If the connection drops, `watch` reconnects on its own, waiting 1 second and
doubling up to 30 seconds between attempts. It hands the agent the id of the last
alert it printed, so the agent replays what happened while the connection was
down and the reconnect leaves no hole.

Filters are applied by the agent before an alert reaches the wire, so a filtered
watch is quieter on the network as well as on screen.

```bash
# Watch all alerts
ebpfsentinel-agent watch

# Watch only high+ severity IDS alerts
ebpfsentinel-agent watch --severity high --component ids
```

| Flag | Description | Default |
|------|-------------|---------|
| `-i, --interval <SECS>` | Seconds between reads of the alert list, used only by the polling fallback | `2` |
| `--component <NAME>` | Filter by component (ids, ddos, dns, dlp, etc.) | All |
| `--severity <LEVEL>` | Filter by minimum severity (low, medium, high, critical) | All |

Where the agent serves no alert stream it answers 503, and `watch` falls back to
re-reading the alert list every `--interval` seconds. It says so on the first
line, because the difference is visible in latency and you should know which of
the two you are reading:

```
  [polling] this agent serves no alert stream (alert stream not enabled); polling every 2s instead, so an alert can be up to that late.
```

Example output:

```
Watching alerts (severity>=high) - live stream. Press Ctrl+C to stop.

  ids         critical  203.0.113.42       -> 10.0.1.15          SSH brute force (rule ssh-bf-001)
  threatintel high      203.0.113.42       -> 10.0.1.15          IOC match: abuse.ch feed
  ddos        high      198.51.100.0       -> 10.0.1.15          SYN flood detected (1.2K pps)
```

Severity levels are color-coded: **critical** = red, **high** = yellow, **medium** = orange, **low** = default.

### score

Network risk score - single 0-10 metric summarizing security posture based on alert severity, DDoS activity, blacklisted IPs, threat intel IOCs, and connection count.

```bash
ebpfsentinel-agent score
ebpfsentinel-agent score --alert-limit 500
ebpfsentinel-agent score -o json
```

| Flag | Description | Default |
|------|-------------|---------|
| `--alert-limit <N>` | Max alerts to analyze | `200` |

Example output:

```
  Network Risk Score: 3.2 / 10 (Medium)

  Contributing Factors:
    Alerts          1.2  (0 critical, 12 high, 8 medium, 20 low)
    DDoS            0.0  (0 active, 3 mitigated total)
    Blacklist       1.0  (5 IPs blocked)
    Threat Intel    0.5  (2 IOC matches)
    Connections     0.5  (6120 active)
```

**Scoring formula** (0-10 scale):

- **Alerts (0-3)**: weighted severity (critical=4, high=2, medium=1, low=0.25), normalized at 50 weighted points = 3.0
- **DDoS (0-2)**: 2.0 if active attacks, 0.5 if >10 mitigated
- **Blacklist (0-2)**: 0.5/1.0/2.0 based on count (1-4/5-19/20+)
- **Threat Intel (0-2)**: 0.5/1.0/2.0 based on IOC count (1-9/10-49/50+)
- **Connections (0-1)**: 0.5 if >5k, 1.0 if >10k active connections

### investigate

Correlate all data about an IP address - alerts, connections, DNS, blacklist, and threat intel IOCs. Supports both IPv4 and IPv6.

```bash
# Investigate an IPv4 address
ebpfsentinel-agent investigate 203.0.113.42

# Investigate an IPv6 address
ebpfsentinel-agent investigate 2001:db8::1

# JSON output for scripting
ebpfsentinel-agent investigate 203.0.113.42 -o json

# Fetch more alerts
ebpfsentinel-agent investigate 203.0.113.42 --alert-limit 500
```

| Flag | Description | Default |
|------|-------------|---------|
| `--pid <PID>` | Investigate a process of this machine instead of an address | - |
| `--alert-limit <N>` | Max alerts to fetch | `100` |

With `--pid`, the subject is a process rather than an address. The command
prints the lineage oldest ancestor first, ending on the process itself, with each
command line as the agent kept it: redacted where the agent read it, and present
only when `process_table.capture_command_line` is on
([what is removed](../configuration/process-table.md#what-is-removed-before-the-line-is-kept)).
An ancestor that exited carries no command line. Neither does one whose pid now
belongs to a later process, because a pid can be reused. The command then lists
the alerts whose process block names this pid, and the host rules that fired on
it, each with the intents it names. A rule no longer loaded says so rather than
naming intents it may not have had.

```bash
ebpfsentinel-agent investigate --pid 4410
ebpfsentinel-agent investigate --pid 4410 -o json
```

Example output:

```
  IP: 203.0.113.42  |  Blacklisted: YES (auto-response:block-critical, 2158s left)  |  IOC: 1 match(es)

  Alerts: 12 matching
  COMPONENT   SEVERITY  ACTION  SOURCE              DESTINATION         MESSAGE
  ids         high      alert   203.0.113.42        10.0.1.15           SSH brute force (rule ssh-bf-001)
  ddos        medium    alert   203.0.113.42        10.0.1.15           SYN rate spike from /24
  threatintel high      alert   203.0.113.42        10.0.1.15           IOC match: abuse.ch feed

  Connections: 3 active
  SOURCE                  PORT  DESTINATION            PORT  PROTO  STATE   BYTES
  203.0.113.42              22  10.0.1.15             38821  TCP    ESTAB    2.1 MB
  203.0.113.42             443  10.0.1.15             52431  TCP    ESTAB  450.0 KB
  203.0.113.42            3306  10.0.1.20             49100  TCP    SYN       0 B

  DNS Reverse Lookups:
    evil.example.com -> 203.0.113.42 (queries: 14) [BLOCKED]

  Threat Intel IOC Matches:
    203.0.113.42 (type: scanner, feed: abuse.ch, confidence: 85)
```

### status

Enhanced agent dashboard - shows version, uptime, eBPF programs, container coverage, conntrack, DDoS status, and recent alerts in one view.

```bash
ebpfsentinel-agent status
ebpfsentinel-agent status --host 10.0.0.1 --port 8080
```

Example output:

```
eBPFsentinel v0.1.0 -- up 3h 12m 05s -- 24 rules loaded

  Programs  12/12 loaded    xdp-firewall ✓  xdp-ratelimit ✓  tc-ids ✓  tc-dns ✓

  Containers /host/proc (host procfs), ids yes, docker on, podman on, lxc on, kubernetes off, not in a cluster
             podman uid 1000: unnamed, no socket (podman.socket not enabled, or not mounted) (/run/user/1000/podman/podman.sock)

  Conntrack  1,247 active connections
  DDoS       no active attacks (3 mitigated total)

  Recent Alerts (42 total)
  COMPONENT   SEVERITY  SOURCE              DESTINATION         MESSAGE
  ids         high      203.0.113.42        10.0.1.15           SSH brute force detected
  dns         medium    192.168.1.50        8.8.8.8             Blocked domain: evil.example.com
```

The `Containers` line is what the agent decided at startup, not what the
configuration asked for: the procfs it reads, whether that procfs is the node's
(which is what lets a containerised agent see its neighbours without the host
pid namespace), whether the cgroup resolver is running, and where each metadata
enricher ended up. Below it comes one line per Podman runtime the agent has
gone to, the rootful one or a user's, saying whether its containers are named
and why not. It is the same object as `container_coverage` on
`GET /api/v1/agent/status`, documented with its full vocabulary in the
[REST API reference](../api-reference/rest-api.md#get-apiv1agentstatus). An
agent too old to answer prints no such line.

### top

Top talkers - live view of the most active connections sorted by traffic volume.

```bash
# Default: top 20 by bytes
ebpfsentinel-agent top

# Top 50 sorted by packet count
ebpfsentinel-agent top -n 50 --sort packets

# JSON output for scripting
ebpfsentinel-agent top -o json | jq '.[0]'
```

| Flag | Description | Default |
|------|-------------|---------|
| `-n, --limit <N>` | Number of entries to display | `20` |
| `-s, --sort <FIELD>` | Sort by: `bytes`, `packets`, or `alerts` | `bytes` |

Example output:

```
SOURCE                  PORT  DESTINATION            PORT  PROTO  STATE   BYTES     PACKETS
----------------------------------------------------------------------------------------------------
10.0.1.15              443    10.0.2.100             52431  TCP    ESTAB    1.2 GB     890234
192.168.1.50            53    8.8.8.8                41922  UDP    NEW     45.3 MB     120891
203.0.113.42            22    10.0.1.15              38821  TCP    ESTAB    2.1 MB       1243

3 connection(s) shown (sorted by bytes).
```

### flows

Network flows - aggregated connection map from conntrack, grouped by /24 subnet (IPv4) or /48 (IPv6).

```bash
# Default: aggregate up to 1000 connections
ebpfsentinel-agent flows

# Larger sample
ebpfsentinel-agent flows -n 5000

# JSON for pipeline processing
ebpfsentinel-agent flows -o json
```

| Flag | Description | Default |
|------|-------------|---------|
| `-n, --limit <N>` | Max connections to fetch for aggregation | `1000` |

Example output:

```
FLOW                                                          CONNS    BYTES     PACKETS
--------------------------------------------------------------------------------------------
10.0.1.0/24 -> 10.0.2.0/24:443 (TCP)                           32    4.2 GB     3102840
10.0.1.0/24 -> 8.8.8.0/24:53 (UDP)                              8   120.5 MB     320120
10.0.1.0/24 -> 203.0.113.0/24:22 (TCP)                          3    2.1 MB       4320

3 aggregated flow(s) from 43 connection(s).
```

#### flows services

Who called whom over the last minutes, read from the L7 requests the agent
parsed: one row per client, server, port and protocol, with the side of the
connection the agent saw it from.

```bash
ebpfsentinel-agent flows services          # last 15 minutes
ebpfsentinel-agent flows services -m 60    # 1 to 60
ebpfsentinel-agent flows services -o json
```

| Flag | Default | Description |
|------|---------|-------------|
| `-m`, `--minutes` | `15` | How many minutes back, from 1 to 60 |

Example output:

```
last 15 min, 2 edges, 0 requests dropped by a full minute (bound 4096 edges)
CLIENT                 SERVER                  PORT  PROTO  SEEN FROM  REQUESTS  ERRORS  UNANSWERED  MEAN MS
shop/web (10.0.1.4)    shop/api (10.0.2.7)     8080  http   server         1200      14           0    16.00
shop/api (10.0.2.7)    10.0.3.2                6379  redis  client         4800       0           0     0.40
```

#### flows export

Flow record export status: the flow table's counters, the configured bounds and
every sink with its own health.

```bash
ebpfsentinel-agent flows export
ebpfsentinel-agent flows export -o json
```

Example output:

```
enabled: true
sampling: 1 in 1
active timeout: 60s
idle timeout: 15s
table: 65536 flows capacity, queue 4096 records, batch 256
observed: 184203  exported: 184120  sampled out: 0  evicted: 0  restarted: 83
dropped by a full queue: 0

SINK                          HEALTHY     SENT   FAILED   FAILURES   DETAIL
--------------------------------------------------------------------------------
ipfix-udp-10.0.0.9:4739           yes   184120        0          0   -
```

Answers `404` when flow export is not enabled, which is a different answer from
an exporter reporting zeroes. See
[Flow Export Configuration](../configuration/flow-export.md).

### learning

Watch what this node reaches, for a window you declare, and read back what the
window holds. A window is scoped to the whole node, to one cgroup v2 subtree or
to the workloads a rule would name.

```bash
ebpfsentinel-agent learning start -d 3600
ebpfsentinel-agent learning start -d 900 --cgroup /sys/fs/cgroup/system.slice/nginx.service
ebpfsentinel-agent learning start -d 900 --unit nginx.service --unit redis.service
ebpfsentinel-agent learning list
ebpfsentinel-agent learning status
ebpfsentinel-agent learning stop
ebpfsentinel-agent learning policy
ebpfsentinel-agent learning policy learn-1760000000 -f /etc/ebpfsentinel/learned.yaml
ebpfsentinel-agent learning segmentation
ebpfsentinel-agent learning segmentation learn-1760000000 -f /etc/ebpfsentinel/bridges.yaml
ebpfsentinel-agent learning edges
ebpfsentinel-agent learning edges learn-1760000000 -o json
```

| Flag | Applies to | Description |
|------|------------|-------------|
| `-d`, `--duration` | `start` | How long to watch for, in seconds; required |
| `--cgroup` | `start` | Watch one cgroup v2 subtree, by absolute path |
| `--exe` | `start` | Watch the workload running this executable |
| `--unit` | `start` | Watch this systemd unit |
| `--container` | `start` | Watch this container, by name or by id prefix |
| `-f`, `--output-file` | `policy`, `segmentation` | Write the document to this file instead of to standard output |

`--cgroup` cannot be combined with `--exe`, `--unit` or `--container`;
`--exe`, `--unit` and `--container` are repeatable and name one scope together.
`status`, `stop`, `policy`, `segmentation` and `edges` take a window id and act on the open window when
none is given. Each answers `404` when learning mode is turned off on the node.

`edges` prints every destination the window recorded with the workload that
reached it, then the local addresses each workload dialled from: the raw
reading the dashboard joins across nodes to propose segments.

`policy` writes the allow-list the window describes, in the agent's own rule
schema: the document goes to standard output, or to the file `-f` names. It
applies nothing - every rule comes out in `observe` mode, and the document
takes effect the day somebody puts it in the agent's configuration.

`segmentation` writes the rules that keep each container on a Docker bridge to
the peers the window saw it reach, with Docker's embedded resolver and the
bridge's gateway allowed ahead of a closing deny for the rest of the bridge.
It reads the bridges from the Docker socket, so it needs
`container.docker.enabled`. With `-f`, it also names the containers the window
never saw, which get no rule, and the ones seen under a name no rule can select.

### identity

Display the agent's identity metadata: the operator-managed flag, the running
version and the hostname the agent reports itself under.

```bash
ebpfsentinel-agent identity
ebpfsentinel-agent identity -o json
```

### stop

Stop the running agent and keep it stopped. The agent records who asked and
why in its run record and its audit trail, shuts down in order and exits with
status `79`, which its service unit treats as final. The units refuse
`systemctl stop` and `systemctl restart`, and restart the agent on any other
exit, so this is the way to stop a host agent; a stop by any other means is
raised as an alert at the next start. In a container the command arms the stop
for five minutes instead, and the container's own stop inside that window is
recorded as this one (see
[Docker](../operations/deployment/docker.md#docker-cannot-prevent-a-stop)).

| Flag | Description | Default |
|------|-------------|---------|
| `--reason <TEXT>` | Why, kept in the run record, the audit trail and the next start's log line | none |

```bash
ebpfsentinel-agent stop --reason "kernel upgrade"
```

### health

Check agent liveness and readiness.

```bash
ebpfsentinel-agent health
ebpfsentinel-agent health --probe live     # print nothing, exit 0 only when /healthz answers 200
ebpfsentinel-agent health --probe ready    # the same against /readyz
```

`--probe` is what a container probe runs against an agent bound to loopback,
which the kubelet's own HTTP probes cannot reach: the chart and the operator
use it on their default bind. It speaks plain HTTP to `--host` and `--port`.

### metrics

Display Prometheus metrics.

```bash
ebpfsentinel-agent metrics
```

### firewall

Manage firewall L3/L4 rules.

```bash
# List all rules
ebpfsentinel-agent firewall list

# Add a rule (JSON body)
ebpfsentinel-agent firewall add --json '{
  "id": "block-ssh",
  "priority": 10,
  "action": "deny",
  "protocol": "tcp",
  "dst_port": 22
}'

# Delete a rule
ebpfsentinel-agent firewall delete block-ssh
```

### firewall workload

The workload rules in force, with what each has refused. The count comes from
the kernel's own per-rule array rather than from the alerts, so a refusal
whose record was lost to a full ring buffer is still in it.

```bash
ebpfsentinel-agent firewall workload
```

```text
RULE                  VERDICT  MODE     SELECTOR              DESTINATION                        DENIALS
allow-curl-registry   allow    enforce  exe=/usr/bin/curl     proto 6 to 10.0.0.7/32 port 443          0
default-deny          deny     enforce  exe=/usr/bin/curl     to anywhere                             14
```

### firewall shadow

What each rule in shadow mode would have done since counting started: the
packets and flows it matched, and how many of them the rules in force decided
otherwise. The most recent flows each rule matched follow the table.

```bash
ebpfsentinel-agent firewall shadow
```

```text
RULE         WOULD  INSTALLED  PACKETS  FLOWS  CHANGED PKTS  CHANGED FLOWS
tighten-ssh  deny   yes            312      9           312              9

tighten-ssh - most recent flows:
  198.51.100.7:51022 -> 10.0.0.5:22 proto 6 live allow (41 packets)

Counters restart whenever the set of shadow rules changes. Flow counts are a floor.
```

### firewall fqdn

What the workload rules naming destinations by name have resolved on this
node: one row per name a pattern matched, with the addresses it opens, the
workloads holding them, how long ago the last answer arrived and how long
until it lapses. A name whose addresses all expired reads `lapsed`, and a
pattern nothing has resolved reads `never resolved`, which is usually a
misspelt name.

```bash
ebpfsentinel-agent firewall fqdn
```

```text
RULE                   PATTERN             NAME              ADDRESSES  WORKLOADS  REFRESHED  EXPIRES IN
allow-payments-to-psp  api.psp.example     api.psp.example   2          1          12s ago    5m 18s
allow-payments-to-psp  *.cdn.psp.exmaple   never resolved    -          -          -          -
```

### firewall labels

The containers whose `io.ebpfsentinel.policy.*` labels carry policy, with
the mode they asked for, how many workload rules their labels became, and
the reason for any label refused. A container with a refused label has no
label rule in force at all, so it is listed rather than left out.

```bash
ebpfsentinel-agent firewall labels
```

```text
CONTAINER     NAME     MODE     RULES  REFUSED
4f1c2a9b8e7d  web      enforce  3      -
9a8b7c6d5e4f  worker   observe  0      io.ebpfsentinel.policy.egress.allow: 'tcp/99999' has '99999' where a port from 1 to 65535 goes
```

### firewall reach

What the workload rules let one workload reach. This is the answer to "why
can this not connect": every rule naming the workload comes back, in the
order the kernel walks them, because the rule that refused is usually the one
above the rule the operator wrote.

Name the workload with `--pid`, which reads its facts out of the agent's
process table, or with any of `--exe`, `--unit`, `--container-id` and
`--container-name`. Naming nothing is refused rather than answered.

```bash
# The task actually running, facts read from the process table
ebpfsentinel-agent firewall reach --pid 4312

# A workload described rather than running
ebpfsentinel-agent firewall reach --unit backup.service
ebpfsentinel-agent --output json firewall reach --exe /usr/bin/curl
```

### trace

What the loaded programs decide for one packet: each stage the packet crosses,
in hook order, with its verdict, the rule that decided and where the packet
stopped. Sends nothing on the wire and changes no state. See
[Packet Trace](../features/packet-trace.md).

```bash
# Why is HTTPS from this address dropped
ebpfsentinel-agent trace 10.0.0.2 --src 203.0.113.9 --dport 443

# A pod as the source, on the egress path
ebpfsentinel-agent trace 198.51.100.7 --workload shop/api-7d9f --dport 5432 --direction egress

# ICMP takes no port
ebpfsentinel-agent --output json trace 10.0.0.2 --src 10.0.0.1 --proto icmp
```

| Option | Default | Description |
|--------|---------|-------------|
| `<dst>` | - | Destination address, IPv4 or IPv6 |
| `--dport` | `0` | Destination port, required for `tcp` and `udp` |
| `--src` | - | Source address; leave out when `--workload` names the source |
| `--sport` | ephemeral | Source port |
| `--proto` | `tcp` | `tcp`, `udp` or `icmp` |
| `--direction` | `ingress` | `ingress` or `egress` |
| `--workload` | - | A pod as `namespace/name`, whose address becomes the source |

A verdict that depends on state the crafted packet does not carry, an
established connection or a rate already spent, is printed with the state it
depends on, since another packet of the same five-tuple may be decided
otherwise.

### l7

Manage L7 firewall rules.

```bash
# List all L7 rules
ebpfsentinel-agent l7 list

# Add a rule
ebpfsentinel-agent l7 add --json '{
  "id": "block-admin",
  "priority": 10,
  "action": "deny",
  "protocol": "http",
  "path": "/admin"
}'

# Delete a rule
ebpfsentinel-agent l7 delete block-admin
```

### ips

Manage Intrusion Prevention System.

```bash
# List IPS rules
ebpfsentinel-agent ips list

# View blacklisted IPs
ebpfsentinel-agent ips blacklist

# Blacklist an IP, optionally with a reason and a lifetime
ebpfsentinel-agent ips blacklist add 203.0.113.10
ebpfsentinel-agent ips blacklist add 203.0.113.10 --reason "port scanner" --ttl-secs 3600

# Remove an IP from the blacklist
ebpfsentinel-agent ips blacklist delete 203.0.113.10

# Change rule mode
ebpfsentinel-agent ips set-mode rule-001 --mode block
ebpfsentinel-agent ips set-mode rule-001 --mode alert

# List domain-based IPS blocks (from DNS blocklist or reputation)
ebpfsentinel-agent ips domain-blocks
```

### ratelimit

Manage rate limiting rules. A rule overrides the section defaults for one
source host, so `src_ip` is required and must be a single IPv4 address.

```bash
# List rules
ebpfsentinel-agent ratelimit list

# Add a rule
ebpfsentinel-agent ratelimit add --json '{
  "id": "rl-scraper",
  "rate": 1000,
  "burst": 2000,
  "algorithm": "token_bucket",
  "src_ip": "203.0.113.10"
}'

# Delete a rule
ebpfsentinel-agent ratelimit delete rl-scraper
```

### threatintel

Threat intelligence data.

```bash
# Feed status (last refresh, IOC count)
ebpfsentinel-agent threatintel status

# List loaded IOCs
ebpfsentinel-agent threatintel iocs

# List URL indicators
ebpfsentinel-agent threatintel urls

# List configured feeds
ebpfsentinel-agent threatintel feeds

# Refresh every feed now, or just one of them
ebpfsentinel-agent threatintel feeds refresh
ebpfsentinel-agent threatintel feeds refresh --feed-id abuse-ch
```

### alerts

List and manage alerts.

```bash
# List alerts (with filters)
ebpfsentinel-agent alerts list
ebpfsentinel-agent alerts list --component ids --severity high --limit 50

# Read one alert by identifier
ebpfsentinel-agent alerts show alert-001

# Mark as false positive
ebpfsentinel-agent alerts mark-fp alert-001

# Work the queue: take an alert, move it on, note why
ebpfsentinel-agent alerts list --status open --unassigned
ebpfsentinel-agent alerts triage alert-001 --status investigating --assign oncall
ebpfsentinel-agent alerts triage alert-001 alert-002 --status resolved --note "scanner of ours"
```

`alerts list` takes these filters, all optional:

| Flag | Default | Description |
|------|---------|-------------|
| `--component` | | Component that raised the alert (`ids`, `dlp`, `threatintel`, ...) |
| `--severity` | | Minimum severity: `low`, `medium`, `high`, `critical` |
| `--tactic` | | MITRE ATT&CK tactic, e.g. `exfiltration` |
| `--technique` | | MITRE ATT&CK technique id, e.g. `T1041` |
| `--status` | | Triage status: `open`, `acknowledged`, `investigating`, `resolved` |
| `--assignee` | | Alerts this person holds; cannot be combined with `--unassigned` |
| `--unassigned` | | Only alerts nobody holds |
| `--limit` | `100` | Most alerts to list |
| `--offset` | `0` | Alerts to skip, for paging |

`alerts triage` takes one or more alert ids and applies the same change to each:

| Flag | Description |
|------|-------------|
| `--status` | New status: `open`, `acknowledged`, `investigating`, `resolved` |
| `--assign` | Hand the alerts to somebody; cannot be combined with `--unassign` |
| `--unassign` | Take the alerts off whoever holds them |
| `--note` | Append a note |
| `--author` | Who is writing, when not the authenticated identity |

`alerts show` prints the same fields `alerts list` prints for a row, so a row
picked out of the queue and the alert opened from it can never disagree.

An alert the node could attribute carries a `Workload` line naming the process
that opened the flow, the pod or the container it runs in where there is one,
and in brackets how the process was reached: `socket` is read off the kernel's
own handle, `flow` is a five-tuple match and therefore a correlation, and
`process` is an event that already named its thread.

```
  Workload:       /usr/local/bin/exporter (8831) in pod exporter-7f9c [socket]
```

A flow the node only forwarded, or one whose socket was opened before the
hooks attached, carries no such line rather than a line of zeroes. With
`-o json` the same block is the `workload` object, absent under the same rule.

#### stats

Alert statistics: severity distribution, top sources, top rules, component breakdown with bar chart.

```bash
ebpfsentinel-agent alerts stats
ebpfsentinel-agent alerts stats --limit 1000
ebpfsentinel-agent alerts stats -o json
```

Example output:

```
  Alerts: 142 total (12 critical, 34 high, 56 medium, 40 low)

  Top Sources              Alerts
  ----------------------------------------
  203.0.113.42                 12
  198.51.100.15                 8
  192.168.1.50                  5

  Top Rules                Alerts  Severity
  --------------------------------------------------
  ssh-bf-001                   12  high
  dns-blocked                   8  medium
  syn-flood-detect              5  critical

  Components               Alerts
  --------------------------------------------------
  ids              67  ████████████████████
  ddos             34  ██████████
  dns              28  ████████
  dlp              13  ████
```

### audit

View audit logs and rule history.

```bash
# List audit entries
ebpfsentinel-agent audit logs
ebpfsentinel-agent audit logs --component firewall --limit 20

# Rule change history
ebpfsentinel-agent audit history fw-001
```

| Flag (`audit logs`) | Default | Description |
|------|---------|-------------|
| `--component` | | Component the entry concerns |
| `--action` | | Action recorded, e.g. a rule added or removed |
| `--limit` | `100` | Most entries to list |
| `--offset` | `0` | Entries to skip, for paging |

### ddos

DDoS protection: status, attacks, and policy management.

```bash
# Protection status
ebpfsentinel-agent ddos status

# Active attacks
ebpfsentinel-agent ddos attacks

# Historical attacks
ebpfsentinel-agent ddos history
ebpfsentinel-agent ddos history --limit 50

# List policies
ebpfsentinel-agent ddos policies

# Add a policy
ebpfsentinel-agent ddos add --json '{
  "id": "syn-block",
  "attack_type": "syn_flood",
  "detection_threshold_pps": 5000,
  "mitigation_action": "block",
  "auto_block_duration_secs": 300,
  "enabled": true
}'

# Delete a policy
ebpfsentinel-agent ddos delete syn-block
```

### lb

L4 load balancer: services, backends, and health status.

```bash
# Load balancer status
ebpfsentinel-agent lb status

# List all services (ADDRESS reads `*` for a service answering on every address)
ebpfsentinel-agent lb services

# View a specific service (backends, health, connections)
ebpfsentinel-agent lb service lb-https

# Add a service
ebpfsentinel-agent lb add --json '{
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

# Delete a service
ebpfsentinel-agent lb delete lb-api

# Show L2 VIP announcer status (role, interface, per-VIP ARP counters)
ebpfsentinel-agent lb vips

# Apply a VIP announce config (role, interface, VIP list)
ebpfsentinel-agent lb announce --json '{
  "role": "primary",
  "interface": "eth0",
  "vips": [{ "name": "web", "addr": "192.0.2.10" }]
}'

# Grant an elected node the speaker role for 30 seconds (0 releases it)
ebpfsentinel-agent lb grant 30

# Show BGP announcement: whether this node exports routes, and each session
ebpfsentinel-agent lb bgp
```

### qos

QoS / traffic shaping: pipes, queues, and classifiers.

```bash
# QoS status
ebpfsentinel-agent qos status

# Per-workload shaping: interfaces and whether their qdisc honours a
# departure time, rules, cgroups held to a rate and the rate each achieved
ebpfsentinel-agent qos shaping

# List pipes, queues, classifiers
ebpfsentinel-agent qos pipes
ebpfsentinel-agent qos queues
ebpfsentinel-agent qos classifiers

# Add a pipe
ebpfsentinel-agent qos add-pipe --json '{
  "id": "wan-uplink",
  "rate_bps": 10000000,
  "burst_bytes": 65536,
  "direction": "egress",
  "delay_ms": 0,
  "loss_pct": 0.0
}'

# Add a queue
ebpfsentinel-agent qos add-queue --json '{"id": "best-effort", "pipe_id": "wan-uplink"}'

# Add a classifier
ebpfsentinel-agent qos add-classifier --json '{
  "id": "https",
  "queue_id": "best-effort",
  "priority": 10,
  "match_rule": { "protocol": 6, "dst_port": 443 }
}'

# Delete
ebpfsentinel-agent qos delete-pipe wan-uplink
ebpfsentinel-agent qos delete-queue best-effort
ebpfsentinel-agent qos delete-classifier https
```

### nat

NAT rules and NPTv6 prefix translation.

```bash
# NAT status
ebpfsentinel-agent nat status

# List NAT rules
ebpfsentinel-agent nat rules

# NPTv6 management
ebpfsentinel-agent nat nptv6 list
ebpfsentinel-agent nat nptv6 create --id site-a --internal-prefix fd00:1:: --external-prefix 2001:db8:1:: --prefix-len 48
ebpfsentinel-agent nat nptv6 delete --id site-a
```

### conntrack

Connection tracking - live flow events and status.

`conntrack watch` consumes the agent's Server-Sent Events feed of flow lifecycle
events (`new`, `update`, `destroy`) and reconnects on its own with the same
backoff `watch` uses.

The agent can only serve that feed where it has `/proc/net/nf_conntrack` to read,
so on a kernel built without `CONFIG_NF_CONNTRACK_PROCFS` the route answers 404.
`conntrack watch` then falls back to diffing successive reads of the connection
list every `--interval` seconds and says so, since a flow that opens and closes
between two reads never appears at all:

```
  [polling] this agent serves no conntrack event stream (Conntrack event stream not enabled); polling every 2s instead, so a short flow can open and close between two reads and never appear.
```

```bash
# Watch live conntrack events
ebpfsentinel-agent conntrack watch
ebpfsentinel-agent conntrack watch --interval 5

# List active connections (from /proc/net/nf_conntrack)
ebpfsentinel-agent conntrack list
ebpfsentinel-agent conntrack list --limit 50

# Conntrack status and kfunc hit/miss metrics
ebpfsentinel-agent conntrack status

# Flush the connection tracking table
ebpfsentinel-agent conntrack flush
```

| Flag | Description | Default |
|------|-------------|---------|
| `--interval <SECS>` | Seconds between reads of the connection list, used only by the polling fallback | `2` |
| `--limit <N>` | Max connections to list | `100` |

`conntrack list` carries a `WORKLOAD` column holding the same summary the
`Workload` line of an alert holds, and a `-` for a connection the node could
attribute to no local process, which is every transited flow on a router or a
NAT.

### netpol

Kubernetes `NetworkPolicy` enforced by the agent on the pods of its node.

`netpol replay` asks the node what proposed `NetworkPolicy` manifests would
have refused among the connections it tracks, and changes nothing. The file
holds one or more manifests as a YAML stream, and `-` reads standard input.
A manifest with the namespace and name of a policy in force replaces it; any
other is added.

```bash
ebpfsentinel-agent netpol replay policies.yaml
ebpfsentinel-agent netpol replay policies.yaml --limit 50000
kubectl get networkpolicy -A -o yaml | ebpfsentinel-agent netpol replay -
```

```
  412 connections read, 388 with a pod at one end: 14 newly refused, 3 refused already.
  NAMESPACE  POD       DIRECTION  PEER        PROTO  PORT  FLOWS  TODAY
  shop       api-7d9f  ingress    10.244.2.9  TCP    8080     14  allowed
  shop       api-7d9f  ingress    10.244.3.4  TCP    9090      3  refused
```

| Flag | Description | Default |
|------|-------------|---------|
| `--limit <N>` | Tracked connections to replay, at most 100000 | `10000` |

`TODAY` says whether the policies in force refuse the row already. A node that
tracked no connection with a pod at either end says nothing was checked rather
than that nothing would be refused. See
[Kubernetes NetworkPolicy](../features/network-policy.md#what-would-this-break).

### dns

DNS intelligence data and cache management.

```bash
# View cache
ebpfsentinel-agent dns cache
ebpfsentinel-agent dns cache --domain example.com

# Interception status
ebpfsentinel-agent dns status

# Statistics
ebpfsentinel-agent dns stats

# View blocklist
ebpfsentinel-agent dns blocklist

# Flush cache
ebpfsentinel-agent dns flush
```

| Flag (`dns cache`) | Default | Description |
|------|---------|-------------|
| `--domain` | | Entries whose domain contains this text |
| `--ip` | | Reverse lookup: the domains that resolved to this address |
| `--page` | `0` | Page to read, counted from 0 |
| `--page-size` | `50` | Entries per page |

### domains

Domain reputation and blocklist management.

```bash
# View reputations
ebpfsentinel-agent domains reputation
ebpfsentinel-agent domains reputation --domain suspicious.com --min-score 0.5

# Block/unblock
ebpfsentinel-agent domains block malware.example.com
ebpfsentinel-agent domains unblock example.com
```

| Flag (`domains reputation`) | Default | Description |
|------|---------|-------------|
| `--domain` | | One domain, exact match |
| `--min-score` | | Lowest reputation score to list, from 0.0 to 1.0 |
| `--page` | `0` | Page to read, counted from 0 |
| `--page-size` | `50` | Entries per page |

### mitre

MITRE ATT&CK coverage matrix for active features.

```bash
# Show MITRE ATT&CK technique coverage
ebpfsentinel-agent mitre coverage
ebpfsentinel-agent mitre coverage -o json
```

### capture

Manual packet capture (pcap). Requires the `pcap-capture` feature and `libpcap-dev`.

```bash
# List all capture sessions
ebpfsentinel-agent capture list

# Start a time-bounded capture
ebpfsentinel-agent capture start --filter "host 1.2.3.4 and port 443" --duration 60s
ebpfsentinel-agent capture start --filter "tcp port 80" --duration 5m --snap-length 256 --interface eth0

# Stop a running capture
ebpfsentinel-agent capture stop cap-001
```

A stop ends the capture inside 50 milliseconds rather than at the duration it
was started with, closes the file and frees the single capture slot, so the
next capture can start straight away.

| Flag | Description | Default |
|------|-------------|---------|
| `--filter <EXPR>` | BPF filter expression | Required |
| `--duration <DUR>` | Capture duration (e.g. `60s`, `5m`) | `60s` |
| `--snap-length <BYTES>` | Max bytes per packet | `1500` |
| `--interface <NAME>` | Network interface | First configured |

### responses

Manual response actions: time-bounded IP blocks and throttles.

```bash
# List active response actions
ebpfsentinel-agent responses list

# Create a block action (1 hour TTL)
ebpfsentinel-agent responses create --action block_ip --target 203.0.113.42 --ttl 1h

# Create a throttle action
ebpfsentinel-agent responses create --action throttle_ip --target 203.0.113.42 --ttl 30m --rate-pps 100

# Revoke an action early
ebpfsentinel-agent responses revoke resp-001
```

| Flag | Description | Default |
|------|-------------|---------|
| `--action <TYPE>` | `block_ip` or `throttle_ip` | Required |
| `--target <IP>` | Target host address; a prefix is not a response target | Required |
| `--ttl <DUR>` | Duration (e.g. `1h`, `30m`, `3600s`) | Required |
| `--rate-pps <N>` | Rate limit in pps, required above zero on `throttle_ip` | None |

### fingerprints

JA4 TLS client fingerprint cache.

```bash
# Show client fingerprint cache summary
ebpfsentinel-agent fingerprints summary
ebpfsentinel-agent fingerprints summary -o json
```

### processes

The process table: what a pid is, from its exec to its exit. Attribution only,
nothing here blocks anything. See [process table
configuration](../configuration/process-table.md).

```bash
# The processes the agent knows about, newest first, 50 rows
ebpfsentinel-agent processes list

# Every row of the table
ebpfsentinel-agent processes list --limit 0

# One process by pid
ebpfsentinel-agent processes show 4242
ebpfsentinel-agent processes show 4242 -o json
```

| Flag | Description | Default |
|------|-------------|---------|
| `--limit <N>` | Rows to print on `list`, `0` for every one of them | `50` |

`list` prints what the table cost before it prints the table: how many entries
it holds against its capacity, and how many were evicted because the bound was
reached. The `EXECUTABLE` column shows the resolved path, or `[comm]` in
brackets where no path could be read, so a row never claims a name the agent
did not resolve.

Both commands report `the process table is not running on this agent` when the
table is turned off or the tracepoints did not attach;
`ebpfsentinel-agent ebpf kernel-features` says which of the two it is.

### zones

Security zones and the policies between them. A zone groups interfaces under
one default policy; an inter-zone policy decides what crosses from one zone to
another, and is identified as `from__to`.

```bash
# Zone engine status
ebpfsentinel-agent zones status

# List zones
ebpfsentinel-agent zones list

# Add a zone
ebpfsentinel-agent zones add --json '{
  "name": "lan",
  "interfaces": ["eth1", "eth2"],
  "default_policy": "allow"
}'

# Delete a zone
ebpfsentinel-agent zones delete lan

# List inter-zone policies
ebpfsentinel-agent zones policies

# Add an inter-zone policy
ebpfsentinel-agent zones add-policy --json '{
  "source_zone": "lan",
  "dest_zone": "wan",
  "action": "allow"
}'

# Delete an inter-zone policy
ebpfsentinel-agent zones delete-policy lan__wan
```

### routing

Policy routing: the gateways traffic may leave through, and the routes that
resolve to them.

```bash
# Policy routing status
ebpfsentinel-agent routing status

# List gateways with their priority, weight and health
ebpfsentinel-agent routing gateways

# Add a gateway
ebpfsentinel-agent routing add-gateway --json '{
  "name": "primary",
  "ip": "192.0.2.1",
  "interface": "eth0",
  "weight": 10
}'

# Delete a gateway
ebpfsentinel-agent routing delete-gateway wan1

# List routes and the gateway each resolves to
ebpfsentinel-agent routing routes

# List routing policies, each in force, withdrawn or disabled, with its rules
ebpfsentinel-agent routing policies
```

### ids

Intrusion Detection System status and rules. Rules are read-only from the CLI;
`ips set-mode` is what changes how a rule acts.

```bash
# IDS status: enabled, mode, rule count
ebpfsentinel-agent ids status

# List rules with severity, protocol, port and pattern
ebpfsentinel-agent ids rules
ebpfsentinel-agent ids rules -o json

# What each imported Suricata ruleset compiled to, refusals counted by keyword
ebpfsentinel-agent ids suricata
# The same, with every refused rule listed
ebpfsentinel-agent ids suricata --refusals

# Compile a ruleset locally and report, without an agent
ebpfsentinel-agent ids suricata-check emerging-scan.rules \
  --address-var HOME_NET=10.0.0.0/8 --port-var HTTP_PORTS=8080 --refusals
```

`ids suricata-check` reads the file, compiles it with the stock Suricata
variables plus any `--address-var` or `--port-var` given (each repeatable, as
`NAME=VALUE`), and prints the same report the agent would give, so a ruleset
can be judged before it is added to `ids.suricata`.

The JSON form carries two fields the table leaves out: the rate threshold a
rule fires on, and the kernel slot it occupies when more rules compete for the
map than the map holds.

### geoip

GeoIP database status and address lookup.

```bash
# Database status: enabled, and whether it loaded
ebpfsentinel-agent geoip status

# Look up an address
ebpfsentinel-agent geoip lookup 203.0.113.10
```

A field the database has no answer for is printed as `-` rather than as an
empty column.

### ebpf

The eBPF programs the agent loaded, the uprobes it attached, and what the
kernel supports.

```bash
# Loaded programs, and the attaches the kernel refused
ebpfsentinel-agent ebpf status

# Uprobe inventory: library, path, program, symbol and offset
ebpfsentinel-agent ebpf uprobes

# Kernel feature probe: load mode, program types, helpers, and the programs
# loaded with a kfunc switched off with the rules that lose something by it
ebpfsentinel-agent ebpf kernel-features

# What the agent sees of each pod on this node, uncovered first
ebpfsentinel-agent ebpf coverage

# The virtual machines whose devices are on this host: taps, macvtaps, KubeVirt launcher links
ebpfsentinel-agent ebpf guests

# Can an LSM program attach on this host? No agent, no root, no configuration
ebpfsentinel-agent ebpf host-check

# Why the kernel dropped packets, by reason and interface
ebpfsentinel-agent ebpf drops

# The packet sockets open on this node, their holder and filter
ebpfsentinel-agent ebpf raw-sockets

# The eBPF programs on the network path that the agent did not load
ebpfsentinel-agent ebpf foreign-programs

# Ports a bind finds held and no socket listing shows
ebpfsentinel-agent ebpf hidden-ports

# Processes that answer a signal and that /proc does not list
ebpfsentinel-agent ebpf hidden-processes
```

`ebpf host-check` answers for the machine it runs on and talks to no agent, so
it is the command to run before buying or installing anything: download the
binary from the release, run it as any user, and read its first line. It reads the
active security modules from `/sys/kernel/security/lsm` and whether the kernel
was built with the BPF LSM from `/sys/kernel/btf/vmlinux`, installs nothing and
changes nothing.

```text
Executables allowed to reach the network: will not load on this host.
  Why:        bpf is not among the active security modules
  To change:  add bpf to the lsm= kernel boot parameter, keeping the modules already active, and reboot: lsm=lockdown,landlock,yama,apparmor,bpf
  Until then: an observing list is skipped with the reason and an enforcing list refuses to start the agent.

BPF LSM
  Active:     no
  Built in:   yes
  Modules:    lockdown,capability,landlock,yama,apparmor
  Reason:     bpf is not among the active security modules
  Remedy:     add bpf to the lsm= kernel boot parameter, keeping the modules already active, and reboot: lsm=lockdown,landlock,yama,apparmor,bpf
```

The first line is the answer: `will load on this host` means the executables
allowed to reach the network can be enforced here, and `will not load` comes
with the reason, the one change that would fix it and what the agent does until
then. A kernel below the 6.18 floor is named there too, even where the BPF LSM
is active, because the agent refuses that kernel before any list matters. The
`BPF LSM` block below it is the detail the answer rests on, and
`ebpf kernel-features` prints the same first line above its own `BPF LSM`
block. `--output json` gives the same fields as the `bpf_lsm` block
of [`GET /api/v1/ebpf/kernel-features`](../api-reference/rest-api.md#get-apiv1ebpfkernel-features),
which a running agent fills from the same two files, so the two cannot
disagree.

`ebpf status` reports loading and attaching apart, because they fail
separately: a program can sit in the kernel and still reach no wire, which the
refused-attach table names along with the interface and the reason. An
interface already carrying somebody else's XDP program is called out as such.

When `firewall.dns_clients` is on, the workload firewall block of
`ebpf kernel-features` adds the rule on the DNS ports: its mode, the ports, the
resolvers, the number of clients, and one `Not seen:` line for each thing the
rule does not decide - DNS over HTTPS, a query handed to a proxy, a resolver on
another port and what a listed resolver forwards.

The `File kfuncs` section says whether a sleepable LSM program loads here, then
one line per file kfunc: `usable`, `declared, not usable`, `not declared`, or
`unknown` when the kernel's BTF could not be read, with the condition that
failed under each one that is not usable and the one change that would fix it.

The `Kernel facts` section lists the facts a shipped program rests on:
`confirmed by a load`, `not available`, `declared, not confirmed` for one read
from the BTF alone, or `not probed`, each with the program it serves and, where
it is not confirmed, why.

`ebpf kernel-features` ends with the required helpers this kernel does not
provide. An empty list there is the answer you want.

`ebpf drops` prints one row per reason and interface the kernel dropped
packets for since the agent started counting, busiest first, with the reason in
plain language when the agent describes it:

```text
REASON          INTERFACE  PACKETS  MEANING
NO_SOCKET       eth0       1204     Nothing listens on the destination port, or the socket closed before the packet arrived.
NOT_SPECIFIED   wlan0      17       Freed without a reason: the path that dropped it was not annotated.
```

What each reason means is on [Kernel Drop Reasons](../features/kernel-drops.md).

`ebpf raw-sockets` prints one row per packet socket open on the node, with the
process holding it, its pod where it runs in one, the network namespace (`host`
for the host's) and the filter attached to it:

```text
PID   EXECUTABLE         POD  KIND  PROTOCOL  INTERFACE  NETNS  FILTER
1834  /usr/sbin/tcpdump  -    raw   all       any        host   classic (12 insns)
```

What each column means is on [Packet Sockets](../features/raw-sockets.md).

`ebpf hidden-ports` prints what the last sweep found: how many binds were
refused and what explained each, the namespaces it could not enter, and one row
per hidden port:

```text
1024 port(s) probed in 3 namespace(s), read through warden.
41 bind(s) refused: 37 by a listener, 3 by TIME_WAIT, 1 by another socket, 0 not confirmed by the second reading, 0 hidden. 0 bind(s) could not be tried.
No hidden port.
```

What each count means is on [Hidden Ports](../features/hidden-ports.md).

`ebpf hidden-processes` prints what the last sweep found: how many pids were
signalled, what explained each pid that answered and was not listed, and one
row per hidden process:

```text
4194303 pid(s) signalled of 4194304 at 100000 a second, 412 thread group(s) listed, read through warden.
1873 pid(s) answered and were not listed: 1870 thread(s) of a listed group, 2 exiting, 1 not confirmed by the second reading, 0 reused, 0 hidden.
No hidden process.
```

What each count means is on [Hidden Processes](../features/hidden-processes.md).

`ebpf foreign-programs` prints one row per eBPF program on the network path
that the agent did not load, with where it runs and the processes holding it,
and ends with how many of the agent's own it set apart:

```text
PROG  NAME             TYPE       PLACE                                  HELD BY
812   cil_from_netdev  sched_cls  tcx_ingress on eth0                    1312 (kube-system/cilium-x7k2p)
904   cil_from_contai  sched_cls  netkit_peer on #14 (another namespace) 1312 (kube-system/cilium-x7k2p)
```

What each place means is on [Foreign eBPF Programs](../features/foreign-programs.md).

`ebpf coverage` lists every pod on the node with its links and the traffic
classes the agent does not observe, each with a reason code, the uncovered
pods first. A `Pod profile:` line says whether an agent under
[`profile: pod`](../configuration/agent.md#pod-profile) would close a gap
beyond loopback on this node, and marks those pods with `*`. It needs the
Kubernetes enricher; see
[`GET /api/v1/ebpf/coverage`](../api-reference/rest-api.md#get-apiv1ebpfcoverage)
for the codes.

`ebpf guests` lists each tap or macvtap device on the host, and each link
into a KubeVirt launcher pod, with the virtual machine its hypervisor names
for it, from Proxmox, libvirt or KubeVirt, and the reason
a device stays unnamed. The `PROTECTED` column reads `network` once the chain
is on the device and `none` before, and the line under the table says why a
guest is protected on the network only. See
[`GET /api/v1/ebpf/guests`](../api-reference/rest-api.md#get-apiv1ebpfguests)
for the codes and
[Guest Naming](../configuration/container.md#guest-naming) for the sources.

It also prints a `Stopping a process` block: whether that capability is armed
on this node and, where it is, the signal a kill would send, how long the
kernel keeps looking for the target and how many process ids it refuses to
signal whatever a rule asks. `Armed: no` is the default and the answer on every
node that left the capability off. See
[Response Configuration](../configuration/response.md).

A `Quarantining a workload` block follows it, for the capability that cuts a
workload off the network while leaving it running. `Cuts flows` is printed
whether or not the capability is armed, because a `no` there is the difference
between a workload that can open nothing new and one that is actually off the
network; the default window and the number of protected cgroups are printed
only where it is armed.

### host-rules

```bash
# The loaded rules, whether this node can match each, and the counters
ebpfsentinel-agent host-rules list

# The intentions a host rule may name and which of them this node serves
ebpfsentinel-agent host-rules intents

# The mass encryption verdict's mode and what it counted in shadow
ebpfsentinel-agent host-rules mass-encryption

# The write refusal's mode and what it would have refused in shadow
ebpfsentinel-agent host-rules write-refusal

# Which mechanism refuses on this host, and per rule what it refused
ebpfsentinel-agent host-rules refusals
```

`host-rules list` prints one row per rule with its severity, its state, its
mode, what it does and, for a rule in shadow, how many events it would have
acted on, then the intentions it names. Below the table, each shadow rule that
matched gets a line naming the workloads it would have hit and how often, a
process in none shown as `host`. Then how many events matched and how many
alerts were lost to a full queue, each exception in force with the rules and
the workload it leaves alone and how many matches it did, and for each
intention not served the reason.

`host-rules intents` prints one row per intention with its state, the hook
serving it and its fields, then how many this node serves and, for each one it
does not, the reason, one sentence per missing source. `--output json` prints
the API's answer, field types included. See [Host Rules](../features/host-rules.md).

`host-rules mass-encryption` prints the verdict's mode, one row per workload
with the verdicts it reached in shadow, how many were about other workloads,
and the message of each recent one. See
[Mass Encryption](../features/mass-encryption.md).

`host-rules write-refusal` prints the refusal's mode and the instant its
reading started, one row per workload with the writes it would have refused in
shadow, how many were about other workloads, and the message of each recent
one. See [File Watch](../configuration/file-watch.md#write-refusal).

`host-rules refusals` says which mechanism decides on this node: the BPF LSM
refusing before the act, or the reason nothing is refused here and what a
match does instead (stops the process after the act where
`response.kill_process.enabled` is `true`, alerts otherwise). Then one row per
rule decided in the kernel with the acts it refused, those it would have
refused, and the alerts lost, and for each rule its own reason when it cannot
refuse. See [Host Rules](../features/host-rules.md#refused-in-the-kernel).

### exposure

```bash
# The sockets this node accepts traffic on, who bound them, who may reach them
ebpfsentinel-agent exposure listeners
```

`exposure listeners` prints one row per address, port and process the node
accepts traffic on, sockets bound on every address first, with its class, the
sources the packet firewall lets through (`any`, `none` or the list), the TCP
connections accepted on it, and the executable, pod and systemd unit of the
process that bound it:

```text
PROTO  ADDRESS    PORT  SCOPE          CLASS               ALLOWED     ACCEPTED  PID   EXECUTABLE             POD            UNIT
tcp    0.0.0.0    6379  all_addresses  exposed_unused      10.0.0.0/8  0         2210  /usr/bin/redis-server  cache/redis-0  -
udp    0.0.0.0    53    all_addresses  exposed_unmeasured  any         -         612   /usr/lib/systemd/systemd-resolved  -  systemd-resolved.service
tcp    127.0.0.1  5432  loopback       loopback_only       none        12        901   /usr/lib/postgresql/16/bin/postgres  -  postgresql.service
```

A socket bound before the agent's socket hooks attached is not listed until it
binds again. What each column means is on
[Listening Sockets](../features/listening-sockets.md).

### surface

```bash
# What is installed, what runs, what listens, what is reachable and what
# the policy blocks, in one summary
ebpfsentinel-agent surface

# What the package databases say is installed, root by root
ebpfsentinel-agent surface packages

# Every file live processes map, and the package owning it
ebpfsentinel-agent surface loaded

# Every listener, the packages behind it and who may reach it
ebpfsentinel-agent surface listening

# One root's packages as a bill of materials a scanner reads
ebpfsentinel-agent surface sbom 5120 --format spdx
```

`surface` with no subcommand prints the summary, then the listeners that are
reachable and those the policy blocks, each with how many packages are behind
it:

```text
Installed: 412 package(s) in 3 root(s), 0 root(s) not read, 1 running Go program(s).
Runs:      214 process(es) map 1360 file(s); 61 package(s) mapped, 351 never mapped; 2 file(s) no package owns, 0 deleted since mapped.
Listens:   5 socket(s); 1 took traffic, 2 took none, 1 UDP not measured.
Reach:     2 from anywhere, 1 from private ranges only, 1 blocked by policy, 1 loopback only.

Reachable:
ADDRESS  PORT  PROTO  PID   EXECUTABLE              ORIGIN        ACCEPTED  PACKAGES
0.0.0.0  443   tcp    2210  /usr/sbin/nginx         anywhere      1823      6
0.0.0.0  53    udp    612   /usr/sbin/unbound       anywhere      -         9
0.0.0.0  9100  tcp    811   /usr/bin/node_exporter  private_only  0         1

Blocked by policy:
ADDRESS  PORT  PROTO  PID   EXECUTABLE              ORIGIN   ACCEPTED  PACKAGES
0.0.0.0  6379  tcp    2304  /usr/bin/redis-server   blocked  0         4
```

`surface packages` prints one row per package, with the root it is installed
in (`host`, the first twelve characters of a container id, or the pid whose
root no runtime names), the package manager, its version, architecture and
state, and how many files the database says it owns. A database that could
not be read is named above the table with the reason. A second table follows
with one row per module of every running Go program, and a Go program whose
build information could not be read is named above the first:

```text
3 root(s) read through warden.
212 running executable(s) examined, 1 carry Go build information.
pid 5120: rpm database /var/lib/rpm/Packages not read: the rpm database is in its Berkeley DB format, which is not read
ROOT          MANAGER  PACKAGE   VERSION          ARCH    STATE      FILES
host          dpkg     libc6     2.41-12+deb13u4  amd64   installed  285
host          dpkg     zlib1g    1:1.3.dfsg-3.1   amd64   partial    -
3f2a9c01b7e4  apk      musl      1.2.5-r10        x86_64  installed  2

ROOT  EXECUTABLE           GO        MODULE                              VERSION  REPLACED BY
host  /usr/bin/containerd  go1.24.4  github.com/containerd/containerd/v2  v2.1.3   -
host  /usr/bin/containerd  go1.24.4  golang.org/x/sys                    v0.33.0  -
```

`surface loaded` prints how many processes the reading listed, read again
and could not read, then one row per mapped file: its root, its path, the
package owning it and that package's version, how many processes map it and
the first of them. A file unlinked since it was mapped carries ` (deleted)`:

```text
214 process(es) listed, 3 read again since the last sweep, 0 not read.
ROOT  FILE                                 PACKAGE  VERSION          PROCESSES  PIDS
host  /opt/app/bin/server                  -        -                1          2210
host  /usr/lib/x86_64-linux-gnu/libc.so.6  libc6    2.41-12+deb13u4  187        1,402,811
```

`surface listening` prints one row per listener: its address, port, protocol
and process, who the policy lets reach it, its class, the connections it
accepted and the packages behind it, followed by how many mapped files no
package owns. A process whose mappings were not read shows `not read`:

```text
ADDRESS  PORT  PROTO  PID   ORIGIN        CLASS           ACCEPTED  PACKAGES
0.0.0.0  443   tcp    2210  anywhere      exposed_used    1823      libc6 2.41-12+deb13u4, nginx 1.26.3-3+deb13u1
0.0.0.0  9100  tcp    811   private_only  exposed_unused  0         libc6 2.41-12+deb13u4, 1 unowned file(s)
```

`surface sbom <pid>` prints the root read through `pid` (the `pid` column of
`surface packages --output json`) as a software bill of materials, JSON
whatever `--output` says: CycloneDX 1.6 by default, SPDX 2.3 with
`--format spdx`. Every package carries a package URL naming the distribution,
so the document goes straight to a scanner:

```bash
ebpfsentinel-agent surface sbom 5120 > root.cdx.json
trivy sbom root.cdx.json
```

What is read and what is not is on
[Installed Packages](../features/installed-packages.md).

### config

The running configuration, writing one section of it, and reloading it from
disk.

```bash
# Print the running configuration
ebpfsentinel-agent config show

# Write one section from a file, then from standard input
ebpfsentinel-agent config set firewall --file firewall.yaml
ebpfsentinel-agent config set ids.rules < rules.yaml

# Check a section the way a write would, writing nothing
ebpfsentinel-agent config check firewall --file firewall.yaml

# Print the JSON Schema of a section
ebpfsentinel-agent config schema ids

# Reload the configuration from disk
ebpfsentinel-agent config reload

# What the control API wrote over the file, then one section of it
ebpfsentinel-agent config overlay list
ebpfsentinel-agent config overlay list --section ratelimit.rules

# Drop one entry, a section, or every entry, then reload
ebpfsentinel-agent config overlay drop --section ratelimit.rules --id api-burst
ebpfsentinel-agent config overlay drop --section ratelimit.rules
ebpfsentinel-agent config overlay drop --all
```

`config show` always prints JSON, since the configuration is a document rather
than a table.

`config set` takes a YAML document rooted at the section's own key, the way
`config show` renders it, writes that section into the configuration file and
reloads. The agent refuses it unless `agent.config_writes` allows writes and it
was started from a configuration file, and a masked secret left in the document
is kept rather than written back as its mask.

`config check` takes the same document as `config set`, with `--file` or on
standard input, and runs the checks a write runs without writing or reloading
anything (`POST /api/v1/config/{section}/validate`). It is answered where
writes are refused. A refused section prints each reason with the key and the
line and column in the document sent, and exits non-zero.

`config schema` prints the JSON Schema of a section
(`GET /api/v1/config/{section}/schema`), read off the types the agent parses
the file into, so an editor can offer the keys a section accepts.

`config overlay list` prints what the control API wrote over the
configuration file and keeps across reloads and restarts
(`GET /api/v1/config/overlay`): each entry's section, id, whether it was
written or removed, and who wrote it and when. `config overlay drop` takes
entries back and reloads (`DELETE /api/v1/config/overlay`), so the agent runs
what the file says for them; `--id` needs `--section`, and `--all` names
nothing else. See [Configuration overlay](../operations/config-overlay.md).
`config set` on a section also drops the overlay entries under it.

### dlp

Data Loss Prevention status and patterns.

```bash
# DLP status: enabled, mode, pattern count
ebpfsentinel-agent dlp status

# List patterns with severity, data type and regex
ebpfsentinel-agent dlp patterns

# Which workloads the probes read plaintext from right now
ebpfsentinel-agent dlp scope
```

`dlp scope` reports the effective scope rather than the configured one: the
workloads in scope with the rule that selected each, the workloads a rule took
out, the rules that matched nothing - a typo in a pod name switches DLP off for
that workload and only this report says so - and how many workloads the agent
saw that no rule named.

```text
DLP scope
  Probes armed:    yes
  Mode:            workloads
  Selectors:       3
  Allowed cgroups: 2

In scope (2):
WORKLOAD              CGROUP                                      RULE
payments/api-7c9f     /kubepods/besteffort/pod3f2a/payments-api   payments
billing.service       /system.slice/billing.service               billing-host

Excluded (1):
WORKLOAD                      BY RULE
payments/vault-agent-2d41     no-vault

Rules matching nothing (1):
  analytics (include, pod=analytics-api): no workload carries pod analytics-api

42 workload(s) seen and named by no rule. Resolved at epoch 1760000000.
```

On `mode: all` it says that every task the agent has a probe on is read, since
no list decides. See [DLP configuration](../configuration/dlp.md#scope) for the
selectors that aim it.

### tls

The TLS posture of the agent's own API listener: whether TLS is on, the group
that was negotiated, and whether that group is post-quantum.

```bash
ebpfsentinel-agent tls status
```

What the TLS handshakes seen on the node negotiated, newest first: version,
group, cipher suite, posture and, in TLS 1.2, how far the server certificate is
from expiry. See [Network Cryptography](../features/network-cryptography.md).

```bash
ebpfsentinel-agent tls handshakes
ebpfsentinel-agent tls handshakes -n 20
```

`-n`, `--limit` (default `100`) is the most handshakes to list, newest first.

How each edge between workloads is encrypted: per client, server and port, the
connections over a post-quantum group, a classical exchange, a version below
TLS 1.2, or in clear text with the protocol named.

```bash
ebpfsentinel-agent tls posture
```

The agent's own links: for each, the key exchange policy it was built with and
the group its last handshake negotiated. See
[TLS configuration](../configuration/tls.md#outbound-links).

```bash
ebpfsentinel-agent tls links
```

### aliases

External alias lists: address sets a firewall rule names instead of repeating
the addresses.

```bash
# Alias engine status
ebpfsentinel-agent aliases status

# Replace the content of an external alias
ebpfsentinel-agent aliases set-content bogons --json '{
  "ips": ["192.0.2.0/24", "198.51.100.7"]
}'
```

`set-content` replaces the whole list rather than adding to it.

### attestation

TPM evidence for a verifier that is not the node, read by the warden from the
node's TPM ([TPM Evidence](../features/tpm-evidence.md)). Each answers with the
reason while `attestation.tpm` is off or the TPM is not ready.

| Verb | Route | What it does |
|------|-------|--------------|
| `quote [--nonce HEX] [--ima-from N] [--out FILE]` | `GET /api/v1/attestation/quote` | A quote over the nonce, 32 bytes as 64 hexadecimal characters (a random one is drawn and printed on stderr when omitted), with the logs its PCRs replay from and the IMA list from byte `--ima-from` (default `0`); `--out` writes the document to a file |
| `enrolment` | `GET /api/v1/attestation/enrolment` | The attestation key, the endorsement key and its certificate |
| `activate-credential --credential-blob B64 --encrypted-secret B64` | `POST /api/v1/attestation/activate-credential` | The secret of a credential a verifier made for this node's attestation key, which only its TPM releases |

```bash
ebpfsentinel-agent attestation quote --nonce "$(openssl rand -hex 32)" --out quote.json
ebpfsentinel-agent attestation enrolment
```

## Output Formats

### Table (default)

Human-readable table format:

```bash
ebpfsentinel-agent firewall list
```

### JSON

Machine-readable JSON for scripting:

```bash
ebpfsentinel-agent --output json firewall list | jq '.[] | .id'
```

## Authentication

The control API authenticates by default, so every command but `version`
carries a credential. Run beside the agent, the CLI finds one by itself: with
no `--token` and no `EBPFSENTINEL_TOKEN`, it reads the key the agent drew for
itself from `auth.bootstrap_key_path` in the configuration file it was pointed
at (`/var/lib/ebpfsentinel/auth/api-key` by default). That file is `0600`, so
this works for the user the agent runs as, usually root:

```bash
sudo ebpfsentinel-agent firewall list
```

Reaching a different host, or using a key of your own, means naming it:

```bash
# Via flag
ebpfsentinel-agent --token sk-my-api-key firewall list

# Via environment variable
export EBPFSENTINEL_TOKEN=$(sudo cat /var/lib/ebpfsentinel/auth/api-key)
ebpfsentinel-agent --host 10.0.0.4 firewall list
```

The credential travels as `Authorization: Bearer`, and the agent accepts an
API key, a JWT or an OIDC token in that header. See
[Authentication](../configuration/auth.md).

## Enterprise Agent Commands

> **Edition: Enterprise**

The enterprise agent carries the whole command line above under its own name:
every command on this page works against an enterprise agent, with the same
grammar, the same `-o table|json`, the same token resolution and the same exit
codes. The one difference is where a command looks by default: the enterprise
agent serves its whole API, open source routes included, on port `8444`, so
`--port` defaults to `8444` here (`--host`, `--port`, `EBPFSENTINEL_HOST` and
`EBPFSENTINEL_PORT` still apply). One open source command answers with a sentence
rather than a table, because this agent serves the same thing elsewhere:
`capture`, since it records traffic through
[network forensics](../features/enterprise/network-forensics.md) (`forensics captures`).
`ebpf uprobes` lists the open source SSL uprobes this agent runs beside its own
TLS probes, which `tls-probes` reports.

Given no subcommand it runs as the daemon. The commands below are the ones it
adds. `fingerprint`, `generate-request` and `import-activation` are meant to
run before the daemon has ever started; `content`, `sigma check` and
`dlp coverage` work on this machine's own content directory, rules and `/proc`
rather than through the API, `content` reaching the running agent instead when
it is given `--host`; `stop`, `license`, `tamper`, `attestation`, `airgap`,
`peers`, `addresses`, `config version`, `ml`, `ai-security`, `tls-intel`,
`tls-probes`, `l7-inspect`, `intel`, `file-watch`, `forensics`,
`investigations`, `tenants`, `rbac`, `federation`, `ha`, `analytics`,
`compliance`, `siem` and the enterprise verbs under `dlp`, `dns`, `responses`,
`alerts`, `audit`, `firewall`, `flows` and `host-rules` reach the running agent, and take
`--host` and `--port` after the domain like every command above.

The commands that reach the agent print its answer as it comes: a field per
line, a list of records as a table, a nested record indented under its name.
`-o json` prints the answer untouched, and a route the licence does not cover
answers with its refusal, which the command prints and exits `1` on.

```
ebpfsentinel-enterprise-agent [OPTIONS] [COMMAND]
```

### Enterprise Global Options

`-c, --config`, `-l, --log-level`, `--log-format`, `--token` and `-o, --output`
are the global options above. The configuration file defaults to
`config/ebpfsentinel.yaml` here, and a daemon logs JSON unless `--log-format text`
asks otherwise; `RUST_LOG`, when set, wins over `--log-level`. The three flags
below are read when the binary runs as the daemon, and a subcommand ignores them.

| Flag | Description | Default |
|------|-------------|---------|
| `--license <PATH>` | License key file. Also read from the `EBPFSENTINEL_LICENSE` environment variable. Absent here and in `enterprise.license_path`, the agent starts in open-source mode rather than refusing to start | From `enterprise.license_path` |
| `--bind-address <ADDR>` | Bind address of the enterprise API | `127.0.0.1` |
| `--enterprise-port <PORT>` | Port of the enterprise API | `8444` |
| `--config-trust <DIR>` | Signed mode: the directory of public keys (`*.pub`, PEM) the configuration must be signed by. Also read from the `EBPFSENTINEL_CONFIG_TRUST` environment variable. The agent then refuses to start, and a reload is refused, unless `<config>.sig` verifies; needs a licence that carries `signed-config`, in force or lapsed ([Critical controls](../features/enterprise/critical-controls.md#signed-configuration)) | Off |

### fingerprint

Print the machine fingerprint a license is bound to, and the three values it is
computed from.

| Flag | Description | Default |
|------|-------------|---------|
| `-f, --output-file <PATH>` | Also write the fingerprint and its components to a JSON file | Printed only |

```bash
ebpfsentinel-enterprise-agent fingerprint
```

```
Machine Fingerprint
===================
Machine ID:  8f14e45fceea167a5a36dedd4bea2543
CPU Brand:   Intel(R) Xeon(R) Gold 6338 CPU @ 2.00GHz
MAC Address: 52:54:00:12:34:56
Fingerprint: ca9240c0e28de9601b98e0f04b19f0d2...
```

When the host does not expose a component, `fingerprint` prints no hash: it
says machine binding is unavailable on this host, names each missing reading,
and exits 1 (`--json` answers `"fingerprint": null`, `"binding": "unavailable"`
and the `missing` list). A licence bound to a machine is refused on such a
host; use one that is not bound, or restore the missing reading.

The file `--output-file` writes is a report: it carries the fingerprint and its
components and no list of features, so it is **not** the file `ebpfsentinel-license
activate` reads. Use `generate-request` for that.

### generate-request

Write an activation request for a license that will be signed on another
machine. This is the file the air-gapped round trip carries out.

| Flag | Description | Default |
|------|-------------|---------|
| `--features <LIST>` | Features to ask for, comma separated (`advanced-dlp,ml-detection`) | Empty, which asks for a license carrying no feature |
| `-f, --output-file <PATH>` | Path of the request JSON | Required |

```bash
ebpfsentinel-enterprise-agent generate-request \
  --features advanced-dlp,ml-detection \
  --output-file request.json
```

The request carries the fingerprint, the agent version and the features asked
for. The vendor signs the terms it sold rather than the ones the file asks for,
so a feature nobody bought does not arrive by editing this file.

### dlp

The open source `dlp status`, `dlp patterns` and `dlp scope` work here as they
do above. The enterprise agent adds one verb beside them, which asks this
machine what its data-loss prevention actually reads.

```
ebpfsentinel-enterprise-agent dlp <status|patterns|scope|coverage>
```

### dlp coverage

What this machine's data-loss prevention actually reads, and what it does not.
It runs the scan here rather than asking a running agent, so it answers on a
host whose API is unreachable and it answers about the host you are logged
into.

| Flag | Description | Default |
|------|-------------|---------|
| `--json` | Print the report as JSON, the shape `/api/v1/enterprise/tls-probes/coverage` answers with | A table |

```bash
ebpfsentinel-enterprise-agent dlp coverage
```

```
DLP coverage
============
Surfaces read:  2 of 4 (50.0 percent)
Processes:      3 carrying TLS (1 covered, 1 partial, 1 not covered)
Kernel TLS:     inactive
Catalogue:      version 12 in force, 214 stripped builds covered

[not_covered] pid 2411 shop/checkout-7f9c
    NOT READ unknown_static   /usr/local/bin/envoy (not_in_catalogue)
             This build carries no symbol table, and the offset catalogue this agent holds has no entry for its build id.
             Send us this build id so the next catalogue carries it; an image rebuilt in-house is never in the catalogue, so for one of those terminate TLS in the kernel instead.
             build id 7f3c9a1b22d4
```

The share counts surfaces rather than processes, and reads "nothing on this
host speaks TLS" rather than nought percent where there is nothing to cover.
The `Catalogue` line says whether the signed offset catalogue for stripped
builds is in force, and why it was refused when it was. Every reason and every
remedy is explained in
[Enterprise DLP](../features/enterprise/dlp.md#what-this-host-actually-reads).

### import-activation

Validate a signed activation and install it.

| Flag | Description | Default |
|------|-------------|---------|
| `<ACTIVATION>` | Path of the activation key file received back | Required |
| `--install-path <PATH>` | Where to install the validated license | `/etc/ebpfsentinel/license.key` |

```bash
ebpfsentinel-enterprise-agent import-activation activation.key \
  --install-path /etc/ebpfsentinel/license.key
```

Nothing is installed before the file is validated: the envelope has to carry
three lines, both signatures have to verify against the keys built into the
binary, and the machine fingerprint and the size band have to cover this host.
A refusal names the four causes and exits non-zero, so a provisioning script
can gate on it. The parent directory is created when it is missing.

### uninstall

Take the agent's XDP, TC and cgroup hooks off this node, as the OSS
[`uninstall`](#uninstall) does: the link pins that keep them enforcing after the
agent stops go, and the map pins with them.

| Flag | Description | Default |
|------|-------------|---------|
| `--warden-sock <PATH>` | The warden holding the pins for a rootless agent | `$EBPFSENTINEL_WARDEN_SOCK` |

```bash
ebpfsentinel-enterprise-agent uninstall
```

### stop

Stop the running agent and keep it stopped; the units refuse `systemctl stop`
and restart the agent on any other exit. On an agent without
[tamper protection](../features/enterprise/tamper-protection.md) the command
takes a reason, which the agent records with the caller before it ends. A
tamper-protected agent takes a signed authorisation instead: it verifies it,
lifts the kernel's refusal for a minute and ends itself. Either way the agent
exits with status `79`, which its unit does not restart, and the run record
says whether the stop was signed. In a container the stop is armed instead,
and the container has to be stopped inside the window, sixty seconds for a
signed stop. `--reason` and `--authorisation` do not go
together: a signed stop carries its own reason. A refused stop exits `1` and
names the reason.

| Flag | Description | Default |
|------|-------------|---------|
| `--authorisation <PATH>` | The authorisation `ebpfsentinel-license stop-authorise` or the console wrote; required by a tamper-protected agent | none |
| `--reason <TEXT>` | Why, kept in the run record | none |
| `--host <ADDR>` | Address of the agent | `127.0.0.1` |
| `--port <PORT>` | Port of the enterprise API | `8444` |

The bearer token is the global `--token`, or `$EBPFSENTINEL_TOKEN`.

```bash
ebpfsentinel-enterprise-agent stop --reason "kernel upgrade"
ebpfsentinel-enterprise-agent stop --authorisation stop.auth
```

### content

Read, import or roll back the signed content the subscription delivers. It works
on the content directory from the configuration and reaches no portal: these are
what an operator does on the machine, and two of them are what an air-gapped
estate does instead of fetching. Given `--host`, the same verbs are asked of the
agent at that address instead, through `/api/v1/content/*`; `import --bundle`
then names a directory on the agent's machine.

```
ebpfsentinel-enterprise-agent content <status|import|rollback|pin|unpin> [--host <ADDR>] [--port <PORT>]
```

| Flag | Description | Default |
|------|-------------|---------|
| `--host <ADDR>` | Ask the agent at this address rather than work on this machine | This machine |
| `--port <PORT>` | Port of that agent's API (`EBPFSENTINEL_PORT`) | `8444` |

### content status

```bash
ebpfsentinel-enterprise-agent content status
```

```
Content
=======
Directory:      /var/lib/ebpfsentinel/content
Bundle version: 142
ids-rules: version 118 published 2026-10-18T22:14:00Z (1842 entries, rollback to 117)
dlp-patterns: version 64 published 2026-10-17T11:02:00Z (312 entries, rollback to 63)
```

### content import

| Flag | Description | Default |
|------|-------------|---------|
| `--bundle <PATH>` | The bundle directory, or the file the portal exported for an estate with no route out | Required |
| `--verify-only` | Verify the bundle and change nothing | Applies what it verifies |

```bash
ebpfsentinel-enterprise-agent content import \
  --bundle ebpfsentinel-content-142.json \
  --verify-only
```

Both signatures, the manifest and every file's digest and length are checked
before anything is written, and a refusal names what was wrong and exits
non-zero. A set this build is too old to read, or one that is not newer than
what is in force, is left alone rather than failing the import.

### content rollback

| Flag | Description | Default |
|------|-------------|---------|
| `--set <KIND>` | Which set, as `content status` names it | Required |

```bash
ebpfsentinel-enterprise-agent content rollback --set ids-rules
```

Puts one set back to the version it replaced, without a redeploy and without
touching the other four. There is one version kept per set, so a rollback is one
step back rather than a history. A pinned set stays pinned, at the version it
went back to.

### content pin

| Flag | Description | Default |
|------|-------------|---------|
| `--set <KIND>` | Which set, as `content status` names it | Required |

```bash
ebpfsentinel-enterprise-agent content pin --set ml-models
```

Holds one set at the version in force: every bundle, fetched or imported, leaves
it alone and reports it as skipped with the reason `pinned`. Refused when nothing
of that set is applied.

### content unpin

| Flag | Description | Default |
|------|-------------|---------|
| `--set <KIND>` | Which set, as `content status` names it | Required |

```bash
ebpfsentinel-enterprise-agent content unpin --set ml-models
```

Releases a pinned set, so the next bundle carrying a newer version applies.
Refused when the set is not pinned.

The whole round trip is walked in [Air-Gap Mode](../features/enterprise/airgap.md#license-activation-across-the-gap),
and the signing half of it, which runs `ebpfsentinel-license` on a connected
workstation, is documented in the [Enterprise License System](../features/enterprise/license.md).

### sigma

Compile Sigma rules exactly as the agent would, without starting it.

```
ebpfsentinel-enterprise-agent sigma check [PATH...]
```

### sigma check

| Flag | Description | Default |
|------|-------------|---------|
| `<PATHS>` | Rule files or directories | The paths of `enterprise.sigma.rules` in the configuration |
| `--json` | Print the totals and every source's refusals as JSON | Table |

```bash
ebpfsentinel-enterprise-agent sigma check /etc/ebpfsentinel/sigma
```

```
REFUSED  /etc/ebpfsentinel/sigma/proc.yml #0  6f5c3a9e-0000-4000-8000-000000000002  Image: names the process, which the connection classifier does not see
2 files, 2 rules: 1 compiled into 1 native rules, 1 refused
       1  refused by Image
```

Every refused rule is listed with its file, its document number, its `id`, the
field that stopped it and why. The command exits non-zero when a path cannot be
read or when the share of refused rules is above `max_refused_share` (`0.5`
when paths are given on the command line), which is exactly when the agent
would refuse to start on them. [Sigma Rules](../features/enterprise/sigma-rules.md)
lists every field the compiler takes and refuses.

### license

The licence the running agent is under (`GET /api/v1/license`): organisation,
features, issue and expiry dates, grace, the agent and core ceilings, the
machine fingerprint it is bound to and whether it is valid now. The table
leaves out the signed payload and both signatures; `-o json` carries them.

```bash
ebpfsentinel-enterprise-agent license status
ebpfsentinel-enterprise-agent -o json license --host 10.0.0.4 status
```

### tamper

Whether the agent is [tamper protected](../features/enterprise/tamper-protection.md)
(`GET /api/v1/agent/tamper`): the node it names, the last attempt the kernel
refused, the stop on record, and the issuers whose signed stop it accepts.

```bash
ebpfsentinel-enterprise-agent tamper status
```

### attestation

Hash the executable and every eBPF object in the program directory now, and look
each up in the signed release measurements (`GET /api/v1/attestation/runtime`).
The verdict says whether every artifact is one the release measured.

```bash
ebpfsentinel-enterprise-agent attestation runtime
```

`attestation quote`, `attestation enrolment` and `attestation activate-credential`
are the open-source ones, described [above](#attestation); the enterprise
binary serves them without a licence.

### airgap

[Air-gap](../features/enterprise/airgap.md) mode and the bundles carried in. The
bundle directory is a path on the agent's machine.

| Verb | Route | What it does |
|------|-------|--------------|
| `status` | `GET /api/v1/airgap/status` | Whether air-gap mode is on, the features it turned off, the outbound calls it refused |
| `bundles` | `GET /api/v1/airgap/bundles` | The bundles imported so far |
| `import <DIR>` | `POST /api/v1/airgap/import` | Verify a bundle and import it |
| `check-freshness <DIR> [--max-age-days N]` | `POST /api/v1/airgap/check-freshness` | Say whether a bundle is recent enough to import |

```bash
ebpfsentinel-enterprise-agent airgap check-freshness /media/usb/bundle --max-age-days 30
ebpfsentinel-enterprise-agent airgap import /media/usb/bundle
```

### peers

The addresses of the other nodes, as the console hands them to this one. The
node takes a list entire or refuses it entire and keeps the one it had; reading
it says which version is held and how old it is, which tells a node cut off from
the console from one that is current.

| Verb | Route | What it does |
|------|-------|--------------|
| `list` | `GET /api/v1/agent/remote-identities` | The list's version, its age, how many entries and conflicts |
| `set --file <PATH>` | `PUT /api/v1/agent/remote-identities` | Hand the node its peers from a JSON document carrying `version` and `entries` |

### addresses

This node's addresses and who holds each (`GET /api/v1/agent/addresses`).

```bash
ebpfsentinel-enterprise-agent addresses list
```

### config version

The enterprise agent adds one verb under the open source `config` domain: the
configuration hash in force, when it was last reloaded and whether a change
waits for the next reload (`GET /api/v1/agent/config/version`).

```bash
ebpfsentinel-enterprise-agent config version
```

### config sign

Sign a configuration file for [signed mode](../features/enterprise/critical-controls.md#signed-configuration),
writing `<config>.sig` beside it. Runs on the signing machine and asks no agent.

| Flag | Description | Default |
|------|-------------|---------|
| `--config <PATH>` | The configuration file to sign | Required |
| `--key <PATH>` | A PKCS#8 PEM private key, Ed25519 or ML-DSA-65; give one per key the agents trust | None |
| `--key-service` | Also sign with the key `enterprise.key_custody` names in the file being signed, through the key service that block names, and print its public key for the agents' trust directory | Off |

```bash
ebpfsentinel-enterprise-agent config sign --config /etc/ebpfsentinel/config.yaml \
  --key ed25519.pem --key ml-dsa-65.pem
```

### config verify

Check a configuration file against `<config>.sig` and a trust directory, as the
agent does at start and on every reload.

| Flag | Description | Default |
|------|-------------|---------|
| `--config <PATH>` | The configuration file to check | Required |
| `--trust <DIR>` | The directory of trusted public keys (`*.pub`, PEM) | Required |

```bash
ebpfsentinel-enterprise-agent config verify --config /etc/ebpfsentinel/config.yaml \
  --trust /etc/ebpfsentinel/config-trust
```

### tls module

The enterprise agent adds one verb under the open source `tls` domain: the
cryptographic module this build runs, whether it is the FIPS build in its
approved mode, the certificate covering it and what runs outside it
(`GET /api/v1/crypto/module`, [FIPS 140-3 module](../features/enterprise/critical-controls.md#fips-140-3-module)).

```bash
ebpfsentinel-enterprise-agent tls module
```

### changes

[Change approval and freeze windows](../features/enterprise/critical-controls.md#change-approval):
the writes held for a second person (`GET /api/v1/changes`), and the decisions
on them. The agent refuses an approval by the change's author.

| Command | Description |
|---------|-------------|
| `changes list [--status <STATUS>]` | The held changes, oldest first; `--status` keeps one state: `pending`, `applied`, `refused` or `expired` |
| `changes show <ID>` | One held change: what it proposes, who wrote it and who approved it |
| `changes approve <ID> [--reason <TEXT>]` | Approve; the change applies once it has every approval it needs |
| `changes refuse <ID> --reason <TEXT>` | Refuse, which discards it; the reason is kept in the audit trail |
| `changes freeze-windows` | The freeze windows, the one in force and the next to open |

```bash
ebpfsentinel-enterprise-agent changes list --status pending
ebpfsentinel-enterprise-agent changes approve 0193c0de-7a1e --reason "diff read against the ticket"
```

### ml

[Anomaly detection](../features/enterprise/ml-detection.md): what the detectors
run, what they flagged, the feedback given and the rules they suggest. Lists
that grow take `--limit`; alerts, anomalies and the domain generation scores
default to the latest 50.

| Verb | Route | What it does |
|------|-------|--------------|
| `status` | `GET /api/v1/enterprise/ml/status` | The pipeline: which detectors run and what they hold |
| `alerts [--limit N]` | `GET /api/v1/enterprise/ml/alerts` | Anomaly alerts with their ATT&CK technique |
| `anomalies [--limit N]` | `GET /api/v1/enterprise/ml/anomalies` | Recent anomalies |
| `beaconing` | `GET /api/v1/enterprise/ml/beaconing` | Sources suspected of beaconing |
| `heavy-hitters [--limit N]` | `GET /api/v1/enterprise/ml/heavy-hitters` | The heaviest talkers by bytes |
| `mass-encryption` | `GET /api/v1/enterprise/ml/mass-encryption` | The threshold learned for mass encryption and where it stands |
| `suggestions` | `GET /api/v1/enterprise/ml/suggestions` | Rules the detectors suggest |
| `approve <ID>` / `reject <ID>` | `POST /api/v1/enterprise/ml/suggestions/{id}/approve` / `reject` | Decide on a suggested rule |
| `feedback <ANOMALY> [--false-positive] [--comment TEXT]` | `POST /api/v1/enterprise/ml/feedback` | Say whether an anomaly was a true or a false positive |
| `feedback-stats` | `GET /api/v1/enterprise/ml/feedback/stats` | What the feedback adds up to |
| `training-data` | `GET /api/v1/enterprise/ml/training-data` | The training set the detectors built |
| `reload-model <PATH>` | `POST /api/v1/enterprise/ml/model/reload` | Swap the ONNX model for the one at this path on the agent's machine |
| `ewma-status` / `ewma-reset` / `cusum-reset` | `/api/v1/enterprise/ml/ewma/status`, `ewma/reset`, `cusum/reset` | The statistical detectors' state, and forgetting it |
| `rcf-status` | `GET /api/v1/enterprise/ml/rcf/status` | What the Random Cut Forest holds and what it refused |
| `rcf-scores [--limit N]` / `rcf-queue [--limit N]` | `GET /api/v1/enterprise/ml/rcf/scores` / `queue` | Recent scores; the alert queue ranked by calibrated score |
| `rcf-attribution <POINT> [--tenant T] [--workload W] [--window W] [--timestamp S]` | `GET /api/v1/enterprise/ml/rcf/attribution` | Which features made a point anomalous |
| `rcf-reject <GROUP>` | `POST /api/v1/enterprise/ml/rcf/groups/{id}/reject` | Dismiss a group of alerts raised together |

```bash
ebpfsentinel-enterprise-agent ml alerts --limit 10
ebpfsentinel-enterprise-agent ml feedback 0190f3c2 --false-positive --comment "backup window"
```

### ai-security

[AI traffic](../features/enterprise/ai-security.md): the providers recognised,
shadow AI, encrypted DNS, AI agent traffic and what leaves for an AI service.
A policy is read and replaced whole: `set-*` verbs take `--file` with the JSON
document the API document describes.

| Verb | Route | What it does |
|------|-------|--------------|
| `status` / `alerts` | `GET /api/v1/enterprise/ai-security/status` / `alerts` | What AI security watches and what it saw |
| `providers` | `GET /api/v1/enterprise/ai-security/providers` | The AI providers recognised |
| `add-provider <DOMAIN> --name N [--category C] [--wildcard]` | `POST /api/v1/enterprise/ai-security/providers` | Recognise one more provider |
| `delete-provider <ID>` | `DELETE /api/v1/enterprise/ai-security/providers/{id}` | Stop recognising a provider |
| `dlp-patterns` | `GET /api/v1/enterprise/ai-security/ai-dlp/patterns` | The DLP patterns applied to AI traffic |
| `add-dlp-pattern --id --name --regex --severity --data-type [--mode M] [--disabled]` | `POST /api/v1/enterprise/ai-security/ai-dlp/patterns` | Apply one more pattern |
| `delete-dlp-pattern <ID>` | `DELETE /api/v1/enterprise/ai-security/ai-dlp/patterns/{id}` | Remove a pattern |
| `shadow-ai`, `shadow-ai-policy`, `set-shadow-ai-policy` | `/api/v1/enterprise/ai-security/shadow-ai/detections`, `policy` | AI services no policy allows, and the policy |
| `encrypted-dns`, `encrypted-dns-policy`, `set-encrypted-dns-policy` | `/api/v1/enterprise/ai-security/encrypted-dns/detections`, `policy` | Encrypted DNS resolvers reached, and the policy |
| `agent-traffic`, `agent-traffic-policy`, `set-agent-traffic-policy` | `/api/v1/enterprise/ai-security/agent-traffic`, `policy` | Traffic from AI agents, and the policy |
| `exfiltration-sources`, `exfiltration-thresholds`, `set-exfiltration-thresholds` | `/api/v1/enterprise/ai-security/exfiltration/sources`, `thresholds` | The sources sending the most to AI services, and the volumes above which it is exfiltration |
| `replay --file <PATH>` | `POST /api/v1/enterprise/ai-security/events` | Hand the engine one recorded connection and print what it decided |

Categories: `general_purpose`, `code_assistant`, `image_generation`,
`model_hub`, `search_ai`, `custom`, `internal`. Modes: `monitor`, `block`,
`allow_list`.

### tls-intel

[TLS intelligence](../features/enterprise/tls-intelligence.md): fingerprints,
anomalies, the cryptographic policy and post-quantum readiness.

| Verb | Route | What it does |
|------|-------|--------------|
| `status` / `alerts` | `GET /api/v1/enterprise/tls-intelligence/status` / `alerts` | What TLS intelligence watches and what it saw |
| `anomalies` | `GET /api/v1/enterprise/tls-intelligence/anomalies` | Fingerprints rarely seen on this network |
| `anomaly-config` / `set-anomaly-config <THRESHOLD>` | `GET` / `PUT /api/v1/enterprise/tls-intelligence/anomalies/config` | The rarity threshold |
| `cipher-downgrades` | `GET /api/v1/enterprise/tls-intelligence/cipher-downgrades` | Recent cipher downgrades |
| `clusters` | `GET /api/v1/enterprise/tls-intelligence/clusters` | The fingerprint clusters |
| `crypto-policy` / `set-crypto-policy --file <PATH>` | `GET` / `PUT /api/v1/enterprise/tls-intelligence/crypto/policy` | The cryptographic policy |
| `crypto-violations` | `GET /api/v1/enterprise/tls-intelligence/crypto/violations` | Handshakes that broke it |
| `ml-status` | `GET /api/v1/enterprise/tls-intelligence/ml/status` | The TLS anomaly model |
| `peer-groups` | `GET /api/v1/enterprise/tls-intelligence/peer-groups/status` | The peer groups and their baselines |
| `pqc-connections` / `pqc-report` | `GET /api/v1/enterprise/tls-intelligence/pqc/connections` / `report` | The key exchange each connection agreed, and how much traffic is post-quantum ready |
| `session-anomalies` | `GET /api/v1/enterprise/tls-intelligence/session-anomalies` | Session resumption anomalies |
| `sni-mismatches` | `GET /api/v1/enterprise/tls-intelligence/sni-cert-mismatches` | The name asked and the certificate given disagreed |
| `threats` / `threat-matches` | `GET /api/v1/enterprise/tls-intelligence/threats` / `threats/matches` | Known-malicious fingerprints, and the handshakes that matched one |
| `add-threat --ja4 --name --source --reference --last-confirmed [--category C] [--confidence N]` | `POST /api/v1/enterprise/tls-intelligence/threats` | Add a fingerprint with where it comes from |
| `delete-threat <ID>` | `DELETE /api/v1/enterprise/tls-intelligence/threats/{id}` | Remove one |
| `replay --file <PATH>` | `POST /api/v1/enterprise/tls-intelligence/events` | Hand the engine one recorded handshake and print what it decided |

Threat categories: `c2`, `malware`, `exploit_tool`, `scanner`, `botnet`, `custom`.

### tls-probes

The TLS library probes: `status`, `coverage`, `plans`, `redirect` and
`warnings`, each `GET /api/v1/enterprise/tls-probes/<verb>`, say whether they
are attached, which processes and libraries they cover, the attach plan per
library, where statically linked TLS is redirected and what they could not
attach to.

### l7-inspect

The enterprise [L7 engine](../features/enterprise/l7-deep-inspection.md), with
[per-protocol policies](../features/enterprise/l7-per-protocol-policies.md). A protocol policy is read and replaced whole, for one
of `kafka`, `ldap`, `mongodb`, `redis`, `sql`, `ssh`.

| Verb | Route | What it does |
|------|-------|--------------|
| `patterns` | `GET /api/v1/enterprise/l7/patterns` | The inspection patterns |
| `add-pattern --id --name --regex --category --severity [--disabled]` | `POST /api/v1/enterprise/l7/patterns` | Add one |
| `load-patterns --file <PATH>` | `POST /api/v1/enterprise/l7/patterns/bulk` | Load many from a document carrying `patterns` |
| `delete-pattern <ID>` | `DELETE /api/v1/enterprise/l7/patterns/{id}` | Remove one |
| `blocks` / `blocks-ips` / `blocks-stix` | `GET /api/v1/enterprise/l7/blocks`, `blocks/ips`, `blocks/stix` | The sources blocked now; one address per line; as STIX 2.1 indicators |
| `enriched-alerts` / `matches` / `decisions` | `GET /api/v1/enterprise/l7/enriched-alerts`, `matches`, `policy/decisions` | Alerts with their L7 context, recent matches, recent policy decisions |
| `policy <PROTO>` / `set-policy <PROTO> --file <PATH>` | `GET` / `PUT /api/v1/enterprise/l7/policy/<proto>` | One protocol's policy |
| `rule-toggles` | `GET /api/v1/enterprise/l7/rule-toggles` | The rules and whether each is on |
| `set-rule-toggles <ID>...` | `PUT /api/v1/enterprise/l7/rule-toggles` | Turn on exactly these rules and off every other |
| `enable <ID>` / `disable <ID>` | `PATCH /api/v1/enterprise/l7/rule-toggles/{id}` | Turn one rule on or off |
| `analyze --file <PATH>` | `POST /api/v1/enterprise/l7/analyze` | Run one recorded payload through the engine |

```bash
ebpfsentinel-enterprise-agent l7-inspect blocks-ips > blocked.txt
ebpfsentinel-enterprise-agent l7-inspect set-policy redis --file redis-policy.json
```

### dlp and dns, enterprise verbs

The enterprise agent adds verbs under two open source domains. Under `dlp`, the
enterprise engine: `engine` (`GET /api/v1/enterprise/dlp/status`),
`engine-patterns` (`GET /api/v1/enterprise/dlp/patterns`),
`add-pattern --id --name --regex [--data-type] [--description] [--mode] [--severity]`
(`POST`), `delete-pattern <ID>` (`DELETE .../patterns/{id}`) and
`pattern-mode <ID> <MODE>` (`PATCH .../patterns/{id}/mode`). Under `dns`, domain
generation scoring: `dga-scores [--limit N]`, `dga <DOMAIN>`,
`allow <PATTERN>` and `unallow <PATTERN>` over
`/api/v1/enterprise/dns/dga-scores` and `/api/v1/enterprise/dns/allowlist`.

```bash
ebpfsentinel-enterprise-agent dlp pattern-mode internal-ids block
ebpfsentinel-enterprise-agent dns allow '*.cdn.example'
```

### intel

The [threat intelligence platforms](../features/enterprise/threat-intel-platforms.md) configured: `sources`
(`GET /api/v1/intel/sources`) says what each is doing, `indicators`
(`GET /api/v1/intel/indicators`) what the import put in front of the matchers.

### file-watch

`baselines` (`GET /api/v1/file-watch/baselines`): the fingerprint of every file
this node watches.

### responses, enterprise verbs

The open source `responses` verbs (`list`, `create`, `revoke`) keep working; the
enterprise agent adds [automated response](../features/enterprise/automated-response.md)
beside them.

| Verb | Route | What it answers |
|---|---|---|
| `automation` | `GET /api/v1/enterprise/response/status` | Whether automated response runs, what it holds, what it spent |
| `policies` | `GET /api/v1/enterprise/response/policies` | The policies |
| `add-policy --file <PATH>` / `delete-policy <ID>` | `POST` / `DELETE /api/v1/enterprise/response/policies` | Add a policy from its JSON document, remove one |
| `webhooks` | `GET /api/v1/enterprise/response/webhooks` | The SOAR webhooks, signing secrets masked |
| `add-webhook --file <PATH>` / `delete-webhook <ID>` | `POST` / `DELETE /api/v1/enterprise/response/webhooks` | Register a webhook from a file, so the secret is never on a command line; remove one |
| `approvals` | `GET /api/v1/enterprise/response/approvals` | Actions waiting for a person |
| `approve <ID>` / `refuse <ID>` | `POST .../approvals/{id}/approve`, `.../refuse` | Let one run, or refuse it |
| `trail [--policy] [--action] [--outcome] [--since-ns] [--limit N]` | `GET /api/v1/enterprise/response/audit` | What automated response did, dry runs included, 50 newest by default |

```bash
ebpfsentinel-enterprise-agent responses add-policy --file contain-scanner.json
ebpfsentinel-enterprise-agent responses approvals
ebpfsentinel-enterprise-agent responses approve 0193f2c4-7a1e-7c00-9d2a-5b1f00000001
```

### alerts and audit, by tenant

`alerts by-tenant [--tenant <ID>]` (`GET /api/v1/enterprise/alerts`) and
`audit by-tenant [--tenant <ID>]` (`GET /api/v1/enterprise/audit`) read alerts and
audit entries as one [tenant](../features/enterprise/multitenancy.md) sees them,
the caller's own tenant when none is named.

### forensics

[Network forensics](../features/enterprise/network-forensics.md): captures, the
contexts frozen around alerts, the mirror and timelines.

| Verb | Route | What it answers |
|---|---|---|
| `status` | `GET /api/v1/enterprise/forensics/status` | What forensics holds |
| `captures` / `capture <ID>` | `GET /api/v1/enterprise/forensics/captures`, `captures/{id}` | The captures taken, one capture |
| `download <ID> [--out <PATH>]` | `GET /api/v1/enterprise/forensics/captures/{id}/pcapng` | Write one capture as pcapng, to `<ID>.pcapng` here by default |
| `campaigns` | `GET /api/v1/enterprise/forensics/campaigns` | The attack campaigns forensics grouped |
| `freezes` / `freeze <ID>` / `delete-freeze <ID>` | `GET` / `DELETE /api/v1/enterprise/forensics/context-freezes` | The frozen contexts, one of them, discard one |
| `graph <ID> [--focus] [--max-nodes] [--max-depth]` | `GET .../context-freezes/{id}/graph` | The investigation graph of one frozen context |
| `mirror` / `mirror-start <IFACE>` / `mirror-stop` | `GET /api/v1/enterprise/forensics/mirror`, `POST .../start`, `.../stop` | Where traffic is mirrored; start or stop |
| `timeline <ALERT> [--before S] [--after S]` | `GET /api/v1/enterprise/forensics/timeline/{alert_id}` | What happened around one alert, 300 seconds each side by default |
| `flow-timeline --src --dst --src-port --dst-port [--protocol] --from-ns --to-ns` | `GET /api/v1/enterprise/forensics/timeline/flow` | What happened on one flow over a window |
| `events [--follow] [--severity-min] [--component] [--technique]` | `GET /api/v1/forensics/events/stream` | The forensic events the agent still holds, one JSON document per line; with `--follow`, every event as it happens until the agent ends the stream |

```bash
ebpfsentinel-enterprise-agent forensics download 0193f2c4-7a1e-7c00-9d2a-5b1f00000002 --out incident.pcapng
ebpfsentinel-enterprise-agent forensics events --follow --severity-min high | jq .
```

### investigations

Bounded reads of one workload, named by its cgroup v2 id, each with a fixed
cost: `list` (`GET /api/v1/investigations`), `show <ID>`,
`start --node <NODE> --cgroup-id <ID> --reading sockets|top-tcp|server-names|drops [--duration-secs N]`
(`POST /api/v1/investigations`; the node must be the one answering, and a
duration above the configured ceiling is refused) and `stop <ID>`
(`DELETE /api/v1/investigations/{id}`).

```bash
ebpfsentinel-enterprise-agent investigations start --node node-a --cgroup-id 4242 --reading top-tcp --duration-secs 60
```

### tenants

[Multi-tenancy](../features/enterprise/multitenancy.md): what each tenant holds,
its quota and whether it may act.

| Verb | Route | What it answers |
|---|---|---|
| `list` / `show <ID>` | `GET /api/v1/tenants`, `tenants/{id}` | The tenants, one tenant |
| `attribution` | `GET /api/v1/tenants/attribution` | Which tenant each interface, namespace, subnet and VLAN belongs to |
| `metrics` | `GET /api/v1/tenants/metrics` | Per-tenant counters, printed in the Prometheus text exposition |
| `quota <ID>` | `GET /api/v1/tenants/{id}/quota` | A tenant's quota and what it uses |
| `set-quota <ID> [--max-rules] [--max-patterns] [--max-alert-rate] [--max-ratelimit-rules] [--max-qos-pipes]` | `PUT /api/v1/tenants/{id}/quota` | Change the limits given, leave the others |
| `check-quota <ID> <RESOURCE> <COUNT>` | `POST /api/v1/tenants/{id}/quota/check` | Whether consuming that many units would exceed the quota |
| `create --file <PATH>` | `POST /api/v1/enterprise/tenants` | Create a tenant from its JSON document |
| `activate <ID>` / `suspend <ID>` | `POST .../tenants/{id}/activate`, `.../suspend` | Let a tenant act again, or stop it while keeping what it holds |

```bash
ebpfsentinel-enterprise-agent tenants set-quota acme --max-rules 500 --max-alert-rate 200
```

### rbac

[Advanced RBAC](../features/enterprise/advanced-rbac.md): roles, what each
grants, and who holds them.

| Verb | Route | What it answers |
|---|---|---|
| `roles` / `role <ID>` | `GET /api/v1/rbac/roles`, `roles/{id}` | The roles, one role |
| `grants <ID>` | `GET /api/v1/rbac/roles/{id}/effective-grants` | What a role may do once its parents are folded in |
| `add-role --file` / `set-role <ID> --file` / `delete-role <ID>` | `POST` / `PUT` / `DELETE /api/v1/rbac/roles` | Add, replace or remove one role |
| `set-roles --file` / `reload --file` | `PUT /api/v1/rbac/roles`, `POST .../roles/reload` | Replace every role at once, taken entire or refused entire |
| `assignments <SUBJECT>` | `GET /api/v1/rbac/assignments/{subject}` | The roles a user, group or token holds |
| `assign <SUBJECT> <ROLE>` / `unassign <SUBJECT> <ROLE>` | `POST /api/v1/rbac/assignments`, `DELETE .../{subject}/{role_id}` | Give or take a role |
| `check --role --domain --permission [--resource]` | `POST /api/v1/rbac/check` | Whether a role may do one thing |
| `filter --role --domain <IDS>...` | `POST /api/v1/rbac/filter` | Of the resources given, the ones a role may read |

```bash
ebpfsentinel-enterprise-agent rbac assign alice soc-analyst
ebpfsentinel-enterprise-agent rbac check --role soc-analyst --domain firewall --permission write
```

### federation

[Multi-cluster federation](../features/enterprise/multicluster.md), from the
management cluster. The routes the clusters call on each other (heartbeats,
forwarded alerts, a policy applied on a member, a signed estate stop) carry no
command: nobody at a shell is their caller.

| Verb | Route | What it answers |
|---|---|---|
| `status` / `overview` | `GET /api/v1/federation/status`, `overview` | Whether this cluster federates and as what; the estate at a glance |
| `clusters` / `cluster <ID>` | `GET /api/v1/federation/clusters`, `clusters/{id}` | The members, one member |
| `register --name --endpoint --fingerprint --agent-version` / `unregister <ID>` | `POST` / `DELETE /api/v1/federation/clusters` | Register a member, remove one |
| `alerts [--cluster] [--severity] [--component] [--limit]` | `GET /api/v1/federation/alerts` | Alerts gathered from the members |
| `follow [--cluster] [--severity] [--component]` | `GET /api/v1/federation/alerts/stream` | The same, live, one JSON document per line |
| `history [--limit]` | `GET /api/v1/federation/policies/history` | The policies pushed and how each member took them |
| `push --file <PATH> [--dry-run]` | `POST /api/v1/federation/policies/push` | Push a policy; with `--dry-run` every member validates it without applying it |
| `verdicts` | `GET /api/v1/federation/estate/verdicts` | Writers seen on several members |
| `estate-response` / `promote-estate-response --seen-since-ms` | `GET /api/v1/federation/estate/response`, `POST .../promote` | The estate response and its shadow reading; put it in force on the reading weighed |

```bash
ebpfsentinel-enterprise-agent federation push --file block-c2.json --dry-run
ebpfsentinel-enterprise-agent federation follow --severity critical
```

### ha

[High availability](../features/enterprise/high-availability.md): `status`,
`health`, `interfaces`, `peers` and `replication` (`GET /api/v1/ha/...`) read the
pair; `failover` (`POST /api/v1/ha/failover`) steps this node down so its peer
takes over.

### analytics

[Analytics](../features/enterprise/analytics.md) over the alerts and flows kept.
A window is `--period 24h|7d|30d` back from now, 24 hours by default, or
`--start-ms` and `--end-ms`.

| Verb | Route | What it answers |
|---|---|---|
| `status` | `GET /api/v1/analytics/status` | What analytics holds and how far back |
| `alerts [WINDOW]` / `ioc [WINDOW]` | `GET /api/v1/analytics/alerts`, `ioc` | Alerts by severity and component; indicator matches |
| `flows [WINDOW] [--src] [--dst] [--src-port] [--dst-port] [--protocol] [--severity] [--component] [--limit] [--offset] [--sort-order]` | `GET /api/v1/analytics/flows` | Search the flows kept, 100 at a time by default |
| `top-talkers [WINDOW] [--limit N]` | `GET /api/v1/analytics/top-talkers` | The addresses that moved the most |
| `trends [--period] [--format json\|csv\|text]` | `GET /api/v1/analytics/trends`, `trends/csv`, `trends/text` | How alerts and traffic moved; CSV and text are printed as they come |
| `history` | `GET /api/v1/analytics/trends/history` | The trends kept from earlier periods |

```bash
ebpfsentinel-enterprise-agent analytics top-talkers --period 7d --limit 20
ebpfsentinel-enterprise-agent analytics trends --format csv > trends.csv
```

### compliance

[Compliance reports](../features/enterprise/compliance-reports.md) and the
cryptographic inventory.

| Verb | Route | What it answers |
|---|---|---|
| `reports` / `report <ID>` | `GET /api/v1/compliance/reports`, `reports/{id}` | The reports generated, one report |
| `generate --framework <F> --from-ms --to-ms [--format json\|csv\|pdf]` | `POST /api/v1/compliance/reports` | Generate a report over a period; `F` is one of `pci_dss4`, `hipaa`, `gdpr_art32`, `soc2`, `nis2`, `dora`, `sec_num_cloud`, `hds` |
| `export <ID> --format csv\|text\|pdf [--out <PATH>]` | `GET .../reports/{id}/csv`, `text`, `pdf` | CSV and text are printed; a PDF is written to `<ID>.pdf` here by default |
| `segmentation --file <PATH>` | `POST /api/v1/compliance/segmentation/validate` | A segmentation policy checked against the flows observed |
| `crypto` | `GET /api/v1/compliance/crypto/report` | The cryptography observed against the policy |
| `cbom` | `GET /api/v1/compliance/crypto/cbom` | The cryptographic bill of materials, CycloneDX 1.6 JSON as it came |

```bash
ebpfsentinel-enterprise-agent compliance generate --framework nis2 --from-ms 1767225600000 --to-ms 1769904000000 --format pdf
ebpfsentinel-enterprise-agent compliance export 0193f2c4-7a1e-7c00-9d2a-5b1f00000003 --format pdf --out nis2-january.pdf
```

### siem

[SIEM integration](../features/enterprise/siem-integration.md): `status`
(`GET /api/v1/siem/status`) shows each exporter, where it sends, what it sent and
dropped; `retro-scan --ip <ADDR>... [--threat-type] [--feed]`
(`POST /api/v1/siem/retro-ioc-scan`) looks for those addresses in the events
still buffered.

### firewall, flows and host-rules, enterprise verbs

The open source verbs under these domains keep working; the enterprise agent
adds beside them:

| Verb | Route | What it answers |
|---|---|---|
| `firewall tiers` | `GET /api/v1/firewall/tiers` | The rule tiers, in the order they are decided |
| `firewall workload-peers` | `GET /api/v1/firewall/workload/peers` | The peers each workload rule resolved to |
| `firewall promote-shadow <ID> --counting-since-ns` | `POST /api/v1/firewall/shadow/{id}/promote` | Put a shadow rule in force on the counts weighed |
| `flows graph [--max-nodes] [--min-bytes] [--protocol] [--connections]` | `GET /api/v1/flows/graph` | Who talks to whom, built from connection tracking |
| `flows reachability` / `reachability-report --workload` | `GET /api/v1/flows/reachability`, `reachability/report` | What each workload reaches; one workload against its SBOM and scanner reports ([reachable vulnerabilities](../features/enterprise/reachable-vulnerabilities.md)) |
| `flows set-sbom --workload --file` / `delete-sbom --workload` | `PUT` / `DELETE /api/v1/flows/reachability/sbom` | Keep or forget a workload's SBOM |
| `flows scanner-reports` / `add-scanner-report --name --file` / `delete-scanner-report --name` | `GET` / `PUT` / `DELETE /api/v1/flows/reachability/scanner-reports` | The scanner reports held; keep or forget one |
| `flows scanner-report --name` / `scanner-evidence --name` | `GET .../scanner-reports/report`, `.../evidence` | One report against what runs and is reached; the evidence behind its verdicts |
| `flows mitigations` | `GET /api/v1/vulnerabilities/mitigations` | The mitigations the scanner reports call for here, and the mode and shadow reading of each of their rules ([exploit mitigations](../features/enterprise/exploit-mitigations.md)) |
| `host-rules promote <ID> --shadow-since-ns` | `POST /api/v1/host-rules/{id}/promote` | Put a host rule in force on the shadow verdicts weighed |
| `host-rules promote-write-refusal --counting-since-ns` | `POST /api/v1/host-rules/write-refusal/promote` | Put the write refusal in force on the counts weighed |

```bash
ebpfsentinel-enterprise-agent flows set-sbom --workload payments/api --file sbom.cdx.json
ebpfsentinel-enterprise-agent flows reachability-report --workload payments/api
```
