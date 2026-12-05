# Critical Controls

> **Edition: Critical** | licence features `fips-module`, `four-eyes`, `signed-config`, `customer-keys`

## Overview

Four controls for an estate whose auditor asks who holds the keys and who
signed off a change. Each is a licence feature of its own, and each is off
until it is configured:

| Control | Licence feature | What it answers |
|---------|-----------------|-----------------|
| [FIPS 140-3 module](#fips-140-3-module) | `fips-module` | Which FIPS module the agent's cryptography runs in, and which certificate covers its version |
| [Change approval and freeze windows](#change-approval) | `four-eyes` | No single person changes rules, response actions or configuration, and nobody changes them inside a freeze |
| [Signed configuration](#signed-configuration) | `signed-config` | The agent runs only a configuration a key you hold signed |
| [Customer-held keys](#customer-held-keys) | `customer-keys` | Signing and evidence keys stay in your key service; the agent keeps a key name |

## FIPS 140-3 module

Each release cuts the enterprise agent twice from the same commit: the
standard build, and a FIPS build whose TLS and signatures go through the
AWS-LC FIPS module. The build links the latest release of the module's 4 line
that the `aws-lc-fips-sys` crate ships, AWS-LC FIPS 4.2.0. NIST CMVP
certificate
[#5596](https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5596)
validates release 4.0.0 of that line under FIPS 140-3 and does not list 4.2.0;
the next line, AWS-LC 5, is in the CMVP queue
([AWS-LC FIPS status](https://github.com/aws/aws-lc/blob/main/crypto/fipsmodule/FIPS.md)).
An auditor who needs the exact certified version needs a build this product
does not ship yet. The module, its version and what the certificate covers
are written in `FIPS-MODULE.txt` in the tarball and in the image labels, with
the module's licence notice beside them. Both are signed, listed in
`enterprise-SHA256SUMS` and measured under their own names
([deployment](../../operations/deployment/enterprise.md#fips-edition)).

The FIPS build refuses to start when the licence never carried `fips-module`
(no key, a key without it, or a revoked key), and when the module does not
answer that it runs in its approved mode. A key that carried it and has lapsed
keeps the FIPS build running, with a warning. The
standard build starts either way and says what it is. Both answer the same
question on the same route:

`GET /api/v1/crypto/module` names the module and its version, whether this is
a FIPS build, whether the module runs in approved mode, the certificate
covering that version when one lists it (none for 4.2.0), how the post-quantum algorithms stand
against that certificate, and every primitive the binary runs outside the
module. `tls_provider_approved` is true only when every cipher suite, key
exchange group and signature algorithm the TLS provider offers is approved:
with `pq_mode: prefer` it is false, because the classical X25519 fallback is
not an approved group, and `pq_mode: require` keeps every link inside the
approved set ([post-quantum TLS](../pq-tls.md)).
`ebpfsentinel-enterprise-agent tls module` prints the same answer.

## Change approval

With `approvals.enabled`, a write to rules, response actions or configuration
is held as a change instead of applying: it answers `202` with a change id,
and the change applies only once a second principal approves it. The author
of a change is refused with `403 SELF_APPROVAL`. A change nobody decides on
expires after `approvals.expiry_minutes`. A direct API call is held like a
console click, because the decision is made in the agent's write path.

`approvals.kinds` chooses which kinds wait, all three by default:

| Kind | The writes it holds |
|------|---------------------|
| `rules` | Detection and enforcement rules: firewall, IPS, rate limits, DLP and L7 patterns, zones, NAT, content packs and air-gap bundles, an ML suggestion put in force, the detection model, and a policy pushed across a federation |
| `response_actions` | Response policies, webhooks, manual response actions, a connection table flush, and an estate response put in force |
| `config` | Configuration sections, roles and assignments, tenants, traffic shaping, load balancing and routing, federation membership, and a signed stop of the agent |

Each write route the agent mounts is classed one by one, never by path
prefix: it names the kind it changes, or passes with the reason it changes
nothing in force (a question about what is in force, a TPM attestation, a
detector baseline reset, a cache the resolver refills, a decision on a held
change, evidence capture, reports and analyst verdicts, a learning window that
only observes, a refresh of sources the configuration already names, a
failover to a standby enforcing the same rules). A write route named nowhere
in that list is held as `config`, and a test reading the routes the agent
mounts fails on it before it ships.

Inside a freeze window a covered write is refused with `409 FROZEN`, naming
the window and its end, unless its JSON body carries
`"emergency": {"reason": "..."}`. An emergency change is held and applies once
two principals, neither of them its author, approve it. Windows hold writes
whether or not `approvals.enabled` is set, and automated response keeps acting
inside a window unless the window says otherwise, so a freeze never silences a
kill on mass encryption. Every step is written to the audit trail.

| Method | Path | Command | Description |
|--------|------|---------|-------------|
| `GET` | `/api/v1/changes` | `changes list` | The held changes, oldest first, with their diff, author, approvals and expiry |
| `GET` | `/api/v1/changes/{id}` | `changes show` | One held change |
| `POST` | `/api/v1/changes/{id}/approve` | `changes approve` | Approve, with an optional `reason` |
| `POST` | `/api/v1/changes/{id}/refuse` | `changes refuse` | Refuse, with a required `reason`; the change is discarded |
| `GET` | `/api/v1/freeze-windows` | `changes freeze-windows` | The configured windows with their current and next occurrence |

The console shows the queue per tenant on its change control screen
([governance](../../dashboard/governance.md)), and `ebpfsentinel-enterprise-agent changes`
reads and decides from a terminal ([CLI](../../cli-reference/index.md#changes)).
Configuration: [change approval and freeze windows](../../configuration/enterprise.md#change-approval-and-freeze-windows).

## Signed configuration

`--config-trust <DIR>` turns signed mode on. The agent reads the
configuration file as bytes and checks it against `<config>.sig` and the
public keys in that directory (`*.pub`, Ed25519 or ML-DSA-65) before anything
parses it, then parses the copy that verified, so a file changed in between is
never the one applied. A reload checks again; a reload refused keeps the
configuration in force. Writes through the API are refused, since the agent
holds no key that could sign what it would write.

Every algorithm present among the trusted keys must have a valid signature:
a directory holding an Ed25519 key and an ML-DSA-65 key accepts a file only
when both signed it. The keys sit outside the signed file, so a configuration
never names the keys it is checked against.

`config sign` writes the signature where the private key lives and
`config verify` checks a pair as the agent would
([CLI](../../cli-reference/index.md#config-sign)). On Kubernetes, the chart's
`signedConfig` values and the operator's `spec.signedConfig` mount a pair your
pipeline signed and never sign themselves
([operator](kubernetes-operator.md#a-configuration-signed-outside-the-cluster)).

## Customer-held keys

`enterprise.key_custody` names two keys held in your own key service, and the
agent keeps a key name, never key material. `sign_key` signs configuration
through `config sign --key-service`. `evidence_key` wraps a fresh AES-256-GCM
data key per stored object: the pcapng files of network forensics and the
compliance reports on disk. The console wraps the investigation results it
records in a case and signs its audit seals the same way. A key deleted or
disabled in the key service makes what it wrapped unreadable, and a download
says so rather than failing.

The key service sits behind one interface, with two services behind it:

- **OpenBao or HashiCorp Vault**, through the Transit API both serve. The
  signing key is Ed25519, ECDSA P-256 or P-384, or ML-DSA-65 (`mldsa-65` in
  OpenBao, `ml-dsa` with parameter set 65 in Vault). OpenBao itself can be
  sealed by an HSM, which protects OpenBao's own storage; a Transit key
  generated and kept inside the HSM needs OpenBao's external keys (2.7 and
  later), which this product has not been tested against.
- **An HSM over PKCS#11**, through `ebpfsentinel-pkcs11-bridge`: a helper
  that loads your vendor's module, logs in with the PIN and answers the agent
  and the console on a Unix socket. The agent is a static binary and loads
  no vendor module; it never sees the PIN, the module or key material. The
  signing key is Ed25519, ECDSA P-256 or P-384, or ML-DSA-65 where the token
  offers `CKM_ML_DSA`; the evidence key is AES-256, sealing each data key
  with `CKM_AES_GCM`. The bridge ships in both tarballs with a systemd unit,
  as the image `ghcr.io/ebpfsentinel/ebpfsentinel-enterprise-pkcs11-bridge`,
  as the `pkcs11` profile of `compose.yaml`, and as a sidecar in the agent
  chart, the console chart and the operator's agent resource. It is tested
  against SoftHSM2 2.7.0 (Ed25519, ECDSA P-256, AES) and SoftHSM2's
  development branch (ML-DSA-65); no vendor HSM has been tested.

A cloud KMS is not supported yet.

Configuration: [customer-held keys](../../configuration/enterprise.md#customer-held-keys).

## Licensing

Each control is its own licence feature, carried by the Critical tier. With
`--config-trust` and a key that never carried `signed-config` the agent refuses
to start; with a `key_custody` block and a key that never carried
`customer-keys` it refuses to start rather than store evidence in clear. Both
are judged on the signed key as it reads, so a key that carried the feature
and lapsed keeps verification and sealing running, with a warning: an expiry
never switches a protection off
([Protections that outlive the key](license.md#protections-that-outlive-the-key)). Approvals or freeze windows configured without
`four-eyes` are warned at start and writes apply without a second person.
