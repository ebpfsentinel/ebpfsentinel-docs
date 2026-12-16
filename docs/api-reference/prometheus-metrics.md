# Prometheus Metrics

## Which port each registry is on

There are two registries, told apart by their prefix, and which ports carry
them depends on which binary is running.

| Registry | Prefix | Scraped from | Also served on |
|----------|--------|--------------|----------------|
| OSS agent | `ebpfsentinel_` | `:9090/metrics`, the dedicated metrics listener (`agent.metrics_port`) | `:8080/metrics`, the control API (`agent.http_port`), and `:8444/metrics` where the enterprise agent is what is running |
| Enterprise agent | `ebpfsentinel_ent_` | `:8444/metrics`, the enterprise API (`--enterprise-port`) | - |

The OSS registry has a listener of its own so a scraper can reach it while the
control API port stays firewalled off. The enterprise agent runs no second
listener, so its single `/metrics` carries both registries in one exposition:
that binary builds the datapath itself and an estate running it has no other
port to read the datapath's own counters from. The prefixes are disjoint, so
nothing is declared twice and a query written against either registry reads the
same on either edition.

## How to read this page

Every family below is registered by one of the two agents. Two encoding rules
decide the name you actually query:

- A counter is registered without a suffix and the OpenMetrics text encoder
  appends `_total` to every sample. `alerts` is registered, `ebpfsentinel_alerts_total`
  is scraped. This page lists the scraped name.
- A histogram is sampled as `_bucket`, `_sum` and `_count`. The name in the
  table is the family; `histogram_quantile` reads the `_bucket` series.

A gauge carries no suffix at all, so a gauge named `_total` would be invalid
OpenMetrics rather than a naming preference.

## Renamed series

Two metrics changed name. Both were registered under a name ending in
`_total`, which the OpenMetrics text encoder appends to every counter sample
by itself, so one was exported twice over and the other carried a counter
suffix on a gauge.

| Old series | New series | Why |
|--------|------|--------|
| `ebpfsentinel_ids_ct_dying_total_total` | `ebpfsentinel_ids_ct_dying_total` | Registered as `ids_ct_dying_total`, so the encoder appended a second suffix. Nothing naming the intended series ever matched it |
| `ebpfsentinel_lb_vip_arp_replies_total` | `ebpfsentinel_lb_vip_arp_replies` | It is a gauge, and `_total` on a gauge is not valid OpenMetrics |

This is a breaking change for any dashboard panel, alert rule or recording
rule naming the old series: the query returns no data rather than an error, so
update the query rather than waiting for something to fail.

Four more changed name because the word they carried was wrong. The feature
they counted wrote no packet capture: it froze the forensic events a flow
produced inside the ring buffer and counted them, so a series named
`captures` promised a file nothing wrote. The four land in the first tagged
release, which is also the first release in which any of these series is
published, so an estate running a tagged build has only ever seen the new
names.

The agent now writes packet captures, and two of the old names are back with
that meaning: `ebpfsentinel_ent_forensics_captures_failed_total` and
`ebpfsentinel_ent_forensics_captures_expired_total` count pcapng captures, not
freezes (see [Forensics](#forensics)). A query written against the old names
before the rename now reads a different subject, and the freeze counts are the
`context_freezes` series in the right-hand column.

| Old series | New series | Why |
|--------|------|--------|
| `ebpfsentinel_ent_forensics_captures_triggered_total` | `ebpfsentinel_ent_forensics_context_freezes_triggered_total` | A trigger starts a context freeze, not a capture |
| `ebpfsentinel_ent_forensics_captures_completed_total` | `ebpfsentinel_ent_forensics_context_freezes_recorded_total` | A freeze is recorded in one step; there is no separate completion step to count |
| `ebpfsentinel_ent_forensics_captures_failed_total` | Nothing | A freeze always holds the alert that triggered it, so it cannot come back empty and there is no failure to count |
| `ebpfsentinel_ent_forensics_captures_expired_total` | `ebpfsentinel_ent_forensics_context_freezes_expired_total` | Retention sweeps frozen context, and no file is deleted with it |

## Removed series

Five metrics were registered and never written, so they exported nothing: a
panel or an alert rule naming one of them was always empty, which reads as a
quiet estate rather than as a metric nobody wired. Four of them restated a
counter the kernel already publishes, and are removed in favour of it.

| Removed series | Read instead | Why |
|--------|------|--------|
| `ebpfsentinel_bytes_processed_total` | Nothing | No datapath counts bytes per interface, so the family had no source at all |
| `ebpfsentinel_conntrack_expired_total` | `ebpfsentinel_packets_total{interface="CT_METRICS",action="evicted"}` and `action="closed"` | Expiry happens in the kernel, and the kernel already counts it |
| `ebpfsentinel_conntrack_kfunc_lookups` | `ebpfsentinel_packets_total{interface="CT_METRICS",action="kfunc_lookups"}` | Same counter under the kernel-map family, and as a counter rather than a gauge, so `rate()` works on it |
| `ebpfsentinel_conntrack_kfunc_hits` | `ebpfsentinel_packets_total{interface="CT_METRICS",action="kfunc_hits"}` | As above |
| `ebpfsentinel_conntrack_kfunc_misses` | `ebpfsentinel_packets_total{interface="CT_METRICS",action="kfunc_misses"}` | As above |

The same applies to the query rather than to the exporter: a panel naming a
removed series returns no data, which is what it was already doing.

## Kernel counter maps

`ebpfsentinel_packets_total` carries two kinds of series. A real NIC name in
`interface` is traffic on that link. A name ending in `_METRICS` is not an
interface at all: it is one of the per-CPU counter arrays an eBPF program
keeps, drained on the metrics poll, with `action` naming the counter slot.

There is no per-feature family for these counters. A drop counted by the
firewall is `ebpfsentinel_packets_total{interface="FIREWALL_METRICS",action="dropped"}`,
not `ebpfsentinel_firewall_dropped_total`, and the same fold-in holds for every
program below.

Counter slots are additive across releases, and a slot the kernel writes with
no exported label fails the build, so a counter cannot silently stop being
visible.

| `interface` | Program | `action` values |
|--------|------|--------|
| `FIREWALL_METRICS` | `xdp-firewall`, `xdp-firewall-reject` | `passed`, `dropped`, `errors`, `events_dropped`, `total_seen`, `rejected`, `mtu_exceeded`, `reject_throttled`, `frags_pulled`, `reject_global_throttled`, `reject_unanswerable` |
| `RATELIMIT_METRICS` | `xdp-ratelimit` | `passed`, `dropped`, `errors`, `events_dropped`, `total_seen`, `mtu_exceeded`, `throttled_passed` |
| `IDS_METRICS` | `tc-ids` | `matched`, `dropped`, `errors`, `events_dropped`, `total_seen`, `cgroup_resolved`, `cgroup_attributed`, `ct_kill_confirmed`, `l7_flow_dropped` (packets of a connection an L7 rule refused), `packets_captured`, `packets_lost`, `packets_truncated` (whole packets handed up for imported rules: copied, lost to a full ring buffer, cut at 2048 bytes), `mirror_copies_passed` (packets passed uninspected because they carry the forensics mirror's mark), `l7_over_budget` (L7 segments not captured because their connection direction had spent its capture budget) |
| `THREATINTEL_METRICS` | `tc-threatintel` | `matched`, `dropped`, `errors`, `events_dropped`, `total_seen` |
| `DNS_METRICS` | `tc-dns` | `inspected`, `emitted`, `errors`, `events_dropped`, `total_seen`, `queries_shed` (queries left out once the DNS ring is half full, keeping room for responses) |
| `DLP_METRICS` | `uprobe-dlp` | `write_events`, `read_events`, `errors`, `events_dropped`, `total_seen`, `out_of_scope`, `ktls_events`, `ktls_suppressed`, `ktls_unreadable`, `over_budget` (events cut because their process spent `dlp.process_events_per_second`) |
| `CT_METRICS` | `tc-conntrack` | `new`, `established`, `closed`, `invalid`, `evicted`, `errors`, `lookups`, `hits`, `total_seen`, `kfunc_lookups`, `kfunc_hits`, `kfunc_misses`, `kfunc_state_new`, `kfunc_state_established`, `kfunc_state_related`, `kfunc_state_invalid`, `kfunc_marked`, `kfunc_read_errors` |
| `NAT_METRICS` | `tc-nat-ingress`, `tc-nat-egress` | `snat_applied`, `dnat_applied`, `masq_applied`, `port_alloc_fail`, `errors`, `total_seen`, `nptv6_translated`, `hairpin_applied`, `reverse_applied`, `reverse_untracked`, `xfrm_steered`, `fou_encap`, `rewrite_dropped`, `xfrm_failed`, `port_exhausted`, `fou_failed` |
| `SCRUB_METRICS` | `tc-scrub` | `packets`, `ttl_fixed`, `mss_clamped`, `df_cleared`, `ipid_randomized`, `errors`, `hop_fixed`, `total_seen`, `tcp_flags_scrubbed`, `ecn_stripped`, `tos_normalized`, `tcp_ts_stripped`, `fragments_dropped` |
| `DDOS_METRICS` | `xdp-ratelimit`, `xdp-ratelimit-syncookie` | `syn_rcv`, `syn_flood_drops`, `icmp_pass`, `icmp_drop`, `amp_passed`, `amp_dropped`, `oversized_icmp`, `errors`, `events_dropped`, `conn_tracked`, `half_open_drops`, `rst_flood_drops`, `fin_flood_drops`, `ack_flood_drops`, `total_seen`, `syncookie_sent`, `syncookie_valid`, `syncookie_invalid` |
| `LB_METRICS` | `xdp-loadbalancer` | `forwarded`, `no_backend`, `bytes_forwarded`, `events_dropped`, `total_seen`, `mtu_exceeded`, `frags_pulled` |
| `QOS_METRICS` | `tc-qos` | `total_seen`, `shaped`, `dropped_loss`, `dropped_queue`, `delayed`, `errors` |

Three of these repay reading in pairs.

`conn_tracked` and the four flood counters under `DDOS_METRICS` only move when
`ddos.connection_tracking` is enabled, since that is what arms the TCP state
machine they belong to.

`reverse_applied` against `reverse_untracked` under `NAT_METRICS` says whether
replies find their way back. The NAT programs reverse their own translations:
each forward translation records the reply tuple in an LRU table, and
`reverse_applied` counts replies rewritten back to the address and port the
peer first saw. `reverse_untracked` counts forward translations whose reply
tuple could not be recorded, so their replies will leave untranslated; it
should stay at zero. `port_alloc_fail` counts a destination translation whose
reply tuple another flow already held; the newer flow takes it over. Source
translation and hairpin never take a tuple over: a flow that finds every
candidate port held is dropped and counted as `port_exhausted`.
`rewrite_dropped` counts packets dropped because a rewrite failed part way,
rather than sent half translated. `xfrm_failed` counts packets a rule steers
into an xfrmi device that could not be steered, dropped rather than sent in
clear, and `fou_failed` packets a rule wraps in FOU or GUE that could not be
wrapped, dropped rather than sent bare.

`kfunc_read_errors` under `CT_METRICS` is a correctness signal rather than a
volume one. The four `kfunc_state_*` counters read `nf_conn` fields at BTF
offsets resolved once at startup; a non-zero error count means the offsets no
longer match the running kernel, so those four are undercounting rather than
reporting an idle datapath.

`frags_pulled` under `FIREWALL_METRICS` and `LB_METRICS` counts frames larger
than one buffer (jumbo frames, hardware GRO aggregates) whose headers lay past
the first buffer and were pulled into it with `bpf_xdp_pull_data` so the parse
could read them. It stays at zero on a host whose kernel refuses that kfunc,
where such a frame takes the default policy unparsed; the `xdp_pull_data`
capability on `/api/v1/ebpf/kernel-features` says which case a host is in.

## Metrics Catalog

### Packet Processing

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_packets_total` | Counter | `interface`, `action` | Packets processed, per interface or per kernel counter map |
| `ebpfsentinel_packet_processing_duration_seconds` | Histogram | `program` | Time spent dispatching one datapath event. `program` is the event source: `firewall`, `ids`, `ratelimit`, `threatintel`, `ddos`, `lb`, `l7`, `dns`, `dlp`, or `unknown` for an event type this build does not know |
| `ebpfsentinel_worker_events_total` | Counter | `worker_id` | Events processed per dispatch worker |
| `ebpfsentinel_worker_processing_duration_seconds` | Histogram | `worker_id` | Event processing duration per dispatch worker |
| `ebpfsentinel_events_dropped_total` | Counter | `reason` | Events dropped before the pipeline. `reason` is `channel_full`, `alert_channel_full`, `parse_error`, or `unhandled_event_type` for a record whose type no handler reads (counted here rather than as a processed packet); `alert_channel_full_deferred` counts an alert that met a full channel and waited for room instead, because its processing kills the process behind the flow |

### Datapath Ring Buffers

Each eBPF program hands its events to userspace through a ring buffer. These
four metrics account for that handover, labelled by the producing program
(`source`): `xdp-firewall`, `xdp-ratelimit`, `xdp-loadbalancer`, `tc-ids`,
`tc-threatintel`, `tc-dns`, `tc-conntrack`, `uprobe-dlp`. `tc-qos` has no ring
buffer: it reports through its `QOS_METRICS` counters only, so a saturated
pipe adds nothing to the channel security alerts travel through.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ringbuf_events_total` | Counter | `source` | Records drained from the ring buffer |
| `ebpfsentinel_ringbuf_events_dropped_total` | Counter | `source`, `reason` | Records drained then lost before the processing pipeline. `reason="channel_full"` is backpressure on the processing channel; `decode_failed` and `truncated_record` mean the record itself could not be read |
| `ebpfsentinel_ringbuf_latency_seconds` | Histogram | `source` | Delay between the kernel committing a record and userspace draining it |
| `ebpfsentinel_ringbuf_drains_total` | Counter | `source`, `trigger` | Drain passes that found at least one record. `trigger="wakeup"` is a pass the kernel started because a batch had built up; `trigger="tick"` is the reader's own 10 ms drain collecting records that never reached that point |

Reading them together tells you where events are lost. The kernel refuses to
emit when the ring is above 75% full, and counts that refusal in the
`events_dropped` slot of the program's own metrics map. `ringbuf_events_total`
counts what userspace actually received, and `ringbuf_events_dropped_total`
counts what it received and then had to throw away because the processing
channel was saturated. A rising `ringbuf_latency_seconds` with no drops means
the pipeline is keeping up but falling behind; drops on top of it mean it is
not keeping up at all.

The programs do not wake the reader for every record. A record is committed
silently until 64 KiB are waiting in the ring, about 630 packet events or 15
DLP events, and only then does the kernel wake the reader, which drains the
whole batch in one pass. Anything that never reaches that point is collected
by the reader's own drain every 10 ms, so at a low event rate
`ringbuf_latency_seconds` sits at a few milliseconds rather than at the
microseconds a per-record wakeup would give, and under a flood the reader
wakes once per batch rather than once per packet. `ringbuf_events_total`
divided by `ringbuf_drains_total` for the same source is the batch size.
`tc-dns` is the exception: a DNS answer has to reach the domain cache before
the connection it resolved for, so it still wakes the reader for every record
and reports only `trigger="wakeup"`.

### Rules and Configuration

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_rules_loaded` | Gauge | `component` | Loaded rule count per component (`firewall`, `ids`, `ratelimit`, `qos`, `l7`, `threatintel`, `ddos`, ...) |
| `ebpfsentinel_rules_reloads_total` | Counter | `component`, `result` | Configuration reload attempts, by component and `result` (`success` or `failure`) |
| `ebpfsentinel_config_overlay_entries` | Gauge | `section` | Writes the control API made that the configuration file does not carry, per section of the [configuration overlay](../operations/config-overlay.md) |

### Alerts

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_alerts_total` | Counter | `component`, `severity`, `technique_id` | Total alerts produced. `technique_id` is the MITRE ATT&CK technique, empty when the rule maps to none |
| `ebpfsentinel_alerts_by_rule_total` | Counter | `component`, `rule_id` | Total alerts per rule |
| `ebpfsentinel_alerts_by_source_country_total` | Counter | `country` | Total alerts by the ISO 3166-1 alpha-2 code their source address resolved to through [GeoIP](../configuration/geoip.md), upper case. An alert whose source resolved to none, an agent with no GeoIP database and a system alert with no source address are all counted under `country="unknown"`, so the series add up to `ebpfsentinel_alerts_total`. Only the code is a label: no city, network or address is |
| `ebpfsentinel_alerts_dropped_total` | Counter | `reason` | Alerts dropped before delivery. `reason="dedup"` is a repeat inside the dedup window, `reason="throttle"` is the per-component rate limit, `reason="no_route"` is an alert no route wanted, `reason="no_sender"` is a route whose destination was never built |
| `ebpfsentinel_alerts_exported_total` | Counter | `destination` | Alerts accepted by an external sender's transport. Acceptance is an HTTP 2xx for a webhook, an SMTP hand-over for an email and a place in the batch queue for `otlp`, so for `otlp` it is not confirmation from the collector |
| `ebpfsentinel_alerts_export_failures_total` | Counter | `destination` | Alert exports that failed: one per alert the sender gave up on, and one per batch an OTLP flush could not deliver, since a batched exporter cannot say which alerts were in the batch it lost |
| `ebpfsentinel_alert_sender_circuit_state` | Gauge | `destination` | Alert sender circuit breaker state (0=closed, 1=half-open, 2=open) |
| `ebpfsentinel_alerts_sse_subscribers` | Gauge | - | Live SSE alert-stream subscriber count |
| `ebpfsentinel_alerts_grpc_missed_total` | Counter | - | Alerts a gRPC `StreamAlerts` subscriber missed by reading slower than the stream filled. The subscriber's stream then ends with `DATA_LOSS` naming how many, and the client subscribes again and backfills from `GET /api/v1/alerts` |
| `ebpfsentinel_false_positives_total` | Counter | `component`, `rule_id` | Alerts an operator marked as a false positive |
| `ebpfsentinel_host_refusals_total` | Counter | `rule`, `outcome` | Acts a host rule with `refuse` stopped in the kernel (`outcome="refused"`), or would have stopped in shadow or where the act was made before the kernel could refuse it (`outcome="would_have"`), per rule; written by [host rules](../features/host-rules.md#refused-in-the-kernel). `ebpfsentinel-agent host-rules refusals` and `/api/v1/host-rules/refusals` add the alerts lost and which mechanism decides on the node |
| `ebpfsentinel_workload_denials_total` | Counter | `rule_id`, `mode` | Socket operations each workload firewall rule refused, read from the kernel's own per-rule array rather than counted off the alerts, so a refusal whose record found no room in the ring buffer is still counted. `mode` is `enforce` or `observe`, a label rather than a second metric, so a rule moved from counting to refusing keeps one series. A rule that has refused nothing publishes no series, and `/api/v1/firewall/workload/rules` is the other half of the answer: it lists every rule in force, including the ones at zero |

### DDoS

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ddos_attacks_active` | Gauge | - | Currently active attack mitigations |
| `ebpfsentinel_ddos_attacks_detected_total` | Counter | `attack_type` | Total attacks detected by type |
| `ebpfsentinel_ddos_mitigations_total` | Counter | `attack_type` | Total mitigation actions applied by type |

The packets the datapath actually dropped are counted in the kernel, under
`interface="DDOS_METRICS"`. These three are the userspace detector's own view:
how many attacks it declared, not how many packets went with them.

### Firewall, Scrub, NAT and QoS

These four programs export no family of their own. Everything they count is a
slot in their kernel counter map, read on `ebpfsentinel_packets_total` under
`interface="FIREWALL_METRICS"`, `"SCRUB_METRICS"`, `"NAT_METRICS"` and
`"QOS_METRICS"`. Their loaded rule counts are on
`ebpfsentinel_rules_loaded{component=...}`.

Per-workload shaping is the exception, with families of its own keyed by the
`qos.cgroup_shaping` rule:

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_cgroup_shaping_bytes_total` | Counter | `rule_id` | Bytes sent by the cgroups held to the rule |
| `ebpfsentinel_cgroup_shaping_dropped_horizon_total` | Counter | `rule_id` | Packets dropped because their departure time fell past the rule's horizon |
| `ebpfsentinel_cgroup_shaping_achieved_bps` | Gauge | `rule_id` | Bits per second the rule's cgroups sent over the last read interval |

### Connection Tracking

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_conntrack_active` | Gauge | - | Currently tracked connections |

Everything else about conntrack is a slot under `interface="CT_METRICS"`.

### Flow Export

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_flows_exported_total` | Counter | `sink` | Flow records a sink accepted |
| `ebpfsentinel_flow_export_failures_total` | Counter | `sink`, `reason` | Deliveries a sink refused, by `config`, `permission`, `transport` or `error` |
| `ebpfsentinel_flows_dropped_total` | Counter | `reason` | Flow records lost, by `queue_full`, `conntrack_lag` or `sink_error` |

A flow the exporter could not place is always one of these counters and never a
silence. `ebpfsentinel_flows_dropped_total{reason="queue_full"}` rising means
the sinks are slower than the flow table; raise `queue_depth`, raise `sampling`
or fix the collector.

### L7 Requests per Service

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_l7_requests_total` | Counter | `service`, `role`, `protocol`, `outcome` | Requests read from L7 payloads, by `ok`, `error` or `unanswered` |
| `ebpfsentinel_l7_request_duration_seconds` | Histogram | `service`, `role`, `protocol` | Time from a request to its answer, answered requests only |

`service` holds at most 256 names before folding into `other`. What counts as
a request and a failure for each protocol, and how a service is named, is in
[L7 Firewall](../features/l7-firewall.md#requests-errors-and-duration-per-service).

### L7 Protocol on the Wrong Port

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_l7_port_promise_total` | Counter | `port`, `verdict` | Connections on a port that promises a protocol, judged `match`, `mismatch` or `unclassified` |
| `ebpfsentinel_l7_port_promise_uncounted_total` | Counter | - | Connections left unjudged because the table of judged connections was full |
| `ebpfsentinel_l7_flow_refusals_total` | Counter | `outcome` | L7 `deny` and `reject` verdicts: `refused` when the connection was written into the classifier's table of refused connections, `not_enforced` when it could not be (no classifier loaded, a UDP flow, the table write failed); the audit entry then reads `Alert` instead of `Drop` |
| `ebpfsentinel_l7_edge_verdicts_total` | Counter | `verdict` | What `tc-ids` decided on the first segment of a connection, before the server: `refused`, `allowed`, `logged`, `unmatched` (no compiled rule matched) or `unread` |
| `ebpfsentinel_l7_edge_unread_total` | Counter | `reason` | First segments `tc-ids` could not judge and let through to the agent: `segmented`, `too_long`, `non_ascii`, `not_http1_tls` |
| `ebpfsentinel_l7_edge_rst_rate_limited_total` | Counter | - | Requests refused before the server whose reset pair the per-source budget, shared with the firewall's `reject`, withheld |
| `ebpfsentinel_l7_http2_unread_total` | Counter | `reason` | Cleartext HTTP/2 connections whose header blocks stopped being decoded: `lost_bytes` (bytes of a frame header or header block were not captured), `hpack`, `too_large` (a header block over 16 KiB), `bad_frame`, `evicted` (more than 1024 connections read at once). Later requests on such a connection are not judged by L7 rules |

`port` takes only the twenty ports with a promise, so the label stays bounded.
What each port promises and when a connection is judged is in
[L7 Firewall](../features/l7-firewall.md#a-protocol-on-the-wrong-port).

### File Watch

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_file_changes_total` | Counter | `kind` | File changes seen on the watched filesystems, by kind |
| `ebpfsentinel_file_change_overflows_total` | Counter | - | Times file changes were lost because the kernel's queue was full |
| `ebpfsentinel_file_watch_filesystems` | Gauge | - | Configured paths whose filesystem is watched |
| `ebpfsentinel_file_watch_filesystems_refused` | Gauge | - | Configured paths whose filesystem could not be watched |
| `ebpfsentinel_file_drifts_total` | Counter | `what` | Differences between a file's baseline and a new reading of it: `content`, `content_unverified`, `mode`, `owner`, `extended_attributes`, `type_changed`, `disappeared`, `unreadable` |
| `ebpfsentinel_file_baselines` | Gauge | - | File baselines kept |
| `ebpfsentinel_file_baselines_refused_total` | Counter | - | Paths that got no baseline because the store was full |

`kind` is one of `created`, `written`, `attributes_changed`, `moved_out`,
`moved_in` and `deleted`. A change carrying several kinds at once counts once
under each. What is watched and why a filesystem is refused is in
[File Watch Configuration](../configuration/file-watch.md).

### Kernel Drop Reasons

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_kernel_drops_total` | Counter | `reason`, `interface` | Packets the kernel dropped, by the reason it gave and the interface the packet was on |
| `ebpfsentinel_kernel_drops_uncounted_total` | Counter | - | Kernel drops seen but not counted under a reason, because the table of pairs was full |

`reason` is the kernel's own name for the reason without its
`SKB_DROP_REASON_` prefix, and `interface` is the device name, `if<index>`,
`none`, or `any` for `TC_INGRESS` and `TC_EGRESS`, which are counted per
direction only, so both labels are bounded by the kernel's enumeration and the node's
devices. What each reason means is on
[Kernel Drop Reasons](../features/kernel-drops.md).

### TCP Health

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_tcp_retransmits_total` | Counter | `service`, `peer`, `role` | Segments retransmitted on an edge |
| `ebpfsentinel_tcp_resets_total` | Counter | `service`, `peer`, `role`, `direction` | Resets sent or received on an edge |
| `ebpfsentinel_tcp_connections_total` | Counter | `service`, `peer`, `role`, `outcome` | Connections opened, failed before being established, or closed after it |
| `ebpfsentinel_tcp_rtt_seconds` | Histogram | `service`, `peer`, `role` | Smoothed round-trip time sampled when a connection is established and when it leaves that state; sixteen buckets doubling from 64 microseconds |
| `ebpfsentinel_tcp_send_latency_seconds` | Histogram | `service`, `peer`, `role`, `stage` | Time from a write handed to the TCP stack until the queueing discipline took it (`stage="scheduled"`), the driver was handed it (`sent`) and the peer acknowledged it (`acked`), from the kernel's transmit timestamps; same buckets as the round trip |
| `ebpfsentinel_tcp_health_uncounted_total` | Counter | - | TCP events seen but not counted under an edge: the table was full, the layout was not written yet, a socket field could not be read, or a socket or write refused the transmit timestamps |

`service` is the workload holding the local socket, `no_listener` for a reset
sent where no socket exists, or `unattributed`; `peer` is the workload at the
other end when it runs on the same node and `off_node` otherwise. Both share a
cap of 256 names, beyond which a name is counted as `other`. `role` is
`client` or `server`, `direction` is `sent` or `received`, and `outcome` is
`opened`, `failed` or `closed`. What each one means is on
[TCP Health Per Edge](../features/tcp-health.md).

### Learning Mode

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_learning_edges` | Gauge | none | Distinct destination edges the open window holds, zero when no window is open |
| `ebpfsentinel_learning_observations_total` | Counter | `outcome` | Observations folded into the window, by `new_edge`, `known_edge`, `out_of_scope`, `unattributed`, `dropped` or `ignored` |

`ebpfsentinel_learning_observations_total{outcome="dropped"}` rising means the
window reached `learning.max_edges` and is refusing destinations, so the
document it produces is incomplete.

### IPS and Automated Response

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ips_blacklist_size` | Gauge | - | Current blacklist entry count |
| `ebpfsentinel_ips_blocks_total` | Counter | - | Total IPS enforcement actions applied |
| `ebpfsentinel_auto_responses_total` | Counter | `policy` | Auto-response enforcements applied, by the policy that matched. Only an enforcement that succeeded is counted; a policy that matched and failed to apply is logged and left out |
| `ebpfsentinel_ids_ct_dying_total` | Counter | - | Block-mode IDS verdicts that asked the datapath to kill the flow by collapsing its conntrack entry timeout (the name predates the timeout mechanism) |

### Threat Intelligence

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_threatintel_matches_total` | Counter | `feed` | IOC matches resolved against a threat-intelligence feed, by feed |
| `ebpfsentinel_threatintel_feed_indicators` | Gauge | `feed` | Indicators the feed yielded at its last successful refresh: addresses, domains and URLs together. A failed refresh leaves the value from the last one that worked |
| `ebpfsentinel_threatintel_feed_last_refresh_timestamp_seconds` | Gauge | `feed` | When the feed last refreshed successfully, in seconds since the epoch. `time() - ebpfsentinel_threatintel_feed_last_refresh_timestamp_seconds` is how stale the feed is; a failed refresh does not move it |
| `ebpfsentinel_threatintel_reload_duration_seconds` | Histogram | - | How long one full reload of the indicator sets into the eBPF maps took. The datapath matches against a partly written table for the whole of that reload, so this is the figure that says whether a feed has outgrown the host it is loaded on |
| `ebpfsentinel_threatintel_reload_indicators` | Gauge | - | Indicators the last full reload wrote. Read beside the duration: the two together give the per-indicator cost of a reload |
| `ebpfsentinel_ids_domain_matches_total` | Counter | `rule_id` | IDS rule matches driven by a domain pattern |

### DLP

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_dlp_scans_total` | Counter | - | Data scans performed |
| `ebpfsentinel_dlp_matches_total` | Counter | `rule_id` | Pattern matches, by pattern |
| `ebpfsentinel_dlp_scan_duration_seconds` | Histogram | - | Scan latency in seconds |

### Load Balancer

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_lb_backends_healthy` | Gauge | `service` | Backends passing health checks, per configured service (zero for a service that has been removed) |
| `ebpfsentinel_lb_vip_arp_replies` | Gauge | `vip` | Forged ARP replies per VIP (L2 VIP announcer, speaker only) |
| `ebpfsentinel_lb_vip_takeovers_total` | Counter | `vip` | Gratuitous-ARP takeovers per VIP (L2 VIP announcer) |
| `ebpfsentinel_lb_vip_speaker` | Gauge | - | 1 while this node answers ARP for its VIPs, 0 while it stays silent (L2 VIP announcer) |
| `ebpfsentinel_lb_vip_bgp_session_established` | Gauge | `peer` | 1 while the BGP session with this peer is established, 0 otherwise (BGP VIP announcement) |

Forwarded and unbackable packets are kernel slots, read on
`ebpfsentinel_packets_total{interface="LB_METRICS"}`.

### GeoIP

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_geoip_lookups_total` | Counter | `result` (`hit`/`miss`) | Total GeoIP database lookups, by resolution outcome |

There is no readiness gauge. A database that failed to load produces no
lookups at all, so `absent(rate(ebpfsentinel_geoip_lookups_total[5m]))` is the
query that says so, and `GET /api/v1/geoip/status` is the authoritative answer.

### DNS

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_dns_cache_entries` | Gauge | - | Current DNS cache entry count |
| `ebpfsentinel_dns_cache_hits_total` | Counter | - | DNS cache lookup hits |
| `ebpfsentinel_dns_cache_evictions_total` | Counter | - | DNS cache entries evicted (LRU and TTL expiry) |
| `ebpfsentinel_dns_blocked_domains_total` | Counter | - | Domains matched by the blocklist |
| `ebpfsentinel_dns_allowlist_queries_total` | Counter | `container`, `verdict` (`allowed`/`refused`) | Queries the DNS allow-list resolver decided for a container its list names. Only named containers are counted, so the label is bounded by the configuration |
| `ebpfsentinel_dns_injected_ips` | Gauge | - | IPs currently injected into the datapath from the DNS blocklist |
| `ebpfsentinel_domain_reputation_high_risk` | Gauge | - | Domains the reputation engine currently rates high risk |
| `ebpfsentinel_domain_auto_blocked_total` | Counter | - | Domains auto-blocked by the reputation engine |
| `ebpfsentinel_encrypted_dns_detections_total` | Counter | `protocol` (`doh`/`dot`), `resolver` | Encrypted DNS connections detected. A DoT detection reads the resolver out of the TLS SNI, which the client writes, so the label is capped at 64 distinct values per process and everything past the cap is counted under `resolver="other"` |

Queries observed on the wire are a kernel slot:
`ebpfsentinel_packets_total{interface="DNS_METRICS",action="inspected"}`.
A response that answers no query the agent saw leave, under the same
transaction id within 10 seconds, is counted under
`ebpfsentinel_packets_total{interface="dns",action="unsolicited"}` and does
not reach the DNS cache or the blocklist. A steady count on a host that sends
no DNS through an unwatched interface is someone answering questions nobody
asked.

### TLS Fingerprints

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_fingerprints_seen_total` | Counter | - | JA4 fingerprints computed from observed TLS ClientHellos. The fingerprint value is deliberately not a label: it is derived from bytes the client chose, so one series per value is an unbounded label set a peer controls. Read them from `GET /api/v1/fingerprints/summary` or `ebpfsentinel-agent fingerprints` |

### TLS Links

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_tls_handshakes_total` | Counter | `link`, `group` | TLS handshakes this process completed, by the link it completed on and the key-exchange group negotiated, read at scrape time from what the TLS stack itself reported. `group` is the IANA name (`X25519MLKEM768` is the hybrid post-quantum group, `X25519` and `secp256r1` are classical). `link` is `api` (REST listener), `grpc`, `flow-export`, `otlp` (the OpenTelemetry alert collector), `kubernetes` (the API server), `outbound` (every client that takes the process default: threat intelligence feeds, GeoIP, OIDC and JWKS, the heartbeat, and on the Enterprise agent alert and compliance mail, response webhooks and feed downloads), and on the Enterprise agent `api` (its own REST listener on 8444, when it terminates TLS), `ha-peer`, `federation`, `federation-peer`, `siem-syslog`, `siem-otlp`, `siem-splunk`, `siem-elasticsearch`, `siem-opensearch`, `siem-wazuh`, `siem-s3`, `siem-clickhouse`, `portal-reporting`, `content-channel`, `threat-intel-platform`, `compliance-webhook`, `alert-webhook`, `key-custody`, `tls-proxy-workload` and `tls-proxy-upstream`. A series appears once its link has completed one handshake |

### Zones

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_zone_packets_total` | Counter | `zone`, `action` | Packets decided per zone (`action` is `passed` or `dropped`). `zone="unzoned"` is traffic on interfaces no zone claims |
| `ebpfsentinel_zone_interfaces` | Gauge | `zone` | Interfaces bound to each zone |
| `ebpfsentinel_zone_policies` | Gauge | `zone` | Inter-zone policies whose source is this zone |

### Routing

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_routing_gateway_status` | Gauge | `gateway` | Gateway health (1=healthy, 0=unhealthy) |
| `ebpfsentinel_routing_gateways` | Gauge | - | Configured gateway count |
| `ebpfsentinel_routing_failovers_total` | Counter | - | Gateway failover events |

### Container Resolution

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_container_resolver_cache_hits_total` | Counter | - | Container identity resolved from cache |
| `ebpfsentinel_container_resolver_cache_misses_total` | Counter | - | Container identity resolved by reading `/proc` |
| `ebpfsentinel_container_resolver_errors_total` | Counter | - | `/proc` read failures during resolution |
| `ebpfsentinel_link_attach_gap_seconds` | Histogram | `kind` | Time from the first message announcing a workload link to the TC chain being attached to it |
| `ebpfsentinel_link_attach_unguarded_packets_total` | Counter | `kind` | Packets workload links carried, both directions, before the TC chain was attached to them |
| `ebpfsentinel_link_inspected_twice_seconds` | Histogram | `kind` | Time workload links were read both by the node agent and by a `pod` profile agent inside the pod, before the node agent stood back |

### Audit

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_audit_events_total` | Counter | - | Audit events recorded |
| `ebpfsentinel_audit_failures_total` | Counter | - | Audit write failures |

### System and eBPF

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_memory_usage_bytes` | Gauge | - | Process resident set size |
| `ebpfsentinel_cpu_usage_percent` | Gauge | - | Process CPU usage |
| `ebpfsentinel_open_fds` | Gauge | - | Open file descriptors held by the process |
| `ebpfsentinel_thread_count` | Gauge | - | Threads in the process |
| `ebpfsentinel_pcap_sockets_in_use` | Gauge | - | Packet-capture sockets borrowed from the pre-opened pool. Exported only where a pool exists: a deployment that opens its own capture socket has no series |
| `ebpfsentinel_pcap_sockets_pooled` | Gauge | - | Sockets the pre-opened pool holds. A capture refused while this equals the gauge above is a full pool rather than a broken agent |
| `ebpfsentinel_ebpf_program_status` | Gauge | `program` | eBPF program load status (1=loaded, 0=the load was refused). Only the programs this configuration asks for have a series: a feature turned off publishes none rather than a zero, so the gauge is alertable without knowing the configuration that produced it, and a feature turned off by a reload loses its series rather than freezing at its last value. `/api/v1/ebpf/status` is the other half of the answer and does list a disabled program as `false`. `program` is the artefact name, `xdp-firewall` and not `xdp_firewall`, the same word that endpoint and the fleet API use |
| `ebpfsentinel_ebpf_attach_blocked` | Gauge | - | Programs that loaded but could not be attached to any interface |
| `ebpfsentinel_ebpf_verifier_rejections` | Gauge | - | Program loads the kernel verifier refused. Exports nothing until something has been loaded, so an absent series is a datapath that never tried rather than one the verifier accepted |
| `ebpfsentinel_ebpf_link_handovers` | Gauge | - | Hooks whose program was replaced on a live link, so the interface was never left without one. A reload that moves the root of the XDP chain raises it once per interface |
| `ebpfsentinel_ebpf_link_handover_fallbacks` | Gauge | - | Hooks the kernel made the agent detach and attach again instead of replacing. Each one is a reload during which that interface carried nothing, and the agent logs it with the program named. Zero is what a supported kernel reports |
| `ebpfsentinel_ebpf_frozen_maps` | Gauge | - | Maps written once at load and made read-only behind that write, so no later write from userspace can reach them. The figure settles at what this kernel allowed and does not move afterwards |
| `ebpfsentinel_ebpf_map_freeze_refusals` | Gauge | - | Maps left writable because the kernel refused the freeze. The datapath is unaffected and only the protection is absent, which is why this is published rather than fatal |
| `ebpfsentinel_ebpf_map_fill_permille` | Gauge | `map` | How full a map is, in parts per thousand. Only the maps that refuse an insert when full are measured, so a map with no series here is one nobody could measure rather than one sitting empty |
| `ebpfsentinel_xdp_attach_mode` | Gauge | `interface`, `mode` | The XDP mode actually in force (1=in force). `mode` is `native`, `generic`, `offloaded`, `multiple` or `unknown` |
| `ebpfsentinel_bpf_token_used` | Gauge | - | eBPF loaded through a BPF token (1=token-loaded, 0=API-only or no eBPF) |
| `ebpfsentinel_kernel_capability_active` | Gauge | `capability` | Whether a capability above the kernel floor is active on this host (1=active, 0=inactive), set once at start-up with one series per capability. Decided from what the probes and attaches saw, never from the kernel version; why one is off and how to switch it on are in the `capabilities` block of `GET /api/v1/ebpf/kernel-features` |

## Enterprise Metrics

> Scraped from the enterprise API port (default `:8444/metrics`). Prefix:
> `ebpfsentinel_ent_`.
> With `auth.enabled: true` this endpoint needs a credential like the rest of
> the enterprise port: give the scrape job an `authorization` or an
> `X-API-Key` header, otherwise it gets `401`.

Everything under `ebpfsentinel_ent_` requires an Enterprise licence. An OSS
agent exposes none of it, so a panel mixing the two prefixes goes blank on an
OSS install rather than reading zero.

The tables below are the whole enterprise registry: every family it registers
is listed once, under the feature that writes it, with the name a query
returns data for. The same two encoding rules apply as above, so a counter is
listed with the `_total` the encoder appends and a gauge without it. A family
this page omits, or a name it carries that the registry does not expose, fails
`npm run check:metrics`.

### Renamed enterprise series

Five families were registered under a name ending in `_total`. The encoder
appends that suffix to every counter sample and to nothing else, so the
counter came out with two of them and the four gauges claimed on the wire to
be counters.

| Old series | New series | Why |
|--------|------|--------|
| `ebpfsentinel_ent_ml_rcf_anomalies_total_total` | `ebpfsentinel_ent_ml_rcf_anomalies_total` | Registered as `ml_rcf_anomalies_total`, so the encoder appended a second suffix. Nothing naming the intended series ever matched it |
| `ebpfsentinel_ent_fed_clusters_total` | `ebpfsentinel_ent_fed_clusters` | It is a gauge, and `_total` on a gauge is not valid OpenMetrics |
| `ebpfsentinel_ent_siem_connectors_total` | `ebpfsentinel_ent_siem_connectors` | As above |
| `ebpfsentinel_ent_tenant_total` | `ebpfsentinel_ent_tenants` | As above. The new name is plural because it counts tenants rather than describing one |
| `ebpfsentinel_ent_airgap_bundles_total` | `ebpfsentinel_ent_airgap_bundles` | As above |

This is a breaking change for any dashboard panel, alert rule or recording
rule naming an old series: the query returns no data rather than an error, so
update the query rather than waiting for something to fail.

### Fleet management

The control plane serving agent registration, heartbeats and fleet queries.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_fleet_registrations_total` | Counter | - | Agent registrations processed |
| `ebpfsentinel_ent_fleet_heartbeats_total` | Counter | - | Agent heartbeats received |
| `ebpfsentinel_ent_fleet_identity_queries_total` | Counter | - | Agent identity queries served |
| `ebpfsentinel_ent_fleet_config_version_queries_total` | Counter | - | Config version queries served |
| `ebpfsentinel_ent_fleet_flow_graph_queries_total` | Counter | - | Flow graph queries served |

### Multi-tenancy

Tenant lifecycle, per-tenant dispatch and quota enforcement.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_tenants` | Gauge | - | Total configured tenants |
| `ebpfsentinel_ent_tenant_alerts_total` | Counter | `tenant` | Tenant-scoped alerts dispatched |
| `ebpfsentinel_ent_tenant_audit_total` | Counter | `tenant` | Tenant-scoped audit entries |
| `ebpfsentinel_ent_tenant_quota_exceeded_total` | Counter | `tenant`, `resource` | Quota exceeded events by tenant and resource |
| `ebpfsentinel_ent_tenant_quota_usage_ratio` | Gauge | `tenant`, `resource` | Quota usage ratio (0.0-1.0) by tenant and resource |
| `ebpfsentinel_ent_tenants_added_total` | Counter | `source` | Tenants added dynamically by the source they came from |
| `ebpfsentinel_ent_tenants_suspended_total` | Counter | - | Tenants suspended |
| `ebpfsentinel_ent_tenants_activated_total` | Counter | - | Tenants reactivated after suspension |

There is no gauge carrying the configured limit itself. Usage is published as
a ratio so a panel needs no second series to be readable, and the limit is
read from `GET /api/v1/tenants/{id}/quota`.

### Role-based access control

Permission checks and role administration on the enterprise API.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_rbac_permission_checks_total` | Counter | `result` | RBAC permission checks by result |
| `ebpfsentinel_ent_rbac_role_changes_total` | Counter | `action` | RBAC role changes by action |
| `ebpfsentinel_ent_rbac_custom_roles` | Gauge | - | Number of custom RBAC roles |
| `ebpfsentinel_ent_rbac_role_assignments` | Gauge | - | Active role assignments |

### High availability

Leader election, failover, heartbeats and interface ownership in an HA pair or cluster.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_ha_elections_total` | Counter | `outcome` | HA leader elections by outcome |
| `ebpfsentinel_ent_ha_failovers_total` | Counter | `trigger` | HA failover events by trigger |
| `ebpfsentinel_ent_ha_heartbeats_sent_total` | Counter | - | HA heartbeats sent to peers |
| `ebpfsentinel_ent_ha_heartbeats_received_total` | Counter | - | HA heartbeats received from peers |
| `ebpfsentinel_ent_ha_role` | Gauge | - | Current HA role (0=follower, 1=candidate, 2=leader) |
| `ebpfsentinel_ent_ha_term` | Gauge | - | Current Raft term number |
| `ebpfsentinel_ent_ha_peers` | Gauge | - | Number of known HA peers |
| `ebpfsentinel_ent_ha_ebpf_active` | Gauge | - | Whether eBPF programs are active on this node (0/1) |
| `ebpfsentinel_ent_ha_split_brain_total` | Counter | `action` | Split-brain resolution actions |
| `ebpfsentinel_ent_ha_interface_takeovers_total` | Counter | `interface` | Interface takeovers in active-active mode |
| `ebpfsentinel_ent_ha_interface_releases_total` | Counter | `interface` | Interface releases after peer recovery |
| `ebpfsentinel_ent_ha_mode` | Gauge | `mode` | HA operating mode |
| `ebpfsentinel_ent_ha_owned_interfaces` | Gauge | - | Number of interfaces owned by this node |
| `ebpfsentinel_ent_ha_cluster_health` | Gauge | `health` | Cluster health state |
| `ebpfsentinel_ent_ha_degradation_entered_total` | Counter | `policy` | Degraded mode entries by policy |
| `ebpfsentinel_ent_ha_degradation_exited_total` | Counter | - | Degraded mode exits |
| `ebpfsentinel_ent_ha_peer_failure_count` | Gauge | `peer` | Consecutive heartbeat failures per peer |

### State replication

Delta and snapshot replication of runtime state between HA members.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_repl_deltas_sent_total` | Counter | `category` | Replication deltas sent by category |
| `ebpfsentinel_ent_repl_deltas_received_total` | Counter | `category` | Replication deltas received by category |
| `ebpfsentinel_ent_repl_snapshots_sent_total` | Counter | `category` | Full snapshots sent by category |
| `ebpfsentinel_ent_repl_snapshots_received_total` | Counter | `category` | Full snapshots received by category |
| `ebpfsentinel_ent_repl_lag` | Gauge | `category`, `follower` | Replication lag (sequence delta) by category and follower |
| `ebpfsentinel_ent_repl_bandwidth_rejected_total` | Counter | `category` | Replication attempts rejected by bandwidth limiter |
| `ebpfsentinel_ent_repl_errors_total` | Counter | `category` | Replication errors by category |

### Multi-cluster federation

Cluster registry, federated alert ingest and policy distribution.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_fed_cluster_registrations_total` | Counter | - | Cluster registrations |
| `ebpfsentinel_ent_fed_cluster_unregistrations_total` | Counter | - | Cluster unregistrations |
| `ebpfsentinel_ent_fed_clusters` | Gauge | - | Total registered clusters |
| `ebpfsentinel_ent_fed_clusters_online` | Gauge | - | Online clusters |
| `ebpfsentinel_ent_fed_alerts_ingested_total` | Counter | - | Federated alerts ingested |
| `ebpfsentinel_ent_fed_alerts_deduplicated_total` | Counter | - | Federated alerts deduplicated |
| `ebpfsentinel_ent_fed_policy_pushes_total` | Counter | - | Policy distribution pushes |
| `ebpfsentinel_ent_fed_policy_failures_total` | Counter | `cluster` | Policy distribution failures by cluster |
| `ebpfsentinel_ent_fed_alerts_sse_subscribers` | Gauge | `tenant` | Live federation alerts SSE subscribers by tenant scope |
| `ebpfsentinel_ent_fed_policies_applied_total` | Counter | `policy_type` | Federated policies applied locally by policy type |
| `ebpfsentinel_ent_fed_policy_apply_failures_total` | Counter | `policy_type` | Federated policy applies that failed and were rolled back, by policy type |
| `ebpfsentinel_ent_fed_policies_active` | Gauge | - | Federated policies currently applied on this cluster |

### SIEM export

Outbound event delivery to a SIEM connector, with its buffer and circuit breaker.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_siem_events_exported_total` | Counter | - | SIEM events exported |
| `ebpfsentinel_ent_siem_events_dropped_total` | Counter | - | SIEM events dropped |
| `ebpfsentinel_ent_siem_export_errors_total` | Counter | - | SIEM export errors |
| `ebpfsentinel_ent_siem_buffer_size_bytes` | Gauge | - | SIEM buffer size in bytes |
| `ebpfsentinel_ent_siem_circuit_state` | Gauge | - | SIEM circuit breaker state (0=closed, 1=half-open, 2=open) |
| `ebpfsentinel_ent_siem_connectors` | Gauge | - | Configured SIEM connectors |

### Automated response

Policy evaluation, response actions, SOAR webhooks, and the three things that
hold an action back: a cooldown, the never-act list and a rule's own ceiling.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_response_policy_evaluations_total` | Counter | - | Alerts evaluated against the response policy set |
| `ebpfsentinel_ent_response_actions_executed_total` | Counter | `action`, `outcome` | Response actions executed by action and outcome |
| `ebpfsentinel_ent_response_webhooks_sent_total` | Counter | `result` | SOAR webhook deliveries by result |
| `ebpfsentinel_ent_response_policies_active` | Gauge | - | Response policies currently enabled |
| `ebpfsentinel_ent_response_cooldowns_active` | Gauge | - | Response cooldowns currently holding an action back |
| `ebpfsentinel_ent_response_audit_trail_depth` | Gauge | - | Entries currently held in the response audit trail |
| `ebpfsentinel_ent_response_budget_refusals_total` | Counter | - | Actions refused because a rule's ceiling for the window was spent |
| `ebpfsentinel_ent_response_never_act_refusals_total` | Counter | - | Actions refused by the never-act list |
| `ebpfsentinel_ent_response_policies_in_dry_run` | Gauge | - | Enabled response policies that report and enforce nothing |
| `ebpfsentinel_ent_response_never_act_entries` | Gauge | - | Entries on the never-act list |
| `ebpfsentinel_ent_response_approval_decisions_total` | Counter | `decision` | Held actions answered, by `approved`, `refused`, `timeout_refused`, `timeout_executed`, or `queue_full` for one refused at a full queue |
| `ebpfsentinel_ent_response_approvals_pending` | Gauge | - | Actions waiting for a person to approve or refuse them |

`response_budget_refusals_total` carries no rule label on purpose: the values
would come from operator-chosen policy ids, which is an unbounded series, and
the rule is named in the alert the exhaustion raises and in the audit trail.

### Forensics

Forensic event ingest, the ring buffer holding it, the context freezes
triggered off it and the packet captures written beside them. A freeze copies
the events a flow produced inside the buffer window and writes no file; the
`captures` series count the pcapng files written when capture is on, and stay
at zero while it is off.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_forensics_sse_subscribers` | Gauge | - | Live forensic events SSE subscribers |
| `ebpfsentinel_ent_forensics_events_ingested_total` | Counter | - | Forensic events ingested into the ring buffer |
| `ebpfsentinel_ent_forensics_ring_buffer_depth` | Gauge | - | Forensic events currently held in the ring buffer |
| `ebpfsentinel_ent_forensics_ingestion_seconds_total` | Counter | - | Time spent ingesting forensic events |
| `ebpfsentinel_ent_forensics_context_freezes_triggered_total` | Counter | `component` | Context freezes triggered by the alert component that fired them |
| `ebpfsentinel_ent_forensics_context_freezes_recorded_total` | Counter | - | Context freezes that kept at least one event |
| `ebpfsentinel_ent_forensics_context_freezes_expired_total` | Counter | - | Context freezes removed by the retention sweep |
| `ebpfsentinel_ent_forensics_captures_written_total` | Counter | - | Packet captures written to disk |
| `ebpfsentinel_ent_forensics_captures_failed_total` | Counter | `reason` | Packet captures that wrote nothing: `no_packets`, `volume_cap`, `disk_pressure`, `too_many_pending`, `write_failed` |
| `ebpfsentinel_ent_forensics_captures_expired_total` | Counter | - | Packet captures deleted by retention |
| `ebpfsentinel_ent_forensics_captures_downloaded_total` | Counter | - | Capture files served to a caller |
| `ebpfsentinel_ent_forensics_capture_bytes_on_disk` | Gauge | - | Bytes every written capture adds up to |

### Compliance reporting

Report generation and control results per framework.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_compliance_reports_generated_total` | Counter | `framework` | Compliance reports generated by framework |
| `ebpfsentinel_ent_compliance_controls_passing` | Gauge | `framework` | Passing compliance controls by framework |
| `ebpfsentinel_ent_compliance_controls_failing` | Gauge | `framework` | Failing compliance controls by framework |
| `ebpfsentinel_ent_compliance_reports_stored` | Gauge | - | Total compliance reports stored |

### Analytics

Event ingest, trend reports, top talkers and flow queries.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_analytics_events_ingested_total` | Counter | `event_type` | Analytics events ingested by type |
| `ebpfsentinel_ent_analytics_trends_generated_total` | Counter | - | Analytics trend reports generated |
| `ebpfsentinel_ent_analytics_top_talkers` | Gauge | - | Number of tracked top-talkers |
| `ebpfsentinel_ent_analytics_events_buffered` | Gauge | - | Events in analytics buffer |
| `ebpfsentinel_ent_analytics_flow_queries_total` | Counter | - | Flow queries executed against the analytics store |

### ML anomaly detection

Baseline learning, streaming detectors and the Random Cut Forest.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_ml_anomalies_detected_total` | Counter | `severity` | ML anomalies detected by severity |
| `ebpfsentinel_ent_ml_suggestions_generated_total` | Counter | - | ML rule suggestions generated |
| `ebpfsentinel_ent_ml_feedback_submitted_total` | Counter | `label` | ML feedback submitted by label |
| `ebpfsentinel_ent_ml_baseline_samples` | Gauge | - | ML baseline sample count |
| `ebpfsentinel_ent_ml_model_loaded` | Gauge | - | Whether an ML model is loaded (0/1) |
| `ebpfsentinel_ent_ml_ewma_anomalies_total` | Counter | - | EWMA streaming anomalies detected |
| `ebpfsentinel_ent_ml_cusum_drifts_total` | Counter | - | CUSUM change-point drifts detected |
| `ebpfsentinel_ent_ml_heavy_hitter_alerts_total` | Counter | - | Heavy-hitter alerts raised, one per source over the threshold when a window closes |
| `ebpfsentinel_ent_ml_heavy_hitter_top1_bytes` | Gauge | - | Bytes of the heaviest source in the window that closed last |
| `ebpfsentinel_ent_ml_rcf_anomalies_total` | Counter | - | Random Cut Forest anomaly observations recorded |
| `ebpfsentinel_ent_ml_rcf_last_score` | Gauge | - | Most recent Random Cut Forest anomaly score |
| `ebpfsentinel_ent_ml_rcf_trees_count` | Gauge | - | Number of trees in the active Random Cut Forest |
| `ebpfsentinel_ent_ml_rcf_points_inserted_total` | Counter | - | Points inserted into the Random Cut Forest |
| `ebpfsentinel_ent_ml_rcf_entities_resident` | Gauge | - | Entities holding a baseline in the forest pool |
| `ebpfsentinel_ent_ml_rcf_threshold` | Gauge | - | Score threshold the detector is judging against |
| `ebpfsentinel_ent_ml_rcf_groups_opened_total` | Counter | - | Alert groups opened by the grouping pass |
| `ebpfsentinel_ent_ml_rcf_bytes_per_entity` | Gauge | - | Memory one resident entity costs, measured where a forest has been serialised and estimated until then |

### Deep DLP

Hyperscan content scanning and the blocks it triggers.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_dlp_hyperscan_scans_total` | Counter | - | Hyperscan DLP scans performed |
| `ebpfsentinel_ent_dlp_hyperscan_matches_total` | Counter | `pattern_id` | Hyperscan DLP matches by pattern |
| `ebpfsentinel_ent_dlp_blocks_total` | Counter | - | DLP block actions triggered |
| `ebpfsentinel_ent_dlp_patterns_loaded` | Gauge | - | DLP patterns currently loaded |
| `ebpfsentinel_ent_dlp_reloads_total` | Counter | `result` | DLP pattern reload attempts by result |

### Shadow AI and AI DLP

AI provider matching, exfiltration tracking and encrypted-DNS policy.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_ai_providers_loaded` | Gauge | - | Number of loaded AI provider entries |
| `ebpfsentinel_ent_ai_provider_matches_total` | Counter | `provider` | AI provider domain matches |
| `ebpfsentinel_ent_ai_shadow_detections_total` | Counter | `provider`, `action` | Shadow AI detections by provider and action |
| `ebpfsentinel_ent_ai_shadow_bytes_total` | Counter | `provider` | Bytes sent to AI providers (shadow AI) |
| `ebpfsentinel_ent_ai_dlp_scans_total` | Counter | - | AI DLP scans performed |
| `ebpfsentinel_ent_ai_dlp_matches_total` | Counter | `pattern_id` | AI DLP pattern matches |
| `ebpfsentinel_ent_ai_dlp_blocks_total` | Counter | - | AI DLP block actions |
| `ebpfsentinel_ent_ai_exfil_detections_total` | Counter | `detection_type` | AI exfiltration detections by type |
| `ebpfsentinel_ent_ai_exfil_bytes_total` | Counter | `provider` | Bytes tracked for AI exfiltration |
| `ebpfsentinel_ent_ai_enc_dns_detections_total` | Counter | `resolver`, `action` | Encrypted DNS policy detections |
| `ebpfsentinel_ent_ai_enc_dns_bypassed_total` | Counter | - | Encrypted DNS policy bypasses |

### DNS and beaconing detection

Domain-generation, tunnelling and C2 beaconing detectors.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_dns_dga_detected_total` | Counter | - | DGA-generated domains detected |
| `ebpfsentinel_ent_dns_tunneling_detected_total` | Counter | - | DNS tunneling domains detected |
| `ebpfsentinel_ent_beaconing_detected_total` | Counter | - | C2 beaconing suspects detected |

### L7 inspection and policy

Vectorscan pattern matching, per-protocol policy decisions and the analysis pipeline.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_l7_inspect_patterns_loaded` | Gauge | - | Number of Vectorscan patterns currently compiled in the L7 inspect engine |
| `ebpfsentinel_ent_l7_inspect_matches_total` | Counter | `category` | Vectorscan L7 pattern matches by category |
| `ebpfsentinel_ent_l7_inspect_scans_total` | Counter | - | Total L7 inspection scans (hits + misses) |
| `ebpfsentinel_ent_l7_policy_decisions_total` | Counter | `protocol`, `outcome` | Per-protocol L7 policy decisions by protocol and outcome |
| `ebpfsentinel_ent_l7_policy_violations_total` | Counter | `code` | L7 policy violations by machine-readable code |
| `ebpfsentinel_ent_l7_enrichments_produced_total` | Counter | `source`, `technique` | L7 alert enrichments emitted by source detector and MITRE technique |
| `ebpfsentinel_ent_l7_analyze_requests_total` | Counter | `protocol` | Requests to the L7 `/analyze` admin pipeline by protocol |
| `ebpfsentinel_ent_l7_analyze_duration_seconds` | Gauge | - | Most recent `/analyze` pipeline duration in seconds |

### TLS interception proxy

The inspecting proxy and the internal CA issuing its certificates.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_tls_connections_intercepted_total` | Counter | - | TLS connections intercepted |
| `ebpfsentinel_ent_tls_connections_bypassed_total` | Counter | - | TLS connections bypassed |
| `ebpfsentinel_ent_tls_certs_generated_total` | Counter | - | TLS certificates generated by internal CA |
| `ebpfsentinel_ent_tls_cert_cache_size` | Gauge | - | Minted certificates held by the internal CA, one live private key each |
| `ebpfsentinel_ent_tls_active_connections` | Gauge | - | Active TLS proxy connections |

### TLS intelligence

Fingerprint tracking, threat matching, crypto policy and the behavioural models.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_tls_intel_threat_entries_loaded` | Gauge | - | Number of loaded TLS threat entries |
| `ebpfsentinel_ent_tls_intel_threat_matches_total` | Counter | `category` | TLS threat matches by category |
| `ebpfsentinel_ent_tls_intel_fingerprints_tracked` | Gauge | - | Number of tracked TLS fingerprints |
| `ebpfsentinel_ent_tls_intel_anomalies_detected_total` | Counter | - | TLS behavior anomalies detected |
| `ebpfsentinel_ent_tls_intel_pqc_connections_total` | Counter | `status` | PQC connections by status |
| `ebpfsentinel_ent_tls_intel_pqc_compliance_ratio` | Gauge | - | PQC compliance ratio (0-100) |
| `ebpfsentinel_ent_tls_intel_crypto_violations_total` | Counter | `violation_type` | Crypto policy violations by type |
| `ebpfsentinel_ent_tls_intel_weak_protocol_seen_total` | Counter | - | Weak TLS protocol versions seen |
| `ebpfsentinel_ent_tls_intel_events_processed_total` | Counter | - | TLS intelligence events processed |
| `ebpfsentinel_ent_tls_intel_allowlist_skipped_total` | Counter | - | TLS threat matches skipped due to allowlist |
| `ebpfsentinel_ent_tls_intel_clustering_outliers_total` | Counter | - | TLS fingerprint clustering outliers detected |
| `ebpfsentinel_ent_tls_intel_cipher_downgrades_total` | Counter | - | Cipher suite or protocol version downgrades detected |
| `ebpfsentinel_ent_tls_intel_sni_cert_mismatches_total` | Counter | - | Connections whose SNI did not match the presented certificate |
| `ebpfsentinel_ent_tls_intel_session_resume_anomalies_total` | Counter | - | Session resumption anomalies detected |
| `ebpfsentinel_ent_tls_intel_ml_inferences_total` | Counter | - | TLS behavioural model inferences run |
| `ebpfsentinel_ent_tls_intel_ml_anomalies_total` | Counter | - | TLS behavioural model anomalies detected |
| `ebpfsentinel_ent_tls_intel_peer_group_anomalies_total` | Counter | - | Peer-group rarity anomalies detected |
| `ebpfsentinel_ent_tls_intel_peer_groups_tracked` | Gauge | - | Peer groups currently tracked |

### Extended TLS probes

The uprobe scanner attaching to userspace TLS libraries.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_tls_probes_binaries_discovered_total` | Counter | `library` | Binaries discovered by the extended TLS probe scanner, labelled by TLS library |
| `ebpfsentinel_ent_tls_probes_attached_total` | Counter | `library` | Extended TLS probes successfully attached, labelled by TLS library |
| `ebpfsentinel_ent_tls_probes_attach_failures_total` | Counter | `library`, `reason` | Extended TLS probe attach failures, labelled by library and reason |
| `ebpfsentinel_ent_tls_probes_binaries_tracked` | Gauge | `library` | Unique binaries currently tracked per TLS library |
| `ebpfsentinel_ent_tls_probes_scan_duration_seconds` | Gauge | - | Most recent extended TLS probe scan duration in seconds |
| `ebpfsentinel_ent_tls_probes_scan_warnings_total` | Counter | `library` | Warnings emitted during extended TLS probe scans, labelled by category |
| `ebpfsentinel_ent_tls_redirect_connections_total` | Counter | `outcome` | Connections of redirected workloads by what the kernel did: `redirected`, `refused` (destination not recorded, connection refused), `port_skipped` (selected workload, port not listed), `published` and `publish_failed` (the record moved under the source address, or not) |
| `ebpfsentinel_ent_tls_redirect_workloads` | Gauge | - | Cgroups the TLS redirect currently selects |
| `ebpfsentinel_ent_tls_redirect_attached` | Gauge | - | `1` when the TLS redirect hooks are attached |

The scanner itself is documented with the feature in
[Enterprise DLP](../features/enterprise/dlp.md).

### Content channel

What the subscription delivered, what this machine put in force, and what it
refused. The gauges are what an estate alerts on: a set whose version has not
moved while the fetches keep succeeding is content that is being skipped rather
than applied.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_content_fetches_total` | Counter | - | Requests to the portal for the published content bundle |
| `ebpfsentinel_ent_content_up_to_date_total` | Counter | - | Answers saying this machine already holds the current bundle |
| `ebpfsentinel_ent_content_applied_total` | Counter | `set` | Content sets put in force, by set |
| `ebpfsentinel_ent_content_skipped_total` | Counter | `set`, `reason` | Content sets left alone in a verified bundle, by set and reason (`agent_too_old`, `unknown_kind`, `already_in_force`, `pinned`), and sets the engine reading them refused (`reader_refused`) |
| `ebpfsentinel_ent_content_failures_total` | Counter | `reason` | Content fetches, verifications or applies that failed, by reason |
| `ebpfsentinel_ent_content_rollbacks_total` | Counter | `set` | Content sets put back to the version they replaced, by set |
| `ebpfsentinel_ent_content_set_version` | Gauge | `set` | Version of each content set the engine reading it holds, by set; zero until that engine holds one, and behind the version written when the engine refused it |
| `ebpfsentinel_ent_content_published_at_seconds` | Gauge | - | When the bundle in force was published, as seconds since the epoch |

A failure raises an alert as well as the counter, and only the first one in a
run of them does: a portal that is unreachable for a day is one alert and a
counter that keeps climbing, not a page every interval. The content already on
disk stays in force throughout.

### Air-gap

Offline bundle import and the features an air-gapped deployment turns off.

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `ebpfsentinel_ent_airgap_bundles_imported_total` | Counter | - | Successful bundle imports |
| `ebpfsentinel_ent_airgap_import_failures_total` | Counter | `reason` | Bundle import failures by reason |
| `ebpfsentinel_ent_airgap_bundles` | Gauge | - | Total bundles imported since startup |
| `ebpfsentinel_ent_airgap_features_disabled` | Gauge | - | Features disabled in air-gap mode |

## Scrape Configuration

### Prometheus

```yaml
scrape_configs:
  - job_name: ebpfsentinel
    static_configs:
      - targets: ['localhost:9090']
    scrape_interval: 15s

  # The enterprise port, which serves both registries. Where the enterprise
  # agent is the only one running, this job is the whole of it and the one
  # above has nothing to scrape. With `auth.enabled: true` it needs a
  # credential.
  - job_name: ebpfsentinel-enterprise
    scheme: https
    static_configs:
      - targets: ['localhost:8444']
    authorization:
      credentials_file: /etc/prometheus/ebpfsentinel-enterprise.token
    scrape_interval: 15s
```

### Grafana Dashboard

Import Prometheus metrics into Grafana for visualization. Key panels:

- **Traffic overview** - `rate(ebpfsentinel_packets_total[5m])` by action
- **Alert rate** - `rate(ebpfsentinel_alerts_total[5m])` by component and severity
- **Engine latency** - `histogram_quantile(0.99, rate(ebpfsentinel_packet_processing_duration_seconds_bucket[5m]))`
- **DDoS attacks** - `ebpfsentinel_ddos_attacks_active` and `rate(ebpfsentinel_ddos_attacks_detected_total[5m])`
- **DDoS drops** - `rate(ebpfsentinel_packets_total{interface="DDOS_METRICS",action="syn_flood_drops"}[5m])`
- **Blacklist size** - `ebpfsentinel_ips_blacklist_size`
- **DNS cache** - `ebpfsentinel_dns_cache_entries`
- **QoS shaping** - `rate(ebpfsentinel_packets_total{interface="QOS_METRICS",action="shaped"}[5m])` vs `action="dropped_queue"`
- **System health** - memory, CPU, eBPF program status

## Keeping this page honest

Every `ebpfsentinel_*` token in this documentation tree is checked against the
two registries by `npm run check:metrics`, which reads the registered families
out of the OSS agent source and the enterprise agent source and fails on a
name neither one exposes. It runs in both directions: a family that either
registry exposes and no page names fails the check as well, so this page is
the registry rather than a subset of it somebody remembered to write down.

Names that belong to a third binary (the dashboard server) or that are quoted
here only as a retired series are listed with their source in
`scripts/known-metrics.json`. An entry in that list that no page names fails
the check too, so the exception register shrinks rather than accumulates.

The slot an `action` label names is checked the same way, by
`npm run check:ebpf-metric-slots`. The per-CPU counter arrays the datapath
writes are turned into `action` labels by one table in the OSS agent, and that
table is the source of truth: a feature page carrying a slot table marks it
with `<!-- ebpf-metric-slots: <map> -->` and every row is held to the agent's
index, name and order, while a bullet of the form
`interface="<map>", action}` has to enumerate the whole map, a `*` standing for
a family of slots. Any `action="name"` written beside an `interface=` is
checked against that map as well. Slot tables had drifted by a name and by a
counter across two audits without anything failing, which is why they are
checked rather than proofread.

Both checks run on every pull request against a fresh checkout of both agents,
so a family renamed in either one breaks this page's build rather than a
Grafana panel somebody opens a month later.
