# ML Anomaly Detection

> **Edition: Enterprise and above**

## Overview

Machine learning-based behavioral anomaly detection that identifies threats without signature rules. The ML pipeline runs several detection engines, each covering a different class of anomaly, and emits MITRE ATT&CK-mapped alerts. The engines that read the same traffic window are fused into one severity score; the engines that read something else alert on their own.

**Detection engines:**

| Engine | What it catches | Learning period |
|--------|----------------|-----------------|
| **Baseline** | Deviations from learned normal traffic behavior (Z-score) | 7 days (configurable) |
| **EWMA** | Gradual drift and short-term spikes (exponential moving average) | None - scores from first sample |
| **CUSUM** | Sustained mean shifts (slow-ramp DDoS, gradual exfiltration) | None - immediate |
| **ONNX Model** | Custom anomalies via user-trained autoencoder models | Pre-trained offline |
| **Random Cut Forest** | Correlated multi-feature anomalies no single feature reveals | None - a forest per entity, built as it observes and reloaded after a restart |
| **Heavy-Hitter** | Elephant flows / top talkers (Space-Saving counters) | None - a bounded table |
| **DNS Entropy** | DGA domains and DNS tunneling (Shannon entropy + Markov model) | None - pre-trained bigram model |
| **TLS Clustering** | Novel/spoofed TLS fingerprints (Mini-Batch K-Means) | None - browser-seeded centroids |
| **C2 Beaconing** | A client reaching one destination at a regular interval (TLS handshake timing) | None - judged from the third handshake |

**Four of the nine are fused.** Baseline, EWMA, CUSUM and the ONNX model all
score the same completed feature vector, so their verdicts are combined into one
alert per window at `max(severity)`.

Every other engine on that list alerts on its own path and is fused with
nothing, because each reads something different: Random Cut Forest scores the
same vector but reports the features that made it unusual, which a fused
severity would discard; Heavy-Hitter counts sources rather than windows; and DNS
entropy, TLS clustering and beaconing each read a different kind of event
entirely. An operator counting alerts should expect at most one fused anomaly
per window plus whatever those five raised.

---

## Architecture

```
PacketEvent (eBPF kernel)
  └── MultiWindowAggregator (1min / 5min / 15min)
        │
        ├── FeatureVector (14 features)
        │     │
        │     ├── fused path
        │     │     ├── TrafficBaseline → AnomalyScorer (Z-scores)
        │     │     ├── EwmaEngine (streaming, per-feature exponential decay)
        │     │     ├── CusumEngine (cumulative sum, per-feature drift detection)
        │     │     ├── Optional: OnnxEngine (reconstruction error, scored vs its own history)
        │     │     └── fuse_scores() → one Alert (MITRE ATT&CK mapped)
        │     │
        │     └── independent path
        │           └── Optional: RcfDetector (one Random Cut Forest per entity)
        │                 ├── adaptive threshold (drift detector + tail quantile)
        │                 ├── Platt calibration (score → probability)
        │                 ├── attribution (which features drove the score)
        │                 ├── grouping (a burst → one finding)
        │                 └── own Alert, ranked queue, state saved to disk
        │
        └── TopTalkerTracker (Space-Saving counters)
              └── threshold check → Alert

DNS Query → DnsEntropyEngine (Shannon entropy + Markov bigram)
              └── DGA / tunneling flag → Alert

TLS ClientHello → TlsClusteringEngine (Mini-Batch K-Means)
                    └── outlier flag → TLS Intelligence alert enrichment

TLS ClientHello → BeaconingDetector (handshake times per source, destination, port, JA4)
                    └── regular interval → suspect
```

---

## Feature Vector

Each `FeatureVector` contains 14 numeric features computed from aggregated traffic within sliding windows:

| # | Feature | Description |
|---|---------|-------------|
| 0 | `packet_rate` | Packets per second |
| 1 | `byte_rate` | Bytes per second |
| 2 | `tcp_ratio` | TCP fraction (0.0-1.0) |
| 3 | `udp_ratio` | UDP fraction |
| 4 | `icmp_ratio` | ICMP fraction |
| 5 | `other_ratio` | Other protocols fraction |
| 6 | `port_entropy` | Shannon entropy of destination ports (bits) |
| 7 | `unique_src_ips` | Unique source IPs (exact count) |
| 8 | `unique_dst_ports` | Unique destination ports |
| 9 | `avg_payload_size` | Mean payload in bytes |
| 10 | `std_payload_size` | Standard deviation of payload |
| 11 | `connection_count` | Total connections in window |
| 12 | `dst_ip_cardinality` | HyperLogLog estimate of unique destination IPs |
| 13 | `flow_cardinality` | HyperLogLog estimate of unique (src, dst, port) tuples |

Features 12-13 use **HyperLogLog** counters (precision=12, ~1.5 KB each, <1.6% error) for memory-efficient cardinality estimation.

---

## Detection Engines

### Baseline Scoring

Learns normal traffic behavior over a configurable period (default: 7 days) using Welford's online algorithm for per-feature mean and variance. After learning, scores incoming feature vectors by weighted Z-score.

**Severity thresholds** (derived from `anomaly_threshold`, default 2.0):

| Severity | Threshold |
|----------|-----------|
| Normal | < 2.0 |
| Low | >= 2.0 |
| Medium | >= 3.0 |
| High | >= 4.0 |
| Critical | >= 5.0 |

**Scopes:** Global, PerInterface, PerSubnet, or PerService baselines.

### EWMA Streaming

Exponentially Weighted Moving Average with adaptive variance. No learning period - catches drift the baseline adapts to.

```
mean     <- alpha * value + (1 - alpha) * mean
variance <- alpha * (value - mean)^2 + (1 - alpha) * variance
z_score  = |value - mean| / sqrt(variance)
```

Defaults: `alpha=0.01`, `threshold=3.0`, `warmup_samples=100`.

**Severity thresholds** (multiples of `ewma_threshold`, so they move when you tune it):

| Severity | Threshold | At the default `threshold=3.0` |
|----------|-----------|-------------------------------|
| Normal | < `threshold` | < 3.0 |
| Low | >= `threshold` | >= 3.0 |
| Medium | >= 1.5x `threshold` | >= 4.5 |
| High | >= 2x `threshold` | >= 6.0 |
| Critical | >= 2.5x `threshold` | >= 7.5 |

This is a different scale from the baseline's fixed 2 / 3 / 4 / 5, and the ONNX model below uses this one too. See [Score Fusion](#score-fusion) for what that means when the two disagree.

### CUSUM Change-Point Detection

Two-sided Cumulative Sum detects sustained mean shifts. Catches slow-ramp DDoS and gradual exfiltration that EWMA adapts to over time.

```
S+ = max(0, S+ + (x - mu - k))     # detects increases
S- = max(0, S- - (x - mu + k))     # detects decreases
Alert when S+ > h or S- > h
```

Per-feature accumulators with configurable slack `k` (default: 0.5) and threshold `h` (default: 5.0). Reports drift direction, magnitude, and duration.

**Severity thresholds** (on the normalised score, which is the largest accumulator divided by `h`, so 1.0 is exactly at threshold):

| Severity | Threshold |
|----------|-----------|
| Normal | < 1.0 |
| Low | >= 1.0 |
| Medium | >= 2.0 |
| High | >= 3.0 |
| Critical | >= 4.0 |

### ONNX Model Inference

Optional user-trained autoencoder model loaded via ONNX Runtime. The model reconstructs the feature vector and the pipeline takes the mean squared error between input and output: high error = anomaly. Models can be hot-swapped at runtime without restart.

That raw error is in no fixed unit - it depends on the model, on how the features were scaled when it was trained, and on how well it converged - so it is never compared against a constant. It is judged as a Z-score against its own history:

```
z = |error - mean(error)| / sqrt(variance(error))
```

with the mean and variance maintained by the same EWMA accumulator used elsewhere on this page. Consequences worth knowing before you deploy a model:

- **The knobs are the EWMA ones.** `ewma_alpha`, `ewma_threshold` and `ewma_warmup_samples` govern the reconstruction score too. There is no separate model threshold, because an operator who slows the moving average down means that for the pipeline rather than for one engine of it.
- **The model contributes nothing until it is warmed up.** Until `ewma_warmup_samples` reconstruction errors have been observed, the engine scores every window Normal. A brand-new model is silent, not clean.
- **A hot swap resets the history.** The new model's errors are on a different scale from the old one's, so the warm-up starts again on load.
- **The model raises severity but attributes nothing.** An autoencoder reconstructs the whole vector at once, so when it is the only engine that scored a window the resulting alert carries an empty `feature_scores` and `top_features`. Use Random Cut Forest below when per-feature attribution is what you need.

`GET /api/v1/enterprise/ml/status` reports both halves of that state as `model_warmed_up` and `model_sample_count`.

### The Delivered Base Model

A machine with no model of its own receives one through the [content channel](content-channel.md) - what that model is, what it was trained on and what it is not claimed to detect is on [The Base Anomaly Model](base-model.md) - as the `ml-models` set: an ONNX graph (`base-model.onnx`) and the model card that states what it was measured to detect (`model-card.json`). The agent looks at the content directory once a minute and takes the model in only when the set's version moved, so a fetched bundle, an imported one, a rollback and a pin all take effect without a restart.

A delivered model is checked twice before it scores anything, and a model that fails either check never replaces the one running:

1. **Against the signed set.** Both files must be listed in the set the bundle signed, with the digest it signed. The card must parse, and must name the one kind of model this agent runs.
2. **On this machine.** The graph is loaded by the runtime, its own metadata must state the version and the kind the card states, and it is measured on the same held-out synthetic windows the card was produced from. A model above its false positive ceiling, or below its detection floor on a scenario it claims, is refused.

A refused model is reported with the reason it failed, and the model that was running keeps running; the set's version is remembered, so the same refused model is not measured again on every pass. To stop a newer model arriving while one is being looked at, pin the set (`content pin --set ml-models`); to go back to the one before, roll it back.

**A model configured on the host always wins.** A `model_path` in the configuration is the operator's choice, and a delivered model never replaces it: the delivered one is reported as `superseded` and left unused for as long as the configured file is the running model.

### Score Fusion

Baseline, EWMA, CUSUM and the loaded model score every completed `FeatureVector`, and those four are fused:

```
final_severity = max(baseline, ewma, cusum, model)
```

The most sensitive of the four drives the alert. An engine that is not configured, or that has not warmed up, contributes nothing rather than contributing a Normal.

**The four severities are not on one scale, and that is what decides which engine wins.** The baseline classifies an absolute Z-score against fixed bands; EWMA and the model classify a Z-score against multiples of `ewma_threshold`; CUSUM classifies a magnitude against multiples of `h`. At the defaults a Z-score of 5 is Critical to the baseline and only Medium to EWMA, so the baseline is the sensitive one and raising `anomaly_threshold` is what moves the fused severity. Lowering `ewma_threshold` below 2.0 flips it the other way, at which point EWMA drives most alerts. Tune the two together, and read the engine label on the alert to see which one actually settled the severity.

If every engine that scored the window called it Normal, no alert is emitted at all.

Each fused alert carries a label naming **exactly** the engines whose own severity equalled the final severity, joined with `+`:

| Label | Meaning |
|-------|---------|
| `baseline` | Only the baseline reached this severity |
| `ewma+cusum` | EWMA and CUSUM both reached it; baseline and model were lower or absent |
| `baseline+ewma+cusum+model` | All four agreed on the severity |

An engine that ran and stayed below the final severity is not named, because naming it would say it drove an alert it did not drive.

No other engine on this page is part of that fusion.

### Random Cut Forest

Optional. Random Cut Forest observes the same `FeatureVector` the fused engines do, but reports **which dimensions** made the point unusual, which is what the fused severity cannot carry. It therefore emits its own alert on its own path and is deliberately not folded into `fuse_scores`.

- No learning period: the forest builds as it observes, and scores once it holds enough points.
- Hyperparameters are validated by `anomstream` against the AWS reference implementation. A rejected configuration logs a warning and disables the detector rather than aborting the service.
- Attribution is read live from the forest, so an alert raised before the forest can attribute carries an empty `top_features` rather than a guessed one.

#### One baseline per entity

A host is not a workload. A node running a database, an ingress controller and a
batch job has one traffic profile made of three, and a single baseline over the
three learns that everything is normal. The detector therefore holds a **pool of
forests keyed by entity** - the tenant and the workload the sample was attributed
to - and a sample with no workload is keyed `unattributed`, which is its own
entity rather than a sample folded into somebody else's baseline.

Every datapath event names the cgroup the packet's socket belongs to. The
workload is read off that cgroup through the same process table that names an
alert's workload, and labelled the way an operator names it: `namespace:pod` on
a Kubernetes node, else the container id, else the systemd unit, else the
executable's file name with its cgroup (`curl@cgroup:<id>`), since one
executable runs in many cgroups. No label holds a `/`, which the written form
`tenant/workload` keeps for the tenant. A cgroup the process table holds nothing for yet is still a
workload of its own, labelled `cgroup:<id>` with the kernel's number for it; a
label is read again after a minute, so a container named once its processes are
known moves to its name. The tenant is the one whose subnets hold the source or
the destination address, by the rule the tenant alert views use, and is absent
on a node without tenants. A transited flow, an XDP event and a packet from the
root cgroup carry no cgroup and are `unattributed`. These labels are what
`/rcf/scores` names and what `/rcf/attribution` takes as `tenant` and `workload`.

The pool is bounded by `pool_capacity`. When it is full the least recently seen
entity is evicted, and an entity silent for `entity_idle_secs` loses its baseline
whether the pool is full or not. Evictions and creations are counted for the life
of the process, so a pool that is churning says so rather than looking merely
busy.

**The memory this costs is a published figure, not a guess.** An entity's forest
holds `num_trees` trees of `sample_size` points in 14 dimensions, so at the
defaults it is roughly 2.5 MiB, and a full pool of 64 entities roughly 160 MiB.
`/api/v1/enterprise/ml/rcf/status` reports both the estimate and, once a forest
has been serialised for persistence, the measured figure, together with what a
full pool would cost at the configured capacity. Read it before raising
`pool_capacity` on an estate with ten thousand workloads: the answer is a number
you can multiply, and the same figure is exported as
`ebpfsentinel_ent_ml_rcf_bytes_per_entity`.

#### A baseline that survives a restart

Every baseline in the pool is written to the agent's state store every five
minutes and once more on the way out, and reloaded at start. Without it a restart
puts every detector back into its warm-up, during which it is both noisy and
blind - which is exactly when an operator restarts an agent.

The format is versioned. A state entry written by an incompatible version, or
truncated, is **discarded with a log line naming how many entries went** rather
than misread, and those entities relearn. The file lives at
`/var/lib/ebpfsentinel/ml_state.redb`; the agent creates the directory when it
is missing, so a container that does not mount a volume there keeps its
baselines in the container's own layer and loses them with the container. Where
the directory cannot be created at all, the startup log says the baselines will
not survive a restart.

#### What the probability means

A raw score of `1.7` is a number on a scale nobody outside this estate owns. Once
analysts have confirmed or dismissed enough anomalies, Platt scaling fits a
logistic over the labelled scores, and the queue reports a **probability**: "83%"
means 83% of the labelled alerts that scored like this one were real.

Until the fit exists there is no probability at all - the field is absent, the
queue ranks on the raw grade, and the surface says the figure is not yet
calibrated. An invented probability is worse than a raw score, because it is a raw
score that looks trustworthy. The fit needs at least eight confirmations **and**
eight dismissals, refits every 32 further verdicts, and keeps the most recent
`calibration_capacity` labelled scores. Feedback is submitted through
`POST /api/v1/enterprise/ml/feedback`; `/rcf/status` reports whether a fit exists
and how many labels of each kind it rests on.

#### Thresholds that move, and say why

With `adaptive_threshold` on, the configured `anomaly_threshold` is a starting
point rather than a constant. After `min_observations` samples the detector reads
a high quantile of what this entity's scores actually look like, and a drift
detector watches for the distribution changing underneath it. The threshold is
clamped to between half and four times the configured figure, so adaptation can
never silence the detector or turn it into a pager.

`/rcf/status` reports the threshold in force, the one before it, and the reason it
moved:

| Reason | Meaning |
|--------|---------|
| `static` | Not enough observations yet - the configured threshold is in force |
| `quantile` | The tail of this entity's own score distribution moved it |
| `drift` | The distribution changed, so the threshold was refitted on the new one |

The figure in force is also exported as `ebpfsentinel_ent_ml_rcf_threshold`.

#### A burst is one finding

A scan, a backup window or a misconfigured client raises the same alert a few
hundred times. With `group_alerts` on, near-duplicates are folded into a group and
the queue shows the group once, with its size and its worst member. Alerts are
compared on their **attribution** rather than on their score, so two bursts that
are both "unusually high packet rate" group together while a burst of "unusual
port entropy" stays a separate finding. A group closes after fifteen minutes with
nothing joining it.

An analyst who thinks a group collapsed two different things says so with
`POST /api/v1/enterprise/ml/rcf/groups/{group_id}/reject`: the group is split, its
members regroup on their own, and the similarity bar rises a notch. Disagreement
makes the grouping more conservative rather than being noted and forgotten.

#### The ranked queue

`/api/v1/enterprise/ml/rcf/queue` is the detector's own queue, ordered by
calibrated probability where a calibration exists and by score where it does not,
with each row carrying its entity, its probability, the features that drove it and
its group. The response says which of the two orders it used, so a reader never
has to infer it from the numbers.

**Severity thresholds** (on the RCF score, which is not a Z-score):

| Severity | Threshold |
|----------|-----------|
| Normal | < 1.5 |
| Low | >= 1.5 |
| Medium | >= 2.0 |
| High | >= 3.0 |
| Critical | >= 4.0 |

Scores and attribution are readable directly through `/api/v1/enterprise/ml/rcf/scores` and `/api/v1/enterprise/ml/rcf/attribution`. Every score record names the entity it was scored against; `/rcf/attribution` takes an optional `tenant` and `workload` to pick the baseline the supplied point is judged against, and judges it against the unattributed baseline when neither is given.

Each score record on `/rcf/scores` carries the window it was aggregated over as `OneMin`, `FiveMin` or `FifteenMin`, and an `is_anomalous` flag that is true at or above the configured `anomaly_threshold` - `1.5` by default, so anything the table above calls Low or worse is flagged. The `window` query parameter of `/rcf/attribution` is spelled differently on purpose: it takes `one_min`, `five_min` or `fifteen_min` and defaults to `one_min`.

---

## Heavy-Hitter Detection

Identifies the heaviest sources by byte volume using **Space-Saving** counters in
bounded memory: one table of `heavy_hitter_k` counters per window, with the
guarantee that any source above `total / k` of the window is resident in it.

- Table size: `heavy_hitter_k` counters (100 by default), amortised constant cost per packet
- Bytes counted: every datapath event the agent receives carries the length of
  the packet it reports, link-layer header included (the frame length in XDP,
  the socket buffer length in TC), and that length is what the table adds up.
  A packet the datapath passes without an event is not counted, so the table
  sees the traffic your rules log, drop or rate-limit: a `log` rule on the
  ports you care about is what puts a flow in front of it.
- Window: the service closes its own window every `heavy_hitter_window_secs`
  (60 by default, 1 to 3600 accepted) on a timer that stops with the agent,
  whether or not traffic arrives, and keeps the closed window so a reader has
  something to compare against while the live one fills
- **Threshold alerting:** when a window closes, every source whose share of
  the window's bytes reached `heavy_hitter_threshold_pct`, and which sent at
  least `heavy_hitter_min_bytes` in it (64 MiB by default, so the loudest of a
  handful of packets is not called heavy), raises one alert. It goes through
  the alert store and onto the event bus exactly as an ML anomaly does, so it
  is listed by `/api/v1/alerts` and `/api/v1/enterprise/ml/alerts`, exported to
  every SIEM and counted by `ebpfsentinel_ent_ml_heavy_hitter_alerts_total`.
  The alert has component `ml-anomaly`, rule `ml-heavy-hitter`, engine
  `heavy-hitter`, top feature `byte_rate` (hence the volumetric MITRE
  mapping), the source as its source address, and the share in percent as its
  score; it is High at half of the window or more, Medium below
- Every row states its own slack: `estimated_bytes` is never an underestimate, and `error_bytes` is the worst case by which it overstates
- `/api/v1/enterprise/ml/heavy-hitters` reads the live window, so it empties
  each time a window closes

This replaced a Count-Min sketch paired with a hand-written top-K heap, and three
differences are worth knowing. A sketch can answer "how much did this key send"
but cannot enumerate the heaviest keys, so the old tracker kept a side map of
every source in the window: a talker that went quiet could be pushed out of the
top-K while its counter kept rising, and an evicted key never came back. The
overestimate is now reported rather than folded invisibly into the figure. And the
two configuration keys that sized the sketch, `cms_width` and `cms_depth`, no
longer exist - a configuration carrying them is rejected rather than ignored.

---

## DNS Entropy & DGA Detection

Statistical detection of Domain Generation Algorithm (DGA) domains and DNS tunneling without signature updates.

**Two scoring methods combined:**

1. **Shannon entropy** per second-level domain label - high entropy (>3.5 bits/char) indicates random generation
2. **Character bigram Markov model** - 37x37 transition matrix (a-z, 0-9, hyphen) scoring domain plausibility by log-likelihood. Pre-trained on common domain name patterns (~5.3 KB model)

**DGA verdict:** entropy > threshold AND Markov log-likelihood < threshold.

**DNS tunneling heuristics, two of them:**

1. **One query:** a subdomain label longer than `tunnel_label_length` (30) with an entropy above `tunnel_entropy_threshold` (3.0).
2. **A spread over many queries:** the distinct subdomains asked under one base domain (its last two labels) are pooled for a minute. Once ten or more of them are pooled and their first labels average more than `tunnel_entropy_threshold` in entropy and more than half `tunnel_label_length` in length, the base domain raises one tunnelling alert for that minute. This is the shape of a tool that chunks its data into many short names, each too short to flag alone. Up to 1024 base domains and 256 subdomains under each are pooled at once.

**Allowlist:** built-in patterns for CDNs and cloud providers (`*.cdn.cloudflare.net`, `*.amazonaws.com`, etc.). Configurable via API. An entry is matched case-insensitively on label boundaries: `example.com` allowlists that name alone, and `*.example.com` allowlists `example.com` and every name below it, never `evilexample.com`.

**Every captured query is scored, and a verdict is an alert.** The DNS capture hands each outgoing query to the scorer, and a name flagged as a tunnel or a generated domain raises an alert with the component `dns`:

| Rule id | Raised when | Severity | ATT&CK |
|---|---|---|---|
| `dns-entropy-tunnelling` | the name carries a subdomain long and random enough to carry data | high | T1071.004 DNS |
| `dns-entropy-dga` | the name looks generated and is not a tunnel | medium | T1568 Dynamic Resolution |

A name that is both is one tunnelling alert. A spread raises the tunnelling alert once per base domain per minute, naming the base domain. An allowlisted name raises nothing and is not pooled, and a response is never scored.

The alert carries the flow of the query and the full workload block with its ancestry, resolved from the socket that sent it, so it names the process that asked rather than only the resolver it asked. A query relayed by the node's stub resolver is attributed to the resolver, since the resolver's socket is the one that sent it; a query sent straight to the network is attributed to the process that sent it. Where the agent cannot read the node's processes, the alert still carries the flow and the container, and no workload.

---

## TLS Fingerprint Clustering

Groups JA4 TLS fingerprints into behavioral clusters using **Mini-Batch K-Means** and flags outliers (novel or spoofed fingerprints).

- 9-dimensional feature vector from `TlsClientHello` (cipher count, extension count, supported groups, signature algorithms, ALPN, versions, SNI, handshake version, highest supported version). The number of key shares is not one of them: the parsed hello does not carry the key share extension, and a stand-in for it would spend part of the outlier budget on every hello
- Pre-seeded with 8 known client profiles: Chrome, Firefox, Safari, Edge, curl, Python, Go, Java; the other clusters up to `k` are taken by observed handshakes, never by an empty placeholder
- Features are scaled before distances are measured: cipher suite and extension counts are divided by 4 (their typical spread between clients), every other feature counts one per unit, and TLS versions are compared by their minor number, so `outlier_threshold` is a number of typical spreads (default 5.0)
- Outlier detection: a handshake farther than `outlier_threshold` from every cluster centre, judged before it is learned, is an outlier; while a cluster is free it opens one, so the next handshake from the same client is no longer an outlier
- Memory: ~4 KB for K=50 clusters

---

## C2 Beaconing Detection

Detects command-and-control channels by the regularity of their TLS handshakes:
an implant calling home opens a connection to the same place, with the same TLS
stack, at the interval it was given.

- **Input:** every ClientHello [TLS intelligence](tls-intelligence.md) parses,
  which is why beaconing refuses to start beside `tls_intelligence.enabled: false`.
  A licence without `tls-intelligence` leaves beaconing with nothing to read,
  and the agent says so at startup.
- **Key:** `(source, destination, destination port, JA4)`, so two programs on
  one host reaching one server are two keys.
- **Verdict:** once a key holds `min_handshakes` handshakes inside `window_secs`,
  the intervals between them are measured. A deviation below a quarter of the
  mean interval makes the key a suspect, listed with its JA4, its handshake
  count, the mean interval and its variance. Two keys on one flow with
  different JA4s are two suspects, listed side by side.
- **Listed while current:** a suspect leaves the list when its next handshake
  breaks the rhythm, when its key is evicted, and when its last handshake is
  older than `window_secs` measured against the latest handshake the detector
  saw on any key, so an implant that went quiet is no longer shown as active.
  The detector's clock is the handshakes it reads: on a node that stops seeing
  any TLS at all, the list stands as it was until the next handshake.
- **Bounded:** `handshakes_per_tuple` timestamps per key, `max_tracked_tuples`
  keys, the least recently seen evicted first; suspects are held on their key,
  so the list is never longer than `max_tracked_tuples`.
- **Allowlist:** destination ports never judged, by default DNS, NTP and mDNS.

The payload itself is not read: a channel whose handshakes are irregular, or
that keeps one connection open, is not found by this engine.

An integration suite plays real handshakes from an openssl client at a regular
interval, at uneven gaps and to an allowlisted port, reads each hello off the
wire and asserts that only the regular one is listed.

---

## Mass Encryption Thresholds

The [mass encryption verdict](../mass-encryption.md) counts four things a
legitimate job can do at volume - distinct files rewritten, entropy rises,
files renamed to one new extension and originals replaced - against
thresholds measured on one lane. With this feature each of the four is read,
per executable, against what that executable is seen doing: the files it
counts in each active minute are fed to a running mean and deviation, and
after thirty such minutes the threshold becomes the first value above four
deviations past its mean.

The model never produces the verdict. The open source engine still decides,
still names every signal it composed, and holds what was learned inside a
band the content fixes: no lower than half the shipped threshold and no
higher than four times it. The decisive signals - a canary opened, files whose
heads no longer match their names - are never learned at all, and neither are
the encryption call rate and the ransom notes. An alert crossed against a
learned threshold says so in its evidence.

A baseline is something an intruder can teach. A minute that crossed the
threshold in force is not learned from, the ceiling holds whatever was
learned, and a threshold that has moved to twice where it was first learned is
logged as drift and reported, rather than absorbed. Nothing is learned across
an estate and nothing describes a binary in advance: every baseline is one
executable on one machine. `GET /api/v1/enterprise/ml/mass-encryption` lists
each executable and signal with the minutes learned from, the mean and
deviation, the threshold in force, the first one learned and whether it
drifted.

## Reset Scan Baseline

The open-source agent raises the `tcp-reset-scan` alert when a source draws
more resets from closed ports in one window than a fixed line. With this
licence, each source learns its own usual rate instead, and the line it is
held to is that rate plus four standard deviations, never below ten resets.
A new source is held to the rate of every source on the node, a window
above a source's line is not learnt from, and at most 4096 sources are
followed. See the [TCP health page](../tcp-health.md#reset-scan-alert).

## Rule Suggestion

When anomalies are detected, the `RuleSuggester` proposes IDS/IPS rules based on the top contributing features:

| Feature | Rule Type |
|---------|-----------|
| `packet_rate`, `byte_rate` | Rate threshold |
| `port_entropy` | Port scan detection |
| `tcp/udp/icmp_ratio` | Protocol anomaly |
| `unique_src_ips`, `unique_dst_ports` | Connection flood |

Suggestions are stored as `Pending`, reviewed by an operator through the API or the command line (`approve` / `reject`), and carry a confidence score based on the Z-score magnitude.

Each suggestion also names the packets its rule would watch, in `flow`: the TCP or UDP destination port the anomalous window carried most, how many packets went there and the window's length. A protocol anomaly keeps that destination only when it is of the protocol the anomaly names.

**Approving** a suggestion puts an IDS rule in force on that node, under the id `ml-<suggestion id>`, before the suggestion is marked `Approved`:

- alert-only, on the protocol and destination port in `flow`, so the kernel classifier holds it like any rule on that port;
- with a threshold: one alert per window once the destination receives 80% of the packets the anomalous window carried within a window of the same length, tracked per destination address;
- carrying its provenance: the description names the suggestion, the anomaly, who approved it and the confidence, and the references are `ml-suggestion,<id>` and `ml-anomaly,<id>`.

The rule is listed by `GET /api/v1/ids/rules` and joins every configuration reload that follows, beside the file's own rules. It is held in memory, as the suggestions are: a restart forgets it, and a rule to keep is written into the configuration file. If the file comes to carry a rule under the same id, the file's rule is kept and the approved ones are left out of that reload, with a warning in the log.

Approval is refused, and the suggestion stays `Pending` with no rule written, when:

| Status | Why |
|---|---|
| `404` | No pending suggestion carries that id. |
| `409` | The IDS engine refused the rule. |
| `422` | The suggestion's window named no TCP or UDP destination (an ICMP burst, for one): there is no packet a rule could name. |
| `503` | No IDS engine runs on this node. |

**Rejecting** a suggestion writes nothing.

## Feedback Loop

Operators submit false positive / true positive labels per anomaly. A verdict does
two things, which used to be one module and are now deliberately separate:

- **The ledger** records who said what, when and about which anomaly, and tracks the per-category false-positive rate. It keeps the most recent 10,000 verdicts and counts the rest, so the rates still answer for every verdict ever submitted while an export answers for what is still held. A labeled dataset is worth exporting once 100 samples exist.
- **The score** moves. The verdict goes to the Random Cut Forest detector as well: it calibrates the probability the queue reports, and where the point the alert was raised on is still remembered, it also shifts the score of the next point in that neighbourhood. A verdict on an anomaly whose point has aged out still calibrates; it just cannot move a neighbourhood.

---

## MITRE ATT&CK Mapping

Every ML anomaly alert includes MITRE ATT&CK technique mapping:

| Anomaly Type | Technique | Tactic |
|-------------|-----------|--------|
| Traffic volume drift | T1498.001 Direct Network Flood | Impact |
| Protocol ratio drift | T1572 Protocol Tunneling | Command & Control |
| Port entropy spike | T1046 Network Service Scanning | Discovery |
| Source diversity spike | T1090 Proxy | Command & Control |
| Dest port diversity spike | T1570 Lateral Tool Transfer | Lateral Movement |
| Payload size anomaly | T1074 Data Staged | Collection |
| Connection count spike | T1110 Brute Force | Credential Access |

### Where an anomaly alert goes

An anomaly alert, fused or from Random Cut Forest, is an alert like any other. Its component is `ml-anomaly` and its rule id is `ml-` followed by the anomaly type. It is:

- listed by `GET /api/v1/alerts?component=ml-anomaly` beside the datapath's alerts, triaged and marked false positive the same way, and kept as long as they are;
- published on the agent's security event bus, so the SIEM connectors export it and the tenant alert feed lists it. The alert names no source address, so automated response and auto-capture, which act on the address an alert names, have nothing to act on: neither accepts `ml-anomaly` in `components` (see [Auto-Response](../../configuration/auto-response.md#what-can-be-contained));
- kept in the ML service's own listing, `GET /api/v1/enterprise/ml/alerts`, with the MITRE mapping above.

Every SIEM format carries the technique, the engine and the score: ECS as `threat.technique.id` with `ebpfsentinel.ml.engine` and `ebpfsentinel.ml.score`, OCSF as `finding_info.attacks` with the engine and score under `unmapped`, CEF and LEEF as `mitreTechniqueId`, `mlEngine` and `mlAnomalyScore`, and the syslog JSON document as `mitre_technique_id`, `ml_engine` and `ml_anomaly_score` (see [SIEM Integration](siem-integration.md)).

Where the datapath alert store could not be opened, the alert still reaches the bus and the ML listing, and is absent from `/api/v1/alerts` only.

---

## Configuration

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  ml_detection:
    enabled: true
    model_path: /etc/ebpfsentinel/model.onnx    # optional ONNX model
    learning_days: 7
    anomaly_threshold: 2.0
    time_windows: [60, 300, 900]                # any of these three, in seconds
    # EWMA streaming engine
    ewma_enabled: true
    ewma_alpha: 0.01
    ewma_threshold: 3.0
    ewma_warmup_samples: 100
    # CUSUM change-point detection
    cusum_enabled: true
    cusum_slack: 0.5
    cusum_threshold: 5.0
    # Heavy-hitter detection (Space-Saving counters)
    heavy_hitter_enabled: true
    heavy_hitter_k: 100
    heavy_hitter_threshold_pct: 10.0
    heavy_hitter_window_secs: 60      # 1 to 3600
    heavy_hitter_min_bytes: 67108864  # 64 MiB within one window
    # Random Cut Forest
    rcf:
      enabled: true
      num_trees: 100              # AWS bound [50, 1000]
      sample_size: 256            # per-tree reservoir, [1, 2048]
      time_decay: 0.0             # 0.0 = uniform reservoir sampling
      anomaly_threshold: 1.5
      # seed: 42                  # optional deterministic seed
      # num_threads: 4            # optional dedicated rayon pool
      recent_capacity: 256        # records kept for /ml/rcf/scores
      pool_capacity: 64           # baselines held at once, one per entity
      entity_idle_secs: 10800     # an entity silent this long loses its baseline
      min_observations: 256       # samples before a baseline is trusted
      adaptive_threshold: true    # a drift detector and a tail quantile move it
      explain: true               # name the features that drove an anomaly
      explain_permutations: 16    # permutations averaged per explanation
      explain_features: 4         # features reported per anomaly
      group_alerts: true          # collapse a burst into one finding
      calibration_capacity: 4096  # verdicts kept to calibrate the probability

  # DNS entropy / DGA detection (separate config section)
  dns_entropy:
    enabled: true
    entropy_threshold: 3.5
    markov_threshold: -4.0
    tunnel_label_length: 30
    tunnel_entropy_threshold: 3.0
    allowlist:
      - "*.cdn.cloudflare.net"
      - "*.amazonaws.com"

  # TLS fingerprint clustering (separate config section)
  tls_clustering:
    enabled: true
    k: 50
    outlier_threshold: 5.0
    batch_size: 32

  # C2 beaconing detection (separate config section)
  beaconing:
    enabled: true
    min_handshakes: 3
    window_secs: 3600
    max_tracked_tuples: 100
    handshakes_per_tuple: 10
    allowlisted_ports: [53, 123, 5353]
```

---

## REST API

### Core ML Endpoints

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/ml/status` | `ml status` | viewer | ml-detection | Pipeline status (all engines). |
| `GET` | `/api/v1/enterprise/ml/anomalies` | `ml anomalies` | viewer | ml-detection | Recent anomalies (limit param). |
| `GET` | `/api/v1/enterprise/ml/alerts` | `ml alerts` | viewer | ml-detection | ML alerts with MITRE mapping. |
| `GET` | `/api/v1/enterprise/ml/suggestions` | `ml suggestions` | viewer | ml-detection | Pending rule suggestions. |
| `POST` | `/api/v1/enterprise/ml/suggestions/{id}/approve` | `ml approve` | operator | ml-detection | Approve suggestion: puts its IDS rule `ml-<id>` in force. |
| `POST` | `/api/v1/enterprise/ml/suggestions/{id}/reject` | `ml reject` | operator | ml-detection | Reject suggestion. |
| `POST` | `/api/v1/enterprise/ml/feedback` | `ml feedback` | operator | ml-detection | Submit FP/TP feedback. |
| `GET` | `/api/v1/enterprise/ml/feedback/stats` | `ml feedback-stats` | viewer | ml-detection | Feedback statistics. |
| `GET` | `/api/v1/enterprise/ml/training-data` | `ml training-data` | viewer | ml-detection | Export labeled dataset. |
| `POST` | `/api/v1/enterprise/ml/model/reload` | `ml reload-model` | operator | ml-detection | Hot-swap ONNX model. |
| `GET` | `/api/v1/enterprise/ml/ewma/status` | `ml ewma-status` | viewer | ml-detection | EWMA engine status. |
| `POST` | `/api/v1/enterprise/ml/ewma/reset` | `ml ewma-reset` | operator | ml-detection | Reset EWMA state. |
| `POST` | `/api/v1/enterprise/ml/cusum/reset` | `ml cusum-reset` | operator | ml-detection | Reset CUSUM state. |

**Example: `GET /api/v1/enterprise/ml/status`**

```json
{
  "baseline_learning": false,
  "baseline_sample_count": 10080,
  "learning_days_configured": 7,
  "anomaly_count": 42,
  "suggestion_count": 3,
  "feedback_count": 17,
  "model_loaded": true,
  "model_engine": "onnx-runtime",
  "model_warmed_up": true,
  "model_sample_count": 3412,
  "model_version": "4",
  "model_source": "content",
  "delivered_model": { "state": "in_force", "set_version": 7, "model_version": 4 },
  "anomaly_threshold": 2.0,
  "ewma_enabled": true,
  "ewma_warmed_up": true,
  "ewma_sample_count": 10080,
  "cusum_enabled": true,
  "cusum_active_drifts": 1,
  "cusum_sample_count": 10080
}
```

`model_engine` names the inference engine holding the model: `onnx-runtime`
while one is loaded, `none` when none is. `model_loaded` says a model is in
memory; `model_warmed_up` says it is contributing to the fusion. A model loaded seconds ago reports `true` and `false` respectively, and scores nothing until `model_sample_count` reaches the configured `ewma_warmup_samples`.

`model_version` is the version the running model's own metadata states, absent when none is loaded. `model_source` says where it came from: `configured` for a file named in the configuration, `content` for the model the content channel delivered, `none` with no model. `delivered_model` says what became of the delivered one, under `state`:

| `state` | Meaning |
|---------|---------|
| `absent` | No `ml-models` set is applied on this machine. |
| `in_force` | The delivered model passed both checks and is the running model. Carries `set_version` and `model_version`. |
| `superseded` | A model configured on the host is running, so the delivered one is not used. Carries `set_version`. |
| `refused` | The delivered model failed a check and the previous model keeps running. Carries `set_version`, `reason` and `detail`. |

`reason` is one of `not_signed`, `digest_mismatch`, `unreadable`, `malformed_card`, `unsupported_model`, `card_mismatch`, `runtime` and `below_floor`; `detail` is the sentence a person reads.

### Streaming Algorithm Endpoints

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/ml/heavy-hitters` | `ml heavy-hitters` | viewer | ml-detection | Top-K heavy hitters by byte volume. |
| `GET` | `/api/v1/enterprise/ml/beaconing` | `ml beaconing` | viewer | ml-detection | Active C2 beaconing suspects. |
| `GET` | `/api/v1/enterprise/ml/mass-encryption` | `ml mass-encryption` | viewer | ml-detection | The mass encryption threshold learned per executable and signal, and whether it drifted. |
| `GET` | `/api/v1/enterprise/ml/rcf/scores` | `ml rcf-scores` | viewer | ml-detection | Recent Random Cut Forest anomaly scores. |
| `GET` | `/api/v1/enterprise/ml/rcf/attribution` | `ml rcf-attribution` | viewer | ml-detection | Per-feature attribution of an RCF anomaly score for a queried feature vector. |
| `GET` | `/api/v1/enterprise/ml/rcf/queue` | `ml rcf-queue` | viewer | ml-detection | Anomalies ranked by calibrated probability, each with its explanation and group. |
| `GET` | `/api/v1/enterprise/ml/rcf/status` | `ml rcf-status` | viewer | ml-detection | Pool occupancy and memory cost, threshold state, calibration state, open groups. |
| `POST` | `/api/v1/enterprise/ml/rcf/groups/{group_id}/reject` | `ml rcf-reject` | operator | ml-detection | Say an alert group was wrongly collapsed. Tightens the bar the next group needs. |

### DNS Entropy Endpoints

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/dns/dga-scores` | `dns dga-scores` | viewer | ml-detection | Recent DGA scores. |
| `GET` | `/api/v1/enterprise/dns/dga-scores/{domain}` | `dns dga` | viewer | ml-detection | Score a domain on demand. |
| `POST` | `/api/v1/enterprise/dns/allowlist` | `dns allow` | operator | ml-detection | Add allowlist pattern. |
| `DELETE` | `/api/v1/enterprise/dns/allowlist/{pattern}` | `dns unallow` | operator | ml-detection | Remove pattern. |

### TLS Clustering Endpoint

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/tls-intelligence/clusters` | `tls-intel clusters` | viewer | tls-intelligence | Fingerprint clusters with centroids and labels. |

---

## Feature Gating

ML Anomaly Detection requires a valid license with the `ml-detection` feature.
Gating is by route merge rather than by a check inside the handler: without the
feature the ML routes are never mounted, so every ML path answers `404 Not
Found` rather than `402 Payment Required`.
