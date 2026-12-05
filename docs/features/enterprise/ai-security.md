# AI/LLM Security

> **Edition: Enterprise and above** | **License Feature: `ai-llm-security`**

## Overview

AI/LLM Security scores connection events against AI provider destinations: it identifies unsanctioned AI service usage (Shadow AI), scans submitted payloads for sensitive data on its way to an AI provider, judges payload size and request rate against thresholds, and applies encrypted DNS policy. On submitted events every one of those produces an alert and a verdict and none of them touches the datapath. Read [What Reaches the Engine](#what-reaches-the-engine) before deploying it.

Beside them, [Agent and MCP Traffic](#agent-and-mcp-traffic) reads the packet path itself: which workload reaches which model provider or MCP server, how often and in what shape, with allow or deny rules that cut a refused flow. The encrypted DNS policy also reads the packet path: [On the Datapath](#on-the-datapath) cuts a `DoT` or `DoH` connection to a blocked resolver - the connection is cut once its handshake is seen; a resolver hidden by ECH, reached by IP without a name, or over HTTP/3 is not seen.

Six sub-capabilities:

| Capability | Description |
|-----------|-------------|
| AI Provider Registry | 38+ built-in AI provider domain entries with wildcard matching |
| Shadow AI Detection | Monitor, block, or allow-list verdict for AI provider access |
| AI-aware DLP | Regex-based payload scanning for sensitive data sent to AI providers |
| Exfiltration Detection | Per-request, aggregate, and burst rate thresholds |
| Encrypted DNS Policy | Resolver allow/block lists for encrypted DNS (DoH/DoT/DoQ) |
| Agent and MCP Traffic | Per-workload ledger of model-provider and MCP traffic, with rules and alerts |

## What Reaches the Engine

The shadow AI, AI DLP, exfiltration and encrypted DNS engines are not
attached to the packet path. They score connection events that are submitted
to them: their only entry is `POST /api/v1/enterprise/ai-security/events`, and
nothing on the packet path, the DLP path or the SIEM path feeds them. An agent with the feature licensed and
configured, and nothing posting events, records no detection from the first
three. Two parts of this feature read the packet path and can cut a flow:
[Agent and MCP Traffic](#agent-and-mcp-traffic), and the encrypted DNS policy
for the `DoT` and `DoH` handshakes the datapath recognises
([On the Datapath](#on-the-datapath)).

That constraint decides what every mode below means on a submitted event. A
mode named `block` - in the shadow AI policy, in an AI DLP pattern or in the
encrypted DNS policy applied to a submitted event - **drops nothing**. It is the verdict the engine returns in the response body,
for the caller that submitted the event to act on. The agent writes no rule,
touches no eBPF map and closes no connection as a result. Everything the
engine does on its own is observation: it raises an alert, records a metric and
keeps the event in the lists the read endpoints serve.

To enforce against AI providers on the datapath today, use the L7 domain rules
and the DNS intelligence block lists, which are attached to the packet path,
and use this feature for the visibility and the verdict.

## AI Provider Registry

38+ built-in provider entries covering major AI services:

| Category | Providers |
|----------|-----------|
| `general_purpose` | OpenAI, Anthropic, Google AI, Mistral, Cohere, Together AI, Groq, Fireworks AI, DeepSeek, Replicate, AWS Bedrock, Azure OpenAI, Azure AI, Google Vertex AI |
| `code_assistant` | GitHub Copilot, Cursor, Codeium, Tabnine, Sourcegraph Cody |
| `image_generation` | Midjourney, Stability AI, Leonardo AI |
| `model_hub` | Hugging Face, CivitAI |
| `search_ai` | Perplexity, You.com, Phind |

The four cloud platforms carry `general_purpose` like the rest of the LLM
entries: there is no cloud category, so a listing read by category never groups
them apart. The two remaining categories, `internal` and `custom`, exist for the
entries a deployment adds and carry no built-in provider.

A provider name is what a policy and an override are written against, so it is
the name exactly as the table spells it: `Google AI` rather than Gemini, and
`Fireworks AI` rather than Fireworks.

Domain matching supports exact match and wildcard suffix (e.g. `*.openai.com` matches `api.openai.com` and `chat.openai.com`).

### Custom Providers

Add organization-specific or internal AI services:

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  ai_security:
    custom_providers:
      - domain: internal-llm.corp.example.com
        provider_name: Internal LLM
        category: internal
        wildcard: false
      - domain: ai.partner.example.com
        provider_name: Partner AI
        category: custom
        wildcard: true
```

Categories: `general_purpose`, `code_assistant`, `image_generation`, `model_hub`, `search_ai`, `custom`, `internal`. Those seven words and no eighth: a category the agent does not know stops it at startup by name rather than being filed under `custom` quietly, which used to let a typo read back as though it had been honoured.

### API

```
GET    /api/v1/enterprise/ai-security/providers
POST   /api/v1/enterprise/ai-security/providers
DELETE /api/v1/enterprise/ai-security/providers/{id}
```

## Shadow AI Detection

Detects outbound connections to AI providers and applies policy:

| Mode | Verdict returned |
|------|------------------|
| `monitor` | Log all AI provider access (default) |
| `block` | `block` for all AI provider access |
| `allow_list` | `block` for providers not on the explicit allow list |

```yaml
enterprise:
  ai_security:
    shadow_ai:
      mode: allow_list
      allowed_providers:
        - OpenAI
        - Anthropic
      exempt_sources:
        - 10.0.0.100       # CI/CD server
        - 192.168.1.50      # admin workstation
```

When a submitted event names an AI provider, the engine:

1. Checks if the source IP is exempt
2. In `allow_list` mode, checks if the provider is in the allowed list
3. Generates an alert with MITRE ATT&CK mapping T1567.002 (Exfiltration to Cloud Storage)

An exempt source is not scored at all: the verdict is `null`, which is the same
answer the engine gives for a domain that is not an AI provider, and the rest of
the pipeline is skipped with it, so no DLP scan runs on the payload and no bytes
are added to that source's exfiltration tracker. Exempting a source therefore
removes it from three of the five capabilities, not just from the shadow AI
verdict.

### API

```
GET /api/v1/enterprise/ai-security/shadow-ai/detections
GET /api/v1/enterprise/ai-security/shadow-ai/policy
PUT /api/v1/enterprise/ai-security/shadow-ai/policy
```

The `GET` answers the whole policy - `mode`, `allowed_providers` and
`exempt_sources` - because the `PUT` replaces the whole policy: a reading
carrying the mode alone could not be edited and put back without dropping both
lists.

## AI-aware DLP

Regex-based scanning of the payload sample on a submitted event whose destination is an AI provider. Separate from the Vectorscan-based enterprise DLP - this is a lightweight, AI-context-specific scanner.

```yaml
enterprise:
  ai_security:
    ai_dlp:
      patterns:
        - id: ssn-ai
          name: SSN in AI prompt
          regex: '\d{3}-\d{2}-\d{4}'
          severity: critical
          data_type: pii
          mode: block
          enabled: true
        - id: api-key-ai
          name: API key leak
          regex: 'sk-[a-zA-Z0-9]{32,}'
          severity: high
          data_type: credentials
          mode: block
          enabled: true
```

Patterns are compiled when they are added, so a scan matches against the
compiled form rather than recompiling the regex per payload. An invalid regex is
refused at the moment the pattern is added.

`mode` is one of `monitor`, `block` or `allow_list` and `severity` one of
`critical`, `high`, `medium` or `low`. Both are refused by name at startup:
until they were, a pattern written to block only ever monitored and one written
as critical alerted as medium, with nothing said either way.

When a pattern matches payload data in a submitted event:

- An alert is generated with MITRE ATT&CK mapping T1048 (Exfiltration Over Alternative Protocol)
- Metrics are recorded (`ai_dlp_scans`, `ai_dlp_matches`, `ai_dlp_blocks`)
- In `block` mode, the connection result carries the verdict that the traffic should be blocked. The agent does not block it - see [What Reaches the Engine](#what-reaches-the-engine)

### API

```
GET    /api/v1/enterprise/ai-security/ai-dlp/patterns
POST   /api/v1/enterprise/ai-security/ai-dlp/patterns
DELETE /api/v1/enterprise/ai-security/ai-dlp/patterns/{id}
```

## Exfiltration Detection

Tracks the upload volume and request rate reported by submitted events, per source IP. Three threshold types:

| Threshold | `detection_type` | Default | Description |
|-----------|------------------|---------|-------------|
| Per-request | `per_request` | 10 MB | Single request payload size |
| Aggregate hourly | `aggregate_hourly` | 100 MB | Total bytes to AI providers per source per hour |
| Burst rate | `burst_rate` | 60/min | Requests per minute to AI providers |

Those three are the whole vocabulary: a detection exists only where a threshold
does, and the byte counts are the ones the submitted events reported.

```yaml
enterprise:
  ai_security:
    exfiltration:
      per_request_threshold_bytes: 10485760    # 10 MB
      aggregate_threshold_bytes_per_hour: 104857600  # 100 MB
      burst_requests_per_minute: 60
      provider_overrides:
        OpenAI:
          per_request_threshold_bytes: 1048576  # 1 MB for OpenAI
        Hugging Face:
          aggregate_threshold_bytes_per_hour: 524288000  # 500 MB (model downloads)
```

Threshold violations generate alerts with MITRE ATT&CK mapping T1048.001 (Exfiltration Over Symmetric Encrypted Non-C2 Protocol).

Expired trackers (inactive > 2 hours) are garbage-collected every 60 seconds by a background task.

### API

```
GET /api/v1/enterprise/ai-security/exfiltration/sources
GET /api/v1/enterprise/ai-security/exfiltration/thresholds
PUT /api/v1/enterprise/ai-security/exfiltration/thresholds
```

## Encrypted DNS Policy

Enforces policy on encrypted DNS resolvers (DoH, DoT, DoQ). On the datapath
the connection is cut once its handshake is seen; a resolver hidden by ECH,
reached by IP without a name, or over HTTP/3 is not seen.

```yaml
enterprise:
  ai_security:
    encrypted_dns:
      mode: block
      allowed_resolvers:
        - dns.google
        - cloudflare-dns.com
      blocked_resolvers:
        - dns.quad9.net
      bypass_sources:
        - 10.0.0.1       # DNS server itself
```

Policy evaluation order:

1. Bypass sources checked first (always returns `monitor`)
2. Blocked resolver list checked (returns `block` if matched)
3. Allowed resolver list checked (returns `monitor`, whatever the mode says)
4. In `allow_list` mode anything left is blocked; otherwise the policy mode applies

`bypass_sources` are matched as exact addresses, not CIDR ranges.

Violations generate alerts with MITRE ATT&CK mapping T1071.004 (Application Layer Protocol: DNS).

### On the Datapath

The agent's L7 handshake parser hands every `DoT` and `DoH` connection it
recognises to the policy, with the client and resolver addresses, both ports
and the workload that opened it. When the policy answers `block`, the
connection's five-tuple is cut through the datapath for
`agent_traffic.deny_flow_secs` (300 seconds by default), the same flow
isolation [Agent and MCP Traffic](#agent-and-mcp-traffic) and the automated
response engine use, and the alert says the connection was cut and for how
long. A source on `bypass_sources` is judged `monitor` and never cut.

What that reaches, stated beside the claim:

- The connection is cut once its handshake is seen. The `ClientHello` and
  whatever left with it are already gone; what follows on that connection is
  refused. A new connection is judged again when its handshake is seen.
- `DoT` is recognised by TCP port 853 whatever the server name. A handshake
  naming no server is judged by the resolver's address, so a policy may list
  an address for it.
- `DoH` is recognised by the server name in the `ClientHello` alone, against
  the agent's built-in resolver list and `dns.doh_resolvers`. A resolver named
  only in this policy and on neither list is not recognised on the datapath:
  add it to `dns.doh_resolvers` as well. Names are compared exactly as written.
- A resolver hidden by ECH (the real name is encrypted), reached by IP without
  a name, or over HTTP/3 (QUIC, which the TLS handshake parser does not read)
  is not seen, and neither is `DoQ`. The DNS intelligence block lists and the
  firewall are the controls for those.
- The ports carrying the handshake must be in `l7.ports`, and the agent must
  enforce on its own datapath; where it does not, the alert says the
  connection was not cut.

Covered by the enterprise integration suite
`73-enterprise-encrypted-dns-cut.bats`: `DoT` and `DoH` to a blocked resolver
have their second exchange refused, an allowed resolver is answered.

### Which Submitted Events the Policy Sees

The policy is applied to every submitted event, before the AI provider branch,
and the transport is read out of what the event already carries:

| Destination port | Protocol | Read as |
|------------------|----------|---------|
| 853 | 6 (TCP) | `dot` |
| 853 | 17 (UDP) | `doq` |
| 443 | any | `doh`, but only where the resolver is named in `allowed_resolvers` or `blocked_resolvers` |
| anything else | any | not encrypted DNS, so no policy is applied |

The resolver name is the event's `sni`, or its `domain` where no `sni` was
submitted. `DoH` shares port 443 with every other HTTPS connection, so it is
recognised by the resolver's own name alone: a connection to a host neither
list names is ordinary web traffic as far as the engine can tell, and judging it
as `DoH` would put every HTTPS connection under a DNS policy. Listing a resolver
in `allowed_resolvers` is therefore what makes its `DoH` traffic visible, not
only what exempts it.

### API

```
GET /api/v1/enterprise/ai-security/encrypted-dns/detections
GET /api/v1/enterprise/ai-security/encrypted-dns/policy
PUT /api/v1/enterprise/ai-security/encrypted-dns/policy
```

## Event Ingestion

This is the only way an event enters the feature. A submitted event runs the
full pipeline - encrypted DNS policy, then shadow AI, then exfiltration
tracking, then DLP - and the verdicts come back in the response:

```
POST /api/v1/enterprise/ai-security/events
```

Request body:

```json
{
  "domain": "api.openai.com",
  "src_addr": [167772161, 0, 0, 0],
  "dst_addr": [0, 0, 0, 0],
  "is_ipv6": false,
  "src_port": 54321,
  "dst_port": 443,
  "protocol": 6,
  "sni": "api.openai.com",
  "bytes_sent": 1048576,
  "payload_sample": "Tell me about SSN 123-45-6789",
  "timestamp_ns": 0
}
```

Response:

```json
{
  "shadow_ai_action": "block",
  "exfil_detections": [
    {
      "timestamp_ns": 0,
      "src_addr": [167772161, 0, 0, 0],
      "is_ipv6": false,
      "provider": "OpenAI",
      "detection_type": "per_request",
      "value": 1048576,
      "threshold": 1048576
    }
  ],
  "dlp_matches": [
    {
      "pattern_id": "ssn-ai",
      "pattern_name": "SSN in AI prompt",
      "severity": "critical",
      "data_type": "pii",
      "mode": "block"
    }
  ],
  "encrypted_dns_action": null
}
```

`encrypted_dns_action` is `null` where the connection is not encrypted DNS, as
[Which Submitted Events the Policy Sees](#which-submitted-events-the-policy-sees)
describes, and it is judged independently of everything below it: a resolver is
not an AI provider, so an event can carry a DNS verdict and no shadow AI one.

`shadow_ai_action` is `null` both when the domain is not a known AI provider and
when the source is exempt, and the rest of the pipeline is skipped in either
case. Exfiltration tracking runs only when `bytes_sent` is above zero, and the
DLP scan runs only when `payload_sample` is present. Both `shadow_ai_action` and
a match's `mode` are verdicts for the caller to enforce, not actions the agent
took.

## Agent and MCP Traffic

The L7 inspection path already detects the protocol of each connection's
first payload, parses the request and, where the socket tables are loaded,
names the workload that opened the connection. This part of the feature is
handed all three for every payload and keeps a ledger: one row per workload
and per provider, saying how often that workload reached that provider and in
what shape.

### What Is Recognised

- **A model provider over plaintext HTTP**: the request's `Host` matches the
  [provider registry](#ai-provider-registry). The path is mapped onto a closed
  set of request kinds (`chat`, `completion`, `embedding`, `image`, `audio`,
  `model_list`, `other`) and then dropped.
- **A model provider over TLS**: the server name in the client hello matches
  the registry. The row counts handshakes, its kind is `encrypted`, and nothing
  from inside the tunnel is seen.
- **An MCP server on any host**: a request carrying an `Mcp-Session-Id` or
  `MCP-Protocol-Version` header, a JSON `POST` to a path ending in `/mcp`, or a
  `GET` asking for an event stream from a path ending in `/mcp` or `/sse`. MCP
  over TLS is not recognised, because nothing in a handshake says MCP; a
  registry entry for the server's name files it as a provider instead.

Traffic that matches none of these is not filed at all.

### What Is Recorded, and What Is Not

| Recorded | Never recorded |
|----------|----------------|
| The workload key and how it was named | Prompt or response content |
| The provider or MCP server, and the host it was reached at | Request paths, query strings and header values |
| Request counts per method and request kind (`POST chat`) | API keys, tokens and cookies |
| Bytes of each request's first captured segment | MCP tool names and arguments |
| First and last time seen | Anything sent after the first captured segment |

The byte figure is a floor on what was sent and never the transfer size: the
L7 path sees the first segment of a request, not the stream. Reading what a
prompt contains is the job of [DLP](dlp.md), which stays the only reader of
payload content. The API states both lists in its own answer, under
`recorded` and `not_recorded`, so a consumer of the ledger does not need this
page to know what a row cannot say.

### How a Workload Is Named

The workload key is the one the RED meter uses: `namespace/controller` for a
pod, else the systemd unit, the image name or the executable's name. Every row
carries an `identity`:

| Identity | Meaning |
|----------|---------|
| `read` | Read off the kernel's own handle on the socket or the process |
| `correlated` | Matched on the five-tuple after the fact |
| `unattributed` | No local process was found; the row is keyed `ip:<client address>` |

A row keeps the strongest identity any of its observations carried. A transit
flow has no local process and is always `unattributed`. Socket attribution
needs the cgroup attribution programs loaded; without them every row is
`correlated` or `unattributed`.

### Rules and Alerts

Rules are matched in order, first match wins, and `default_action` applies
when none matches. `workload` is a workload key as the ledger shows it, or
`*`. `provider` is a registry id, a provider name (case ignored), `mcp` for
every MCP server, or `*`.

Three findings raise an alert on the `ai-security` component, carrying the
workload block and saying in its message how the workload was named:

| Finding | Severity | When |
|---------|----------|------|
| Refused | High | A rule or the default denies this workload this provider |
| New provider | Medium | A workload watched for at least `learning_secs` reaches a provider it had not reached |
| Unusual volume | Medium | One row passes `max_requests_per_minute` or `max_bytes_per_minute`; raised once per minute |

A refusal also cuts the connection's five-tuple through the datapath for
`deny_flow_secs`, the same flow isolation the automated response engine uses.
The request that revealed the flow has already left by the time it is parsed,
so the refusal stops what follows on that connection rather than the first
request; a new connection is refused again when its first request is seen.
Where the datapath is not this agent's own, the refusal is an alert in block
mode and nothing more.

The ledger holds 4096 workload and provider pairs. Past that, new pairs are
still judged and alerted on but not filed, and `refused_rows` counts them.

### Configuration

```yaml
enterprise:
  ai_security:
    agent_traffic:
      default_action: allow           # allow | deny
      rules:
        - workload: payments/checkout
          provider: mcp
          action: deny
        - workload: "*"
          provider: OpenAI
          action: allow
      alert_on_new_provider: true
      learning_secs: 3600
      max_requests_per_minute: 600
      max_bytes_per_minute: 10485760
      deny_flow_secs: 300
```

Every key is optional. With no block, every pair is allowed, new providers
alert after an hour of learning, and no volume threshold applies.

### API

```
GET /api/v1/enterprise/ai-security/agent-traffic
GET /api/v1/enterprise/ai-security/agent-traffic/policy
PUT /api/v1/enterprise/ai-security/agent-traffic/policy
```

```json
{
  "rows": [
    {
      "workload": "payments/checkout",
      "identity": "read",
      "provider_id": "builtin-1",
      "provider_name": "OpenAI",
      "host": "api.openai.com",
      "transport": "model_api",
      "first_seen_ns": 1767225600000000000,
      "last_seen_ns": 1767229200000000000,
      "requests": 412,
      "observed_bytes": 381022,
      "shapes": { "POST chat": 398, "GET model_list": 14 }
    }
  ],
  "refused_rows": 0,
  "recorded": ["..."],
  "not_recorded": ["..."]
}
```

## Alerts & Status

```
GET /api/v1/enterprise/ai-security/alerts
GET /api/v1/enterprise/ai-security/status
```

Every alert this feature raises is also submitted to the SIEM pipeline, so it
reaches the configured exporters, the forensics ring buffer and the automated
response engine like any other enterprise alert. `ai-security` is a component an
automated reaction can be configured on, and that is what makes the reaction
fire.

Status returns:

```json
{
  "providers_loaded": 42,
  "shadow_ai_mode": "Monitor",
  "ai_dlp_patterns": 3,
  "ai_dlp_mode": "regex",
  "exfil_tracking_sources": 5,
  "enc_dns_mode": "Block"
}
```

## MITRE ATT&CK Coverage

| Capability | Technique | Name | Tactic |
|-------|-----------|------|--------|
| Shadow AI | T1567.002 | Exfiltration to Cloud Storage | exfiltration |
| AI DLP | T1048 | Exfiltration Over Alternative Protocol | exfiltration |
| Exfiltration | T1048.001 | Exfil Over Symmetric Encrypted Non-C2 | exfiltration |
| Encrypted DNS | T1071.004 | DNS | command-and-control |

## Metrics

| Metric | Type | Labels |
|--------|------|--------|
| `ebpfsentinel_ent_ai_providers_loaded` | Gauge | - |
| `ebpfsentinel_ent_ai_provider_matches_total` | Counter | `provider` |
| `ebpfsentinel_ent_ai_shadow_detections_total` | Counter | `provider`, `action` |
| `ebpfsentinel_ent_ai_shadow_bytes_total` | Counter | `provider` |
| `ebpfsentinel_ent_ai_dlp_scans_total` | Counter | - |
| `ebpfsentinel_ent_ai_dlp_matches_total` | Counter | `pattern_id` |
| `ebpfsentinel_ent_ai_dlp_blocks_total` | Counter | - |
| `ebpfsentinel_ent_ai_exfil_detections_total` | Counter | `detection_type` |
| `ebpfsentinel_ent_ai_exfil_bytes_total` | Counter | `provider` |
| `ebpfsentinel_ent_ai_enc_dns_detections_total` | Counter | `resolver`, `action` |
| `ebpfsentinel_ent_ai_enc_dns_bypassed_total` | Counter | - |

## REST API

Every path below is served on the Enterprise port. The role is the least-privileged built-in role that satisfies the grant the middleware requires; a custom role carrying the same grant works too.

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/ai-security/status` | `ai-security status` | viewer | ai-llm-security | AI security engine state and counters. |
| `GET` | `/api/v1/enterprise/ai-security/alerts` | `ai-security alerts` | viewer | ai-llm-security | List AI security alerts. |
| `POST` | `/api/v1/enterprise/ai-security/events` | `ai-security replay` | operator | ai-llm-security | Process a connection event. |
| `GET` | `/api/v1/enterprise/ai-security/providers` | `ai-security providers` | viewer | ai-llm-security | List the known AI provider destinations. |
| `POST` | `/api/v1/enterprise/ai-security/providers` | `ai-security add-provider` | operator | ai-llm-security | Add an AI provider destination. |
| `DELETE` | `/api/v1/enterprise/ai-security/providers/{id}` | `ai-security delete-provider` | operator | ai-llm-security | Remove an AI provider destination. |
| `GET` | `/api/v1/enterprise/ai-security/shadow-ai/detections` | `ai-security shadow-ai` | viewer | ai-llm-security | Unsanctioned AI service use seen on the estate. |
| `GET` | `/api/v1/enterprise/ai-security/shadow-ai/policy` | `ai-security shadow-ai-policy` | viewer | ai-llm-security | Current shadow AI policy. |
| `PUT` | `/api/v1/enterprise/ai-security/shadow-ai/policy` | `ai-security set-shadow-ai-policy` | operator | ai-llm-security | Replace the shadow AI policy. |
| `GET` | `/api/v1/enterprise/ai-security/ai-dlp/patterns` | `ai-security dlp-patterns` | viewer | ai-llm-security | List the prompt inspection patterns. |
| `POST` | `/api/v1/enterprise/ai-security/ai-dlp/patterns` | `ai-security add-dlp-pattern` | operator | ai-llm-security | Add a prompt inspection pattern. |
| `DELETE` | `/api/v1/enterprise/ai-security/ai-dlp/patterns/{id}` | `ai-security delete-dlp-pattern` | operator | ai-llm-security | Remove a prompt inspection pattern. |
| `GET` | `/api/v1/enterprise/ai-security/exfiltration/sources` | `ai-security exfiltration-sources` | viewer | ai-llm-security | Sources ranked by outbound volume to AI providers. |
| `GET` | `/api/v1/enterprise/ai-security/exfiltration/thresholds` | `ai-security exfiltration-thresholds` | viewer | ai-llm-security | Current exfiltration volume thresholds. |
| `PUT` | `/api/v1/enterprise/ai-security/exfiltration/thresholds` | `ai-security set-exfiltration-thresholds` | operator | ai-llm-security | Replace the exfiltration volume thresholds. |
| `GET` | `/api/v1/enterprise/ai-security/encrypted-dns/detections` | `ai-security encrypted-dns` | viewer | ai-llm-security | Encrypted DNS policy decisions, on submitted events and on connections the datapath recognised. |
| `GET` | `/api/v1/enterprise/ai-security/encrypted-dns/policy` | `ai-security encrypted-dns-policy` | viewer | ai-llm-security | Current DoH and DoT handling policy. |
| `PUT` | `/api/v1/enterprise/ai-security/encrypted-dns/policy` | `ai-security set-encrypted-dns-policy` | operator | ai-llm-security | Replace the DoH and DoT handling policy. |
| `GET` | `/api/v1/enterprise/ai-security/agent-traffic` | `ai-security agent-traffic` | viewer | ai-llm-security | Which workload reached which model provider or MCP server. |
| `GET` | `/api/v1/enterprise/ai-security/agent-traffic/policy` | `ai-security agent-traffic-policy` | viewer | ai-llm-security | Current agent traffic rules and thresholds. |
| `PUT` | `/api/v1/enterprise/ai-security/agent-traffic/policy` | `ai-security set-agent-traffic-policy` | operator | ai-llm-security | Replace the agent traffic rules and thresholds. |

## Feature Gating

AI/LLM Security requires a valid license with the `ai-llm-security` feature. Without a license, all AI security endpoints return 404, so there is no route to submit an event to and no detection occurs.
