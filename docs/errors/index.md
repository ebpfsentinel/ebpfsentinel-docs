---
slug: /errors
title: Error codes
sidebar_label: Overview
sidebar_position: 0
---

# Error codes

Every refusal the agent logs or answers carries a stable code, such as `KRN-001`, and a link to its page here. In a log line the code is in `error.code` and the link in `error.doc`; in a REST answer the code is the `code` member of the problem document (`application/problem+json`, RFC 9457), and `type` is the link.

A code is never renumbered and never given a second meaning. A code no release emits any more keeps its page, marked retired.

The [troubleshooting guide](../operations/troubleshooting.md) starts from symptoms; this list starts from the code.

## REST API

| Code | Title |
|------|-------|
| [API-001](./API-001.md) | Authentication required |
| [API-002](./API-002.md) | Role does not allow this call |
| [API-003](./API-003.md) | Namespace outside the caller's scope |
| [API-004](./API-004.md) | Traffic outside the caller's namespaces |
| [API-005](./API-005.md) | Permission denied |
| [API-006](./API-006.md) | Too many requests |
| [API-007](./API-007.md) | Internal error |
| [API-008](./API-008.md) | Agent not ready |
| [API-009](./API-009.md) | Section not enabled on this agent |
| [API-010](./API-010.md) | Request refused by validation |
| [API-011](./API-011.md) | Malformed request |
| [API-012](./API-012.md) | Resource not found |
| [API-013](./API-013.md) | Rule not found |
| [API-014](./API-014.md) | Rule already exists |
| [API-015](./API-015.md) | Invalid rule |
| [API-016](./API-016.md) | Alert not found |
| [API-017](./API-017.md) | Invalid triage |
| [API-018](./API-018.md) | Invalid status |
| [API-019](./API-019.md) | Invalid severity |
| [API-020](./API-020.md) | Learning session not found |
| [API-021](./API-021.md) | Learning session already running |
| [API-022](./API-022.md) | Invalid learning request |
| [API-023](./API-023.md) | Zone not found |
| [API-024](./API-024.md) | Zone policy not found |
| [API-025](./API-025.md) | Zone conflict |
| [API-026](./API-026.md) | Invalid zone |
| [API-027](./API-027.md) | Gateway not found |
| [API-028](./API-028.md) | Gateway conflict |
| [API-029](./API-029.md) | Invalid gateway identifier |
| [API-030](./API-030.md) | Invalid routing policy |
| [API-031](./API-031.md) | Capture not found |
| [API-032](./API-032.md) | Capture conflict |
| [API-033](./API-033.md) | IPS rule not found |
| [API-034](./API-034.md) | Blacklist entry not found |
| [API-035](./API-035.md) | Blacklist entry refused |
| [API-036](./API-036.md) | Blacklist entry not installed |
| [API-037](./API-037.md) | Pattern not found |
| [API-038](./API-038.md) | Invalid pattern |
| [API-039](./API-039.md) | Process not found |
| [API-040](./API-040.md) | Response not found |
| [API-041](./API-041.md) | Root not found |
| [API-042](./API-042.md) | Overlay entry not found |
| [API-043](./API-043.md) | Overlay target required |
| [API-044](./API-044.md) | Invalid address |
| [API-045](./API-045.md) | Invalid prefix |
| [API-046](./API-046.md) | Invalid scope |
| [API-047](./API-047.md) | Invalid window |
| [API-048](./API-048.md) | Invalid trace request |
| [API-049](./API-049.md) | Invalid policy identifier |
| [API-050](./API-050.md) | Invalid nonce |
| [API-051](./API-051.md) | Invalid manifests |
| [API-052](./API-052.md) | Invalid credential |
| [API-053](./API-053.md) | Enforcement failed |
| [API-054](./API-054.md) | External alias update refused |
| [API-055](./API-055.md) | Unknown format |
| [API-056](./API-056.md) | Workload not named |
| [API-057](./API-057.md) | Refresh in progress |
| [API-058](./API-058.md) | No configuration file |
| [API-059](./API-059.md) | Configuration document refused |
| [API-060](./API-060.md) | API writes refused by the configuration |
| [API-061](./API-061.md) | Conflict with the current state |
| [API-062](./API-062.md) | Request refused by a check |
| [API-063](./API-063.md) | Alert stream subscriber fell behind |

## Configuration

| Code | Title |
|------|-------|
| [CFG-001](./CFG-001.md) | Configuration file unreadable |
| [CFG-002](./CFG-002.md) | File readable by anyone |
| [CFG-003](./CFG-003.md) | Invalid YAML |
| [CFG-004](./CFG-004.md) | Unknown configuration key |
| [CFG-005](./CFG-005.md) | Value of the wrong type |
| [CFG-006](./CFG-006.md) | Value refused by its key |
| [CFG-007](./CFG-007.md) | Required key missing |
| [CFG-008](./CFG-008.md) | Hot reload refused |
| [CFG-009](./CFG-009.md) | Unknown configuration section |
| [CFG-010](./CFG-010.md) | Section missing from the document |
| [CFG-011](./CFG-011.md) | Masked value with nothing behind it |
| [CFG-012](./CFG-012.md) | Configuration writes disabled |

## eBPF programs

| Code | Title |
|------|-------|
| [EBPF-001](./EBPF-001.md) | eBPF object unreadable |
| [EBPF-002](./EBPF-002.md) | Helper missing on this kernel |
| [EBPF-003](./EBPF-003.md) | Program refused by the verifier |
| [EBPF-004](./EBPF-004.md) | Map creation refused |
| [EBPF-005](./EBPF-005.md) | Attach refused |
| [EBPF-006](./EBPF-006.md) | Kernel module not loaded |
| [EBPF-007](./EBPF-007.md) | Unsigned program load refused |
| [EBPF-008](./EBPF-008.md) | eBPF object malformed for this kernel |
| [EBPF-009](./EBPF-009.md) | eBPF load failed |

## Kernel

| Code | Title |
|------|-------|
| [KRN-001](./KRN-001.md) | Kernel below the agent's floor |
| [KRN-002](./KRN-002.md) | Kernel version unreadable |
| [KRN-003](./KRN-003.md) | BPF token unavailable |
| [KRN-004](./KRN-004.md) | BPF LSM not active |
| [KRN-005](./KRN-005.md) | Capability not built into the kernel |
| [KRN-006](./KRN-006.md) | Capability not probed on this host |
| [KRN-007](./KRN-007.md) | Capability refused by the kernel |
| [KRN-008](./KRN-008.md) | State directory held by another agent |

## Licensed agent

The codes below are raised by the licensed agent, `ebpfsentinel-enterprise-agent`.

### Change control

| Code | Title |
|------|-------|
| [CHG-001](./CHG-001.md) | Change not found |
| [CHG-002](./CHG-002.md) | Author cannot approve their own change |
| [CHG-003](./CHG-003.md) | Change already approved by this principal |
| [CHG-004](./CHG-004.md) | Change not pending |
| [CHG-005](./CHG-005.md) | Refusal without a reason |
| [CHG-006](./CHG-006.md) | Decision names nobody |
| [CHG-007](./CHG-007.md) | Freeze window in force |
| [CHG-008](./CHG-008.md) | Change not stored |
| [CHG-009](./CHG-009.md) | Configuration signed: change the file |

### High availability

| Code | Title |
|------|-------|
| [CLU-001](./CLU-001.md) | Node read-only while the cluster is degraded |

### Federation

| Code | Title |
|------|-------|
| [FED-001](./FED-001.md) | Cluster not found |
| [FED-002](./FED-002.md) | Cluster endpoint already registered |
| [FED-003](./FED-003.md) | Invalid cluster registration |
| [FED-004](./FED-004.md) | Member cluster unreachable |
| [FED-005](./FED-005.md) | Federation state not kept |
| [FED-006](./FED-006.md) | Invalid federated policy |
| [FED-007](./FED-007.md) | Client certificate does not match the cluster |

### Licence

| Code | Title |
|------|-------|
| [LIC-001](./LIC-001.md) | No licence configured |
| [LIC-002](./LIC-002.md) | Licence file not found |
| [LIC-003](./LIC-003.md) | Licence not readable |
| [LIC-004](./LIC-004.md) | Licence signature does not verify |
| [LIC-005](./LIC-005.md) | Licence signed by a key this build does not carry |
| [LIC-006](./LIC-006.md) | Licence revoked |
| [LIC-007](./LIC-007.md) | Revocation list unreadable |
| [LIC-008](./LIC-008.md) | Licence clock not kept |
| [LIC-009](./LIC-009.md) | Licence expired |
| [LIC-010](./LIC-010.md) | Licence expired, inside its grace window |
| [LIC-011](./LIC-011.md) | Feature not included in the licence |
| [LIC-012](./LIC-012.md) | Licence bound to another machine |
| [LIC-013](./LIC-013.md) | Machine fingerprint unavailable |
| [LIC-014](./LIC-014.md) | Host larger than the licence covers |
| [LIC-015](./LIC-015.md) | Host CPU count unavailable |
| [LIC-016](./LIC-016.md) | Binary not in the signed measurements |
| [LIC-017](./LIC-017.md) | Renewed licence not honoured |
| [LIC-018](./LIC-018.md) | Licence could not be issued |

### Portal reporting

| Code | Title |
|------|-------|
| [PRT-001](./PRT-001.md) | Portal reporting misconfigured |
| [PRT-002](./PRT-002.md) | Portal unreachable |
| [PRT-003](./PRT-003.md) | Portal refused the secret |
| [PRT-004](./PRT-004.md) | Portal refused the request |
| [PRT-005](./PRT-005.md) | Portal answer unreadable |
| [PRT-006](./PRT-006.md) | Enrolment not kept on this machine |

### Tenancy

| Code | Title |
|------|-------|
| [TEN-001](./TEN-001.md) | Tenant suspended |
| [TEN-002](./TEN-002.md) | Tenant quota exceeded |
| [TEN-003](./TEN-003.md) | Tenant does not match the caller |
| [TEN-004](./TEN-004.md) | Tenant claim missing |
