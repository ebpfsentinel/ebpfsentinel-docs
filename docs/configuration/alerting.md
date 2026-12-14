# Alerting Configuration

The `alerting` section configures alert deduplication, throttling, routing, and delivery destinations.

The open source agent delivers alerts to two places: its own log (stdout, `destination: log`)
and an OpenTelemetry collector (`destination: otlp`). The collector is the way out: it routes
the OTLP stream to any SIEM, pager or chat tool it has an exporter for. The open source agent
sends no email and calls no webhook.

Email and webhook routes, and the `smtp` block they need, are read by the enterprise agent only,
under a licence carrying `alert-notifications` (Professional tier and up). The open source agent
refuses a route naming `email` or `webhook`, and the `smtp` block, at load, with a message naming
the licence feature; the enterprise agent refuses them at boot when its licence lacks the feature.
Neither drops such a route silently. SIEM connectors with at-least-once delivery are a separate
feature, `siem-integration` (Enterprise tier).

:::note Deduplication and throttling gate delivery, not recording
Both windows decide whether an alert is handed to its destinations. Every alert
is stored, streamed and counted first, so a suppressed alert still appears in
`GET /api/v1/alerts`, on the event stream, and in `ebpfsentinel_alerts_total`.
Suppressions are visible in `ebpfsentinel_alerts_dropped_total`, labelled
`reason="dedup"`, `reason="throttle"` or `reason="no_route"`.
:::

## Reference

```yaml
alerting:
  enabled: true
  dedup_window_secs: 60                    # Seconds to suppress duplicate deliveries
  throttle_window_secs: 300                # Throttle window, counted per rule id
  throttle_max: 100                        # Max alerts per rule id per window
  routes:
    - name: "route-name"
      destination: otlp                    # log or otlp (email, webhook: enterprise agent)
      min_severity: high                   # Minimum severity to route
      event_types: [ids, ips]              # Optional - omit to match all components
  otlp:                                    # OpenTelemetry export (optional)
    endpoint: "https://otel-collector:4317"
    protocol: "grpc"                       # grpc or http. Default: grpc
    timeout_ms: 5000                       # Export timeout in milliseconds. Default: 5000
    headers:                               # Sent with every export. Default: none
      authorization: "Bearer <token>"
    ca_cert: "/etc/ebpfsentinel/collector-ca.pem"  # Extra trust anchor. Default: system roots
    verify_tls: true                       # http only when false. Default: true
```

## Fields

### Top-Level

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `true` | Enable/disable alerting |
| `dedup_window_secs` | `integer` | `60` | Seconds during which an identical alert is not delivered again. The dedup key is (rule, source IP, destination IP, destination port, protocol) - source port is excluded |
| `throttle_window_secs` | `integer` | `300` | Throttle window duration, counted per rule id |
| `throttle_max` | `integer` | `100` | Max alerts one rule id may raise per throttle window. The counter is keyed on the rule alone, so every source firing the same rule shares it |
| `smtp` | `SmtpConfig` | - | SMTP configuration for email routes. Enterprise agent with `alert-notifications` only; refused at load by the open source agent |
| `otlp` | `OtlpExportConfig` | - | OpenTelemetry export configuration |
| `routes` | `[Route]` | `[]` | Alert routing rules |

### Route

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | `string` | Yes | Unique route name |
| `destination` | `string` | Yes | Delivery type: `log` or `otlp`; `email` and `webhook` on the enterprise agent with `alert-notifications` |
| `min_severity` | `string` | Yes | Minimum severity: `low`, `medium`, `high`, `critical` |
| `event_types` | `[string]` | No | Components to match (omit = all) |
| `webhook_url` | `string` | Webhook only | Webhook URL (required when `destination: webhook`). Enterprise agent only |
| `webhook_headers` | `map` | No | Custom HTTP headers for webhook. Enterprise agent only |
| `email_to` | `string` | Email only | Recipient address (required when `destination: email`). Enterprise agent only |

### SmtpConfig

Read by the enterprise agent only, under a licence carrying `alert-notifications`.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `host` | `string` | Required | SMTP server hostname |
| `port` | `integer` | `587` | SMTP port |
| `username` | `string` | - | SMTP username (optional) |
| `password` | `string` | - | SMTP password (optional) |
| `from_address` | `string` | Required | Sender email address |
| `tls` | `bool` | `true` | Enable TLS |

### OtlpExportConfig

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `endpoint` | `string` | Required | OpenTelemetry collector endpoint (e.g. `http://otel-collector:4317`). Must be an `http://` or `https://` URL with a host |
| `protocol` | `string` | `grpc` | Export protocol: `grpc` (OTLP/gRPC) or `http` (OTLP/HTTP-protobuf). Any other word is refused at boot |
| `timeout_ms` | `u64` | `5000` | Export timeout in milliseconds |
| `headers` | `map` | - | Headers sent with every export. This is how a hosted collector is authenticated. Names and values are held to the same rule webhook headers are: no control characters, no non-ASCII |
| `ca_cert` | `string` | - | Path to a PEM bundle trusted in addition to the system roots, for a collector behind a private certificate authority |
| `verify_tls` | `bool` | `true` | Whether the collector's certificate is verified |

A route whose destination is `otlp` needs the `otlp` block: the agent refuses to
start rather than dropping the route, because an OTLP route reads the one collector
configured here rather than carrying its own address.

Turning `verify_tls` off is accepted **only** with `protocol: http`. The gRPC
transport offers no way to skip certificate verification, so `verify_tls: false`
beside `protocol: grpc` is refused at boot rather than silently verifying.

Under Kubernetes the credential and the trust anchor are not written into the
`AlertPolicy`: `otlp.auth` names a Secret whose value the operator sends as one
header (`authorization` unless `header` says otherwise), and `otlp.caSecretRef`
names a Secret key the operator mounts and points `ca_cert` at.

Each alert is exported as one OTLP **Logs** record. This is the logs signal and
nothing else: the agent emits no traces and no OTLP metrics, and its own metrics
stay on the Prometheus `/metrics` endpoint.

| Field | Value |
|-------|-------|
| `timeUnixNano` | When the alert was raised, in nanoseconds since the Unix epoch |
| `observedTimeUnixNano` | When the exporter took the record, same clock and same unit |
| `severityNumber` | `9` (low), `13` (medium), `17` (high), `21` (critical) |
| `severityText` | `low`, `medium`, `high`, `critical` |
| `body` | The whole alert as JSON |
| `mitre.technique.id` | Attribute, present only when the alert names a technique |
| `alert.component` | Attribute: the component that raised the alert |
| `alert.rule_id` | Attribute: the rule that matched |

The two timestamps are separate on purpose: a collector reading them can tell a
late batch from an old event. Delivery is **fire-and-forget**: the record is
handed to the OpenTelemetry SDK batch exporter - no retry, no delivery
confirmation. Each record the batch queue accepts increments
`ebpfsentinel_alerts_exported_total{destination="otlp"}`, and a batch a flush
could not deliver increments
`ebpfsentinel_alerts_export_failures_total{destination="otlp"}`. For at-least-once
delivery (durable buffer, circuit breaker, retry/backoff), use the Enterprise
OTLP SIEM exporter (`siem-integration`) - see [Enterprise configuration](enterprise.md).

## Examples

### Open source agent: the log and a collector

The agent writes every alert to its log and exports high and critical ones to a collector;
the collector, not the agent, decides where they go next (a SIEM, a pager, a chat channel).

```yaml
egress:
  allow_private:
    - 10.96.0.0/12                    # the cluster's Service range, where the collector answers
alerting:
  enabled: true
  dedup_window_secs: 60
  throttle_window_secs: 300
  throttle_max: 100
  otlp:
    endpoint: "http://otel-collector.observability.svc:4317"
    protocol: grpc
  routes:
    - name: high-to-collector
      destination: otlp
      min_severity: high
    - name: all-log
      destination: log
      min_severity: low
```

The collector is held to the [egress policy](egress.md): a Service address in the cluster is a
private address, so its range is listed under `egress.allow_private` (for example
`10.96.0.0/12`, or the collector's name when it is written as one). A literal address the policy
closes is refused when the configuration loads; a name is checked on every address it resolves
to, on each connection. The collector is dialled directly, never through `egress.proxy`.

### Enterprise agent: email and webhook (Professional and up)

Under a licence carrying `alert-notifications`, the enterprise agent also sends email and calls
webhooks. An internal webhook receiver or SMTP relay on a private address is reached only once it
is listed under [`egress.allow_private`](egress.md).

```yaml
alerting:
  enabled: true
  dedup_window_secs: 60
  throttle_window_secs: 300
  throttle_max: 100
  smtp:
    host: "smtp.example.com"
    port: 587
    from_address: "ebpfsentinel@example.com"
    tls: true
  routes:
    - name: critical-slack
      destination: webhook
      min_severity: high
      webhook_url: "https://hooks.slack.com/services/T00/B00/xxx"
    - name: ops-email
      destination: email
      min_severity: critical
      email_to: "oncall@example.com"
    - name: ids-log
      destination: log
      min_severity: medium
      event_types: [ids, ips]
    - name: all-log
      destination: log
      min_severity: low
```

## Security Notes

- **Webhook URL validation (SSRF prevention)**: webhook URLs must use `http://` or `https://` schemes. URLs resolving to private (RFC 1918), loopback, link-local, or multicast IP addresses are refused unless the destination is listed under [`egress.allow_private`](egress.md); the cloud metadata addresses are refused whatever is listed. HTTP redirects are not followed. The same policy applies to [threat intel feed URLs](threatintel.md#security-validation).
- **SMTP TLS warning**: the agent logs a warning at startup when SMTP is configured with `tls: false`. Unencrypted SMTP exposes alert content and credentials in transit.
