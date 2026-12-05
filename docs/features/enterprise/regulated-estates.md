# Proof for Regulated Estates

> **Edition: Critical**

## Overview

An entity under NIS2 or DORA is asked to show, not to state: that its controls
held on a given day, that the software in front of its nodes is the software
its vendor shipped, that the record it shows an auditor was not edited
afterwards, and, after an incident, a notification on time. Five licence
features answer those questions. Each states what it proves and where its proof
stops, because a control evidence pack that overstates itself fails the first
auditor who reads it closely.

| Feature | Where it runs | What it gives an auditor |
|---|---|---|
| `regulatory-notification` | the console | A NIS2 or DORA notification draft built from a case |
| `control-assurance` | the console, asking the agents | A dated record that each stated control held |
| `runtime-attestation` | the agent | Whether a node runs the bytes the release signed |
| `tpm-attestation` | the console, judging the agents' TPM quotes | Whether each node's TPM signed a boot chain and program loads the release and the enrolment account for |
| `sealed-audit` | the console | Hourly seals showing whether the console's record was edited after the fact |

Everything stays on the customer's infrastructure. Nothing in this page reaches
the vendor, a CSIRT or a regulator on its own.

## Notification drafts

The console's `/api/v1/{tenant}/cases/{case_id}/notification?regime=nis2|dora` builds
the draft of a notification from what a [case](cases.md) holds: the first
observation, the affected assets, the acts recorded and their times, the
deadlines (NIS2 article 23: early warning at 24 hours, notification at 72
hours; DORA article 19: initial notification 4 hours after classification as
major, passed as `classified_at`). The fields only the entity can answer
(impact, cross-border effect, cause) are left marked as such.

It is **a draft, never a submission and never a verdict**: it does not decide
that an incident is significant, it does not reach any authority, and its
author remains the entity. The [incident evidence pack](../../compliance/incident-notification.md)
is the record it is built from.

## Proven controls

A tenant states its controls in the console configuration: a packet described
by its addresses, port and protocol, and the verdict expected of it
(`stopped` or `passes`), on every node or on named ones.

```yaml title="dashboard.yaml"
tenants:
  - id: acme
    controls:
      - id: ssh-from-outside
        name: SSH from outside is refused
        packet: { src_ip: 198.51.100.7, dst_ip: 10.0.0.5, dst_port: 22, protocol: tcp }
        expect: stopped
        nodes: []
```

On every sample the console asks each node to trace that packet through the
rules it has loaded (`POST /api/v1/trace` on the agent). **No packet is sent**:
the trace walks the loaded rules, so a control is exercised without touching
production traffic. Each verdict is appended to a hash chain an auditor can
recompute, and the console's `/api/v1/{tenant}/controls/proof.json?from&to` downloads
the stretch of chain covering a period.

The chain **shows tampering; it does not prevent it**. A trace proves what the
loaded rules decide for that packet, not that every path to the node passes
through them.

## Attested nodes

`GET /api/v1/attestation/runtime` on the enterprise agent measures, on each
call, its own executable through `/proc/self/exe` and every file in the program
directory it loads kernel objects from, and looks each SHA-256 up in the
release measurements manifest. That manifest is dual-signed (Ed25519 and
ML-DSA-65) by the release key, never by a licence key, and both signatures are
verified on each reading. The verdict is `attested`, `deviates` (naming every
file the release did not ship) or `unverifiable` (no trusted manifest, with the
reason). The console's **Runtime attestation** screen reads every node of a
tenant and lists a node it could not ask rather than dropping it.

The files are measured on disk when asked, so a file swapped and swapped back
between two readings is not seen. A listed file proves where it came from, not
that it is configured soundly.

## TPM attestation

The runtime attestation above is the agent measuring itself. The TPM
attestation is a verifier outside the node judging what the node's TPM signed.
Every agent with `attestation.tpm` on hands out a quote over a nonce, with the
logs its PCRs replay from ([TPM Evidence](../tpm-evidence.md)); the console is
the verifier that reads it, and the licence feature is `tpm-attestation`.

**Where it works**: a node with a TPM 2.0 the warden reaches through
`/dev/tpmrm0`, and `attestation.tpm` turned on in its configuration
([deployment](../../configuration/attestation.md#deployment)). The guard on
program loads, which the verdict expects to be enforced, needs the BPF LSM:
`bpf` in the kernel's `lsm=` boot list. `ebpfsentinel-agent ebpf host-check`
answers for a host. A node without the BPF LSM is still read and is judged
`untrusted` with `lsm_bpf_absent`; a node without a TPM is listed as not
enrolled, never judged.

1. **Enrol.** The console reads the node's attestation and endorsement keys
   (`GET /api/v1/attestation/enrolment` on the agent), builds a credential only
   the TPM holding both can open, sends it through
   `POST /api/v1/attestation/activate-credential`, and checks the secret that
   comes back. That proves the attestation key lives in that TPM. The
   endorsement certificate is chained to the manufacturer roots a tenant
   administrator uploaded (`/api/v1/{tenant}/tpm/ek-roots`, a PEM bundle sent with `PUT`) where one
   matches; otherwise the key is trusted on first use and every reading says
   `ek_unchecked_tofu`. No manufacturer bundle ships with the console.
   Enrolment also records the boot chain: PCRs 0 to 7 and 9.
2. **Read.** Every 15 minutes, and on demand
   (`/api/v1/{tenant}/tpm/nodes/{node}/read`), the console draws a fresh
   nonce, asks for a quote, pages through IMA's list, checks the signature and
   the nonce, replays every log to the value the TPM signed, and looks each
   program object, the agent's executable and the warden's up in the signed
   release measurements.
3. **Judge.** The reading is `trusted` or `untrusted`, with its reasons:

| Reason | What it means |
|---|---|
| `signature_invalid` | The quote's signature does not verify under the attestation key |
| `nonce_mismatch` | The quote was not made over this reading's nonce |
| `ak_unknown` | The node is not enrolled, or quoted with another attestation key |
| `pcr_replay_mismatch` | A log does not replay to the value the TPM signed |
| `unknown_program_digest` | A loaded program object is not in the signed release measurements |
| `unknown_executable` | The agent or warden executable is not in the signed release measurements |
| `boot_chain_changed` | A boot chain PCR differs from the reference taken at enrolment or at the last acknowledgement |
| `reboot_detected` | The node rebooted since the last reading; the new boot is judged on its own. Informational |
| `guard_not_enforced` | The guard on program loads was not enforced when programs were measured |
| `lsm_bpf_absent` | The kernel booted without the BPF LSM, so the guard cannot attach |
| `ima_not_measuring` | IMA measured neither the agent nor the warden executable |
| `ima_hash_not_sha256` | IMA measured a file with a hash other than SHA-256 |
| `log_full` | The measurement log reached its 16 MiB cap: later loads are not listed |
| `outcome_missing` | A program load has no outcome line after it |
| `incomplete` | Part of the evidence is missing: the node did not answer in full |
| `ek_unchecked_tofu` | The endorsement key was trusted on first use. Informational |

The two informational reasons leave a node `trusted`; every other one makes it
`untrusted`. A boot chain that changed on purpose, after a firmware or kernel
update, is accepted as the new reference by a tenant administrator
(`/api/v1/{tenant}/tpm/nodes/{node}/acknowledge`), recorded in the audit
trail under that administrator's name. Every reading is an audit event, so a
tenant holding `sealed-audit` has its readings sealed with the rest of its
trail, and a verdict that changes files a notice in the tenant's inbox. The
console's **TPM attestation** screen lists the untrusted nodes first with their
reasons, then the agents not enrolled yet; `/api/v1/{tenant}/tpm/nodes` and
`/api/v1/{tenant}/tpm/nodes/{node}/readings` serve the same record.
Reading is any role of the tenant; enrolling, acknowledging and uploading roots
are a tenant administrator's.

Where the proof stops:

- **Tested on a software TPM only**: the warden's side is tested against
  swtpm, the console's judge on quotes its tests build and sign one reason at a
  time (`attestation_tpm/judge.rs` in the console server), and no hardware TPM
  is part of the test suite yet.
- **High-range endorsement keys are not supported**: a TPM whose only
  endorsement key uses a high-range template cannot be enrolled. That is our
  gap.
- **The measurements take over one PCR**, `13` by default: a secret sealed at
  runtime against it stops unsealing (see [TPM Evidence](../tpm-evidence.md#the-pcr-is-taken-over)).
- **The program digest is the one the node reports**, which IMA's list and the
  guard are what vouch for; a program another root process loads without a BPF
  token is outside the claim.
- **A virtual TPM is only as trustworthy as its hypervisor.**
- **IMA entries are judged for the agent and the warden only**: the other
  executables in the list are shown, never judged.

## Sealed record

Every hour the console seals the window just closed, per tenant: a SHA-256 of
the audit trail entries (actor, action, resource, source address), one of the
case events, and the head of the control chain, linked to the seal before.
Read again, each window **holds**, **differs** (an entry was changed, added or
removed since, and the screen names which record moved) or is **no longer held
whole**, in which case the seal stands on its own.

```yaml
sealing:
  timestamp_authority: https://freetsa.org/tsr   # null: no timestamp
```

Where an RFC 3161 authority is configured, each seal is timestamped by it. The
request **carries the seal's hash and nothing else**: no tenant, no event, no
name. The token downloads per seal (`/api/v1/{tenant}/audit/seals/{seq}/token.tsr`)
and the seals of a period with the chain that links them as a proof file
(`/api/v1/{tenant}/audit/seals/proof.json?from&to`). An auditor checks a token
against the authority's certificate:

```bash
openssl ts -verify -digest <seal hash> -in token.tsr -CAfile tsa-ca.pem
```

The seal is **tamper-evident, not tamper-proof**: it shows a record edited
after the fact, it does not prevent the edit. Without a timestamp authority the
seals rest on the console alone, and someone holding the history store could
rebuild the whole chain; the authority's token is what pins a seal to a time
outside the customer's reach. Two console replicas writing to one history store
would both seal each tenant and the chain would read as broken, so the sealing
console runs as one replica.

### Write-once copy under Object Lock

A seal in the history store can be rewritten by whoever holds the store. To
keep a copy nobody can rewrite, point the console at an S3 bucket created with
Object Lock enabled (AWS, Scaleway, OVHcloud, MinIO, Ceph):

```yaml
sealing:
  object_lock:
    endpoint: https://s3.fr-par.scw.cloud
    region: fr-par
    bucket: acme-sealed-record
    prefix: console
    path_style: false              # true for MinIO and Ceph
    access_key_id_file: /etc/dashboard/secrets/seal-copy-access-key
    secret_access_key_file: /etc/dashboard/secrets/seal-copy-secret-key
    mode: compliance               # or governance
    retain_days: 2557              # 1 to 36500
```

As each seal closes, the console writes it once to
`{prefix}/{tenant}/{seq}.json` with its timestamp token, a retention date
`retain_days` ahead and the lock mode. The object carries the tenant, the
seal's digests, counts and links, and the token; **never an audit entry or a
case event**. Under `compliance` nobody, the bucket's root account included,
can delete the copy or shorten its retention before it ends; under
`governance` an account granted `s3:BypassGovernanceRetention` still can. The
key pair needs `s3:PutObject` and `s3:PutObjectRetention` on the prefix and
nothing else.

A copy the bucket refused (no Object Lock on the bucket, a wrong key, the
endpoint out of reach) leaves the seal kept in the history store, and the seal
says why on the screen and in the proof file. The copy is **tamper-proof only
within its retention and only for what was copied**: a seal written before the
bucket was configured, or one the bucket refused, has no copy. An auditor
compares the bucket's objects with the proof file; a seal whose hash differs
from its copy was rewritten in the store.

The seals,
the controls and the trail are read by the roles holding `ViewAudit`: tenant
admin, admin and auditor.

## Licensing

Each capability is its own licence feature, carried by the Critical tier, so a
key sold before them grants none of them. The console reads the features from
the tenant's agents: a tenant none of whose agents carries the feature gets a
`403` naming it, and the console screens say so rather than showing an empty
record. See [License](license.md).
