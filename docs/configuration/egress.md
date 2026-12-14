# Egress Configuration

The `egress` section says which private and internal destinations the agent may reach on its
own initiative, and through which proxy. It applies to the open source agent and to the
enterprise agent alike.

## What it governs

Every outbound request the agent starts by itself is held to one policy:

- threat intelligence feeds ([`threatintel`](threatintel.md));
- DNS blocklists fetched from a URL ([`dns`](dns.md));
- the CrowdSec local API ([`threatintel.crowdsec`](threatintel.md));
- the OpenTelemetry collector alerts and flow records are exported to
  ([`alerting.otlp`](alerting.md)), over HTTP and over gRPC alike. The collector is always
  dialled directly, never through `proxy`: a collector on the company network or in the cluster
  is listed under `allow_private`;
- on the enterprise agent, the webhook and email alert senders ([`alerting`](alerting.md)) and
  the enterprise connectors (MISP, TAXII, SIEM exporters, compliance webhook).

By default the policy refuses loopback and private addresses (RFC 1918, IPv6 unique local),
and always refuses link-local addresses, the cloud metadata endpoints (`169.254.169.254`,
`fd00:ec2::254`, `metadata.google.internal`), the unspecified address, multicast and
broadcast. The address is checked twice: on the URL as written when the configuration loads,
and on every address the name resolves to when the client connects, so a public name whose
record points at a private address is refused too. Redirects are never followed.

An internal MISP, a SIEM on the company network, an OpenTelemetry collector in the cluster or
a feed mirror is therefore unreachable until it is named here.

## Reference

```yaml
egress:
  allow_private:                      # Private destinations the agent may reach. Default: none
    - 10.20.0.0/16                    # a CIDR
    - 192.168.4.12                    # one address
    - misp.internal.corp              # a host name, matched exactly
    - "*.soc.internal.corp"           # a domain suffix
  proxy: "http://proxy.internal.corp:3128"   # Every guarded client goes through it. Default: none
```

## Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `allow_private` | `[string]` | `[]` | Destinations opened through the policy: an IPv4 or IPv6 address, a CIDR, a host name matched exactly, or `*.` followed by a domain, which matches every name under it (`*.corp` matches `misp.corp` and `a.misp.corp`, not `corp`) |
| `proxy` | `string` | none | An `http://` or `https://` URL naming a host. Every guarded client sends its requests through it |

### What an entry can never open

- **Link-local and cloud metadata.** An entry covering `169.254.0.0/16`, `fe80::/10`,
  `fd00:ec2::254` or naming `metadata.google.internal` is refused at load: the file does not
  start the agent.
- **Loopback beyond one address.** Loopback opens only through an entry naming a loopback
  address or `localhost` exactly; `127.0.0.0/8` is refused.
- **Unspecified, multicast and broadcast** addresses are refused as entries and never reached.

An IPv4 address written in its IPv6-mapped form (`::ffff:10.0.0.5`) is read as the IPv4
address it carries, both in an entry and at connect time.

### The proxy

`proxy` is the operator's choice, written in the file. The proxy's own address is exempt from
the private-address check (it is often on the company network), but never from the metadata
refusal. Without `proxy`, guarded clients connect directly and ignore `HTTP_PROXY`,
`HTTPS_PROXY` and `NO_PROXY` from their environment, so an inherited variable never decides
where the agent connects.

Through a proxy the target name is resolved by the proxy, not by the agent, so the target is
checked on its written form only: a literal private address or a name `allow_private` does not
list is refused, but a public name whose record points at a private address is not caught. Keep
the proxy's own egress rules in step with this list when one is set.

Both settings are read at start: a change takes effect at the next restart.

## Examples

### An internal MISP and a SOC indicator feed

```yaml
egress:
  allow_private:
    - misp.internal.corp
    - "*.soc.internal.corp"

threatintel:
  enabled: true
  feeds:
    - id: internal-misp
      name: Internal MISP
      url: https://misp.internal.corp/feeds/stix2.1/bundle.json
      format: stix
```

### CrowdSec inside the cluster

```yaml
egress:
  allow_private:
    - crowdsec-service.crowdsec.svc
```

### Everything through a forward proxy

```yaml
egress:
  proxy: "http://proxy.internal.corp:3128"
```

Under Kubernetes the operator renders this section from `spec.config.egress` of the
`EbpfSentinelAgent` resource (`allowPrivate`, `proxy`); see
[operator CRDs](../api-reference/operator-crds.md).
