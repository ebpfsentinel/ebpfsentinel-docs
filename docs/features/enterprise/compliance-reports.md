# Compliance Reports

> **Edition: Professional and above** (`compliance-reports`)

## Overview

Automated compliance report generation for 8 regulatory frameworks including EU/French regulations. Reports map eBPFsentinel controls to framework requirements, judge each control on what the running agent reports about itself at the moment the report is generated, and produce exportable documents with a pass/fail/partial/not-applicable/not-evaluated status per control. Nothing in a report is passed on the strength of a template: a control whose evidence the agent cannot read is reported as not evaluated, and counts against the score. Enterprise infrastructure state (HA, multi-tenancy, federation, air-gap) and network segmentation validation are automatically evaluated and appended.

## Supported Frameworks

| Framework | Sections | Controls | Description |
|-----------|----------|----------|-------------|
| **PCI-DSS 4** | 7 | 22 | Payment Card Industry Data Security Standard v4.0 |
| **HIPAA** | 3 | 13 | Health Insurance Portability and Accountability Act Security Rule |
| **GDPR Art 32** | 3 | 8 | General Data Protection Regulation Article 32 technical measures |
| **SOC 2** | 4 | 12 | Service Organization Control 2 Trust Service Categories |
| **NIS2** | 2 | 14 | EU Network and Information Security Directive 2 (Articles 21, 23) |
| **DORA** | 3 | 12 | EU Digital Operational Resilience Act (Chapters II, III, IV) |
| **SecNumCloud** | 5 | 12 | ANSSI cloud security qualification (Ch.8-14) |
| **HDS** | 8 | 11 | French health data hosting certification (ISO 27001/27018 + Art. R.1111) |

Each framework has a page mapping its articles to what the agent reads:
[PCI DSS](../../compliance/pci-dss.md), [HIPAA](../../compliance/hipaa.md),
[GDPR](../../compliance/gdpr.md), [SOC 2](../../compliance/soc2.md),
[NIS2](../../compliance/nis2.md), [DORA](../../compliance/dora.md),
[SecNumCloud](../../compliance/secnumcloud.md) and [HDS](../../compliance/hds.md).

Plus up to **5 enterprise infrastructure sections** (9 additional controls including segmentation) appended dynamically.

## Report Structure

### ComplianceReport

| Field | Description |
|-------|-------------|
| `id` | UUIDv7 report identifier |
| `framework` | Compliance framework |
| `title` | Auto-generated from framework |
| `status` | `Pending` → `Generating` → `Completed` (or `Failed`) |
| `format` | Preferred output format (JSON, CSV, PDF) |
| `created_at_ms` | Creation timestamp |
| `completed_at_ms` | Completion timestamp |
| `period_start_ms` / `period_end_ms` | Reporting period |
| `sections` | Framework sections with control assessments |
| `summary` | Aggregated compliance statistics |
| `evidence_sha256` | SHA-256 of what the report asserts (see [Evidence digest and custody](#evidence-digest-and-custody)) |
| `custody` | `{seq, tag}`: the forensics custody log entry the digest was chained under, absent when the agent keeps no custody log |

### Control Assessment

Each `ControlEvidence` contains:

| Field | Description |
|-------|-------------|
| `control_id` | Framework-specific ID (e.g., `"1.2"`, `"164.308(a)(1)"`, `"CC5.1"`) |
| `control_name` | What the control requires |
| `status` | `Pass`, `Fail`, `Partial`, `NotApplicable` or `NotEvaluated` |
| `evidence` | Supporting evidence items |
| `recommendations` | Remediation guidance (for Partial, Fail and NotEvaluated controls) |

### Evidence Item

| Field | Description |
|-------|-------------|
| `source` | `"runtime"` for a fact read from the agent, `"scope"` for the part of the control the agent does not carry |
| `description` | Human-readable summary |
| `data` | Arbitrary JSON evidence payload |
| `timestamp_ms` | Collection timestamp |

### Compliance Score

Score formula: `(passed + partial * 0.5) / (total - not_applicable) * 100`

- `Partial` controls count as 0.5 pass
- `NotApplicable` controls are excluded from the denominator
- `NotEvaluated` controls stay in the denominator: an agent that reads nothing scores 0, not 100
- Returns 100.0 if all controls are `NotApplicable`

The summary carries a `not_evaluated` count beside `passed`, `failed`, `partial` and
`not_applicable`. A report written before that field existed reads it as zero.

## Framework Controls

### PCI-DSS 4 (7 sections, 22 controls)

Control identifiers follow the PCI DSS v4.0 numbering.

| Section | Controls | Topics |
|---------|----------|--------|
| Requirement 1 - Network Security Controls | 4 | 1.2 controls configured, 1.3.1 inbound and 1.3.2 outbound CDE traffic, 1.4 trusted/untrusted connections |
| Requirement 3 - Stored Account Data | 3 | 3.2 storage kept to a minimum, 3.3 sensitive authentication data, 3.4 PAN display |
| Requirement 4 - Data in Transmission | 1 | 4.2 PAN protected in transit (TLS floor watched, not terminated) |
| Requirement 5 - Malicious Software | 1 | 5.2 malicious software detected and addressed: a mass encryption run stopped and watched files changed, partial because the agent scans nothing and the files written before the verdict are lost |
| Requirement 6 - Secure Systems and Software | 4 | 6.2 secure development, 6.2.4 common attacks screened in transit, 6.3 vulnerabilities, 6.5 change management |
| Requirement 10 - Logging and Monitoring | 5 | 10.2 audit logs, 10.3 log protection, 10.4 automated review, 10.5 retention (12 months), 10.6 time sync |
| Requirement 11 - Security Testing | 4 | 11.3 vulnerability scans, 11.4 penetration testing, 11.5.1 intrusion detection, 11.5.2 change detection |

### HIPAA (3 sections, 13 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| Administrative Safeguards | 5 | Security management, workforce security, training, incident procedures, evaluation |
| Physical Safeguards | 2 | Facility access, device/media controls |
| Technical Safeguards | 6 | Access control, encryption, audit controls, integrity, authentication, transmission security |

### GDPR Article 32 (3 sections, 8 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| Security of Processing | 4 | Pseudonymisation/encryption, CIA resilience, restore availability, regular testing |
| Risk Assessment | 1 | Risk-appropriate security level |
| Data Protection | 3 | Breach detection (DLP), traffic monitoring, cross-border transfer controls |

### SOC 2 (4 sections, 12 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| CC5 Control Activities | 3 | Control selection, technology controls, policy implementation |
| CC6 Logical/Physical Access | 4 | Logical access, protected assets, system boundaries, unauthorized access prevention |
| CC7 System Operations | 4 | Change detection, monitoring, event evaluation, incident response |
| CC8 Change Management | 1 | Infrastructure/software changes |

### NIS2 (2 sections, 14 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| Article 21(2) - Risk Management Measures | 10 | Points (a) to (j): risk analysis, incident handling, business continuity, supply chain, vulnerability handling, effectiveness assessment, cyber hygiene, cryptography, access control, MFA and secured communications |
| Article 23(4) - Incident Reporting | 4 | 24h early warning, 72h incident notification, intermediate report, final report |

### DORA (3 sections, 12 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| Chapter II - ICT Risk Management | 7 | Art. 6 framework, Art. 7 systems and tools, Art. 8 identification, Art. 9 protection and prevention, Art. 10 detection, Art. 11 response and recovery, Art. 13 learning and evolving |
| Chapter III - Incident Management | 3 | Art. 17 management process, Art. 18 classification, Art. 19 reporting of major incidents |
| Chapter IV - Resilience Testing | 2 | Art. 24 general testing requirements, Art. 25 testing of ICT tools and systems |

### SecNumCloud (5 sections, 12 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| Ch.8 - Access Control | 2 | Authentication (JWT/OIDC/API key), authorization (RBAC) |
| Ch.9 - Network Security | 3 | Segmentation, flow filtering, flow monitoring |
| Ch.10 - Operations and Monitoring | 3 | Logging, monitoring/detection, event correlation |
| Ch.12 - Cryptography | 2 | TLS configuration, post-quantum readiness |
| Ch.14 - Incident Management | 2 | Incident detection, forensics |

### HDS (8 sections, 11 controls)

| Section | Controls | Topics |
|---------|----------|--------|
| ISO 27001 A.13 - Communications Security | 2 | Network security management, information transfer |
| ISO 27001 A.10 - Cryptography | 1 | Cryptographic controls |
| ISO 27001 A.8.7 - Protection Against Malware | 1 | A mass encryption run stopped and watched files changed, partial because nothing is restored |
| ISO 27001 A.12.4 - Logging/Monitoring | 2 | Event logging, log protection |
| ISO 27001 A.12.5 - Operational Software | 1 | Changes to watched binaries and configuration detected |
| ISO 27001 A.16 - Incident Management | 2 | Incident response, ARS notification (Art. R.1111-9) |
| ISO 27018 - PII Protection | 1 | Health data DLP (NIR, RPPS, IPP, FINESS patterns recommended) |
| Art. R.1111-10 - Traceability | 1 | Access audit trail |

### Enterprise Infrastructure Sections

Five optional sections appended based on runtime status. The estate is read once per report, at
the moment the report is generated, so a report asserts what was running when it was asked for
rather than what was running when the agent started. A section is absent when there is nothing
to read it from, which is a different statement from a section reporting zero.

| Section | Controls | Condition |
|---------|----------|-----------|
| High Availability & Resilience | 2 (cluster config, automatic failover) | HA status provided |
| Multi-Tenant Isolation | 3 (isolation, RBAC, quotas) | Tenant status provided |
| Multi-Cluster Federation | 2 (cluster health, policy consistency) | Federation status provided |
| Air-Gap Network Isolation | 1 (enforcement) | Air-gap status provided |
| Network Segmentation Validation | 1 (zone topology compliance) | `enterprise.compliance.segmentation` configured |

Policy consistency (MC.2) compares the policy set each member cluster reports applied in its
heartbeat (`"<type>:<name>"`, the same list `GET /api/v1/federation/status` shows on the member).
Only the clusters still answering, online or degraded, are compared: an offline cluster's set is
the one it held when it went silent, and cluster health (MC.1) already counts it. The control
passes when every answering cluster applies the same policies, is partial when one lacks a
policy another applies, with the evidence naming each cluster and what it lacks, and is not
evaluated when no cluster answers. A policy pushed to a subset of clusters makes the same
difference on purpose, which is why the result is partial rather than failed and the evidence
is listed for a reader to tell the two apart. A payload replaced for one cluster by an override
is the same policy, so policy contents are not compared.

## How a Control Is Judged

Every framework control names the facts it rests on, and each fact is read from the running
agent when the report is generated:

| Fact | Read from |
|------|-----------|
| Datapath | Whether this node drives the eBPF programs, or stands by for an HA leader that does |
| Firewall rules, enforcing, default deny | The firewall service: enabled, rule count, block or alert mode, catch-all policy (a deny-all posture in force counts as default deny) |
| IDS, IPS, DLP, threat intelligence | Each engine: enabled, rules, patterns or feeds loaded, block or alert mode |
| L7, rate limiting, DDoS, zones | Each engine: enabled and rules, policies or zones loaded |
| Audit trail and its retention | The audit service (enabled, backed by a persistent store) and `audit.retention_days` |
| Alerting | `alerting.enabled` |
| API authentication | The authentication stack the API listener was built with (JWT, OIDC, API keys) |
| SIEM export | The SIEM connector and whether its latest export was delivered: met while no export has failed since the last one that got through, unmet from the first failure after it, whatever the totals of exported events and errors since start |
| RBAC | The roles defined in advanced RBAC |
| TLS floor, post-quantum tracking | The TLS intelligence crypto policy (minimum version, blocked ciphers) and whether PQC tracking is on |
| Anomaly detection, forensics | Whether the ML and forensics services run |
| Automated response, incident webhook | The response policies and webhooks loaded |
| High availability | HA peers and whether the datapath is active |
| Report schedule | Whether compliance reports run on a schedule |
| File integrity | The file watch: how many paths it follows and how many file baselines it keeps (met with at least one watched path) |
| Package inventory | Whether the host's packages were read and how many scanner reports, from the console's scans or the customer's own scanner, are held and joined with them (met with a reading and at least one report); unread where scanner reports are not held, that is without `fleet-management`. PCI DSS 6.3 and 11.3, NIS2 Art. 21(2)(e) and DORA Art. 8 rest on it, and stay `Partial`: finding the vulnerabilities is the scanner's and patching them is the organisation's. See [the evidence pack](fleet-management.md#the-evidence-pack) |

Each fact is met, unmet or unread, and the control's status follows:

| Facts | Status |
|-------|--------|
| All met | `Pass` |
| All met, but part of the control is outside the agent | `Partial` |
| Some met, some unmet | `Partial` |
| None met, at least one unmet | `Fail` |
| None unmet, at least one unread | `NotEvaluated` |
| The control is outside the agent altogether | `NotApplicable` |

A fact is unread when the service it comes from is not running in this agent: not licensed,
switched off, or the datapath never came up. That is a different statement from a fact read and
found wanting, which is why it ends in `NotEvaluated` rather than `Fail`, and why it is never a
pass. Every control carries one `runtime` evidence item per fact, naming the fact, whether it was
met, and what was observed. Where part of a control is the organisation's (a procedure, a
notification to an authority, training), a `scope` evidence item says so and the control is
capped at `Partial`, with a recommendation to evidence the rest outside the agent.

## Evidence Digest and Custody

Once a report completes, and before it is kept in memory, written to `output_dir` or exported,
the agent computes `evidence_sha256`: SHA-256 over the report's compact JSON with
`evidence_sha256` and `custody` left out. A reader holding the JSON export recomputes it the same
way - remove both fields, serialise the rest compactly, keeping the order the agent wrote the fields in, hash - and a report
whose sections, statuses or evidence were edited afterwards no longer matches.

When Network Forensics is licensed and enabled, the digest is also chained into the forensics
custody log (`custody.jsonl` in `forensics.capture.directory`) as a `report` entry under the
report's identifier, in the same HMAC-SHA256 chain that records every capture written, downloaded,
expired or deleted; see [Network Forensics](network-forensics.md#on-disk-and-in-custody). The
report's `custody` field gives the entry's position and tag. The directory is opened for this even
when packet capture itself is off. A report generated without forensics, or whose entry could not
be written, still carries its digest and carries no `custody` rather than an invented one; the
failure is logged.

The text export prints both under the metadata and the PDF prints them under the control counts.

## Scheduling

Reports can be generated automatically on a recurring schedule:

| Frequency | Interval |
|-----------|----------|
| `Daily` | 24 hours |
| `Weekly` | 7 days |
| `Monthly` | 30 days |

The scheduler generates one report per framework in `schedule.frameworks` at each interval,
counted from the last run rather than from the agent's start. The instant of that run is kept in
`schedule.marker_path` (default `/var/lib/ebpfsentinel/compliance-schedule.json`), so an agent
restarted more often than its period still reports: a run that fell due while the agent was down
is generated as soon as it is back, and each report covers the time since the previous one, so
two reports leave no gap between them. The first start with no marker keeps its own instant and
the first report follows one period later. A marker that cannot be read, or that names an instant
after the machine's clock, is logged and the period starts again from now. That list is the schedule's own: left empty it falls back
to all eight frameworks rather than to the top-level `frameworks`, so a schedule narrower than the
agent's evaluation set has to name its frameworks.

### Delivery

Each scheduled report can be delivered over two optional channels, configured under `schedule`:

- **Email (SMTP)** - when `schedule.smtp` is set, the report is emailed to every address in `email_recipients` with the JSON report attached. Submission uses STARTTLS (port 587) by default, or implicit TLS when `starttls: false` (port 465); TLS runs over the agent's rustls stack and trusts the public roots; a relay whose certificate a private authority signed is trusted through `ca_cert_path`, a PEM file read at each delivery, so a renewed authority needs no restart. Optional SMTP AUTH via `username`/`password`.
- **Webhook** - when `schedule.webhook_url` is set, a JSON summary (`framework`, `report_id`, `format`, `summary`) is POSTed to the URL on each run, for SOAR/automation pipelines.

Both channels are best-effort: a delivery failure is logged and never aborts report generation or the scheduler loop.

## Storage

- **In-memory**: up to 100 reports (oldest dropped on overflow)
- **Disk persistence**: optional, saves each report as `{id}.json` in `output_dir` (pretty-printed JSON)
- **Retention**: reports older than `retention_days` are removed at each scheduler tick, from memory
  and from `output_dir`. The disk half scans the directory rather than walking the in-memory list, so
  a report already evicted by the 100-report cap is still deleted at its retention date. A file that
  cannot be read or parsed is left alone, because a corrupt file must not be mistaken for an expired one
- **Startup recovery**: loads existing reports from disk if `output_dir` configured

## Posture Over Time

An agent keeps at most 100 reports and drops them at `retention_days`, so the
agent alone cannot say how the score moved across a year. The dashboard keeps
that history itself, in its history store:

- **Sampling**: every hour, for every tenant, the dashboard reads the newest
  completed report of each framework the agents hold and keeps one point per
  tenant, framework and day: the score and each control's status. A later
  sample on the same day replaces the earlier one.
- **Retention**: 456 days, which covers a year-on-year comparison plus a
  quarter of margin, enforced by the table's own TTL.
- **Scope**: the point is tenant-wide. The cluster and host the compliance
  screen narrows its reports to do not narrow the trend, and the panel says so.
- **Missing days stay missing**: a day on which no report was read (no agent
  answered, or none had a completed report) is returned with no score, and the
  line on the compliance screen breaks there instead of being drawn across it.
- **Changes and causes**: between two consecutive read days whose scores or
  control statuses differ, the trend lists the controls that improved and
  regressed, and the configuration rollouts recorded between the two readings
  (identifier, sections touched, whether it was rolled back). A change with no
  recorded rollout says so. Rollouts come from the dashboard's in-memory
  rollout book, so they are not kept across a dashboard restart: a change
  older than the last restart carries no cause even if one existed.
- **Without a history store** nothing is retained: the trend endpoint answers
  503 with `{"reason":"history_store_disabled"}` and the compliance screen shows
  only the latest report per framework.

The trend is served by the dashboard, not by the agent, at
`/api/v1/{tenant}/posture/trend?days=N`, where `N` is between 7 and 456
(default 90); see [Dashboard configuration](../../configuration/dashboard.md#route-surface).

## Executive Summaries

The dashboard can issue, on a schedule or on request, an executive summary of
one tenant over a window: the posture of each framework and how it moved, the
alerts raised by severity, the cases opened with the median and mean time to
acknowledge and to resolve them, the controls the newest report of each
framework did not pass, and what changed against the summary before. It is
read under **Governance, Issued summaries**.

- **Sources named**: every section says what it was read from (the daily
  posture readings, the alert history, the case log, the newest report of each
  framework). A section that could not be read says why - no history store,
  the store could not be reached, or nothing recorded over the window - and
  never shows a zero in place of a figure nobody read. A case whose clock is
  still running is counted as running, not averaged in.
- **Schedule**: one per tenant, every 7, 30 or 90 days, carrying any of the
  four sections and at most 20 recipients. The dashboard checks every hour
  whether a summary is due; the next one is due one interval after the end of
  the last one kept, so a restart delays a summary by at most an hour and
  never skips one. Writing the schedule and issuing a summary on request need
  the tenant administrator role; reading summaries needs only compliance read
  access.
- **Delivery**: each summary lands in the notification inbox, and is mailed
  to the schedule's recipients when a mail relay is configured
  (`notifications.enabled` with the `smtp_*` keys). The summary records what
  happened to the mail - not mailed for want of a relay or of a recipient,
  handed to the relay for how many recipients, or refused - rather than
  assuming it went out.
- **Kept as issued**: summaries are stored in the history store for 456 days,
  as long as the posture they read, and are not recomposed afterwards: what a
  reader opens is what was sent. Without a history store no summary is issued.

The summaries are served by the dashboard, not by the agent, under
`/api/v1/{tenant}/summaries`; see
[Dashboard configuration](../../configuration/dashboard.md#route-surface).

## Export Formats

| Format | Endpoint Suffix | Content-Type | Description |
|--------|----------------|--------------|-------------|
| JSON | - | `application/json` | Full structured report with all sections and evidence |
| CSV | `/csv` | `text/csv` | Columns: section_id, section_title, control_id, control_name, status, evidence_count, recommendations |
| Text | `/text` | `text/plain` | Structured text with title, metadata, summary table, section details |
| PDF | `/pdf` | `application/pdf` | A4 document carrying the framework, the generation time, the score and one line per control (attachment: `compliance-report.pdf`) |

### PDF Export

PDF reports are generated using the [krilla](https://github.com/LaurenzV/krilla) library. An A4
page carries:

- **Header** - `Compliance Report: {framework}`, the generation time in UTC and the compliance score
- **Control counts** - total, pass, partial, fail, not-applicable and not-evaluated on one line
- **Section details** - per section, one line per control: the control id, a `[PASS]` / `[PART]` /
  `[FAIL]` / `[N/A]` / `[NOT EVAL]` marker, the control name and how many evidence items back it. The evidence
  payloads and the remediation guidance are in the JSON and text exports rather than in the PDF
- **Font** - Liberation Sans, embedded in the binary and again in every document it writes. The
  published image is distroless and carries no font, so nothing is read from the host and no mount
  is needed; a document opens the same way on any machine

If the renderer fails, the route answers `500` and the body is not a PDF. It never answers `200`
with something that is not a document under the `application/pdf` content type, because nothing
downstream can tell the two apart.

### Signed PDF from the Console

The dashboard can also issue a PDF of a completed report carrying the organisation's name and the
dashboard's own Ed25519 signature, so an auditor holding the published key can check it was not
edited since. The browser names the report and the organisation, nothing else: the dashboard reads
the report back from the agent that produced it, and the framework, the period and every control's
status and evidence count printed and signed are the ones the agent wrote. A report still being
generated, one no agent of the tenant holds, or one of another framework than the route names is
refused rather than signed. The dashboard, not the agent, serves it: a `POST` to
`/api/v1/{tenant}/compliance/{framework}/signed-reports` on the dashboard's own port; see [Dashboard configuration](../../configuration/dashboard.md#route-surface).

## Configuration

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).

```yaml
enterprise:
  compliance:
    enabled: true
    frameworks: [pci_dss4, hipaa, gdpr_art32, soc2, nis2, dora, secnumcloud, hds]
    schedule:
      frequency: weekly
      frameworks: [pci_dss4, soc2]
      email_recipients: [compliance@example.com]
      smtp:
        host: smtp.example.com
        port: 587
        from: ebpfsentinel@example.com
        username: smtp-user        # optional
        password: smtp-secret      # optional
        starttls: true             # default; set false for implicit TLS (465)
      webhook_url: https://soar.example.com/hooks/compliance   # optional
    retention_days: 90
    output_dir: /var/lib/ebpfsentinel/reports
    segmentation:                  # optional; every report then carries SEG.1
      zones:
        - name: dmz
          subnets: ["10.20.0.0/24"]
        - name: app
          subnets: ["10.30.0.0/24"]
          vlans: [30]
      allowed_flows:
        - src_zone: dmz
          dst_zone: app
          ports: [443]
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | bool | `true` | Enable compliance reporting |
| `frameworks` | list | all 8 | Frameworks to evaluate (accepts `pci_dss4`, `hipaa`, `gdpr_art32`, `soc2`, `nis2`, `dora`, `secnumcloud`, `hds`) |
| `retention_days` | u32 | `90` | Days to retain generated reports |
| `output_dir` | string | - | Optional directory for disk persistence |
| `schedule` | object | - | Optional automated generation config |
| `schedule.frequency` | string | required | `daily`, `weekly` or `monthly`; a schedule without one is refused |
| `schedule.frameworks` | list | all 8 | Frameworks generated on each tick (empty means all eight) |
| `schedule.email_recipients` | list | - | Addresses emailed each scheduled report (requires `schedule.smtp`) |
| `schedule.smtp` | object | - | SMTP server for email delivery (`host`, `port`, `from`, `username?`, `password?`, `starttls`) |
| `schedule.webhook_url` | string | - | URL POSTed a JSON report summary on each scheduled run |
| `segmentation` | object | - | The segmentation the estate declares: `zones` (`name`, `subnets` as CIDR, `vlans` in 1-4094) and `allowed_flows` (`src_zone`, `dst_zone`, `ports`). Every report validates it and carries the Network Segmentation Validation section; without it the section is left out. A zone without a name, a name used twice, a subnet that is not `address/prefix` or a VLAN outside 1-4094 is refused at startup; a flow naming an undeclared zone or a zone with neither subnet nor VLAN is accepted and fails SEG.1, since that is what the control judges |
| `schedule.marker_path` | string | `/var/lib/ebpfsentinel/compliance-schedule.json` | File keeping the instant the schedule last ran, so the period runs across restarts rather than starting again at every boot |

## REST API

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/compliance/reports` | `compliance generate` | operator | compliance-reports | Generate a new report (`{ framework, period_start_ms, period_end_ms, format }`). |
| `GET` | `/api/v1/compliance/reports` | `compliance reports` | viewer | compliance-reports | List reports (summary views, newest first). |
| `GET` | `/api/v1/compliance/reports/{id}` | `compliance report` | viewer | compliance-reports | Fetch full report (JSON). |
| `GET` | `/api/v1/compliance/reports/{id}/csv` | `compliance export` | viewer | compliance-reports | Export as CSV (attachment: `report.csv`). |
| `GET` | `/api/v1/compliance/reports/{id}/text` | `compliance export` | viewer | compliance-reports | Export as structured text. |
| `GET` | `/api/v1/compliance/reports/{id}/pdf` | `compliance export` | viewer | compliance-reports | Export as PDF (attachment: `compliance-report.pdf`). |
| `POST` | `/api/v1/compliance/segmentation/validate` | `compliance segmentation` | operator | compliance-reports | Validate a network segmentation policy (zones, allowed flows). |
| `GET` | `/api/v1/compliance/crypto/report` | `compliance crypto` | viewer | compliance-reports | The network's cryptography as a migration report (see [below](#network-cryptography-inventory)). |
| `GET` | `/api/v1/compliance/crypto/cbom` | `compliance cbom` | viewer | compliance-reports | The same reading as a CycloneDX 1.6 cryptography bill of materials. |

### Error Responses

| Code | Condition |
|------|-----------|
| 201 | Report generated successfully |
| 400 | Invalid time range (start ≥ end) or invalid UUID |
| 404 | Report not found |
| 500 | Generation failure, or a PDF the renderer could not produce |

## Network Cryptography Inventory

The agent counts what every connection it reads negotiated: the TLS version,
the cipher suite and the key exchange group, or the clear-text protocol when
there was no handshake (see [Network Cryptography](../network-cryptography.md)).
Two routes turn that reading into something an auditor or a migration plan can
take, both computed from the agent's counts at the moment of the request and
both covering the time since the agent started.

`GET /api/v1/compliance/crypto/report` lists each edge (client, server and the
server's port) with the priority its connections give it, most urgent first:

| Priority | When |
|----------|------|
| `clear_text` | At least one connection carried its request in clear text |
| `legacy_tls` | At least one connection negotiated a version below TLS 1.2 |
| `classical` | At least one connection exchanged its keys classically only |
| `post_quantum_ready` | Every connection exchanged its keys with a post-quantum or hybrid scheme |

Beside the edges it lists every algorithm negotiated, each version, cipher
suite and key exchange group with its code, its name, its connection count
and, for a group, its standing against a quantum adversary (`resistant`,
`hybrid`, `vulnerable` or `unknown`) and its NIST security category where it
has one. `unlisted_suites` counts connections whose suite fell outside the
sixteen each edge keeps, so a total is never larger than what was counted.

`GET /api/v1/compliance/crypto/cbom` serves the same reading as a
[CycloneDX 1.6](https://cyclonedx.org/capabilities/cbom/) document, media type
`application/vnd.cyclonedx+json; version=1.6`. A component is an algorithm,
never an edge: one `protocol` asset per TLS version listing the cipher suites
negotiated under it and the groups each one used, and one `algorithm` asset per
key exchange group with its primitive (`kem` or `key-agree`) and NIST quantum
security level. Connections read in clear negotiated nothing and are counted on
the document's metadata properties rather than listed as components. The
agent's own links are on the same bill: one `protocol` asset per link
(`crypto/link/api`, `crypto/link/siem-syslog`, ...) carrying the key exchange
policy it was built with and referencing the groups it completed handshakes on,
each group counting those under `ebpfsentinel:own-handshakes` beside the
connections it watched. The
serial number is derived from the document's content, so the same reading
always gives the same serial number and the same SHA-256.

The dashboard records this document on a case as evidence by reference, its
serial number and digest, and lists it in the case's evidence pack.

### Over Time

The dashboard reads every agent's cryptography report once an hour and keeps
one point a day, the last reading of the day, for the whole estate and for
each workload, so a migration to post-quantum key exchange is seen
progressing rather than asserted. It is drawn on the compliance screen under
**Cryptography over time**: the estate's post-quantum share as a line across
the window, then the busiest workloads, each with its own line and any share
of connections still on a TLS version before 1.2 or in clear.

- **Shares, not volumes**: the agent's counts run since it started, so a
  point is read as the share of connections that were post-quantum,
  classical, legacy TLS or clear text, never as the traffic of that day. A
  restarted agent starts its counts again, which moves the shares toward
  what it has seen since.
- **Workloads**: a workload is one end of an edge, named by its service where
  the agent resolved one and by its address otherwise, and a connection
  counts for both of its ends. A connection between two hosts that both run
  an agent is counted by each. At most 50 workloads are listed, busiest
  first; the answer says how many more the window holds.
- **Missing days stay missing**: a day on which no agent answered is returned
  with no counts and the line breaks there. An agent that does not serve the
  report contributes nothing and is not counted as a failure.
- **Retention**: points are kept 456 days, like the posture readings.
- **Without a history store** nothing is retained and the route answers 503
  with `{"reason":"history_store_disabled"}`; each agent's own report still
  answers for the present.

The trend is served by the dashboard at
`/api/v1/{tenant}/crypto/trend?days=N`, where `N` is between 7 and 456
(default 90); see [Dashboard configuration](../../configuration/dashboard.md#route-surface).

## Feature Gating

Compliance Reports requires a valid license with the `compliance-reports`
feature. Gating is by route merge rather than by a check inside the handler:
without the feature the reporting routes are never mounted, so every path answers
`404 Not Found` rather than `402 Payment Required`.
