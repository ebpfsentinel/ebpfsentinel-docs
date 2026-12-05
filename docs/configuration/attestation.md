# Attestation Configuration

Evidence the node gives about the programs it runs. With `attestation.tpm`
on, the warden measures every eBPF program the agent loads into a PCR of the
node's TPM, through the kernel's resource manager. The agent never opens the
TPM itself: it asks the warden, and this block is what the warden's policy is
written from.

## Configuration

```yaml
attestation:
  tpm:
    enabled: true
    pcr: 13
    device: /dev/tpmrm0
```

## Reference

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `tpm.enabled` | bool | `false` | Have the warden measure every program load into the TPM |
| `tpm.pcr` | u8 | `13` | The PCR the measurement log is extended into |
| `tpm.device` | string | `/dev/tpmrm0` | The TPM resource manager device, under `/dev` |

## What is measured

Before each program is offered to the kernel the warden appends a `load` line
to its measurement log and extends the PCR with it: the object the program
comes from under its release name (`xdp-firewall`), the SHA-256 of that object
file as read from disk, before the agent patches anything in it, the program's
name and whether it goes through a loader signed at build. Once the kernel
answered, an `outcome` line says how: `loaded`, `refused` (refused on signing
grounds: the warden's guard refused an unsigned load, or the signed loader gave
the program up and the unsigned attempt is measured as a load of its own) or
`failed` with the kernel's errno. A program the agent finds already loaded adds
no line.

Measuring never fails a load. A warden that answers its TPM is not ready stops
the measuring for the life of the agent, said once in the log; a warden that
cannot be reached costs one load its line, and the next load asks again. The
loader signing block of `GET /api/v1/crypto/posture` carries
`first_measured_under_guard`: whether the warden's guard on program loads was
attached when the first program was measured, `null` when none was.

## Deployment

The warden is the only process that opens the TPM, so the device is given to
the warden alone, never to the agent. Two host directories go with it:
`/run/ebpfsentinel-tpm`, where the warden writes the measurement log, on the
host so a restarted warden carries on the log of the same boot, and
`/run/log/systemd`, read-only, where systemd writes its own measurement log.

**Compose**: in the warden service of the compose file, uncomment the
`devices:` entry and the two volume lines below it:

```yaml
    devices:
      - /dev/tpmrm0:/dev/tpmrm0
    volumes:
      - /run/log/systemd:/run/log/systemd:ro
      - /run/ebpfsentinel-tpm:/run/ebpfsentinel-tpm
```

then set `attestation.tpm.enabled: true` in the agent's configuration.

**Helm chart**: a character device mounted as a `hostPath` is refused by the
device cgroup of an unprivileged container, so the chart takes the TPM as an
extended resource a device plugin exposes, requested by the warden container
alone:

```bash
helm upgrade --install ebpfsentinel oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel \
  --set attestation.tpm.enabled=true \
  --set attestation.tpm.deviceResource=squat.ai/tpm
```

`attestation.tpm.pcr` sets the PCR (default `13`). The render fails when
`enabled` is `true` and `deviceResource` is empty, rather than scheduling a
warden that cannot reach the TPM. The chart writes the block into the agent's
configuration and mounts both directories; with `configOverride` it does not
write the block, so carry `attestation.tpm` in your own configuration. Any
device plugin exposing `/dev/tpmrm0` fits. With the
[generic device plugin](https://github.com/squat/generic-device-plugin), the
argument

```bash
--device '{"name": "tpm", "groups": [{"paths": [{"path": "/dev/tpmrm0"}]}]}'
```

exposes it as `squat.ai/tpm`, one per node.

**Operator**: the `EbpfSentinelAgent` resource takes the same two values under
`spec.tpmAttestation`, `pcr` (optional, `13` when absent) and
`deviceResource`, and renders them as the chart does.

## Validation

`pcr` is one of `8`, `9`, `12`, `13`, `14` or `15`; any other is refused at
boot with its reason:

| PCR | Refused because |
|-----|-----------------|
| `0` to `7` | they hold the firmware and the boot loader |
| `10` | it is IMA's |
| `11` | `sd-stub` and `systemd-pcrphase` write it |
| `16`, `23` | they can be reset at locality 0 |
| `17` to `22` | they cannot be extended at locality 0 |

`device` must be a path under `/dev`, and an unknown key in the block fails
at boot.

## Capabilities

The `capabilities` block of `GET /api/v1/ebpf/kernel-features` reports two
capabilities from what the warden answered, never from the kernel version:
`tpm_quote` (the warden reads the TPM and extends the PCR) and
`ima_executables` (IMA's measurement list holds the warden's own executable
with a SHA-256 digest). Both read `not_probed` while `tpm.enabled` is `false`.
