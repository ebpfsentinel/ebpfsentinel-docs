# TLS Intelligence & PQC Compliance

> **Edition: Enterprise and above** | **License Feature: `tls-intelligence`**

## Overview

TLS Intelligence provides deep visibility into TLS handshake metadata across the network. It fingerprints clients using JA4 hashes (the [JA4 method by FoxIO](https://github.com/FoxIO-LLC/ja4), BSD 3-Clause), detects anomalous TLS behavior via statistical rarity scoring, tracks post-quantum cryptography adoption, and enforces cipher/protocol compliance policies. All analysis operates on handshake metadata extracted by eBPF - no decryption required.

Its input is every TLS `ClientHello` the agent parses on the wire: with `l7.enabled: true`, a handshake on any port listed in `l7.ports` (443 among them for most estates) runs through every check below with no other step. The handshake is analysed on the addresses and destination port of the connection that carried it. `POST /api/v1/enterprise/tls-intelligence/events` takes an observation made somewhere else, a handshake read off a capture or another sensor, into the same analysis.

Four sub-capabilities:

<!-- feature-count: ja4-builtin-threats -->

| Capability | Description |
|-----------|-------------|
| JA4 Threat Database | Fingerprint matching against imported intelligence, with a starter sample of 7 sourced built-in signatures |
| TLS Behavior Anomaly | Statistical rarity scoring of TLS fingerprints over a sliding window |
| PQC Compliance Detection | Track ML-KEM and hybrid key exchange adoption per destination |
| Cipher/Protocol Compliance | Enforce minimum TLS versions, block weak ciphers and signature algorithms |

## JA4 Threat Database

<!-- feature-count: ja4-builtin-threats -->

The detection value of this capability comes from the intelligence you import.
The agent ships a **starter sample of seven sourced fingerprints**, enough to prove the
pipeline end to end and no more; it is not a maintained feed and it is not
sized to cover a threat landscape.

| Category | Entries | Threats |
|----------|---------|---------|
| `c2` | 6 | Sliver implant (two variants), Cobalt Strike 4.9.1 beacon (four variants) |
| `malware` | 1 | IcedID |

### Every shipped indicator says where it came from

A JA4 fingerprint is a truncated SHA-256 of the handshake, so an entry written
by hand rather than observed on the wire matches nothing while still counting
towards a number a reader compares against another product. Every built-in
entry therefore carries its provenance as data, and the type refuses to be
built without it:

| Field | Description |
|-------|-------------|
| `source` | The named public dataset, vendor report or capture the value comes from |
| `reference` | What a reader follows to check it: a URL for a public source, a case number or path for your own |
| `last_confirmed` | The day the value was last confirmed, as `YYYY-MM-DD` |
| `confidence` | Present only where the source states one |

The seven sourced entries come from the FoxIO JA4 mapping
(`https://github.com/FoxIO-LLC/ja4/blob/main/ja4plus-mapping.csv`), last
confirmed 2026-10-18. A row the documented sources do not carry is not shipped:
a fingerprint published for one phishing framework, for instance, is the Go
standard library's own TLS fingerprint, so shipping it would alert on every Go
binary in the estate.

Where a source states no confidence, the number is **derived from the class of
the source** through one function rather than typed per row: an observation of
our own scores 90, an operator's own entry 85, a named public dataset 80, a
vendor report 70. There is no per-row literal to drift.

Each entry contains:

| Field | Description |
|-------|-------------|
| `ja4_hash` | JA4 fingerprint hash (identity of the entry) |
| `threat_name` | Human-readable threat name |
| `category` | One of `c2`, `malware`, `exploit_tool`, `scanner`, `botnet`, `custom` |
| `origin` | `built_in`, `operator` or `feed`: where the row entered the database |
| `provenance` | The four fields above |
| `confidence` | Stated by the source, otherwise derived from its class |

A `category` outside that vocabulary is refused by name at startup rather than
filed under `custom`, so a typo in a feed stops the agent instead of producing
entries in a category nobody wrote. Three categories the vocabulary carries,
`exploit_tool`, `scanner` and `botnet`, ship no built-in entry today and exist
for entries a deployment adds.

### Importing intelligence today

Three routes, all available now:

1. **Configuration** - `threat_db.custom_entries`, below. Fingerprints you
   observed yourself or took from a report, applied at boot.
2. **API** - `POST /api/v1/enterprise/tls-intelligence/threats`, one entry per
   call, applied without a restart. The provenance fields are required here
   too.
3. **STIX** - the threat intelligence feed ingests STIX 2.1 indicator objects,
   including JA4 patterns. See
   [Threat Intelligence](../threatintel.md).

A signed content channel that ships curated fingerprints on our schedule does
not exist today. When it does, it will be announced as a capability rather
than implied by the size of this list.

### Custom Threat Entries

Add organization-specific or emerging threat fingerprints:

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  tls_intelligence:
    threat_db:
      custom_entries:
        - ja4_hash: "t13d1516h2_8daaf6152771_e5627efa2ab1"
          threat_name: Internal Red Team Implant
          category: c2                # c2 | malware | exploit_tool | scanner | botnet | custom
          source: internal red team exercise   # required
          reference: case-4711                 # required: URL, case number or path
          last_confirmed: 2026-10-18           # required, YYYY-MM-DD
          confidence: 90              # 0-100, omit to derive from the source
```

### Allowlist

Suppress false positives for known-good fingerprints:

```yaml
enterprise:
  tls_intelligence:
    threat_db:
      allowlist:                      # plain list of JA4 hashes to exempt
        - "t13d1516h2_8daaf6152771_e5627efa2ab1"
        - "t13d1517h2_ab3c4d5e6f7a_1234567890ab"
```

Allowlisted fingerprints are skipped during threat matching. The allowlist is evaluated before the threat database.

### API

```
GET    /api/v1/enterprise/tls-intelligence/threats
POST   /api/v1/enterprise/tls-intelligence/threats
DELETE /api/v1/enterprise/tls-intelligence/threats/{id}
GET    /api/v1/enterprise/tls-intelligence/threats/matches
```

The allowlist is configuration only. No route reads or writes it, so a change
to it is a configuration change followed by a reload.

## TLS Behavior Anomaly

Statistical rarity scoring detects unusual TLS fingerprints that may indicate novel malware, misconfigured clients, or tunneling tools not yet in the threat database.

### Rarity Score

For each observed JA4 fingerprint, the rarity score is calculated as:

```
rarity = 1.0 - (occurrences / total_handshakes)
```

The score is the share of the window's handshakes that were **not** this
fingerprint, so it rises as a fingerprint gets rarer. A fingerprint seen once out
of 100,000 handshakes scores 0.99999. A browser fingerprint carrying half the
traffic scores 0.5, and one carrying 99 per cent of it still scores 0.01: a low
score means a fingerprint is most of what the estate does, not that it is a
common browser. In an estate with a dozen client types, everything scores high.

### Sliding Window

Observations are tracked over a **7-day sliding window**. Expired entries are garbage-collected every 60 seconds. The window ensures that scores adapt to traffic pattern changes and do not accumulate stale data indefinitely.

### Alert Threshold

A fingerprint whose rarity score is greater than or equal to the configured
threshold generates an anomaly alert. The comparison is inclusive, so a score
landing exactly on the threshold alerts:

| Parameter | Default | Description |
|-----------|---------|-------------|
| `rarity_threshold` | `0.01` | Rarity score (must be in `(0, 1)`) at or above which a fingerprint alerts |

`rarity_threshold` is the only tunable; the sliding window (7 days) and garbage-collection cadence are fixed internally.

Because the score rises with rarity, **a higher threshold is quieter**. The
default of `0.01` alerts on every fingerprint accounting for less than 99 per
cent of the window's handshakes, which in practice is nearly all of them, so it
is a setting for a first look at an estate rather than one to leave running.
`0.99` alerts on fingerprints under 1 per cent of the handshakes and `0.999` on
those under a tenth of a per cent, which is where a large estate usually ends up.

```yaml
enterprise:
  tls_intelligence:
    anomaly:
      rarity_threshold: 0.01
```

### API

```
GET /api/v1/enterprise/tls-intelligence/anomalies
GET /api/v1/enterprise/tls-intelligence/anomalies/config
PUT /api/v1/enterprise/tls-intelligence/anomalies/config
GET /api/v1/enterprise/tls-intelligence/clusters
```

A handshake whose fingerprint sits farther from every known cluster than the
clustering engine's outlier threshold raises a medium-severity alert with rule
`tls-cluster-outlier:<ja4>`, naming its distance and the nearest cluster, and
counts in `ebpfsentinel_ent_tls_intel_clustering_outliers_total`. It is not
listed under `/anomalies`: that list holds rarity anomalies alone, each with a
`rarity_score` between 0 and 1, and a cluster distance is unbounded, so the two
are never ranked on one scale.

## PQC Compliance Detection

Tracks adoption of post-quantum key exchange groups across the network. Identifies which destinations negotiate ML-KEM (NIST FIPS 203) groups and which remain on classical-only key exchange.

### Tracked Key Exchange Groups

| Code Point | Name | Type |
|------------|------|------|
| `0x0200` | ML-KEM-512 | Pure post-quantum |
| `0x0201` | ML-KEM-768 | Pure post-quantum |
| `0x0202` | ML-KEM-1024 | Pure post-quantum |
| `0x11EB` | SecP256r1MLKEM768 | Hybrid (classical + PQ) |
| `0x11EC` | X25519MLKEM768 | Hybrid (classical + PQ) |
| `0x11ED` | SecP384r1MLKEM1024 | Hybrid (classical + PQ) |
| `0x6399` | X25519Kyber768Draft00 | Hybrid, retired draft |
| `0x639A` | P256Kyber768Draft00 | Hybrid, retired draft |

The three hybrid code points in the `0x11EB`-`0x11ED` range are what current
clients offer: OpenSSL 3.5, BoringSSL, Chrome and rustls all negotiate
`X25519MLKEM768` at `0x11EC`. The two `0x63xx` entries are the Kyber draft
hybrids that preceded them; they are still tracked because older clients offer
them, and a client offering one has migrated in every sense this report
measures.

### Per-Destination Breakdown

For each destination (IP or SNI), the engine tracks:

| Field | Description |
|-------|-------------|
| `destination` | SNI where the handshake carried one, otherwise the destination address |
| `total` | Total observed TLS handshakes |
| `pqc_count` | Handshakes offering a pure or hybrid post-quantum group |
| `classical_count` | Handshakes offering classical-only key exchange |

The report as a whole carries the same counts across every destination, plus the
split between the two kinds of post-quantum group:

| Field | Description |
|-------|-------------|
| `total` | Total observed TLS handshakes |
| `pqc_compliant` | Handshakes offering a pure or hybrid post-quantum group |
| `classical_only` | Handshakes offering classical-only key exchange |
| `pqc_hybrid` | Of the compliant ones, those offering a hybrid group |
| `pqc_pure` | Of the compliant ones, those offering ML-KEM alone |
| `pqc_percentage` | `pqc_compliant / total` as a percentage |
| `per_destination` | The per-destination breakdown above |

### Compliance Reporting

The compliance ratio enables tracking PQC migration progress:

- **100.0**: every observed handshake offered a post-quantum group
- **0.0**: no post-quantum group observed
- **0.0 < percentage < 100.0**: mixed deployment (e.g., partial rollout or client diversity)

PQC compliance tracking is a single toggle; the per-destination breakdown, ratios and reporting thresholds are computed internally.

```yaml
enterprise:
  tls_intelligence:
    pqc:
      enabled: true
```

### API

```
GET /api/v1/enterprise/tls-intelligence/pqc/report
GET /api/v1/enterprise/tls-intelligence/pqc/connections
```

## Cipher/Protocol Compliance

Enforces organizational policies on TLS protocol versions, cipher suites, and signature algorithms.

### Weak Cipher Blocking

Default weak cipher list (blocked unless overridden):

| Cipher Category | Examples |
|----------------|----------|
| NULL | TLS_NULL_WITH_NULL_NULL, TLS_RSA_WITH_NULL_SHA |
| RC4 | TLS_RSA_WITH_RC4_128_SHA, TLS_RSA_WITH_RC4_128_MD5 |
| DES | TLS_RSA_WITH_DES_CBC_SHA |
| 3DES | TLS_RSA_WITH_3DES_EDE_CBC_SHA |
| Export | TLS_RSA_EXPORT_WITH_RC4_40_MD5, TLS_RSA_EXPORT_WITH_DES40_CBC_SHA |

The policy ships with a default blocked list (the categories above) and is matched against the negotiated cipher suite in the ServerHello. Additional ciphers are blocked by their numeric IANA cipher-suite ID (`blocked_ciphers`), not by name.

### Minimum TLS Version

| Setting | Default | Description |
|---------|---------|-------------|
| `min_tls_version` | `771` (`0x0303`, TLS 1.2) | Minimum acceptable TLS version, as the protocol code point |

Connections negotiating a version below the minimum generate a compliance violation alert. `min_tls_version` is the numeric TLS protocol code point: `769` (`0x0301`, TLS 1.0), `770` (`0x0302`, TLS 1.1), `771` (`0x0303`, TLS 1.2), `772` (`0x0304`, TLS 1.3). Values outside `769`-`772` are rejected at load.

### Blocked Signature Algorithms

Block specific signature algorithms in the handshake:

```yaml
enterprise:
  tls_intelligence:
    crypto_policy:
      blocked_signature_algs:         # numeric SignatureScheme code points
        - 257                         # 0x0101 rsa_pkcs1_md5
        - 513                         # 0x0201 rsa_pkcs1_sha1
        - 515                         # 0x0203 ecdsa_sha1
```

### Full Configuration

```yaml
enterprise:
  tls_intelligence:
    crypto_policy:
      min_tls_version: 771            # 0x0303 = TLS 1.2 (range 769-772)
      blocked_ciphers:                # numeric IANA cipher-suite IDs (extends the default weak list)
        - 5                           # 0x0005 TLS_RSA_WITH_RC4_128_SHA
        - 10                          # 0x000A TLS_RSA_WITH_3DES_EDE_CBC_SHA
        - 47                          # 0x002F TLS_RSA_WITH_AES_128_CBC_SHA (no forward secrecy)
      blocked_signature_algs:         # numeric SignatureScheme code points
        - 257                         # 0x0101 rsa_pkcs1_md5
        - 513                         # 0x0201 rsa_pkcs1_sha1
```

### API

```
GET /api/v1/enterprise/tls-intelligence/crypto/policy
PUT /api/v1/enterprise/tls-intelligence/crypto/policy
GET /api/v1/enterprise/tls-intelligence/crypto/violations
```

## TLS Behavioral Scoring

Advanced behavioral analysis extending the core sub-capabilities with 6 detection engines:

### Cipher Downgrade Detection

Tracks per-destination cipher baselines. When a client that always used TLS 1.3+AES-GCM to a destination suddenly offers TLS 1.2+RC4, an alert fires. Configurable warmup period (default 10 observations) prevents false positives during baseline learning.

### SNI / Certificate Mismatch Detection

When the TLS proxy intercepts a connection, the upstream server certificate CN/SAN is checked against the ClientHello SNI. Mismatches (e.g., SNI `api.example.com` but cert for `evil.com`) trigger alerts. Supports wildcard matching (`*.example.com`). The check runs on every connection the proxy intercepts once TLS intelligence is enabled, whichever of the two started first; with the proxy off there is no upstream certificate to read and nothing is checked. The alert names the client and, when it is of the same address family, the upstream server the proxy reached.

### Session Resumption Anomaly Tracking

Tracks TLS session ticket reuse across destinations. If the same session ticket hash appears at 3+ different destinations within 1 hour, a lateral movement alert fires. The `session_id` from the ClientHello is hashed for privacy-preserving tracking.

### Handshake Timing for Beaconing

Every ClientHello this service parses is a timestamp for the [C2 beaconing](ml-detection.md#c2-beaconing-detection) detector, keyed `(src, dst, dst_port, ja4)`: the same TLS fingerprint reaching the same destination at a regular interval is a suspect. A suspect raises a high-severity alert with rule `tls-beaconing:<ja4>`, on the destination port it beacons to, and is listed under `GET /api/v1/enterprise/ml/beaconing` as well. A key raises one alert when it first turns periodic and at most one per `window_secs` after that, however many periodic handshakes it keeps sending; the listing shows it on every one. Nothing here switches it on: `enterprise.beaconing.enabled` does, and it is refused while this service is disabled.

### ONNX TLS Feature Extraction

Vectorizes ClientHello into an 8-dimensional feature vector and feeds the existing ONNX inference engine. Anomaly scores above the configured threshold generate alerts.

| # | Feature | How it is computed |
|---|---------|--------------------|
| 0 | Cipher set hash | Offered cipher suites, sorted, folded with FNV-1a 64 and normalized to `[0, 1]` |
| 1 | Extension set hash | Offered extension IDs, same treatment |
| 2 | Groups hash | Supported groups, same treatment |
| 3 | ALPN hash | Offered ALPN protocols, sorted, each folded with its length before its bytes |
| 4 | TLS version | Highest version in the `supported_versions` offer, normalized against 0x0304; the handshake version is the fallback when the offer is empty |
| 5 | Destination port | The port the handshake was seen on, normalized |
| 6 | Cipher count | Number of offered cipher suites, normalized |
| 7 | Extension count | Number of offered extensions, normalized |

Two properties of that vector matter when you train a model against it:

- **The four hashes are stable across releases.** They are FNV-1a 64, deliberately not the standard library's default hasher, which carries no cross-release stability guarantee: a model trained on one build would read a different vocabulary on the next and mean nothing. The four values a given ClientHello produces are pinned by a test.
- **The sets are sorted before hashing**, so the same offer in a different order is the same feature, and each ALPN string's length is folded in before its bytes, so `["ab", "c"]` and `["a", "bc"]` do not collapse onto one value.

Feature 4 reads the `supported_versions` extension rather than the handshake
version because a TLS 1.3 ClientHello carries 0x0303 in the handshake field for
middlebox compatibility, so a feature built on that field would be a constant on
every modern client. The handshake version is used only when the observation
carries no `supported_versions` at all, which is a TLS 1.2 or earlier client.

Feature 5 comes from the `dst_port` on the submitted observation. An estate serving TLS on a port other than 443 must send its real port, or every connection is vectorized as though it went to the same place.

### Peer-Group Rarity

Instead of scoring a fingerprint against the whole estate, rarity is also scored inside the group the client belongs to. A workload whose JA4 is unheard of among its peers is reported even when that JA4 is common everywhere else, which is the case a global score cannot see: a compromised replica in a fleet of identical ones.

On a handshake the agent parses, the group is the container image of the workload that opened the connection, where the socket and process tables could name one; a handshake from a process the agent could not place in a container is scored globally only. On an event posted to the events route, the group is the label the submitter puts on its `peer_group` field: whatever the submitter already knows a workload by - a container image, a Kubernetes namespace, a service name, a deployment. Events carrying no `peer_group` are scored globally only and create no group.

An anomaly needs both halves of the comparison: the fingerprint is rarer inside the group than `rarity_threshold` allows, and rarer than that threshold nowhere else. The group is judged on nothing until it holds `min_group_observations` (default 50), so a group that has only just appeared reports nothing while it fills up. The whole capability is off unless `peer_group_rarity.enabled` is set, because a group label the deployment never explained is a key the engine would accumulate without knowing what it means.

### Configuration

```yaml
enterprise:
  tls_intelligence:
    cipher_baseline:
      enabled: true
      warmup_observations: 10
    ml:
      model_path: /etc/ebpfsentinel/tls-anomaly.onnx
      anomaly_threshold: 0.7
    peer_group_rarity:
      enabled: true
      min_group_observations: 50
```

### API

```
GET /api/v1/enterprise/tls-intelligence/cipher-downgrades
GET /api/v1/enterprise/tls-intelligence/sni-cert-mismatches
GET /api/v1/enterprise/tls-intelligence/session-anomalies
GET /api/v1/enterprise/tls-intelligence/ml/status
GET /api/v1/enterprise/tls-intelligence/peer-groups/status
```

`GET /ml/status` reports what the process actually holds:

| Field | Type | Meaning |
|-------|------|---------|
| `ml_enabled` | boolean | Whether an inference engine is loaded. `false` when no model was configured, when the configured file failed to load, and in a build carrying no ONNX runtime |
| `model_version` | string | Version reported by the loaded model, empty when none is loaded |
| `anomaly_threshold` | number | Score at or above which an observation is treated as anomalous |
| `threat_entries_loaded` | integer | Threat fingerprint entries in the database |
| `fingerprints_tracked` | integer | Distinct JA4 fingerprints seen across the estate |

`GET /peer-groups/status` reports the grouping rather than the estate:

| Field | Type | Meaning |
|-------|------|---------|
| `enabled` | boolean | Whether `peer_group_rarity.enabled` was set |
| `peer_groups_tracked` | integer | Distinct groups the engine holds |
| `min_group_observations` | integer | Observations a group needs before it is judged |
| `rarity_threshold` | number | Threshold both halves of the comparison are held to |

## MITRE ATT&CK Coverage

| Capability | Technique | Name | Tactic |
|-----------|-----------|------|--------|
| JA4 Threat DB | T1573.002 | Encrypted Channel: Asymmetric Cryptography | command-and-control |
| Behavior Anomaly | T1071.001 | Application Layer Protocol: Web Protocols | command-and-control |
| PQC Compliance | T1573.001 | Encrypted Channel: Symmetric Cryptography | command-and-control |
| Cipher Compliance | T1600.001 | Weaken Encryption: Reduce Key Space | defense-evasion |
| Cipher Downgrade | T1573.001 | Encrypted Channel: Symmetric Cryptography | command-and-control |
| SNI/Cert Mismatch | T1557 | Adversary-in-the-Middle | credential-access |
| Session Resumption | T1550 | Use Alternate Authentication Material | defense-evasion |
| Peer-Group Anomaly | T1071.001 | Application Layer Protocol: Web Protocols | command-and-control |
| Handshake Beaconing | T1071.001 | Application Layer Protocol: Web Protocols | command-and-control |
| Cluster Outlier | T1071.001 | Application Layer Protocol: Web Protocols | command-and-control |

### Where the alerts go

Every detection on this page is an alert like any other. Threat matches,
behaviour, ONNX and peer-group anomalies, PQC and cipher compliance violations,
cipher downgrades, SNI/certificate mismatches, session-resumption anomalies,
beaconing suspects and cluster outliers are all published on the agent's event
bus under the component `tls-intelligence`. From there they are:

- listed on `GET /api/v1/alerts?component=tls-intelligence` and kept with the
  agent's other alerts;
- exported by every configured [SIEM connector](siem-integration.md). An
  alert carrying a client JA4 exports it in every format:
  `ebpfsentinel.tls.client.ja4` in ECS, `unmapped.ja4_fingerprint` in OCSF,
  `ja4` in CEF and LEEF, and `ja4_fingerprint` in the syslog JSON document;
- read by automated response, forensics and analytics like any other alert.

`GET /api/v1/enterprise/tls-intelligence/alerts` keeps listing the most recent
ones, including those raised before the alert store opened at startup.

## Metrics

| Metric | Type | Labels |
|--------|------|--------|
| `ebpfsentinel_ent_tls_intel_threat_entries_loaded` | Gauge | - |
| `ebpfsentinel_ent_tls_intel_threat_matches_total` | Counter | `category` |
| `ebpfsentinel_ent_tls_intel_allowlist_skipped_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_anomalies_detected_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_fingerprints_tracked` | Gauge | - |
| `ebpfsentinel_ent_tls_intel_events_processed_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_pqc_connections_total` | Counter | `status` |
| `ebpfsentinel_ent_tls_intel_pqc_compliance_ratio` | Gauge | - |
| `ebpfsentinel_ent_tls_intel_crypto_violations_total` | Counter | `violation_type` |
| `ebpfsentinel_ent_tls_intel_weak_protocol_seen_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_clustering_outliers_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_cipher_downgrades_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_sni_cert_mismatches_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_session_resume_anomalies_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_ml_inferences_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_ml_anomalies_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_peer_group_anomalies_total` | Counter | - |
| `ebpfsentinel_ent_tls_intel_peer_groups_tracked` | Gauge | - |

## REST API

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/enterprise/tls-intelligence/threats` | `tls-intel threats` | viewer | tls-intelligence | List all threat fingerprint entries. |
| `POST` | `/api/v1/enterprise/tls-intelligence/threats` | `tls-intel add-threat` | operator | tls-intelligence | Add custom threat entry. |
| `DELETE` | `/api/v1/enterprise/tls-intelligence/threats/{id}` | `tls-intel delete-threat` | operator | tls-intelligence | Remove threat entry. |
| `GET` | `/api/v1/enterprise/tls-intelligence/threats/matches` | `tls-intel threat-matches` | viewer | tls-intelligence | List threat match detections. |
| `GET` | `/api/v1/enterprise/tls-intelligence/anomalies` | `tls-intel anomalies` | viewer | tls-intelligence | List rarity anomalies (cluster outliers are alerts, not listed here). |
| `GET` | `/api/v1/enterprise/tls-intelligence/anomalies/config` | `tls-intel anomaly-config` | viewer | tls-intelligence | Current anomaly detector thresholds. |
| `PUT` | `/api/v1/enterprise/tls-intelligence/anomalies/config` | `tls-intel set-anomaly-config` | operator | tls-intelligence | Replace the anomaly detector thresholds. |
| `GET` | `/api/v1/enterprise/tls-intelligence/clusters` | `tls-intel clusters` | viewer | tls-intelligence | Fingerprint clusters with centroids and labels. |
| `GET` | `/api/v1/enterprise/tls-intelligence/pqc/report` | `tls-intel pqc-report` | viewer | tls-intelligence | Post-quantum readiness summary for the estate. |
| `GET` | `/api/v1/enterprise/tls-intelligence/pqc/connections` | `tls-intel pqc-connections` | viewer | tls-intelligence | Connections carrying post-quantum key exchange. |
| `GET` | `/api/v1/enterprise/tls-intelligence/crypto/policy` | `tls-intel crypto-policy` | viewer | tls-intelligence | Current cryptographic policy. |
| `PUT` | `/api/v1/enterprise/tls-intelligence/crypto/policy` | `tls-intel set-crypto-policy` | operator | tls-intelligence | Replace the cryptographic policy. |
| `GET` | `/api/v1/enterprise/tls-intelligence/crypto/violations` | `tls-intel crypto-violations` | viewer | tls-intelligence | Connections that breached the cryptographic policy. |
| `GET` | `/api/v1/enterprise/tls-intelligence/status` | `tls-intel status` | viewer | tls-intelligence | Overall TLS intelligence status. |
| `GET` | `/api/v1/enterprise/tls-intelligence/cipher-downgrades` | `tls-intel cipher-downgrades` | viewer | tls-intelligence | List cipher downgrade detections. |
| `GET` | `/api/v1/enterprise/tls-intelligence/sni-cert-mismatches` | `tls-intel sni-mismatches` | viewer | tls-intelligence | List SNI/cert mismatch detections. |
| `GET` | `/api/v1/enterprise/tls-intelligence/session-anomalies` | `tls-intel session-anomalies` | viewer | tls-intelligence | List session resumption anomalies. |
| `GET` | `/api/v1/enterprise/tls-intelligence/ml/status` | `tls-intel ml-status` | viewer | tls-intelligence | TLS ML inference status. |
| `GET` | `/api/v1/enterprise/tls-intelligence/peer-groups/status` | `tls-intel peer-groups` | viewer | tls-intelligence | Peer-group rarity status. |
| `GET` | `/api/v1/enterprise/tls-intelligence/alerts` | `tls-intel alerts` | viewer | tls-intelligence | List TLS intelligence alerts. |
| `POST` | `/api/v1/enterprise/tls-intelligence/events` | `tls-intel replay` | operator | tls-intelligence | Ingest a TLS handshake observation. |

**Example: `POST /api/v1/enterprise/tls-intelligence/events`**

```json
{
  "ja4": "t13d1516h2_8daaf6152771_e5627efa2ab1",
  "cipher_suites": [4865, 4866, 4867, 49195, 49199],
  "extensions": [0, 11, 10, 35, 16, 43, 51],
  "supported_versions": [772, 771],
  "supported_groups": [29, 23, 24],
  "signature_algorithms": [1027, 2052, 1025],
  "sni": "api.example.com",
  "peer_group": "prod/checkout-api",
  "alpn": ["h2", "http/1.1"],
  "handshake_version": 771,
  "src_addr": [167772162, 0, 0, 0],
  "dst_addr": [167772163, 0, 0, 0],
  "is_ipv6": false,
  "dst_port": 8443,
  "timestamp_ns": 1756900000000000000
}
```

`src_addr` and `dst_addr` are four 32-bit words: an IPv4 address occupies the
first word and the rest are zero, while an IPv6 address fills all four.

`dst_port` is the port the handshake was actually seen on, and it is read by two
things rather than recorded for display: the TLS ML feature vector carries it as
a dimension, and beaconing keys its intervals on the destination endpoint. An
estate whose TLS runs on `8443` and reports `443` is scored and correlated as
though every connection went to the same place. The field defaults to `443` when
omitted, so a submitter written against the earlier shape keeps working and a
caller that genuinely cannot determine the port sends the value the service used
to assume rather than a zero nothing can interpret.

`peer_group` is optional and names the group this client is scored within,
as described under [Peer-Group Rarity](#peer-group-rarity). Omitted, the
observation is scored against the estate only.

## Configuration

Complete configuration example:

```yaml
enterprise:
  tls_intelligence:
    enabled: true

    # JA4 Threat Database
    threat_db:
      custom_entries:
        - ja4_hash: "t13d1516h2_8daaf6152771_e5627efa2ab1"
          threat_name: Internal Red Team Implant
          category: c2
          source: internal red team exercise
          reference: case-4711
          last_confirmed: 2026-10-18
          confidence: 90
      allowlist:
        - "t13d1516h2_8daaf6152771_e5627efa2ab1"

    # TLS Behavior Anomaly
    anomaly:
      rarity_threshold: 0.01          # must be in (0, 1)

    # PQC Compliance Detection
    pqc:
      enabled: true

    # Cipher/Protocol Compliance
    crypto_policy:
      min_tls_version: 771            # 0x0303 = TLS 1.2
      blocked_ciphers:                # numeric IANA cipher-suite IDs
        - 5                           # 0x0005 TLS_RSA_WITH_RC4_128_SHA
        - 47                          # 0x002F TLS_RSA_WITH_AES_128_CBC_SHA
      blocked_signature_algs:         # numeric SignatureScheme code points
        - 257                         # 0x0101 rsa_pkcs1_md5
        - 513                         # 0x0201 rsa_pkcs1_sha1

    # Cipher Downgrade Detection
    cipher_baseline:
      enabled: true
      warmup_observations: 10

    # ML Anomaly Detection
    ml:
      model_path: /etc/ebpfsentinel/tls-anomaly.onnx
      anomaly_threshold: 0.7

    # Peer-Group Rarity
    peer_group_rarity:
      enabled: true
      min_group_observations: 50
```

## Feature Gating

TLS Intelligence requires a valid license with the `tls-intelligence` feature. Without a license, all TLS intelligence endpoints return 404 and no fingerprint analysis, anomaly detection, PQC tracking, or compliance checking occurs.
