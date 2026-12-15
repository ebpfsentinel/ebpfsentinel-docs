# L7 Firewall

> **Edition: OSS (13 built-in protocols) + Enterprise (4 extended protocols with rules, 3 more named, licence feature `extended-l7-protocols`)** | **Enforcement: first segment refused before the server in the datapath (`tc-ids`) where the rule compiles, otherwise userspace verdict and connection dropped after the request**

## Overview

The L7 firewall provides application-layer filtering with protocol-aware rules. The OSS edition ships detection and parsing for HTTP, TLS/SNI, gRPC, SMTP, FTP, SMB, SSH, Redis, MySQL, PostgreSQL, DNS-over-TCP, IMAP, and POP3. The Enterprise edition, under the licence feature `extended-l7-protocols`, plugs MQTT, AMQP 0-9-1, NATS, and Cassandra CQL detection and rules on their parsed fields into the same dispatcher via a pluggable `L7ExtendedParser` port. Rules are evaluated in priority order (first-match-wins) against parsed protocol fields.

## How It Works

A rule is judged in one of two places, and `ebpfsentinel-agent l7 list`
says which for each rule in its `enforced_at` column (`GET /api/v1/firewall/l7-rules`
carries the same field):

- **`before_server`**: the `tc-ids` classifier reads the first segment of
  the connection itself and refuses a matching request before the server
  receives a byte of it.
- **`after_request`**: the classifier copies the payload of every TCP
  segment on a port listed in `l7.ports` to the agent, which decides in
  userspace (protocol detection, field extraction, rule evaluation in
  priority order) and refuses the rest of the connection.

A rule marked `before_server` is still judged by the agent on every
connection the classifier let through: the field says where a refusal
**can** happen first, the counters below say where each one did.

### What is refused before the server

On every reload the agent compiles the rules, in priority order, into an
ordered list the classifier walks on the first segment carrying data of a
connection whose opening SYN it saw. The kernel's first match is the agent's
first match: allow and log rules are compiled too, so an allow above a deny
holds in the kernel as it does in the agent. Compilation stops at the first
rule the kernel cannot judge exactly as the agent would; that rule and every
rule below it are `after_request`.

| A rule compiles when it names | And stops the list when it names |
|---|---|
| `http` with a `method`, a `path_pattern` (matched as a prefix of the path, up to 128 bytes), a `host_pattern` | a `content_type` |
| `tls` with an `sni_pattern` | a host or SNI given as a regex (`~...`) |
| `src_ip`, `dst_ip` (v4 or v6 CIDR), `dst_port` | an alias or a country code |

An `allow` or `log` rule compiles only when the kernel's match is exactly
the agent's: no `path_pattern`, and a host that is exact or `*.example.com`.
A rule on another protocol never matches a segment the classifier judged,
so it neither compiles nor stops the list. At most 64 rules are compiled.
Rules of `enterprise.extended_l7` are always `after_request`.

Both places match the bytes as the client sent them: neither the classifier
nor the agent percent-decodes or normalises a path, so a rule on `/admin`
matches neither `/%61dmin` nor `//admin`, before the server or after the
request. A path rule refuses the spelling it names; the server's own
decoding is what decides which resource that spelling reaches.

On a match, the classifier:

1. writes both directions of the connection into its table of refused
   connections, so a retransmission is dropped as well;
2. sends a TCP reset to the client and another to the server, built from
   the refused segment itself, so the client sees the connection refused at
   once and the server drops its half without reading the request;
3. reports the verdict, and the agent raises the alert and writes the audit
   entry (`Drop`) with the outcome `refused_before_server`, which the alert
   carries as its `mitigation_status`.

The resets share one per-source budget with the firewall's `reject` action
(a burst of 20, then one every 50 ms). Past it the segment is dropped without
a reset and `ebpfsentinel_l7_edge_rst_rate_limited_total` counts it: the
request is still refused, only the answer is withheld.

The classifier never guesses. When it cannot read what a remaining rule
needs, it lets the segment through (fail-open) and the agent judges the
connection after the request, as below. Each reason has its own counter,
`ebpfsentinel_l7_edge_unread_total{reason=...}`:

| Reason | The segment |
|---|---|
| `segmented` | ends before the request line, the `Host` line or the SNI extension does |
| `too_long` | carries a `Host` or SNI longer than 128 bytes |
| `non_ascii` | carries a `Host` or SNI byte outside ASCII |
| `not_http1_tls` | is neither an HTTP/1.x request nor a TLS ClientHello: HTTP/2 and gRPC, the other protocols |

A request without `Host`, or a ClientHello without SNI, is not unread: the
host is absent for the agent too, so a host rule does not match it.
Only the first segment carrying data is judged, once: a later request on
the same connection, a connection whose SYN the classifier did not see,
and a SYN carrying data (TCP Fast Open) go to the agent.
The kernel classifier is a fast path, not the boundary: a later request on
the same connection is judged by the agent once it has reached the server,
and is refused after it.
`ebpfsentinel_l7_edge_verdicts_total{verdict=...}` counts what the
classifier decided: `refused`, `allowed`, `logged`, `unmatched` (no rule
matched) and `unread`.

Reading the first segment adds about 0.6 to 1.1 microseconds of kernel time
to that one segment with 64 rules none of which matches, the costliest walk;
later segments of the flow skip it. The figures and how they were taken are
in the agent repository's
[benchmark results](https://github.com/ebpfsentinel/ebpfsentinel/blob/main/tests/perf/BENCHMARK-RESULTS.md#what-reading-the-first-segment-costs).

### What is refused after the request

For a rule marked `after_request`, and for every connection the classifier
did not judge, a `deny` (or `reject`, which behaves the same) writes both
directions of the connection into the classifier's table of refused
connections. From then on `tc-ids` drops every packet of that connection,
on ingress and on egress, and marks its conntrack entry dying; each dropped
packet counts on
`ebpfsentinel_packets_total{interface="IDS_METRICS",action="l7_flow_dropped"}`.
The audit entry reads `Drop`, the alert carries `refused_after_request`, and
`ebpfsentinel_l7_flow_refusals_total{outcome="refused"}` counts the verdict.

What it does not block, by construction:

- **The request that matched.** The rule reads a copy of a segment that has
  already been forwarded, so the server receives the matching request. What
  is blocked is everything on that connection once the agent has written the
  verdict: an answer the server sends before that moment can still reach the
  client, anything later is dropped, and the client sees the connection
  stall, then time out. A request that must never reach the server needs a
  rule the list above compiles, or belongs to the L3/L4 firewall or the IPS.
- **Another connection.** The refusal is per connection. A client that opens
  a new one is judged again on its first request. A new connection reusing
  the same addresses and source port within the refusal's ten minutes is
  refused too, its SYN dropped: the server may still hold the refused one
  open. A refusal lasts ten minutes from
  the verdict, and the table holds 16384 refused connections, the least
  recently used going first.
- **UDP.** Only TCP connections are refused.

When the classifier is not loaded (its load failed, or it was detached at
runtime), nothing is refused before the server and a `deny` cannot be
enforced after the request either: the audit entry reads `Alert` with
`not enforced` and the reason, and `ebpfsentinel_l7_flow_refusals_total{outcome="not_enforced"}`
counts it, so a refusal is never reported that did not happen. With
`l7.enabled`, the classifier is attached on egress as well as ingress, since
the answer of a refused connection leaves through egress.

Both places are asserted end to end. Integration suite 172
(`172-l7-refused-before-the-server.bats`) sends a denied HTTP request and a
denied ClientHello and checks the server never reads them, the client gets a
reset, and the counters move; that an allowed request is answered; that a
denied request split over two segments reaches the server and is refused
after the request; and that a cleartext HTTP/2 preface is counted unread. Suite 29
(`29-ebpf-l7-scenarios.bats`) checks that after a denied gRPC call, which is
judged after the request, a server that answers a moment later reaches no
one, the connection carries nothing more, the `l7_flow_dropped` slot grows,
and an allowed request on a new connection is answered.

### HTTP/2 and gRPC

A cleartext HTTP/2 connection is read from its first segment, the one that
carries the client preface. Every HEADERS and CONTINUATION frame the client
sends is decoded with HPACK (RFC 7541), Huffman-coded strings and dynamic
table references included, so the `:path`, `:method` and `:authority` a rule
reads are those the server reads, on every request of the connection, not
only the first. A request whose `content-type` starts with `application/grpc`
and whose path is `/package.Service/Method` is matched by `grpc` rules; any
other HTTP/2 request is matched by `http` rules.

The reader knows from each segment's TCP sequence number and length on the
wire which bytes it did not see. Missing bytes inside a DATA frame cost
nothing; missing bytes in a frame header or a header block leave the HPACK
table unknown, and the connection is no longer read. Each such connection
counts once on `ebpfsentinel_l7_http2_unread_total` by reason, and its later
requests are not judged. A connection opened before the agent started is not
read, and gRPC over TLS is invisible to the L7 firewall, as is any payload
inside TLS. These behaviours are covered by the decoder's tests on captures
curl (nghttp2) wrote, in `crates/domain/src/l7/http2/tests.rs`.

### Supported Protocols - OSS

| Protocol | Detection | Matchable Fields |
|----------|-----------|-----------------|
| **HTTP/1.1** | Request-line methods | Method, path, host, headers, user-agent |
| **HTTP/2 cleartext (gRPC)** | Connection preface `PRI * HTTP/2.0`, then every frame of the connection | gRPC service and method; method, path, authority, content type and headers of other requests (HPACK decoded) |
| **TLS** | Handshake content type `0x16` | SNI, JA4, ALPN, supported groups |
| **SMTP** | Banner + EHLO/HELO/MAIL/RCPT/DATA/QUIT/RSET/NOOP/VRFY/EXPN | Command |
| **FTP** | USER/PASS/LIST/RETR/… commands or `220` banner mentioning FTP | Command |
| **SMB** | NetBIOS header + `\xffSMB` / `\xfeSMB` / `\xfdSMB` magic | Command, SMB1 vs SMB2 flag; behind the SMB 3 transform header (`\xfdSMB`) the message is encrypted, so it is known to be SMB and carries no command, and a rule naming an `smb_command` never matches it |
| **SSH** | Banner prefix `SSH-` | Software banner substring (`OpenSSH_9.6`, …) |
| **Redis** | RESP array `*N\r\n$L\r\n…` | Command verb + first key |
| **MySQL** | 3-byte LE length + known `COM_*` command byte | Command byte, SQL query text (COM_QUERY) |
| **PostgreSQL** | `Q` Simple Query or StartupMessage v3.0 | Message type, SQL query text |
| **DNS-over-TCP** | 2-byte length prefix + DNS header | First QNAME, question/answer counts, is_response |
| **IMAP** | Tagged commands (LOGIN/SELECT/LIST/FETCH/…) or untagged `* OK`/`* BAD` | Command verb |
| **POP3** | Server `+OK` / `-ERR` response (client commands collide with FTP; use port 110/995 to disambiguate) | Command verb |

### Supported Protocols - Enterprise (extension port)

An Enterprise agent whose licence carries `extended-l7-protocols` registers an `L7ExtendedParser` on the dispatcher at startup. It is consulted when the built-in detector returns `Unknown`, so it never shadows an OSS protocol. Without that licence feature, and on an OSS agent, nothing is registered: the four protocols below are neither named nor matched.

The same parser also names Kafka (a request frame whose size, API key and client id are plausible), MongoDB (an `OP_MSG` or `OP_QUERY` header) and LDAP v3 (a BER message carrying a known protocol operation) on the flow it reads them on. No rule reads them: a rule naming `kafka`, `mongodb` or `ldap` is refused at load.

| Protocol | Detection | Parsed fields |
|----------|-----------|---------------|
| **MQTT** (v3.1.1 / v5) | CONNECT packet with literal `MQTT` or `MQIsdp` protocol name; later packets of a connection already seen to speak MQTT | Packet type, remaining length, client id (CONNECT), topic (PUBLISH) |
| **AMQP 0-9-1** | 8-byte literal `AMQP\x00\x00\x09\x01` header | Major / minor / revision |
| **NATS** | Line-prefixed verb (CONNECT / INFO / PUB / HPUB / SUB / UNSUB / MSG / HMSG / PING / PONG / +OK / -ERR) | Command verb, first subject |
| **Cassandra CQL v3/v4/v5** | 9-byte frame header with version 0x03-0x05 and opcode at most 0x10 | Version, opcode, stream, body length, CQL query text and the keyspace it names (QUERY, PREPARE) |

A NATS `CONNECT` line is recognised by the built-in HTTP detection first, so a rule on the `CONNECT` verb does not match; every other verb does.

#### Rules on the extended protocols

The rules live in the enterprise section, `enterprise.extended_l7`, and are written the way an `l7.rules` entry is: an `id`, a `priority` (at least 1, lowest first, first match wins), an `action` (`allow`, `deny`, `log` or `reject`), a `protocol`, the fields that protocol is matched on, and optional `src_ip`, `dst_ip` (address or CIDR), `dst_port` (a port or a range) and `enabled`. Every field a rule sets must agree for the rule to match; a field left out matches anything.

| Protocol | Field | Matches |
|----------|-------|---------|
| `mqtt` | `packet_type` | The control packet, by its name in the specification: `connect`, `connack`, `publish`, `puback`, `pubrec`, `pubrel`, `pubcomp`, `subscribe`, `suback`, `unsubscribe`, `unsuback`, `pingreq`, `pingresp`, `disconnect`, `auth` |
| `mqtt` | `client_id` | Substring of the client id. The id is sent only in `CONNECT`, so the agent remembers it for the rest of the connection and a rule naming both a client and a topic matches the later `PUBLISH` |
| `mqtt` | `topic` | Substring of the topic a `PUBLISH` names |
| `amqp` | `version` | Protocol version from the header, such as `0.9.1`; written without a revision (`0.9`), it matches any revision |
| `nats` | `verb` | The whole verb, one of the verbs listed above |
| `nats` | `subject` | Substring of the first subject |
| `cassandra` | `opcode` | The frame opcode by name: `error`, `startup`, `ready`, `authenticate`, `options`, `supported`, `query`, `result`, `prepare`, `execute`, `register`, `event`, `batch`, `auth_challenge`, `auth_response`, `auth_success` |
| `cassandra` | `keyspace` | The whole keyspace name a statement names (`USE`, `KEYSPACE`, or the qualifier of `keyspace.table` after `FROM`, `INTO`, `UPDATE`, `TABLE` or `TRUNCATE`). A session that ran `USE` keeps that keyspace for its unqualified statements |

Patterns are case-insensitive substrings, as everywhere else in the L7 rules. They are not the protocols' own wildcards: an MQTT `+` or `#` and a NATS `*` or `>` are compared as the literal character, so `topic: "plant/+/temp"` matches only a topic that contains those exact characters. To cover every line of a plant, write the part all of them share (`topic: "plant/"`) and narrow with a second field. Verbs and keyspaces are compared whole, ignoring case; packet types and opcodes by name, ignoring case.

```yaml
l7:
  enabled: true
  # The extended protocols are read from the same payloads as the built-in
  # ones, so their ports belong in this list.
  ports: [1883, 5672, 4222, 9042]

enterprise:
  extended_l7:
    enabled: true             # default; false keeps the four parsers off
    rules:
      - id: mqtt-firmware-push
        priority: 10
        action: deny
        protocol: mqtt
        packet_type: publish
        client_id: "sensor-"
        topic: "/firmware/"
      - id: amqp-legacy-version
        priority: 20
        action: log
        protocol: amqp
        version: "0.9.1"
      - id: nats-secrets-subscribe
        priority: 30
        action: deny
        protocol: nats
        verb: SUB
        subject: "$KV.secrets"
        dst_port: 4222
      - id: cql-billing-batch
        priority: 40
        action: deny
        protocol: cassandra
        opcode: batch
        keyspace: billing
        src_ip: 10.0.0.0/8
```

A match is handled the way any L7 rule match is: logged, audited, and for `deny` and `reject` the connection is [refused in the datapath](#what-is-refused-after-the-request) and an alert is raised. A built-in L7 rule that matched the same payload decides first; the extended rules are consulted when none did.

The section is refused at startup, and the agent does not start, when:

- it holds more than 4096 rules;
- a rule sets a field of another protocol (an MQTT rule with `subject`, say), rather than that field being ignored;
- a `protocol`, `packet_type`, `verb`, `opcode` or `action` is not a known name, the message listing the names that are;
- a `version` is not a version such as `0.9.1` or `1.0`, an address or range does not parse, or a port range is inverted;
- a pattern or name is empty, a priority is 0, or two rules share an id.

Rules are read at startup only. A configuration reload does not re-read `enterprise.extended_l7`; restart the agent to apply a change. A licence that lacks `extended-l7-protocols` mounts nothing, and the agent logs a warning when the section carries rules it will not apply. The licence is read for the parsers at startup too, like every enterprise router: a renewed key that adds `extended-l7-protocols` mounts them at the next restart, and a key that expires or is revoked while the agent runs leaves them parsing and enforcing, since the [datapath keeps running](enterprise/license.md#graceful-degradation) through a licence event.

### GeoIP Country Matching

L7 rules support `src_country_codes` and `dst_country_codes` fields for geographic filtering. Source and destination IPs are resolved to country codes via GeoIP at evaluation time:

```yaml
l7:
  rules:
    # Refuse HTTP connections from sanctioned countries
    - id: deny-http-sanctioned
      priority: 5
      action: deny
      protocol: http
      src_country_codes: [KP, IR, SY]

    # Refuse TLS connections to destinations in high-risk countries
    - id: deny-tls-high-risk-dst
      priority: 6
      action: deny
      protocol: tls
      dst_country_codes: [KP, SY, CU]
```

## Configuration

```yaml
l7:
  enabled: true
  # A payload is inspected only when one end of the conversation uses a
  # listed port. The agent refuses to start on an enabled section with an
  # empty list, since no rule below could ever be evaluated.
  ports: [80, 443, 445]
  rules:
    - id: deny-admin-panel
      priority: 10
      action: deny
      protocol: http
      path: "/admin"
    - id: deny-sensitive-api
      priority: 20
      action: deny
      protocol: http
      path: "/api/internal/.*"
    - id: allow-grpc-health
      priority: 30
      action: allow
      protocol: grpc
      service: "grpc.health.v1.Health"
      grpc_method: "Check"
    - id: deny-legacy-smb1
      priority: 40
      action: deny
      protocol: smb
      is_smb2: false
    - id: restrict-tls-sni
      priority: 50
      action: deny
      protocol: tls
      sni: "*.malware-domain.com"

    # Refuse SSH connections from an outdated client build
    - id: deny-old-openssh
      priority: 60
      action: deny
      protocol: ssh
      service: "OpenSSH_5"

    # Alert on Redis FLUSHALL commands
    - id: alert-redis-flushall
      priority: 70
      action: log
      protocol: redis
      command: "FLUSHALL"

    # Alert on MySQL DROP TABLE statements
    - id: alert-mysql-drop
      priority: 80
      action: log
      protocol: mysql
      path: "DROP TABLE"

    # Log PostgreSQL SELECT statements
    - id: alert-postgres-select
      priority: 81
      action: log
      protocol: postgres
      path: "SELECT"

    # Alert on DNS-over-TCP lookups for a specific domain
    - id: alert-dns-tcp-suspicious
      priority: 90
      action: log
      protocol: dns-tcp
      host: "suspicious.example.com"

    # Refuse an IMAP connection that sends LOGIN from an untrusted subnet
    - id: deny-imap-login
      priority: 95
      action: deny
      protocol: imap
      command: "LOGIN"
      src_ip: "10.0.0.0/8"

    # Alert on POP3 errors (account scanning)
    - id: alert-pop3-err
      priority: 96
      action: log
      protocol: pop3
      command: "-ERR"
```

### Matcher field mapping

Every L7 protocol reuses a fixed set of YAML fields on the rule - the
field interpretation depends on the `protocol` string:

| Protocol | `command` | `path` (substring) | `host` | `service` | `method` | `smb_command` |
|----------|-----------|--------------------|--------|-----------|----------|---------------|
| http | - | request path | Host header | - | HTTP method | - |
| tls | - | - | SNI | - | - | - |
| grpc | - | - | - | service | gRPC method | - |
| smtp / ftp / imap / pop3 | command verb | - | - | - | - | - |
| smb | - | - | - | - | - | SMB command id |
| ssh | - | - | - | software banner substring | - | - |
| redis | command verb | key substring | - | - | - | - |
| mysql | - | SQL substring | - | - | - | command byte override |
| postgres | message type byte | SQL substring | - | - | - | - |
| dns-tcp | - | - | QNAME substring | - | - | - |

### Header selectors

Beside the protocol matcher, a rule narrows on the packet header. Every field
here is optional and an omitted one matches anything:

| Field | Match logic |
|-------|-------------|
| `src_ip` | CIDR containing the source address |
| `dst_ip` | CIDR containing the destination address |
| `dst_port` | Port range containing the destination port, or a single port |
| `src_country_codes` | Source address resolved to a country in the list |
| `dst_country_codes` | Destination address resolved to a country in the list |
| `src_ip_alias` | Names an IP-set alias instead of writing the source CIDR out |
| `dst_ip_alias` | The same, on the destination address |
| `dst_port_alias` | Names a port alias instead of writing the destination port out |

The three alias fields are resolved at load and at every configuration reload:
an L7 rule holds one address per side and one port range, so an alias naming
several networks, or naming none, leaves that side with nothing to match on and
the rule is dropped with its reason rather than installed unrestricted.

Addresses are matched as IPv4 only: a rule whose CIDR is an IPv6 prefix matches
nothing, and an IPv6 packet is tested against the first 32 bits of its address,
so name IPv6 traffic by port, protocol or country rather than by address. There
is no `src_port`, since the source port of a connection is ephemeral.

See [Configuration: L7 Firewall](../configuration/l7.md) for the full reference.

## CLI Usage

```bash
# List L7 rules
ebpfsentinel-agent l7 list

# Add a rule
ebpfsentinel-agent l7 add --json '{
  "id": "deny-uploads",
  "priority": 15,
  "action": "deny",
  "protocol": "http",
  "path": "/upload",
  "method": "POST"
}'

# Delete a rule
ebpfsentinel-agent l7 delete deny-uploads
```

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/firewall/l7-rules` | List L7 rules |
| POST | `/api/v1/firewall/l7-rules` | Create an L7 rule |
| DELETE | `/api/v1/firewall/l7-rules/{id}` | Delete an L7 rule |

L7 rules created or deleted through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

Each item of `GET /api/v1/firewall/l7-rules` carries the rule's `id`,
`priority`, `action`, `enabled` and `matcher`, plus what the rule is narrowed
to: `src_ip`, `dst_ip` and `dst_port` as the criteria it matches on,
`src_country_codes` and `dst_country_codes` where the rule names them, and
`src_ip_alias`, `dst_ip_alias` and `dst_port_alias` in the words the
configuration file used, so a reader can find the line that wrote the rule.
Each is omitted where the rule names none, and a rule created through this API
names none of the last five.

`POST /api/v1/firewall/l7-rules` is narrower than the configuration file on
purpose. It accepts `http`, `tls`, `grpc`, `smtp`, `ftp` and `smb` and refuses
any other `protocol`, so the remaining built-in protocols and the enterprise
ones are configuration-file only. It takes `src_ip`, `dst_ip` and `dst_port`
as literals, and accepts neither a country list nor an alias name: a rule
scoped that way is written in the file, where the alias it names can be
resolved.

## A protocol on the wrong port

A tunnel hides in a port that firewalls leave open: SSH on 443, HTTP on 53, a
shell over whatever reaches the internet. The agent already knows which
protocol each inspected payload speaks, so it compares that with the protocol
the connection's port promises and raises an alert when they differ. It is on
by default and costs nothing to configure.

| Port | Promises |
|---|---|
| 21 | ftp |
| 22 | ssh |
| 25, 587 | smtp |
| 53 | dns-tcp |
| 80, 8080 | http or grpc |
| 110 | pop3 |
| 139, 445 | smb |
| 143 | imap |
| 443, 465, 853, 993, 995, 8443 | tls |
| 3306 | mysql |
| 5432 | postgres |
| 6379 | redis |

The destination port is read first and the source port second, so a reply
from a server on a listed port is judged the same way as a request to it.

**When it alerts.** Only when the protocol spoken is one whose detection is
conclusive: tls, ssh, http, grpc and smb carry a magic number or a
request line no other protocol starts with. A payload detected as smtp, ftp,
imap, pop3, redis, mysql, postgres or dns-tcp rests on a heuristic that also
matches ordinary text, so it is recorded as `unclassified` rather than called a
mismatch, and so is a payload shorter than eight bytes or one no parser
recognised. A false alert on an internal service would teach the reader to
ignore the rule.

**Once per connection.** The first payload long enough to judge decides, and
the connection is remembered in both directions so the rest of it raises
nothing. The agent remembers at most 65536 connections and forgets one idle for
300 seconds; a connection arriving while the table is full and nothing has
gone idle is not judged and is counted in
`ebpfsentinel_l7_port_promise_uncounted_total`.

**What it sees.** Only the payloads the L7 path already inspects: L7 must be
enabled and the port must be in `l7.ports`. A port with a promise that is not
listed there is not judged.

**The alert.** Rule `l7-port-mismatch`, component `l7`, severity Medium,
mapped to MITRE ATT&CK T1571 Non-Standard Port, with a detail such as
`ssh spoken on port 443, which promises tls`. Like every packet alert it
carries the workload block when the agent knows the process behind the
connection, so the alert says which program opened the tunnel.

```yaml
l7:
  enabled: true
  ports: [22, 53, 80, 443]
  port_mismatch:
    enabled: true
    ignore_ports: [8080]   # a known service on a well-known port
```

**Cost.** On a developer workstation the check adds about 30 ns to a payload
of a connection already judged, which is nearly all of them, and about 130 ns
to the first payload of a connection, measured with criterion over protocol
detection on the same payload.

## Code Architecture

| Crate | Path | Role |
|-------|------|------|
| `domain` | `crates/domain/src/l7/` | L7 engine (parsers, rule evaluation) |
| `ports` | `crates/ports/src/secondary/geoip_port.rs` | GeoIP lookup for source and destination country matching |
| `ports` | `crates/ports/src/secondary/l7_extended_parser_port.rs` | Extension point consulted when the built-in detector returns `Unknown`; the enterprise edition implements it, the open-source build has no implementation |
| `application` | `crates/application/src/l7_service_impl.rs` | App service |
| `agent` | `crates/agent/src/http/l7_handler.rs` | HTTP handler |

## Metrics

- `ebpfsentinel_rules_loaded{component="l7"}` - number of loaded L7 rules
- `ebpfsentinel_packet_processing_duration_seconds{program="l7"}` - L7 rule evaluation latency
- `ebpfsentinel_l7_port_promise_total{port,verdict}` - connections judged against their port's promise
- `ebpfsentinel_l7_port_promise_uncounted_total` - connections left unjudged because the table was full

## Requests, errors and duration per service

Every L7 payload the agent inspects is also read for a request and its
answer, so the agent counts how many requests each service received or sent,
how many failed and how long each one took, with no instrumentation inside the
application and no sidecar.

| Protocol | A request is | A failure is |
|----------|--------------|--------------|
| HTTP/1.x | A line opening with a method | A `5xx` status; a `1xx` interim answer is skipped and the final one is awaited |
| Redis | An array command (`*`) | An error reply (`-`) |
| PostgreSQL | A simple (`Q`) or extended (`P`) query | An `ErrorResponse` (`E`) |
| MySQL | `COM_QUERY`, `COM_STMT_PREPARE` or `COM_STMT_EXECUTE` | An `ERR` packet |
| DNS over TCP | A query | `SERVFAIL` or `REFUSED`; `NXDOMAIN` is an answer, not a failure |

Each request ends in one of three outcomes: `ok`, `error`, or `unanswered`
when no answer came within 30 seconds or the table of pending requests was
full. Only answered requests are timed, so an unanswered request never
stretches the duration histogram.

The service is the workload at each end of the connection, taken from the
socket and process tables the agent already keeps, and named, in order of
preference:

1. the Kubernetes namespace and controller, `namespace/name`, with the
   generated pod suffix and statefulset ordinal removed;
2. the systemd unit;
3. the container image name, without its registry, tag or digest;
4. the executable's file name;
5. `unattributed` when neither end of the connection is a process on this
   node.

A request between two processes on the same node is counted once against the
client (`role="client"`) and once against the server (`role="server"`).

Only what the L7 capture sees is measured: the request and its answer must
both cross an interface the agent inspects, on a port the L7 capture covers.
TLS, gRPC over TLS and every protocol whose failure is not readable in clear
are not measured.

### Bounds

Every label is bounded so that the series count stays predictable:

| Label | Values |
|-------|--------|
| `service` | At most 256 distinct names; every name after the 256th is counted as `other` |
| `role` | `client`, `server` |
| `protocol` | `http`, `redis`, `postgres`, `mysql`, `dns-tcp` |
| `outcome` | `ok`, `error`, `unanswered` |

At most 65,536 requests wait for their answer at once; when the table is full
the oldest is counted as `unanswered` to make room. The histogram buckets run
from 0.5 ms to 10 s: 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 500 ms, then 1,
2.5, 5 and 10 s.

### Cost

Measured with the agent's own benchmark (`cargo bench -p application --bench
l7_red_meter`), one request and its answer cost about 285 ns of agent time on
a table already holding 65,536 pending requests, with the oldest evicted on
every request, and that figure includes counting the request on its edge of
the [service map](#service-map). It is the aggregation alone: the socket table
lookup that names each end comes on top of it and is the same lookup the
alerts already make.

### Series

- `ebpfsentinel_l7_requests_total{service, role, protocol, outcome}` - requests finished or abandoned
- `ebpfsentinel_l7_request_duration_seconds{service, role, protocol}` - time from request to answer, answered requests only

```promql
# Error ratio per service over five minutes
sum by (service) (rate(ebpfsentinel_l7_requests_total{outcome="error"}[5m]))
  / sum by (service) (rate(ebpfsentinel_l7_requests_total[5m]))

# 95th percentile duration per service
histogram_quantile(0.95,
  sum by (service, le) (rate(ebpfsentinel_l7_request_duration_seconds_bucket[5m])))
```

## Service map

The same requests are also folded into a graph of who called whom: one edge
per client, server, server port and protocol, carrying its request count, its
errors, its unanswered requests and the summed duration of the answered ones.
An end is the service named as above when the process runs on this node, and
its address alone otherwise.

Each edge also records the side of the connection the agent saw it from:
`server` when the server process runs on this node, `client` when only the
client does, and `transit` when neither does and the request merely crossed
it. A request whose two ends both run on the node is counted once, from the
server side.

```bash
ebpfsentinel-agent flows services            # last 15 minutes
ebpfsentinel-agent flows services -m 60 -o json
curl -H "Authorization: Bearer $EBPFSENTINEL_TOKEN" \
  "http://localhost:8080/api/v1/services/graph?minutes=5"
```

### Bounds

| Bound | Value |
|-------|-------|
| Window | One-minute buckets for the last 60 minutes; a reading covers 1 to 60 of them, 15 by default |
| Edges | At most 4,096 distinct edges per minute |
| Dropped | A request whose edge does not fit in its minute is counted in `dropped` rather than folded into another edge, so a reading says how much it is missing |

A service name is bounded the same way as the `service` label above, so an
edge never names more than 257 distinct services.

### Cost

The edge count is included in the 285 ns per request above. Reading the full
60-minute window of a graph holding 4,096 edges in every minute takes about
23.6 ms on the same benchmark, which is the price of one `flows services -m 60`
or one dashboard refresh, not of a request.

### Across the fleet

The dashboard's **Service map** screen asks every agent in scope for its graph
over the chosen window (5, 15, 30 or 60 minutes) and merges the answers. When
two agents saw the same edge, the reading from the server side wins over the
client side, which wins over a transit node, so a call is never counted twice;
server and client readings from two different agents of the same rank add up.
An address that exactly one agent named as a service is drawn as that service.
Every edge shows its rate per minute, its failure ratio (errors and unanswered
requests over requests), its mean time and, when the kept side sampled
[TCP round trips](tcp-health.md#reading-it), their 50th and 99th percentiles,
and an edge failing more than 5 % of
its requests is drawn as failing. Agents that gave no graph are named above the
canvas, with the requests the agents dropped.
