# Packet Capture

> **Edition: OSS** | **Userspace Only** (libpcap)

## Overview

eBPFsentinel provides on-demand and alert-triggered packet capture to standard PCAP files. Captures are time-bounded, single-session, and compatible with Wireshark, tcpdump, and Zeek. The capture engine enforces a single-active-capture constraint to prevent resource exhaustion.

## How It Works

### Session Lifecycle

A capture session moves through the following states:

```mermaid
stateDiagram-v2
    [*] --> Running : Start capture
    Running --> Stopped : Operator stops early
    Running --> Completed : Duration elapsed
    Running --> Interrupted : Agent asked to stop
    Running --> Failed : libpcap error
    Stopped --> [*]
    Completed --> [*]
    Interrupted --> [*]
    Failed --> [*]
```

| Status | Description |
|--------|-------------|
| **Running** | Capture is actively recording packets via libpcap |
| **Completed** | Duration elapsed normally; final packet count and file size recorded |
| **Stopped** | Operator stopped the capture early via API or CLI |
| **Interrupted** | The agent was asked to stop while the capture was running |
| **Failed** | libpcap error (device not found, BPF compilation failure, etc.) |

A stop is observed by the reader within 50 milliseconds, whichever side asked
for it: the file is closed, the packet count and file size are written against
the session, and the capture slot is free again. That is why a capture started
with a 300 second duration and stopped after two seconds costs nothing for the
remaining 298, and why an agent stop during a capture does not wait the
duration out. A capture ended by an agent stop is a short capture rather than a
broken file, and it reads `interrupted` so that it is not mistaken for one an
operator ended on purpose or for one that reached its own duration.

Only one session can be in the `Running` state at any time. Starting a second capture while one is active returns HTTP 409 Conflict.

### Capture Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `filter` | `string` | `""` (all traffic) | BPF filter expression (e.g. `host 1.2.3.4 and port 443`) |
| `duration_seconds` | `integer` | Required | Maximum capture duration in seconds |
| `snap_length` | `integer` | `1500` | Maximum bytes captured per packet |
| `interface` | `string` | `any` | Network interface to capture on |

### Validation

The API enforces the following constraints before starting a capture:

- **BPF filter length**: Maximum 2048 characters
- **BPF filter content**: No control characters (NUL, CR, LF, etc.) except spaces
- **BPF filter syntax**: Compiled by libpcap at capture start; invalid syntax causes the session to fail
- **Interface name**: 1-15 characters, alphanumeric plus `_`, `-`, `.`, `:`; or the special value `any`
- **Duration**: Must not exceed the configured maximum (default: 300 seconds)
- **Single active capture**: Only one running session at a time

### Output

Capture files are written to `/var/lib/ebpfsentinel/captures/` as standard PCAP format:

- Manual captures: `cap-{timestamp_ms}.pcap`
- Auto-captures: `auto-{timestamp_ms}.pcap`

The file name is the session identifier, which is what the API returns and
what `DELETE /api/v1/captures/{id}` takes.

### Retention

Capture files are swept at startup and after every capture: what is past
`capture.retention_days` goes, and if the directory still holds more than
`capture.max_total_size_mb` the oldest files go until it fits. The file of a
capture that is still writing is never deleted. The defaults keep seven days
and one gigabyte, and both can be set to `0` to keep everything, which is what
the agent did before the sweep existed. See
[Capture configuration](../configuration/capture.md) for what that costs at the
maximum duration.

A restart finds the files of the run before it, since session state is in
memory and the files are on disk. Each one is listed as an `interrupted`
session carrying the size of its file, so a short capture in the directory has
a status rather than no record at all; the filter and duration went with the
process and read as empty and `0`.

### Session Fields

Both `POST /api/v1/captures/manual` and `GET /api/v1/captures` answer with the
same record. Note that the duration is `duration_seconds` on the way in and
`duration_secs` on the way out:

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Session identifier, `cap-{timestamp_ms}` or `auto-{timestamp_ms}` |
| `filter` | `string` | The BPF filter in force |
| `duration_secs` | `integer` | Maximum duration the session was started with |
| `snap_length` | `integer` | Max bytes per packet |
| `output_path` | `string` | Absolute path of the PCAP file |
| `interface` | `string` | Interface captured on, or `any` |
| `status` | `string` | `running`, `completed`, `stopped`, `interrupted` or `failed` |
| `file_size_bytes` | `integer` | `0` until the session ends |
| `packets_captured` | `integer` | `0` until the session ends |

`file_size_bytes` and `packets_captured` are filled when the session leaves
the `running` state, so a running session reads as zero on both rather than as
a live counter.

## Auto-Capture

Automatically start a packet capture when a high-severity alert fires. The BPF filter is auto-generated from the alert's source IP (`host {src_ip}`). The single-active-capture constraint still applies - if a capture is already running, the trigger is silently skipped. So is an alert that names no source address: there is nothing to build a filter from, so no capture starts.

### Configuration Fields

Auto-capture is one `auto_capture` section rather than a list of policies:
there is one set of triggers for the agent, and the name it is logged under is
the literal `auto-capture`.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Whether an alert may start a capture at all |
| `min_severity` | `string` | `high` | Minimum alert severity: `low`, `medium`, `high`, `critical` |
| `components` | `[string]` | `[]` (all) | Component filter: `ids`, `ddos`, `dns`, `dlp`, `firewall`, etc. |
| `duration_secs` | `integer` | `30` | Capture duration (max 60s in OSS) |
| `snap_length` | `integer` | `1500` | Max bytes per packet |
| `interface` | `string` | First agent interface | Network interface |

### How Auto-Capture Works

1. An alert fires from any detection engine (IDS, DLP, DDoS, DNS, packet security)
2. If severity >= `min_severity` and the component matches, a capture is triggered
3. If another capture is already running, the trigger is skipped (no stacking)
4. A BPF filter `host {source_ip}` is auto-generated from the alert
5. A `.pcap` file is written to `/var/lib/ebpfsentinel/captures/auto-{timestamp}.pcap`
6. The capture auto-stops after `duration_secs`

## CLI Usage

```bash
# Start a 60-second capture with a BPF filter
ebpfsentinel-agent capture start --filter "host 1.2.3.4" --duration 60s --snap-length 1500

# Stop a running capture
ebpfsentinel-agent capture stop cap-1234

# List all capture sessions (active and historical)
ebpfsentinel-agent capture list
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/v1/captures/manual` | Start a time-bounded packet capture |
| `GET` | `/api/v1/captures` | List all capture sessions |
| `DELETE` | `/api/v1/captures/{id}` | Stop a running capture |

A capture started through `POST /api/v1/captures/manual` runs until its duration ends or the agent restarts, a configuration reload leaving it running (`ebpfsentinel-lifetime: until-restart`); deleting one leaves no setting behind (`none`). See [Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write).

All endpoints require authentication (Bearer JWT, OIDC, or API key).

See the full [API reference](../api-reference/rest-api.md#captures) for request/response schemas.

## Limits (OSS vs Enterprise)

| | OSS | Enterprise |
|---|---|---|
| Concurrent captures | 1 | Multiple + ring buffer |
| Max duration | 60s (auto-capture) | Unlimited |
| BPF filter | Manual or auto-generated from alert | Customizable per policy |
| Trigger | Severity + components | + MITRE tactic, custom conditions |
| Output | `.pcap` file | + flow timeline, forensics API |

## Configuration

See [Auto-Capture Configuration](../configuration/auto-capture.md) for the full YAML reference.

## Build Requirements

Packet capture requires `libpcap-dev` at build time and is gated behind the `pcap-capture` Cargo feature (enabled by default). Without it, capture sessions are registered but no actual packets are recorded.
