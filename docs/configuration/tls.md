# TLS Configuration

The `tls` section configures TLS 1.3 encryption for both the REST API and gRPC endpoints.

## Reference

```yaml
agent:
  tls:
    enabled: true
    cert_path: /etc/ebpfsentinel/server.crt
    key_path: /etc/ebpfsentinel/server.key
    allow_tls12: false            # TLS 1.3 only by default
    pq_mode: prefer               # Post-quantum key exchange: prefer, require, disable. Default: prefer
    outbound_pq_mode: prefer      # What the agent's own clients dial with. Default: follows pq_mode
```

## Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Enable TLS |
| `cert_path` | `string` | - | Path to PEM certificate file |
| `key_path` | `string` | - | Path to PEM private key file |
| `allow_tls12` | `bool` | `false` | Allow TLS 1.2 connections. When `false` (default), only TLS 1.3 is accepted |
| `pq_mode` | `string` | `prefer` | Post-quantum key exchange mode: `prefer`, `require`, or `disable` (see below) |
| `outbound_pq_mode` | `string` | follows `pq_mode`, with `require` read as `prefer` | The key exchange the agent's own clients dial with: `prefer`, `require`, or `disable` (see [Outbound links](#outbound-links)) |

## Plaintext on a reachable address is refused

A credential travels on every call the API answers, so the agent refuses to
start when `agent.bind_address` is non-loopback and `tls.enabled` is `false`:

```text
refusing to serve the control API in the clear on non-loopback address '0.0.0.0': set agent.tls.enabled=true with a certificate and key to fix it, or agent.allow_plaintext_api=true to accept that credentials and configuration cross the network readable by anything on the path
```

Loopback keeps the privilege because the packet never leaves the host. The two
ways out are the ones the message names: a certificate and a key, or
`agent.allow_plaintext_api: true` where TLS is terminated in front of the agent
or the hop is already a tunnel. That switch is separate from
[`agent.allow_unauthenticated_api`](auth.md#the-api-is-shut-by-default): one
says nobody is identified, the other says nothing is encrypted.

## Implementation

TLS is provided by **rustls** with the **aws-lc** cryptographic backend. By default, only TLS 1.3 is accepted -- older protocol versions are rejected. Set `allow_tls12: true` to permit TLS 1.2 connections for legacy clients.

When enabled, both REST API and gRPC endpoints use TLS:

- REST: `https://localhost:8080/`
- gRPC: TLS on port 50051

Both listeners read the same `cert_path`, `key_path`, `allow_tls12` and
`pq_mode`, and both build their key exchange from that `pq_mode` directly, so
`require` is enforced on the gRPC port exactly as it is on the REST one.

## Post-Quantum Key Exchange

The `pq_mode` field controls whether the agent advertises the `X25519MLKEM768` hybrid key exchange during TLS handshakes.

| Mode | Behavior |
|------|----------|
| `prefer` | Advertise PQ hybrid key exchange; fall back to classical X25519 if the client does not support it. Default. |
| `require` | Only accept connections that negotiate PQ hybrid key exchange. Clients without PQ support are rejected. |
| `disable` | Do not advertise PQ key exchange. Only classical key exchanges are used. |

`pq_mode` states which *inbound* clients this listener accepts. The agent's own
outbound connections - threat intelligence feeds, webhooks, syslog and SIEM
exports, and on the enterprise layer the mTLS calls to peer clusters - keep a
classical fallback under `require`, so requiring PQ
of the clients that reach the API does not cut the agent off from the threat
intelligence feeds, webhooks, SIEM endpoints and OIDC provider it dials, few of
which offer hybrid key exchange today. Only `disable` takes the hybrid group off
the wire in both directions. A client that cannot negotiate the hybrid group
sees a TLS handshake failure under `require` and nothing at all under the other
two modes; what that looks like on the client side is in
[Post-Quantum TLS](../features/pq-tls.md).

### Outbound links

`outbound_pq_mode` is the policy of every connection the agent opens itself:
threat intelligence feeds, webhooks, the identity provider, OTLP and SMTP
alerts, the Kubernetes API server, and the flow export collector. Left out, it
follows `pq_mode` with `require` read as `prefer`, which is the classical
fallback described above. Written out as `require`, every one of those links is
hybrid only:

- a flow export collector over `tls`, an OTLP collector (`alerting.otlp`), or,
  inside a cluster, the Kubernetes API server that cannot answer
  `X25519MLKEM768` stops the agent at start-up, and the error names the link,
  the peer and the reason: the peer offers no post-quantum key exchange and the
  link requires it;
- any other peer is refused at its handshake with the same reason in the log;
- a collector that is down at start-up does not hold the agent: it is retried
  as it always is, and refused the first time it answers without the hybrid
  group.

`GET /api/v1/crypto/posture` and `ebpfsentinel-agent tls links` list each of
the agent's own links, the policy it was built with and the group it last
negotiated; `all_required` is `true` only when the outbound policy and every
listed link require the hybrid group.

**Important**: PQ hybrid key exchange (`X25519MLKEM768`) exists only in TLS 1.3.
`allow_tls12: true` therefore cannot be combined with `pq_mode: require`: the
hybrid group would be the only one offered and no TLS 1.2 client could complete
a handshake, so the agent refuses that pair at startup rather than serving a
listener the legacy clients it was enabled for can never reach. Under `prefer`
and `disable`, a classical group stays on the wire and TLS 1.2 connections
negotiate it as usual.

## Certificate Generation

### Self-Signed (Development)

```bash
openssl req -x509 -newkey rsa:4096 -keyout server.key -out server.crt \
  -days 365 -nodes -subj '/CN=ebpfsentinel'
```

### Let's Encrypt (Production)

Use certbot or acme.sh to obtain certificates, then point `cert_path` and `key_path` to the generated files. Reload the agent after certificate renewal:

```bash
kill -HUP $(pidof ebpfsentinel-agent)
```

## Security Notes

- Key files should be `chmod 600` and owned by the agent's runtime user
- The agent refuses to start on a world-readable private key
- Post-quantum hybrid key exchange (`X25519MLKEM768`) requires TLS 1.3 -- a connection that negotiates TLS 1.2 uses a classical key exchange, which is why `allow_tls12` and `pq_mode: require` cannot both be set
