# TPM Evidence

> **Edition: OSS** - every tier, the enterprise agent serves it too

A node can say which eBPF programs it loaded, and a verifier that is not the
node can check the answer. With `attestation.tpm` on, the warden measures
every program the agent loads into a PCR of the node's TPM, and the agent
hands out a quote: the TPM's signature over its PCRs and over a nonce the
verifier chose, with the logs those PCRs replay from. The node cannot forge
the signature, because the key that made it never leaves the TPM.

**Where it works**: a TPM 2.0 the warden reaches through the kernel's resource
manager (`/dev/tpmrm0`), and `attestation.tpm.enabled: true`. It is off by
default, because it takes over one PCR (below). On a node without a TPM, or
with the block off, the agent runs exactly as it does without attestation and
the routes below answer `503` with the reason. `GET /api/v1/ebpf/kernel-features`
answers per node: the `tpm_quote` capability says the warden reads the TPM and
extends the PCR, and `ima_executables` says IMA's measurement list holds the
warden's own executable with a SHA-256 digest.

## How It Works

1. Before each program is offered to the kernel, the warden appends a `load`
   line to its measurement log under `/run/ebpfsentinel-tpm` and extends the
   PCR with it: the object under its release name, the SHA-256 of the object
   file, the program's name and whether it goes through a signed loader. Once
   the kernel answered, an `outcome` line says `loaded`, `refused` or `failed`.
   What each line holds is in [Attestation Configuration](../configuration/attestation.md#what-is-measured).
2. Measuring never fails a load. A TPM that is not ready stops the measuring,
   said once in the log, and every program loads as it would without it.
3. A verifier asks for a quote over a 32-byte nonce. The TPM signs PCRs 0 to 7,
   9, 10 and the chosen PCR with the attestation key, an ECC P-256 key derived
   from the TPM's endorsement seed, so the same key comes back at every warden
   start without a persistent handle.
4. The quote carries what the verifier replays the PCRs from: the firmware's
   event log, systemd's `tpm2-measure.log` where the host keeps one, the
   warden's measurement log, and a page of IMA's measurement list. The chosen
   PCR replays in that order: firmware events indexed to it, systemd events
   indexed to it, then the warden's log.
5. Before trusting the attestation key, a verifier proves it lives in the TPM
   holding the endorsement key: it seals a secret to both with
   `MakeCredential` and sends it to the node, and only that TPM can release
   it through `activate-credential`.

The agent never opens the TPM itself and checks no licence on these routes:
the evidence is the open-source agent's, and any verifier may read it.

## The PCR Is Taken Over

The measurements go into one PCR, `13` by default, chosen from `8`, `9`, `12`,
`13`, `14` and `15`. The
[Linux TPM PCR Registry](https://uapi-group.org/specifications/specs/linux_tpm_pcr_registry/)
leaves these to their user, at the user's risk. A secret sealed at runtime
against the chosen PCR stops unsealing once the agent extends it: pick another
index for one or the other. A secret unsealed at boot, before the agent
starts, such as a disk key in the initrd, is unaffected.

## Checking a Quote Yourself

`GET /api/v1/attestation/quote?nonce=<64 hex characters>` answers the
structures the TPM wrote, each base64:

| Field | What it is |
|-------|------------|
| `attest` | The `TPMS_ATTEST` the TPM signed; its extra data is your nonce |
| `signature` | The `TPMT_SIGNATURE` over `attest`, ECDSA P-256 with SHA-256 |
| `ak_public` | The attestation key's `TPMT_PUBLIC`, without the two-byte size of a `TPM2B_PUBLIC` |
| `pcr_values` | Every quoted PCR's SHA-256 value, hexadecimal, by index |
| `measurement_log`, `uefi_log`, `systemd_log` | The logs the PCRs replay from; the last two are `null` where the host keeps none |
| `ima_log` | A page of IMA's binary list: `from`, `next`, `truncated`, `bytes`; ask again with `ima_from=<next>` until `truncated` is `false` |
| `guard` | Whether the warden's guard on program loads was attached when the quote was taken |
| `boot_id` | The kernel's boot identifier |

With tpm2-tools, after decoding the fields into files and prefixing
`ak_public` with its length as two big-endian bytes to make a `TPM2B_PUBLIC`:

```bash
tpm2_checkquote -u ak.pub -m attest.bin -s signature.bin -q "$NONCE" -g sha256
```

That checks the signature and the nonce. The PCR values still have to be
replayed from the logs and compared, and the program digests in the
measurement log compared with the ones you trust. This command line is not run
by our test suite; the structures are, by the parser tests of the
`ebpfsentinel-tpm` crate.

Keylime is not supported: its verifier reads quotes from its own agent, and no
adapter turns this quote into one it accepts. That is our gap.

## What This Is Not

- **Tested on a software TPM only.** The live test drives swtpm
  (`a_swtpm_node_measures_quotes_and_enrols` in the warden's
  `crates/warden/src/tpm.rs`, run against the socket `TPM_TEST_SWTPM_SOCKET`
  names). No hardware TPM is part of the test suite yet: that is our gap.
- **High-range endorsement keys are not supported.** The warden reads or makes
  an endorsement key from the TCG low-range templates (RSA 2048 or ECC P-256);
  a TPM whose only key uses a high-range template is refused with that reason.
  That is our gap.
- **The program digest is the one the node reports.** The SHA-256 of an
  object file is computed on the node, so it is as honest as the binaries that
  computed it: IMA's list in the same quote is what attests those binaries, and
  the warden's guard is what makes every load pass through them.
- **A program loaded without going through the agent is outside the claim.**
  Another root process loading a program with no BPF token is measured by
  nobody; the guard, where it is attached, refuses an unsigned one.
- **A virtual TPM is only as trustworthy as its hypervisor.** On a cloud
  instance the quote proves what the hypervisor's TPM saw, and whoever runs the
  hypervisor could make it say otherwise.
- **Not a verdict.** The agent hands out evidence and judges nothing. Judging
  it is a verifier's work: your own, or the console's.

## Reading the Evidence

- REST: `GET /api/v1/attestation/quote`, `GET /api/v1/attestation/enrolment` and `POST /api/v1/attestation/activate-credential` (admin), see the [REST API](../api-reference/rest-api.md#attestation)
- CLI: `ebpfsentinel-agent attestation quote`, `ebpfsentinel-agent attestation enrolment`, `ebpfsentinel-agent attestation activate-credential`
- Configuration and deployment: [`attestation.tpm`](../configuration/attestation.md)
- Dashboard: the console's verifier, which enrols each node, reads a quote every 15 minutes and on demand, and says why a node is not trusted, is [TPM attestation](enterprise/regulated-estates.md#tpm-attestation)
- Editions: both. The open-source agent and the enterprise agent serve the same routes with no licence; the console's verifier needs the licence feature `tpm-attestation`, sold with Critical
