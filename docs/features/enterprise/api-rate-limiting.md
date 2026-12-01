# API Rate Limiting

> **Edition: Professional and above**

## Overview

The enterprise API port carries a per-peer rate limit in two tiers. Which tier a
request pays is decided by its method: `GET`, `HEAD` and `OPTIONS` pay the read
bucket, and everything else pays the write bucket, including a method the build
does not recognise.

| Tier | Sustained rate | Burst | Configurable |
|------|---------------|-------|--------------|
| Read | `agent.api_rate_limit.read_per_minute`, default 200/minute per peer | `agent.api_rate_limit.read_burst`, default 200 | Yes |
| Write | `agent.api_rate_limit.write_per_second`, default 1/second per peer | `agent.api_rate_limit.write_burst`, default 60 | Yes |

The write tier reads the same `agent.api_rate_limit` block as the OSS agent's
control API, so a deployment tunes one thing rather than two:

```yaml
agent:
  api_rate_limit:
    write_per_second: 1
    write_burst: 60
    read_per_minute: 200
    read_burst: 200
    exempt_loopback: true
```

Every value must be at least 1; a zero is rejected when the configuration loads,
because a bucket that refills at nothing refuses every request and locks the
write API out entirely.

## The loopback exemption

With `exempt_loopback: true`, which is the default, a request from `127.0.0.0/8`
or `::1` skips both buckets. Local tooling and same-host bulk reconfiguration
are never throttled. Every other peer is limited whatever the exemption says.
Set it to `false` where the API port is reached through a same-host proxy, since
otherwise every request arrives as loopback and nothing is limited at all.

## What a refusal looks like

A peer over its burst gets `429 Too Many Requests` with a `Retry-After` header
carrying the whole seconds to wait, which is always at least 1:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 4
```

Buckets are keyed by peer address, so one client cannot spend another's
allowance. A request whose peer address cannot be determined is charged to a
single shared bucket rather than waved through.

The limit is applied outside authentication, so a flood that never proves
anything is refused before it costs a signature verification, and outside every
route the agent mounts, so a route added to any subsystem is limited without
anyone choosing which half of the router to put it in. The routes that reach
outward or generate a document - applying a federation policy, a bulk L7 pattern
load, starting a forensics mirror, importing an air-gap bundle and generating a
compliance report - are on the write bucket for that reason.
