# Governance screens

> **Edition: Enterprise** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens that keep evidence and hand proof to somebody outside the team:
forensic context, compliance reports, control checks and the console's own record.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Network forensics | `/forensics` | licence feature `network-forensics` | The flow context the agent froze around each alert: how many forensic events over how wide a window, never packet bytes. Opening a freeze loads the flows and alerts around its trigger, in time order. A packet capture taken with the freeze shows under it with its digest, custody entry and deletion day, and downloads for a reader holding the grant for it. A packet mirror to an interface is started and stopped here, and the merged forensic feed of every host is followed on request. Settings are at `/forensics/edit`; see [Network forensics](../features/enterprise/network-forensics.md) |
| Compliance | `/compliance` | permission `ViewCompliance` | The latest report per framework, weakest first, opening on its failing controls and the recommendations that came with them; passed controls wait behind a reveal. A report is generated here, and downloads as the agent wrote it (CSV or PDF) or as a PDF the console signs with the organisation's name. The screen also checks a typed segmentation plan against one host, and draws posture and the share of post-quantum connections over time. Settings are at `/compliance/edit`; see [Compliance reports](../features/enterprise/compliance-reports.md) |
| Issued summaries | `/summaries` | permission `ViewCompliance` | The summaries this tenant was sent, kept as issued, each section naming the source it was read from. Issuing one now and writing the schedule are a tenant administrator's acts |
| Controls | `/controls` | licence feature `control-assurance` | Each control the tenant states is a crafted packet and what must happen to it; every node traces it through its loaded rules and each answer is kept on a hash chain. The proof file downloads for an auditor. It proves the verdict the loaded rules give, and a chain shows tampering rather than prevents it |
| Attestation | `/attestation` | licence feature `runtime-attestation` | Whether each node runs the files the release signed, deviating nodes first, each naming every file off the signed list. Files are measured on disk when asked; a node that could not be asked is listed |
| Sealed record | `/seals` | licence feature `sealed-audit` | Each hour's audit entries, case events and control chain head, sealed and linked to the seal before, timestamped where an authority is configured. A window that no longer reads as sealed comes first and names which record moved. The proof file downloads for an auditor |
| Audit and licence | `/audit-license` | permission `ViewAudit` | Every act taken through the console, exported as CSV or JSON from the same store the table reads, the trail one host's engines keep about themselves with a rule's earlier versions, and the licence panel of `/licence` |
