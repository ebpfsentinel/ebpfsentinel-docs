# Enterprise Configuration

> **Edition: Enterprise**

## Overview

Enterprise-specific configuration is nested under the `enterprise:` key in the agent YAML config file. OSS builds ignore this section entirely.

## What happens when the section is wrong

The agent refuses to start, naming the file and the key.

There is no fall-back to defaults, because a fall-back is indistinguishable from success: an agent that answered a mistyped key by loading the defaults would start, pass its health check, and run with every feature configured in that file switched off. A refusal at boot is loud; a silently disabled DLP engine is not.

Four things are refused:

| What is wrong | What the agent says |
|---|---|
| The file exists and cannot be read | `cannot read the agent configuration at <path>: <reason>` |
| The file is not YAML | `<path> is not valid YAML: <reason>` |
| A key is not one this build knows, or a value is the wrong type | ``the `enterprise:` section of <path> is not a valid enterprise configuration: unknown field `enabeld`, expected one of `enabled`, ...`` |
| The section parses and then fails its own consistency rules | ``the `enterprise:` section of <path> is invalid: enterprise.portal.base_url must be https`` |

An unknown key is an error rather than an ignored line. A typo, a key renamed by an upgrade, or a key copied from a different product all read the same way to the agent: something was asked for that this build cannot do. The message names the offending key and lists the keys that section accepts, so the correction is on the screen that reported the problem.

A section written through `PUT /api/v1/config/{section}` (`config set`) is read the same way before anything is written. A write of `enterprise` or of a key under it is checked by these rules on the document it would produce, and refused with `400`, the configuration code of the refusal (`CFG-004` for an unknown key) and the same message. The file is left untouched, so a mistyped key is reported to the person who sent it and not at the next start.

`GET /api/v1/config` (`config show`) on the enterprise agent serves the `enterprise:` block beside the community sections, masked the same way: a value under a key naming a secret (`password`, `token`, `secret`, `api_key`, `access_key_id`, `secret_access_key`, `salt`, or a key ending in one of them such as `join_secret`) reads `***`, every value of a `headers` map reads `***`, and a webhook URL, or a URL carrying credentials or a query, keeps its scheme and host followed by `/***`. A key ending in `_file` or `_path` names where a secret lives and is served as written. A section read this way and written back keeps every secret it masked.

Two states are **not** errors, because neither of them asks for anything:

- The configuration file does not exist. The agent runs with no enterprise feature configured.
- The file exists and has no `enterprise:` key, or the key is present with nothing under it. Same outcome.

The agent reads this section exactly once, at startup, before it loads the licence or touches the kernel. Changing the file underneath a running agent changes nothing until it is restarted; there is no reload signal. The files the section points at are another matter: the licence key and the revocation list are read again every minute, see [Renewal and reload](../features/enterprise/license.md#renewal-and-reload).

## Full Reference

```yaml
enterprise:
  # ── License ─────────────────────────────────────────────────────
  license_path: /etc/ebpfsentinel/license.key
  revocations_path: /etc/ebpfsentinel/offline-bundle.json
  license_clock_path: /var/lib/ebpfsentinel/license-clock

  # ── REST listener (8444) ────────────────────────────────────────
  api:
    tls:
      cert_path: /etc/ebpfsentinel/api-tls/tls.crt
      key_path: /etc/ebpfsentinel/api-tls/tls.key

  # ── Advanced DLP (Vectorscan) ───────────────────────────────────
  advanced_dlp:
    enabled: true
    mode: alert                    # global mode: alert | block
    custom_patterns:
      - id: PROJ-CODE
        name: Project Code
        regex: "PROJ-[A-Z]{3}-\\d{6}"
        severity: high             # low | medium | high | critical
        data_type: internal_code
        description: "Internal project tracking codes"
        mode: block                # per-pattern override (optional)
    tls_inspection:
      enabled: false
      ca_cert: /etc/ebpfsentinel/ca.crt
      ca_key: /etc/ebpfsentinel/ca.key
      bypass_domains:
        - "*.bank.com"
        - "healthcare.example.org"
      bypass_ips:
        - "10.0.0.0/8"
      listen_port: 8443          # where the proxy accepts connections
      # Private authorities the real servers are signed by, trusted beside
      # the public web roots when the proxy connects to them.
      upstream_ca_certs: []
      # Opt-in, per workload: send the TCP connections of the selected
      # workloads through the proxy. Without this block the proxy only sees
      # what something else routes to it.
      # redirect:
      #   cgroups: ["system.slice/payments.service"]
      #   selectors:
      #     - namespace: payments
      #   ports: [443]
      #   listener_ipv4: 10.0.0.5    # an address of this node a workload can reach
      #   listener_ipv6: fd00::5
      #   refresh_seconds: 15
    l7_advanced:
      # Empty = every payload submitted to the L7 analyze endpoint is
      # scanned. Populate to opt in rule by rule; anything not named is
      # then no longer scanned.
      deep_inspect_rule_ids: []
      # Empty = no received TLS plaintext is scanned. Workloads listed
      # here have what their TLS library decrypted for them scanned by
      # the same patterns (container, cgroup and exe matchers only).
      tls_plaintext_workloads: []
      # Absent = a match blocks nothing. Set, a match at or above
      # min_severity blocks its source in the kernel for duration_secs.
      block_source:
        min_severity: high
        duration_secs: 600
        max_active: 1024
        allow: []
      custom_inspect_patterns:
        - id: acme-internal-code
          name: Acme internal tracking code
          regex: "ACME-[A-Z]{3}-[0-9]{6}"
          category: data_exfil    # sql_injection | xss | path_traversal |
                                  # command_injection | data_exfil
          severity: medium        # low | medium | high | critical
          enabled: true

  # ── ML Detection ────────────────────────────────────────────────
  ml_detection:
    enabled: true
    model_path: /opt/models/anomaly.onnx
    learning_days: 7               # baseline learning period
    anomaly_threshold: 2.0         # standard deviations
    time_windows: [60, 300, 900]   # any of 60, 300, 900 seconds; another value refuses the file
    ewma_enabled: true
    ewma_alpha: 0.01
    ewma_threshold: 3.0
    ewma_warmup_samples: 100
    cusum_enabled: true
    cusum_slack: 0.5
    cusum_threshold: 5.0
    heavy_hitter_enabled: true     # Space-Saving top-K talkers
    heavy_hitter_k: 100
    heavy_hitter_threshold_pct: 10.0   # share of a window's bytes that flags a source
    heavy_hitter_window_secs: 60       # window length, 1 to 3600
    heavy_hitter_min_bytes: 67108864   # bytes a source must send in a window to be flagged
    rcf:                           # Random Cut Forest multi-feature detector
      enabled: true
      num_trees: 100               # AWS bound [50, 1000]
      sample_size: 256             # per-tree reservoir, [1, 2048]
      time_decay: 0.0              # 0.0 = uniform reservoir sampling
      anomaly_threshold: 1.5
      # seed: 42                   # optional deterministic seed
      # num_threads: 4             # optional dedicated rayon pool
      recent_capacity: 256         # records kept for /ml/rcf/scores
      pool_capacity: 64            # baselines held at once, one per entity
      entity_idle_secs: 10800      # an entity silent this long loses its baseline
      min_observations: 256        # samples before a baseline is trusted
      adaptive_threshold: true     # a drift detector and a tail quantile move it
      explain: true                # name the features that drove an anomaly
      explain_permutations: 16     # permutations averaged per explanation
      explain_features: 4          # features reported per anomaly
      group_alerts: true           # collapse a burst into one finding
      calibration_capacity: 4096   # verdicts kept to calibrate the probability

  # ── DNS Entropy / DGA Detection ─────────────────────────────────
  dns_entropy:
    enabled: true
    entropy_threshold: 3.5         # Shannon entropy (bits/char)
    markov_threshold: -4.0         # bigram log-likelihood
    tunnel_label_length: 30        # min label length for tunneling detection
    tunnel_entropy_threshold: 3.0
    allowlist:                     # "name" is that name alone, "*.name" is it and every name below it
      - "*.cdn.cloudflare.net"
      - "*.cloudfront.net"
      - "*.amazonaws.com"

  # ── TLS Fingerprint Clustering ──────────────────────────────────
  tls_clustering:
    enabled: true
    k: 50                          # number of clusters
    outlier_threshold: 5.0         # distance in typical spreads between clients
    batch_size: 32                 # mini-batch size for centroid updates

  # ── C2 Beaconing Detection (TLS handshake timing) ─────────────
  # Fed by TLS intelligence, which must not be disabled while this is on.
  beaconing:
    enabled: true
    min_handshakes: 3              # handshakes before a key is judged (>= 3)
    window_secs: 3600              # older handshakes are forgotten
    max_tracked_tuples: 100        # least recently seen key evicted first
    handshakes_per_tuple: 10       # timestamps kept per key (>= min_handshakes)
    allowlisted_ports: [53, 123, 5353]

  # ── Multi-Tenancy ───────────────────────────────────────────────
  tenants:
    enabled: true
    tenants:
      - id: team-alpha
        name: Team Alpha
        namespaces: [ns-alpha, ns-alpha-staging]
        description: "Alpha team workloads"
        quotas:
          max_rules: 100
          max_alert_rate: 30000       # alerts per minute in the tenant view
          max_patterns: 50
      - id: team-beta
        name: Team Beta
        namespaces: [ns-beta]
        state: active                 # or suspended: the tenant starts suspended
    # Attribute containers to tenants from their labels (off by default).
    cgroup_attribution:
      enabled: false
      poll_interval_seconds: 10
      tenant_label: "ebpfsentinel.io/tenant"
      cri_sockets:                      # containerd and CRI-O, dialled if present
        - /run/containerd/containerd.sock
        - /run/crio/crio.sock
      cri_timeout_ms: 2000              # bounds each runtime call

  # ── SIEM Integration ────────────────────────────────────────────
  siem:
    enabled: true
    buffer_size_bytes: 1073741824  # 1 GB
    batch_size: 1000
    flush_interval_ms: 5000
    splunk:
      endpoint: https://splunk.example.com:8088
      token: my-hec-token
      sourcetype: ebpfsentinel
      index: security
    elasticsearch:
      endpoint: https://es.example.com:9200
      api_key: base64-api-key
      # username: ebpfsentinel             # Basic auth, read only when api_key is unset
      # password: <password>
      index_pattern: "ebpfsentinel-{yyyy.MM.dd}"
    otlp:
      endpoint: http://otel-collector:4318   # OTLP/HTTP; events POSTed to {endpoint}/v1/logs
      timeout_ms: 5000
      max_retries: 3
      initial_backoff_ms: 500                # doubles each retry

  # ── Compliance Reporting ────────────────────────────────────────
  compliance:
    enabled: true
    # pci_dss4 | hipaa | gdpr_art32 | soc2 | nis2 | dora | secnumcloud | hds
    # (pci_dss_4, gdpr_art_32, soc_2, nis_2 and sec_num_cloud are accepted too;
    #  a name outside that list is refused at startup rather than skipped)
    frameworks: [pci_dss4, hipaa, gdpr_art32, soc2]
    schedule:                      # object, not a scalar
      frequency: weekly            # daily | weekly | monthly
      frameworks: [pci_dss4, soc2] # left empty, the schedule covers all eight
      email_recipients: []         # addresses mailed each run; needs smtp below
      # smtp:
      #   host: smtp.example.com
      #   port: 587                # 587 with starttls, 465 with starttls: false
      #   from: ebpfsentinel@example.com
      #   starttls: true
      #   ca_cert_path: /etc/ebpfsentinel/smtp-ca.pem  # private CA, beside the public roots
      # webhook_url: https://soar.example.com/hooks/compliance
      marker_path: /var/lib/ebpfsentinel/compliance-schedule.json  # last run, kept across restarts
    retention_days: 90
    output_dir: /var/lib/ebpfsentinel/reports
    # segmentation:                # the declared zones and flows; every report then
    #   zones:                     # validates them and carries SEG.1
    #     - name: dmz
    #       subnets: ["10.20.0.0/24"]   # address/prefix
    #     - name: app
    #       subnets: []
    #       vlans: [30]            # 1..=4094
    #   allowed_flows:
    #     - src_zone: dmz
    #       dst_zone: app
    #       ports: [443]

  # ── High Availability ───────────────────────────────────────────
  ha:
    enabled: true
    peers:                         # other nodes' advertised_addr (peer gRPC, default :9443)
      - 10.0.0.2:9443
      - 10.0.0.3:9443
    heartbeat_ms: 1000
    failure_threshold: 3
    max_replication_bandwidth: 10485760  # bytes/s (optional)
    replication_interval_ms: 200
    split_brain_policy: prefer_active    # prefer_active | prefer_standby | fence
    listen_addr: "0.0.0.0:9443"    # peer gRPC, mutual TLS (tls below)
    advertised_addr: ""            # what peers reach this node on, required in active-active
    data_dir: /var/lib/ebpfsentinel/ha
    tls:                           # required when enabled, unless insecure_plaintext
      ca_cert_path: /etc/ebpfsentinel/ha-tls/ca.crt  # the cluster CA
      cert_path: /etc/ebpfsentinel/ha-tls/tls.crt    # this node's leaf, server + client purpose
      key_path: /etc/ebpfsentinel/ha-tls/tls.key
      peer_fingerprints: []        # hex SHA-256 of each peer's leaf; empty = any leaf the CA signed
    # insecure_plaintext: true     # instead of tls, for a link inside a tunnel you terminate;
    #                              # warned at every start
    mode: active-passive           # active-passive | active-active
    # advertised_addr and interface_assignments are required only in
    # active-active mode, where a node is named by its address:
    # advertised_addr: "10.0.0.1:9443"
    # interface_assignments:
    #   - { address: "10.0.0.1:9443", interfaces: [eth0] }
    #   - { address: "10.0.0.2:9443", interfaces: [eth1] }
    degradation_policy: continue   # continue | read-only | fail-closed

  # ── Multi-Cluster ───────────────────────────────────────────────
  multi_cluster:
    enabled: false
    is_management: false                # true on the management cluster
    management_endpoint: https://mgmt.example.com:8444  # set on member clusters;
                                                       # https on mtls.listen_port when mtls is on
    advertise_endpoint: https://10.0.0.12:8444 # how the management cluster reaches this member;
                                               # loopback, localhost and 0.0.0.0 are refused
    # management_api_key_file: /etc/ebpfsentinel/management-api-key  # X-API-Key sent to an
                                               # authenticating management cluster without mtls
    # member_api_key_file: /etc/ebpfsentinel/member-api-key  # management only: X-API-Key sent to
                                               # authenticating members without mtls
    ca_cert: /etc/ebpfsentinel/cluster-ca.crt
    heartbeat_interval_secs: 30
    degraded_threshold_secs: 90
    offline_threshold_secs: 180
    data_dir: /var/lib/ebpfsentinel/federation
    estate_response: shadow             # shadow (record orders) or enforce (send them)
    insecure_plaintext: false           # an http:// address off loopback is refused unless
                                        # true: only for a link inside a tunnel you terminate;
                                        # the agent warns at every start while it is set
    # Mutual-TLS for inter-cluster auth (optional; off = TLS from enterprise.api.tls or a terminator).
    # When enabled, federation routes move to a dedicated client-cert-required
    # listener and the presented client-cert fingerprint is pinned per cluster.
    # See features/enterprise/multicluster.md → "Mutual TLS" for the migration.
    mtls:
      enabled: false
      listen_port: 9444
      ca_cert_path: /etc/ebpfsentinel/cluster-ca.pem
      server_cert_path: /etc/ebpfsentinel/node-server.pem
      server_key_path: /etc/ebpfsentinel/node-server.key
      client_cert_path: /etc/ebpfsentinel/node-client.pem
      client_key_path: /etc/ebpfsentinel/node-client.key

  # ── Advanced RBAC ───────────────────────────────────────────────
  advanced_rbac:
    enabled: true
    custom_roles:
      - id: soc-analyst
        name: SOC Analyst
        grants: ["firewall:read", "ids:read", "alerts:read"]  # "domain:permission"
      - id: soc-lead
        name: SOC Lead
        parent: soc-analyst             # inherit grants from a parent role
        grants: ["firewall:write", "!firewall:write:prod-*"]  # "!" forbids, and a forbid wins
      - id: acme-operator
        name: Acme Operator
        grants:                         # a grant that applies only somewhere
          - grant: "firewall:write"     # the string, with the condition beside it
            when: { when: within_tenant, tenant: acme }
          - grant: "ids:read"
            when: { when: source_cidr, network: 10.0.0.0, prefix_len: 8 }

  # ── Analytics ───────────────────────────────────────────────────
  analytics:
    enabled: true
    retention_days: 30
    data_dir: /var/lib/ebpfsentinel/analytics

  # ── AI / LLM security ───────────────────────────────────────────
  ai_security:
    enabled: true
    shadow_ai:
      mode: monitor                     # monitor | block | allow_list
      exempt_sources: ["10.0.0.5"]
    exfiltration:
      per_request_threshold_bytes: 10485760           # 10 MiB
      aggregate_threshold_bytes_per_hour: 104857600   # 100 MiB
      burst_requests_per_minute: 60
      provider_overrides:               # per provider, any of the three thresholds above
        OpenAI:
          burst_requests_per_minute: 30
    agent_traffic:                      # which workload reaches which model provider or MCP server
      default_action: allow             # allow | deny, when no rule matches
      rules:                            # first match wins
        - workload: payments/checkout   # a workload key as the ledger shows it, or "*"
          provider: mcp                 # a registry id, a provider name, mcp, or "*"
          action: deny
      alert_on_new_provider: true
      learning_secs: 3600               # watched this long before a new provider is news
      max_requests_per_minute: 600      # unset: no volume alert
      max_bytes_per_minute: 10485760    # unset: no volume alert
      deny_flow_secs: 300               # how long a refused flow stays cut

  # ── TLS intelligence ────────────────────────────────────────────
  tls_intelligence:
    enabled: true
    anomaly:
      rarity_threshold: 0.01            # must be in (0, 1)
    crypto_policy:
      min_tls_version: 771              # 0x0303 = TLS 1.2 (range 769-772)
    pqc:
      enabled: true

  # ── Network forensics ───────────────────────────────────────────
  forensics:
    enabled: true
    ring_buffer_max_events: 10000
    ring_buffer_max_age_secs: 300
    retention_days: 7
    trigger:
      components: [ids, threatintel, ddos, dlp]
      min_severity: high                # low | medium | high | critical
    capture:                            # alert-triggered pcapng, off unless enabled
      enabled: false
      interfaces: [eth0]                # at least one when enabled
      ring_max_bytes: 67108864          # per interface, in memory, >= 1 MiB
      snap_length: 1600                 # 64 to 65535
      pre_window_secs: 10               # before the alert
      post_window_secs: 5               # after it, at most 300
      directory: /var/lib/ebpfsentinel/captures   # absolute, created 0700
      retention_hours: 72               # > 0, enforced by the agent
      max_total_bytes: 2147483648       # every capture on disk together
      min_free_bytes: 1073741824        # nothing is written below this
      max_pending: 32                   # > 0

  # ── Automated response ──────────────────────────────────────────
  response:
    enabled: true
    audit_max_entries: 10000
    never_act: []                       # see automated-response feature page
    approval:                           # absent: nothing waits for a person
      min_severity: high                # low | medium | high | critical
      timeout_secs: 900                 # 60 to 86400
      on_timeout: refuse                # refuse | execute
      max_pending: 256

  # ── Air-gap feed bundles ────────────────────────────────────────
  air_gap:                              # object, NOT a bool
    enabled: false
    bundle_dir: /var/lib/ebpfsentinel/bundles
    max_age_days: 7                     # feed age ceiling: import, and check-freshness asked without one
    auto_import: true

  # ── Fleet management ──────────────────────────────────────────
  fleet:
    enabled: false
    data_dir: /var/lib/ebpfsentinel/fleet

  # ── Vendor portal reporting ─────────────────────────────────────
  portal:
    enabled: false
    base_url: https://portal.ebpfsentinel.io
    join_secret_file: /etc/ebpfsentinel/portal-join-secret
    state_path: /var/lib/ebpfsentinel/portal/enrolment.json
    telemetry_enabled: false
    # ingest_secret_file: /etc/ebpfsentinel/portal-ingest-secret

  # ── Signed content the subscription delivers ────────────────────
  content:
    enabled: false
    interval_seconds: 21600             # 6h; clamped like portal reporting
    directory: /var/lib/ebpfsentinel/content

  # ── Threat intelligence platforms ───────────────────────────────
  intel:
    enabled: false
    marker_path: /var/lib/ebpfsentinel/intel-markers.json
    taxii:
      - id: cert-eu
        discovery_url: https://taxii.example/taxii2/
        collections: []                 # empty: every collection the root serves
        auth: basic
        username: ebpfsentinel
        secret_file: /etc/ebpfsentinel/taxii-password
        interval_seconds: 900
        max_indicators: 100000
        min_confidence: 50
    misp:
      - id: house-misp
        base_url: https://misp.internal.example
        key_file: /etc/ebpfsentinel/misp-key
        tags: ["tlp:amber"]
        distribution: [1, 2, 3]
        published_only: true
        interval_seconds: 1800
        max_indicators: 100000
        min_confidence: 30

  # ── Sigma rules ─────────────────────────────────────────────────
  sigma:
    enabled: false
    rules:
      - /etc/ebpfsentinel/sigma
    max_refused_share: 0.5

  # ── Extended L7 rules ───────────────────────────────────────────
  extended_l7:
    enabled: true
    rules:
      - id: mqtt-firmware-push
        priority: 10
        action: deny
        protocol: mqtt
        packet_type: publish
        topic: "/firmware/"

  # ── Investigations ──────────────────────────────────────────────
  investigation:
    enabled: true
    max_duration_secs: 300
    max_running: 4
    kept: 50

  # ── Host rule profiles ──────────────────────────────────────────
  host_rules:
    profiles: [web-server, kubernetes-node]
    exclude: []               # delivered rule identifiers to leave out

  # ── File watch profiles ─────────────────────────────────────────
  file_watch:
    profiles: [debian, kubernetes-node]
    exclude: []               # delivered paths to leave out
    expected_baselines: /etc/ebpfsentinel/expected-baselines.json
    refuse_writes: false      # hold the profiles' paths against unexpected writers

  # ── Firewall tiers ──────────────────────────────────────────────
  firewall_tiers:
    - name: platform
      end: pass               # pass, allow or deny
      rules: []               # written exactly as firewall.rules entries
    - name: default           # the community firewall.rules list
```

> A full annotated reference covering every block (including DNS entropy, TLS
> clustering, beaconing, extended TLS probes and the Random Cut Forest detector)
> ships at `../ebpfsentinel-enterprise/config/examples/enterprise.yaml`, with
> focused single-feature examples alongside it under `config/examples/`.

## Field Reference

### SIEM exporters

The `siem` block fans events out to one or more destinations (Splunk, Elastic,
OpenSearch, QRadar, Microsoft Sentinel, Wazuh, ClickHouse, S3, syslog, OTLP, …),
each behind a shared **durable buffer + circuit breaker** with at-least-once
delivery.

The **OTLP SIEM exporter** (`siem.otlp`) is distinct from the OSS OTLP alert
sink ([alerting.otlp](alerting.md)): it posts OTLP/HTTP **JSON** to
`{endpoint}/v1/logs` and adds per-batch retry with exponential backoff feeding
the circuit breaker. Use it when you need reliable SIEM delivery; use the OSS
alert OTLP for a lightweight, best-effort collector feed.

Both editions build the same record - same timestamps in epoch nanoseconds, same
`severityNumber` and `severityText`, the alert JSON as the body, and the
`mitre.technique.id`, `alert.component` and `alert.rule_id` attributes - so a
routing rule written against one works against the other. What the enterprise
connector adds is the rest of the `SiemEvent` as further attributes: `event.id`,
`ebpfsentinel.tenant_id` when the event belongs to a tenant, and the L7
enrichment under the names the other connectors already use
(`threat.technique.id`, `threat.technique.name`, `threat.tactic.name`,
`vulnerability.category`, `http.request.method`, `url.path`, the
`ebpfsentinel.l7.*` fields including `ebpfsentinel.l7.http_fingerprint`, and
`ebpfsentinel.compliance.pci_dss`). The delivery bookkeeping the event carries -
`export_timestamp_ms`, `destination_name` and `delivery_attempt` - is not on the
wire: the moment of export is `observedTimeUnixNano`, and the other two describe
this agent's buffer rather than the alert. This exporter is OTLP Logs as well: it
emits no traces and no OTLP metrics.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `otlp.endpoint` | string | Required | OTLP/HTTP collector base URL (events POSTed to `/v1/logs`). Must be an `http://` or `https://` URL with a host |
| `otlp.timeout_ms` | u64 | `5000` | Per-request timeout |
| `otlp.max_retries` | u32 | `3` | Retries per batch before tripping the circuit breaker |
| `otlp.initial_backoff_ms` | u64 | `500` | Initial backoff, doubled each retry |
| `otlp.headers` | map | - | Headers sent with every batch, which is how a hosted collector is authenticated. Held to the same rule webhook headers are: no control characters, no non-ASCII |
| `otlp.ca_cert` | string | - | Path to a PEM bundle trusted in addition to the system roots |
| `otlp.verify_tls` | bool | `true` | Whether the collector's certificate is verified |

This connector is HTTP only, so `verify_tls: false` is accepted here whatever the
open source block would have said about the gRPC transport. A header that cannot
be sent, and a certificate authority that cannot be read, both refuse at boot
rather than becoming a buffer that never drains.

```yaml
enterprise:
  siem:
    otlp:
      endpoint: "https://otel-collector:4318"
      timeout_ms: 5000
      max_retries: 3
      initial_backoff_ms: 500
      headers:
        authorization: "Bearer <token>"
      ca_cert: "/etc/ebpfsentinel/collector-ca.pem"
      verify_tls: true
```

### Email and webhook alerts

The `email` and `webhook` route destinations and the `alerting.smtp` block are read by the
enterprise agent when its licence carries `alert-notifications` (Professional and up); they are
written in the community `alerting:` section, not under `enterprise:`. A file naming them under a
licence without the feature is refused at boot, as the open source agent refuses them at load. The
`log` and `otlp` destinations need no licence. Field by field: [Alerting](alerting.md).

A webhook endpoint or a mail relay on a private address, and every enterprise connector reaching
an internal host (MISP, TAXII, a SIEM, the compliance webhook), is named under
[`egress.allow_private`](egress.md).

### Content channel

The `content` block is how a deployment takes the rules, patterns, fingerprints,
provider definitions and models the subscription delivers.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `enabled` | bool | `false` | Whether to fetch content at all |
| `interval_seconds` | int | `21600` | How often to ask. Clamped to the same floor and ceiling portal reporting uses, and the first fetch of each cycle is spread over a share of the interval so a cluster restarting in lockstep does not land on one second |
| `directory` | string | `/var/lib/ebpfsentinel/content` | Where the content in force, and the version it replaced, are kept |

There is no URL here, and that is the design rather than an omission: the
address and the per-agent credential are the `portal` block's, so a machine that
does not report has nothing to fetch with, and a content source somebody can
point elsewhere is the whole attack. A `content` block with `enabled: true` and
no `portal` block is refused at boot rather than ignored.

The block does nothing without the `content-channel` licence feature, and the
directory is where a rollback finds the version it goes back to - a volume that
is not persisted costs the estate its rollback rather than its content.

[Content Channel](../features/enterprise/content-channel.md) covers the format,
the six sets, the refusals and how to verify a bundle by hand.

### Threat intelligence platforms

The `intel` block is how TAXII 2.1 collections and MISP instances reach the
matchers. Every source is polled on its own interval, counted on its own, and
resumed from its own marker, so one platform failing costs nothing to the other
and costs itself nothing it already imported.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `enabled` | bool | `false` | Whether to poll at all. Enabled with no source configured is refused at boot |
| `marker_path` | string | `/var/lib/ebpfsentinel/intel-markers.json` | Where each source's resume marker is kept, so a restart reads what changed rather than everything |
| `taxii` | list | empty | TAXII 2.1 sources, below |
| `misp` | list | empty | MISP instances, below |

Each `taxii` entry:

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `id` | string | required | What the marker, the counters and every indicator's provenance are keyed on. Letters, digits, `-`, `_` and `.` |
| `discovery_url` | string | required | The TAXII discovery document. `https` unless the host is loopback (`localhost`, `127.0.0.1` or `[::1]`, each with an optional port); an address with a user name before the host, a backslash, a query or a fragment is refused |
| `collections` | list | empty | Which collections to poll. Empty means every collection the API roots serve |
| `auth` | string | `none` | `none`, `basic` or `bearer`. Anything else is refused at boot, naming the field |
| `username` | string | none | Required by `basic` |
| `secret_file` | string | none | The password or the token. Required by `basic` and `bearer`, read on every request so a rotation needs no restart |
| `interval_seconds` | int | `900` | Clamped to 60 to 86400 |
| `max_indicators` | int | `100000` | How many indicators this source may import, counted since the agent started. Past it an indicator is refused and reported as `capped`, and nothing already imported is displaced to make room |
| `min_confidence` | int | `0` | 0 to 100, compared against the indicator's own confidence |

Each `misp` entry:

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `id` | string | required | Same rules and same role as a TAXII source's |
| `base_url` | string | required | The instance address, no path. `https` unless the host is loopback (`localhost`, `127.0.0.1` or `[::1]`, each with an optional port); an address with a user name before the host, a backslash, a query or a fragment is refused |
| `key_file` | string | required | The automation key, read on every request. Read access is all it needs |
| `tags` | list | empty | Only attributes carrying one of these tags. Empty sends no tag filter |
| `distribution` | list | empty | Only attributes at one of these distribution levels. Empty sends none |
| `published_only` | bool | `false` | Restrict the pull to published events |
| `interval_seconds` | int | `900` | Clamped to 60 to 86400 |
| `max_indicators` | int | `100000` | As above |
| `min_confidence` | int | `0` | MISP states no per-attribute confidence, so an attribute marked fit for automatic detection counts as 75 and one kept as context counts as 30 |

The block does nothing without the `threat-intel-platforms` licence feature, and
the marker file belongs on a persisted volume. A lost marker is not a
correctness problem - the next poll reads the collection from the beginning -
but what it re-imports counts against `max_indicators` again, so a source near
its bound reports `capped` after a marker file that was never persisted.

[Threat Intelligence Platforms](../features/enterprise/threat-intel-platforms.md)
covers what each indicator kind reaches, with
[TAXII 2.1 collections](../integrations/taxii.md) and
[MISP instances](../integrations/misp.md) for the other side of the wire.

### Sigma rules

The `sigma` block compiles Sigma rules over network connections into the
agent's own IDS rules, and refuses every rule outside the subset by the field
that stopped it.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `enabled` | bool | `false` | Whether to read any rule. Enabled with no path is refused at boot |
| `rules` | list | empty | Rule files, or directories read for `.yml` and `.yaml` files at any depth in name order. At most 64 paths, 20000 files and 1 MiB per file |
| `max_refused_share` | float | `0.5` | 0 to 1. The share of the rules read that may be refused; above it the import is refused, which stops the agent at boot and refuses a reload |

The rule files are read again on every reload; the block itself is read at
startup. It loads nothing without the `sigma-rules` licence feature.
`ebpfsentinel-enterprise-agent sigma check` compiles the same files without
starting the agent. [Sigma Rules](../features/enterprise/sigma-rules.md) lists
every field the compiler takes and refuses.

### Extended L7 rules

The `extended_l7` block holds the rules on the parsed fields of MQTT, AMQP
0-9-1, NATS and Cassandra CQL. The parsers are mounted when the licence
carries `extended-l7-protocols`, whether the block is written or not, and
never otherwise; their ports belong in the community `l7.ports` list.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `enabled` | bool | `true` | `false` keeps the four parsers off under a licence that carries the feature |
| `rules` | list | empty | At most 4096 rules, evaluated from the lowest priority up, first match wins |
| `rules[].id` | string | required | Unique across the block |
| `rules[].priority` | integer | required | At least 1 |
| `rules[].action` | string | required | `allow`, `deny`, `log` or `reject` |
| `rules[].protocol` | string | required | `mqtt`, `amqp`, `nats` or `cassandra` |
| `rules[].packet_type`, `client_id`, `topic` | string | absent | MQTT only: control packet name, client id substring, topic substring |
| `rules[].version` | string | absent | AMQP only: `0.9.1`, or `0.9` for any revision |
| `rules[].verb`, `subject` | string | absent | NATS only: whole verb, subject substring |
| `rules[].opcode`, `keyspace` | string | absent | Cassandra only: frame opcode name, whole keyspace name |
| `rules[].src_ip`, `dst_ip` | string | absent | Address or CIDR |
| `rules[].dst_port` | port or range | absent | Destination port |
| `rules[].enabled` | bool | `true` | Whether the rule is evaluated |

Patterns are case-insensitive substrings, not MQTT or NATS wildcards. The
block is read at startup only; a reload does not re-read it.
[L7 Firewall](../features/l7-firewall.md#rules-on-the-extended-protocols)
lists every name each field accepts.

### Investigations

The `investigation` block bounds the investigations an operator may run against
one workload on this node. Absent, it takes the defaults below.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `enabled` | bool | `true` | Whether the investigation routes are mounted |
| `max_duration_secs` | integer | `300` | 1 to 3600. The longest one may run, and how long one runs when the request names no duration; a longer request is refused |
| `max_running` | integer | `4` | 1 to 32. How many run at once |
| `kept` | integer | `50` | At most 1000. How many ended ones are kept in memory, newest first, until the agent restarts |

The block is read at startup and needs the `network-forensics` licence feature.
[Investigating one workload](../features/enterprise/network-forensics.md#investigating-one-workload)
says what each reading answers.

### Host rule profiles

The `host_rules` block names the profiles of the host rule library to load
from the content channel, beside the community `host_rules` section.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `profiles` | list | empty | Profile names, each lowercase letters, digits and inner hyphens and given once |
| `exclude` | list | empty | Identifiers of delivered rules to leave out |
| `tenants` | list | empty | Profiles given to one tenant: `tenant`, an identifier of `enterprise.tenants`, with its own `profiles` and `exclude` |
| `exceptions` | list | empty | Workloads some rules leave alone: `id`, `rules` (every rule when empty), `tenant` (the estate's when absent) and `workload`, which names pods, namespaces or a service account |

The block is read at startup and the library is followed while the agent runs.
[Host rule profiles](host-rules.md#profiles) lists the profiles and what a
library update does to the readings, and says how
[exceptions](host-rules.md#exceptions) and [tenants](host-rules.md#tenants)
apply.

### File watch profiles

The `file_watch` block names the file watch profiles to follow from the
content channel, beside the paths the community `file_watch.paths` declares.
Watching needs the community file watch on: with it off, the profiles are
named and nothing is watched, and the agent says so at startup. Refusing
writes does not: `refuse_writes` starts the write refusal on its own.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `profiles` | list | empty | Profile names, each lowercase letters, digits and inner hyphens and given once |
| `exclude` | list | empty | Delivered paths to leave out, written exactly as the profile writes them |
| `expected_baselines` | string | none | Absolute path of the fleet's expected state, followed every minute; see [across a fleet](file-watch.md#across-a-fleet) |
| `refuse_writes` | bool | `false` | Hold the profiles' paths as [system paths](file-watch.md#two-regimes) of the write refusal, with the executables the profiles expect as their writers, in the mode `file_watch.write_refusal.mode` sets |

The block is read at startup and the set is followed while the agent runs.
[File watch profiles](file-watch.md#profiles) lists the profiles and what a
set update does to the watch.

### Firewall tiers

`firewall_tiers` orders the firewall rules in tiers evaluated one after the
other, the community `firewall.rules` list being the tier named `default`.
Empty, the default, leaves the rules as one list.

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `name` | string | required | 1 to 48 lowercase letters, digits or inner hyphens, unique. `default` places the community list |
| `end` | string | `pass` | `pass` hands what no rule of the tier matched to the next tier; `allow` and `deny` decide it there. Not set on `default` |
| `rules` | list | empty | Firewall rules in the `firewall.rules` format, priority 1 to 9999998 inside the tier. Not set on `default` |
| `owner_role` | string | none | The role that alone may change the tier. Required on the tier named `provider`, which must come first and needs the `multi-tenancy` licence feature; refused on every other tier |

At most 16 tiers, `default` included. The block is read again on every reload
and needs the `fleet-management` licence feature.
[Firewall policy in tiers](../features/enterprise/fleet-management.md#firewall-policy-in-tiers)
explains the order and the priorities the running rules carry.

### License

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `license_path` | string | none | Path to the license key file, re-read every minute |
| `revocations_path` | string | none, or `revocations.json` beside `portal.state_path` when the portal is enabled | Offline bundle whose `revocations` list the key is checked against, re-read every minute. The portal's heartbeat adds the organisation's revocations to it and never removes one. A path with no file yet revokes nothing; a file that does not parse refuses the key. See [Revocation](../features/enterprise/license.md#revocation) |
| `license_clock_path` | string | `/var/lib/ebpfsentinel/license-clock` | Where the agent records the latest time it has seen, so a clock set back does not extend a key. See [Expiry and grace](../features/enterprise/license.md#expiry-and-grace) |

### REST listener

The enterprise port (`--enterprise-port`, 8444) serves the API, `/metrics`
and both probes. With `api.tls` the agent terminates TLS on it itself; the key
exchange follows `agent.tls.pq_mode` and the protocol versions
`agent.tls.allow_tls12`, the same switches as the community listeners, and
each handshake is counted under the `api` link of
`ebpfsentinel_tls_handshakes_total`. Without it the port is plain HTTP, which off
loopback needs `agent.allow_plaintext_api: true` and a terminator in front.
The startup log line carries `transport="tls"` or `transport="plain-http"`.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `api.tls.cert_path` | string | none | PEM server certificate, full chain. Required with `api.tls` |
| `api.tls.key_path` | string | none | PEM private key of that certificate. Required with `api.tls` |

A file that does not load, or `agent.tls.allow_tls12: true` beside
`pq_mode: require`, stops the start.

The clients the enterprise layer dials (the SIEM syslog connectors, the HA
peer link, federation) follow `agent.tls.outbound_pq_mode`. Under `require`
each Microsoft Sentinel, QRadar or syslog collector reached over TLS is asked
for the hybrid group before the agent starts: one that answers only a
classical exchange stops the start with a message naming the endpoint and the
setting, and one that cannot be reached yet is retried later rather than
refused.

### Advanced DLP

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `advanced_dlp.enabled` | bool | `true` | Enable advanced DLP |
| `advanced_dlp.mode` | string | `alert` | Global mode: `alert` or `block` |
| `advanced_dlp.custom_patterns` | list | `[]` | Custom pattern definitions |
| `advanced_dlp.tls_inspection.enabled` | bool | required | Enable TLS deep inspection. The block has no default: written at all, it says whether inspection runs |
| `advanced_dlp.tls_inspection.ca_cert` | string | required | CA certificate PEM path |
| `advanced_dlp.tls_inspection.ca_key` | string | required | CA private key PEM path |
| `advanced_dlp.tls_inspection.bypass_domains` | list | `[]` | Domains to skip (exact or `*.suffix`) |
| `advanced_dlp.tls_inspection.bypass_ips` | list | `[]` | IPs/CIDRs to skip |
| `advanced_dlp.tls_inspection.listen_port` | u16 | `8443` | Port the proxy listens on, and the port a redirected connection is sent to. Not `0` |
| `advanced_dlp.tls_inspection.upstream_ca_certs` | list | `[]` | PEM files of authorities trusted beside the public web roots when the proxy connects to the real server. A server signed by a private authority not listed here is refused before anything is relayed, so nothing sent to it is inspected. A file that cannot be read or holds no certificate stops the proxy from starting |
| `advanced_dlp.tls_inspection.redirect` | object | absent | Sends the TCP connections of selected workloads through the proxy. Refused while inspection is disabled, and the agent does not start when it is set and cannot be put in force |
| `advanced_dlp.tls_inspection.redirect.cgroups` | list | `[]` | Cgroup paths, relative to the cgroup root, whose tasks and descendants are redirected. No `..` |
| `advanced_dlp.tls_inspection.redirect.selectors` | list | `[]` | Workload selectors, the same shape as the DLP scope selectors, resolved against the running containers and pods. At least one cgroup or one selector is required |
| `advanced_dlp.tls_inspection.redirect.ports` | list | `[443]` | Destination ports redirected. 1 to 64 entries, never `0` |
| `advanced_dlp.tls_inspection.redirect.listener_ipv4` | IPv4 | absent | Node address IPv4 connections are sent to. Not loopback, not unspecified: a workload in its own network namespace reaches its own loopback |
| `advanced_dlp.tls_inspection.redirect.listener_ipv6` | IPv6 | absent | Node address IPv6 connections are sent to. At least one of the two listeners is required |
| `advanced_dlp.tls_inspection.redirect.refresh_seconds` | u64 | `15` | How often the selectors are resolved again against the workloads running on the node |
| `advanced_dlp.tls_inspection.redirect.dry_run` | bool | `false` | Resolve the selection and report on it at `/api/v1/enterprise/tls-probes/redirect` without loading the redirect programs: nothing is redirected. Run it first to see which selected workloads lack the authority or appear to pin |
| `advanced_dlp.l7_advanced.deep_inspect_rule_ids` | list | `[]` | Rule ids allowed to trigger a deep-inspection scan. Empty means every submitted payload is scanned |
| `advanced_dlp.l7_advanced.tls_plaintext_workloads` | list | `[]` | Workload selectors, the DLP scope selector shape limited to `container`, `cgroup` and `exe`, whose received TLS plaintext is deep-inspected. Empty means none. Covers only workloads whose TLS library is probed and inside the DLP scope |
| `advanced_dlp.l7_advanced.block_source` | object | absent | Block the source of a deep-inspection match in the kernel. Absent means no block |
| `advanced_dlp.l7_advanced.block_source.min_severity` | string | `high` | Lowest pattern severity that blocks: `low`, `medium`, `high`, `critical` |
| `advanced_dlp.l7_advanced.block_source.duration_secs` | integer | `600` | How long a source stays blocked, 1 to 86400 |
| `advanced_dlp.l7_advanced.block_source.max_active` | integer | `1024` | Most sources blocked at once, 1 to 65536 |
| `advanced_dlp.l7_advanced.block_source.allow` | list | `[]` | Addresses or CIDRs never blocked |
| `advanced_dlp.l7_advanced.custom_inspect_patterns` | list | `[]` | Deep-inspection patterns loaded on top of the built-in catalogue |

### Custom L7 Inspect Pattern

See [L7 deep inspection](../features/enterprise/l7-deep-inspection.md)
for what triggers a scan.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | string | required | Unique identifier, no collision with a built-in pattern id |
| `name` | string | required | Label carried by every match |
| `regex` | string | required | Vectorscan-compatible regex |
| `category` | string | required | `sql_injection`, `xss`, `path_traversal`, `command_injection`, `data_exfil` |
| `severity` | string | required | `low`, `medium`, `high`, `critical` |
| `enabled` | bool | `true` | Load the pattern but keep it out of scans when `false` |

### Custom DLP Pattern

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | string | required | Unique pattern identifier |
| `name` | string | required | Display name |
| `regex` | string | required | Vectorscan-compatible regex |
| `severity` | string | `medium` | `low`, `medium`, `high`, `critical` |
| `data_type` | string | `custom` | Category label |
| `description` | string | none | Optional description |
| `mode` | string | global mode | Per-pattern override: `alert` or `block` |

### Fleet Management

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `fleet.enabled` | bool | `false` | Enable fleet management endpoints |
| `fleet.data_dir` | string | none | Directory for persisting agent identity |

### Vendor portal reporting

The `portal` block lets a deployment report itself to the vendor portal so a
subscription is measured against what is actually running. It is **off unless
`enabled: true`**: with no block, or with the block disabled, no client is built
and no connection leaves the machine.

The agent joins once with the **join secret** a person minted in the portal,
stores the per-agent credential it receives at `state_path`, and heartbeats from
then on. The two secrets are not interchangeable: the join secret can be
withdrawn without touching agents that already joined, and the stored credential
only ever heartbeats. An agent whose credential the portal refuses (HTTP 401
carrying the portal's `invalid_credentials` code) discards it and joins again, logging `The portal refused this agent's credential; enrolled
again`; a refused join secret logs `Portal reporting failed` with `the portal
refused the secret`; an agent that simply cannot reach the portal keeps
what it holds and retries with a backoff that grows to fifteen minutes. A 401
from anything else on the path, an inspecting proxy or an ingress, is retried
the same way with the credential kept.

What travels is the agent's name, its version, and on each heartbeat the
licence it runs on: the SHA-256 fingerprint of the key file, the one the
revocation list names a key by, and whether the agent holds it in force, or
`null` when no licence is installed. A key's features, limits and organisation
stay on the machine. The agent never names an organisation or an environment,
and the heartbeat interval is whatever the portal answers, clamped between 15
seconds and 24 hours and spread by up to ten percent so a whole cluster
restarting does not land on one second.

That licence line is how the portal tells, machine by machine, which agents took
a withdrawal. A key withdrawn in the portal reaches an enrolled agent in the
answer to its next heartbeat, so within one heartbeat interval as the portal
answers it (clamped as above), and is refused at the licence reload a minute
later; the heartbeat after that reports the key as no longer in force. The agent
is never stopped: an agent that booted on the key exits and its supervisor
restarts it on the open-source feature set, which keeps inspecting and
enforcing. An agent that does not report sends nothing to compare, so the
portal shows it as silent since the withdrawal. An air-gapped estate receives
no heartbeat answer at all: it copies the portal's **Offline bundle** to
`revocations_path` by hand, see
[Revocation](../features/enterprise/license.md#revocation).

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `portal.enabled` | bool | `false` | Report to the portal. Everything below is ignored when false |
| `portal.base_url` | string | none | Where the portal answers. Required when enabled. `https` unless the host is loopback (`localhost`, `127.0.0.1` or `[::1]`, each with an optional port); an address with a user name before the host, a backslash, a query or a fragment is refused |
| `portal.join_secret` | string | none | The join secret inline. Prefer one of the two options below |
| `portal.join_secret_file` | string | none | Path to a file holding the join secret. Cannot be combined with `join_secret` |
| `portal.agent_name` | string | host name | The name this agent reports under. Up to 253 characters, no control characters |
| `portal.state_path` | string | `/var/lib/ebpfsentinel/portal/enrolment.json` | Where the credential is kept. Created `0600` inside a `0700` directory |
| `portal.ca_cert_path` | string | none | Extra root certificate, for a portal behind a private CA. Added to the system roots, never replacing them |
| `portal.telemetry_enabled` | bool | `false` | Send the counter readings described below. Requires `portal.enabled` and an ingest secret |
| `portal.ingest_secret` | string | none | The ingest secret inline. Prefer the environment variable or the file |
| `portal.ingest_secret_file` | string | none | Path to a file holding the ingest secret. Cannot be combined with `ingest_secret` |
| `portal.telemetry_interval_seconds` | integer | `300` | Gap between two readings, held between 60 and 86400 rather than refused |

The join secret is read from `EBPFSENTINEL_PORTAL_JOIN_SECRET` first, then from
`join_secret_file`, then from `join_secret`. The environment variable and the
file exist so the secret does not have to live in a configuration file that is
templated, backed up or committed.

Re-enrolling under a name the portal already knows returns the same agent with a
fresh credential, so a machine that lost its state file is not counted twice.

#### Optional analytics

`telemetry_enabled` is a second, separate decision. What it sends is counters
over a window: packets and bytes seen, flows opened and being tracked, alerts
counted by severity and by the part of the agent that raised them, what the
agent dropped or rate limited or tore down, what the ring buffers lost, whether
the programs are loaded, and what the agent itself cost the machine in processor
and memory. It never carries a packet, a payload, an address, a port, a peer, a
rule identifier or an alert. Nothing in the wire format has a field that could.

Its credential is a third one. The **ingest secret** is not the licence key and
not the join secret: it is minted per deployment, revocable on its own, and read
from `EBPFSENTINEL_PORTAL_INGEST_SECRET` first, then from `ingest_secret_file`,
then from `ingest_secret`. Refusing it (HTTP 401, logged as `The portal refused
this deployment's ingest secret; telemetry has stopped`) stops the readings and never
costs the agent its enrolment, so revoking analytics does not take a deployment
out of the entitlement count.

The first interval after a start produces no reading: counters are cumulative,
so one sample is a baseline and the window opens with the second. A delivery
that fails keeps its window, and the next attempt reports the whole gap rather
than losing it.

Three numbers travel only where the agent measured them: how full the busiest
eBPF map is, how many loads the verifier refused, and how many programs loaded
but could not be attached. A build or a machine that did not measure one sends
nothing for it rather than a zero, so the portal can say a figure is unmeasured
instead of printing a clean result. Which map is fullest never leaves the
machine, only how full it is.

Each reading also carries the agent's inventory: the name of every eBPF program
the configuration asks for with whether it loaded, and the name of every module of the
configuration (`firewall`, `ids`, `dlp`, an enterprise section, and so on) with
whether it is turned on. A name and a yes or no, and nothing behind it: never a
rule, a threshold, a list or an address a module was given. Sections that carry
no switch of their own are left out, and so is the anonymous heartbeat's own
switch, so whether an estate turned the heartbeat off is never reported here.
The portal keeps at most 64 names of each kind per reading, cuts a name at 64
characters, and drops the inventory altogether for a deployment whose accepted
list of collected fields predates it; the counters themselves still arrive. Our
staff read it per customer, as how many reporting machines carry each name and
on how many it is loaded or on, and never beside the anonymous heartbeat. A
program the configuration does not ask for is not named, which is how the portal
tells a program switched off from one the kernel refused.

The reading also carries what the defences did over the window: for each
threat feed, the matches, the indicators it holds and how long ago it was last
refreshed, under the name of the public list its address matched or `custom`
for every other one, so a feed named after a company or a host never leaves;
attacks detected by kind, addresses blocked, automated responses and domains
blocked on reputation; how many rules each component has loaded; and how many
alerts came from each country, as the two-letter code of
`ebpfsentinel_alerts_by_source_country_total` or `unknown`. Every label is
checked against a closed list on the agent and again by the portal, which
refuses the whole reading if one is off it. A figure the agent did not measure,
such as the size of a feed that never refreshed, is left out rather than sent as
zero. The portal drops this part for a deployment whose accepted list of
collected fields predates it, as it does the inventory, and keeps the counters.

### Change approval and freeze windows

Licence feature `four-eyes`. With `approvals.enabled`, a write to a covered
kind answers `202` with a change id instead of applying, and applies once a
second principal approves it (`POST /api/v1/changes/{id}/approve`); its
author is refused with `403 CHG-002`. Inside a freeze window a covered
write is refused with `409 CHG-007`, naming the window and its end, unless its
JSON body carries `"emergency": {"reason": "..."}`: it is then held and
applies once two principals, neither of them its author, approve it. Every
step is written to the audit trail. Windows hold writes whether or not
`approvals.enabled` is set.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `approvals.enabled` | bool | `false` | Hold covered writes for a second approver |
| `approvals.kinds` | list | `[rules, response_actions, config]` | Which writes wait: `rules`, `response_actions`, `config`; what each covers is listed under [Change approval](../features/enterprise/critical-controls.md#change-approval), and a write route classed nowhere is held as `config` |
| `approvals.expiry_minutes` | int | `1440` | A change nobody decides on is discarded after this; at most 30 days |
| `freeze.windows[].id` | string | required | Stable identifier, returned in `409 CHG-007` |
| `freeze.windows[].name` | string | required | What the refusal and the console show |
| `freeze.windows[].timezone` | string | required | IANA time zone the times below are read in |
| `freeze.windows[].start` / `end` | local date-time | none | A one-off window; set both, or `recurring` |
| `freeze.windows[].recurring.days` | list | none | Weekly window: `mon` to `sun` |
| `freeze.windows[].recurring.from` / `to` | `HH:MM` | none | `to` earlier than `from` runs past midnight |
| `freeze.windows[].allow_automated_response` | bool | `true` | Automated response keeps acting inside the window unless `false`, so a freeze never silences a kill on mass encryption |

`GET /api/v1/freeze-windows` answers the windows with the current and next
occurrence; `ebpfsentinel-enterprise-agent changes freeze-windows` prints them.
Example: `config/examples/change-control.yaml` in the enterprise tree.

### Customer-held keys

Licence feature `customer-keys`. `key_custody` names two keys held in the
customer's own key service; the agent keeps a key name, never key material.
The block holds exactly one sub-block naming the service: `openbao`, which
speaks the Transit API of OpenBao and HashiCorp Vault, or `pkcs11`, the socket
of `ebpfsentinel-pkcs11-bridge` in front of an HSM. A cloud KMS is not
supported yet: `sign_key` and `evidence_key` keep their meaning when one is
added. Stored evidence (the pcapng files of
`forensics.capture` and the reports written to `compliance.output_dir`) is
encrypted under a fresh AES-256-GCM data key per object, wrapped by
`evidence_key`. A key deleted or disabled in the key service makes the evidence it
wrapped unreadable, and a download says so. With this block and without the
licence feature the agent refuses to start rather than store evidence in
clear.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `key_custody.openbao.address` | string | required | HTTPS; plain HTTP only to this machine. No redirect is followed |
| `key_custody.openbao.mount` | string | `transit` | Mount of the Transit engine |
| `key_custody.openbao.ca_path` | string | none | CA trusted beside the platform's |
| `key_custody.openbao.namespace` | string | none | OpenBao namespace |
| `key_custody.openbao.auth.kubernetes` | object | none | `role`, `jwt_path`, `mount` (default `kubernetes`); on the chart, set `keyCustody.openbaoServiceAccountToken.enabled` |
| `key_custody.openbao.auth.approle` | object | none | `role_id_path`, `secret_id_path`, `mount` (default `approle`) |
| `key_custody.openbao.auth.token_path` | string | none | A file holding a token; exactly one of the three logins |
| `key_custody.pkcs11.socket_path` | string | required | Unix socket of `ebpfsentinel-pkcs11-bridge`; exactly one of `openbao` and `pkcs11` |
| `key_custody.sign_key` | string | none | Key `config sign --key-service` signs with: Ed25519, ECDSA P-256 or P-384, or ML-DSA-65 |
| `key_custody.evidence_key` | string | none | Key wrapping evidence data keys: `aes256-gcm96` in Transit, AES-256 on a token |

The file names where credentials are, never a credential: each is read at
login, and the token is renewed at two thirds of its lease. OpenBao itself can
be sealed by an HSM, which protects OpenBao's own storage; a Transit key
generated and kept inside the HSM needs OpenBao's external keys (2.7 and
later), which this product has not been tested against. Example and the Transit policy the agent
needs: `config/examples/key-custody.yaml` in the enterprise tree.

With `pkcs11`, the bridge loads the vendor's PKCS#11 module, logs in with the
token's user PIN and answers on the socket; the agent is a static binary,
loads no module and never sees the PIN. Run the bridge under the agent's uid
so the socket stays `0600`; `--allow-uid <uid>` lets in one more caller, the
console on the same host for example. Its settings are flags or
`EBPFSENTINEL_PKCS11_MODULE`, `EBPFSENTINEL_PKCS11_TOKEN_LABEL`,
`EBPFSENTINEL_PKCS11_PIN_FILE` and `EBPFSENTINEL_PKCS11_SOCKET`. On the token,
a key's name is the `CKA_LABEL` of its objects and each version is a `CKA_ID`
holding the version number in ASCII digits; the highest version signs and
wraps, older ones still unwrap. ML-DSA-65 needs a token offering
`CKM_ML_DSA`. Tested against SoftHSM2 2.7.0 and SoftHSM2's development branch
(ML-DSA-65), no vendor HSM. Example and the `pkcs11-tool` commands that
create the keys: `config/examples/key-custody-pkcs11.yaml` in the enterprise
tree.

### Validation Rules

- `license_path` cannot be empty if set
- `revocations_path` cannot be empty if set
- `license_clock_path` cannot be empty if set
- Custom pattern IDs must be unique (no collision with built-in `dlp-pci-*`, `dlp-pii-*`, `dlp-cred-*`)
- Custom pattern regex validated via Vectorscan `expression_info` at config load
- `l7_advanced.deep_inspect_rule_ids` entries cannot be empty or repeat
- `l7_advanced.tls_plaintext_workloads` selectors must name at least one of `container`, `cgroup` or `exe`, and no `tenant`, `namespace`, `pod` or `unit`
- `l7_advanced.block_source` must name a known `min_severity`, a `duration_secs` from 1 to 86400, a `max_active` from 1 to 65536, and `allow` entries that are addresses or CIDRs
- `l7_advanced.custom_inspect_patterns` entries need a unique id (no collision with a built-in pattern), a non-empty name, a regex Vectorscan accepts, and a known category and severity
- `extended_l7.rules` holds at most 4096 rules with unique ids and priorities of at least 1, each naming a known `protocol` and `action` and only that protocol's fields, with no empty pattern, a known MQTT packet type, NATS verb or CQL opcode, an AMQP version such as `0.9.1`, and addresses, CIDRs and port ranges that parse
- `ml_detection.anomaly_threshold` must be positive
- Tenant IDs must be unique, namespaces cannot overlap between tenants
- `ha.heartbeat_ms` and `ha.failure_threshold` must be > 0
- `fleet.data_dir` cannot be empty when set
- `file_watch.profiles` entries must be profile names, each given once, `file_watch.exclude` entries must be paths the file watch can name, and `file_watch.expected_baselines` must be an absolute path
- `host_rules.profiles` entries must be profile names, each given once, and `host_rules.exclude` entries cannot be empty
- `host_rules.tenants` entries must name a tenant of an enabled `enterprise.tenants` with at least one namespace, once each; `host_rules.exceptions` are at most 256, name pods, namespaces or a service account and no guest, and an exception naming a tenant names one given profiles
- `intel.marker_path` cannot be empty, enabled or not
- `intel.enabled` needs at least one `taxii` or `misp` source
- Every `intel` source needs an id of letters, digits, `-`, `_` and `.`, a URL the agent can parse, and `https` unless the host is loopback
- `intel.taxii[].auth` is `none`, `basic` or `bearer`; `basic` needs a `username`, and both `basic` and `bearer` need a `secret_file`
- `intel.misp[].key_file` cannot be empty
- `portal.join_secret` and `portal.join_secret_file` cannot both be set, enabled or not
- `portal.base_url` is required when `portal.enabled`, and must be `https` unless the host is `localhost`, `127.0.0.1` or `::1`
- `portal.state_path` cannot be empty
- `portal.agent_name`, when set, must survive the same checks the portal applies: non-empty after trimming, at most 253 characters, no control characters
- `portal.ca_cert_path` and `portal.join_secret_file` cannot be empty when set
- `portal.ingest_secret` and `portal.ingest_secret_file` cannot both be set, enabled or not, and `ingest_secret_file` cannot be empty when set
- `portal.telemetry_enabled` requires `portal.enabled`, and requires an ingest secret from the environment, the file or the inline field
