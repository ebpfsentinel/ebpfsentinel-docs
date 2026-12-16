# NAT (Network Address Translation)

> **Edition: OSS** - every tier, the enterprise agent serves it too

eBPFsentinel provides kernel-speed NAT via two TC classifier programs (`tc-nat-ingress` and `tc-nat-egress`) with userspace rule management. Six NAT types cover standard deployment patterns from simple port forwarding to full bidirectional 1:1 NAT.

## NAT Types

| Type | Direction | Description |
|------|-----------|-------------|
| `snat` | Egress | Rewrite source address (optionally with port range) |
| `dnat` | Ingress | Rewrite destination address and/or port |
| `masquerade` | Egress | SNAT using the outgoing interface's IP (dynamic) |
| `one_to_one` | Both | Bidirectional 1:1 mapping between external and internal IPs |
| `redirect` | Ingress | Keeps the destination address and rewrites the port, so the flow lands on a local socket |
| `port_forward` | Ingress | Map external port range to internal address + port range |

## Rule Structure

Each NAT rule specifies:

- **id**: Unique rule identifier
- **priority**: Lower values match first (default: 100). Source and destination rules are two lists, each ordered on its own; two rules of one list sharing a value are tried in the order the file lists them
- **type**: One of the 6 types above
- **match_src / match_dst**: source/destination matching, written as an address or a CIDR
- **match_dst_port**: Destination port or range to match
- **match_protocol**: Protocol filter (`tcp`, `udp`, `icmp`, `icmpv6`, or `any`)
- **match_src_alias / match_dst_alias**: Reference [IP aliases](aliases.md) instead of raw CIDRs, resolved into one installed rule per network they hold
- **enabled**: Enable/disable without deleting

### Interface Groups

NAT rules can be scoped to specific interface groups using the `interfaces` field. This controls which interfaces a NAT rule applies to, enabling per-zone NAT policies (e.g., SNAT only on WAN interfaces, DNAT only from DMZ). Rules without an `interfaces` field are floating and apply to all interfaces. See [Interface Groups](interface-groups.md).

## Limits

- Maximum 256 SNAT/DNAT rules per direction (IPv4), 128 per direction (IPv6)
- Rules are tried one by one in list order, and the first that matches applies. The replies of a translated flow are found by a table lookup (`NAT_DNAT_REVERSE`, `NAT_SNAT_REVERSE`). With fewer than 8 rules in a direction the scan runs on every packet travelling in that direction; from 8 rules on, the program records the rule the first packet met for each set of match values (source, destination, destination port, protocol, interface groups, tenant, IPsec interface) and a later packet with the same values takes that rule after checking it still matches, until a reload or an API change rewrites the rules. A packet whose values were never seen, or whose record the table had to evict, walks the list, so the cost of a rule still grows with its place in it: put the rules carrying the most traffic first. There is no hash or prefix index over the rules
- Port ranges must have `start <= end`
- A rule belongs to one address family: its addresses and its match CIDRs must all be IPv4 or all be IPv6
- An ICMP or ICMPv6 error is translated only when the packet it quotes is TCP or UDP and carries its ports: the whole packet or its first fragment, and on IPv6 no extension header between the quoted header and its transport header. Any other error goes on as it came
- A later fragment of a translated datagram carries no ports, so it is not translated: the first fragment is, and the receiver cannot reassemble the two. A path that fragments translated traffic needs its MTU raised, or the datagrams kept under it
- Errors about a hairpin flow are not translated back

## eBPF Programs

| Program | Hook | Function |
|---------|------|----------|
| `tc-nat-ingress` | TC ingress | Applies DNAT rules, rewrites destination IP/port, updates checksums |
| `tc-nat-egress` | TC egress | Applies SNAT rules, rewrites source IP/port, updates checksums |

Both programs support IPv4 and IPv6 with full checksum recalculation. A UDP checksum of zero, which an IPv4 sender uses to send none, stays zero through a translation, and an update that lands on zero is written `0xFFFF`. A packet whose rewrite fails part way is dropped and counted as `rewrite_dropped` rather than sent half translated. An ICMP or ICMPv6 error about a translated flow (destination or port unreachable, packet too big, time exceeded, parameter problem) is translated with it: the quoted packet, the outer address and every checksum over them are restored the way the flow's replies are, so path MTU discovery and a refused port reach the socket that sent the packet (suite 21, `redirect rule returns the port-unreachable error under the port the client sent to`). Behind an NPTv6 rule the quoted address takes the same prefix as the outer one. Rule scanning uses [`bpf_loop`](https://docs.ebpf.io/linux/helper-function/bpf_loop/) to iterate over the NAT rule table without hitting the eBPF verifier loop limit.

## Integration

- **Conntrack**: NAT mappings are paired with connection tracking entries for bidirectional translation
- **Aliases**: Rules can reference named alias sets via `match_src_alias` / `match_dst_alias`, which are resolved into CIDRs at load time and on reload. An alias that cannot be resolved drops its rule instead of widening it
- **Firewall**: NAT is applied after firewall rules (ingress) or before firewall rules (egress)

## REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/nat/status` | Enabled status and rule count |
| GET | `/api/v1/nat/rules` | List all NAT rules (SNAT + DNAT with direction field) |

NPTv6 rules created or deleted through these routes are kept in the agent's [configuration overlay](../operations/config-overlay.md), laid over the configuration file by every reload and every start, so they outlive both; the answer to each write carries `ebpfsentinel-lifetime: stored` ([Lifetime of a write](../api-reference/rest-api.md#lifetime-of-a-write)). An agent with no storage path answers `until-reload` instead, and one set to `agent.api_writes: refuse` answers `409` and changes nothing.

Each item of `GET /api/v1/nat/rules` carries:

| Field | Meaning |
|-------|---------|
| `id`, `priority`, `enabled` | As configured. An alias-named rule keeps its id on every rule it expanded into |
| `nat_type` | One of the six type words, spelled as the configuration file spells it |
| `direction` | `dnat` or `snat`, the rule set the rule was installed in |
| `translation` | What the rule rewrites to, tagged with the same type word: `addr` and `port_range` for `snat`, `addr` and `port` for `dnat`, `interface` and `port_range` for `masquerade`, `external` and `internal` for `one_to_one`, `port` for `redirect`, `ext_port`, `int_addr` and `int_port` for `port_forward`. A port range collapses to the port where both ends are the same |
| `match_src`, `match_dst`, `match_dst_port`, `match_protocol` | What the rule is narrowed to, each omitted where the rule names none, which is a rule translating everything its direction carries |
| `match_src_alias`, `match_dst_alias` | The alias a rule still names, which is a rule whose criteria the alias service has not resolved into CIDRs yet. Omitted once expansion has run |
| `interfaces` | The interface groups the rule is scoped to, omitted on a floating rule |

See [REST API Reference](../api-reference/rest-api.md) for details.

## NPTv6 (RFC 6296)

Stateless, bidirectional IPv6-to-IPv6 Network Prefix Translation per [RFC 6296](https://datatracker.ietf.org/doc/html/rfc6296). NPTv6 replaces the prefix portion of an IPv6 address while preserving the interface identifier, enabling address independence without the statefulness of traditional NAT.

Key properties:

- **Stateless**: no connection tracking required - each packet is translated independently
- **Bidirectional**: egress rewrites `internal_prefix → external_prefix` (source in `tc-nat-egress`), ingress rewrites `external_prefix → internal_prefix` (destination in `tc-nat-ingress`)
- **No port rewriting**: only the network prefix is modified, L4 headers are untouched
- **Checksum-neutral**: a pre-computed adjustment word ensures the IPv6 pseudo-header checksum remains valid without per-packet recalculation
- **Priority**: NPTv6 rules are checked **before** stateful NAT rules in both ingress and egress programs

### Configuration

```yaml
nat:
  nptv6_rules:
    - id: site-a
      internal_prefix: "fd00:1::"
      external_prefix: "2001:db8:1::"
      prefix_len: 48
    - id: site-b
      internal_prefix: "fd00:2::"
      external_prefix: "2001:db8:2::"
      prefix_len: 48
```

### REST API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/nat/nptv6` | List all NPTv6 rules |
| POST | `/api/v1/nat/nptv6` | Create an NPTv6 rule |
| DELETE | `/api/v1/nat/nptv6/{id}` | Delete an NPTv6 rule |

### CLI

```bash
ebpfsentinel-agent nat nptv6 list
ebpfsentinel-agent nat nptv6 create --id site-a --internal-prefix fd00:1:: --external-prefix 2001:db8:1:: --prefix-len 48
ebpfsentinel-agent nat nptv6 delete --id site-a
```

## Hairpin NAT (NAT Reflection)

Hairpin NAT allows internal clients to access DNAT services via the external (public) IP address, even when the client and server reside on the same internal subnet. Without hairpin NAT, the server would reply directly to the client (bypassing the firewall), and the client would drop the response because it expects a reply from the external IP.

### How It Works

When an internal client sends traffic to the external IP and a matching DNAT rule exists:

1. **Forward path** (internal client → external IP):
   - The DNAT rule rewrites the destination to the internal server (standard DNAT)
   - An additional SNAT rewrites the source to the firewall's LAN IP (`hairpin_snat_ip`)
   - A reverse mapping is stored in the `NAT_HAIRPIN_CT` LRU map

2. **Return path** (internal server → firewall LAN IP):
   - The hairpin conntrack entry is looked up
   - Both translations are reversed: destination → original client IP, source → external IP
   - The client receives the reply from the expected external IP

The hairpinned flow keeps the client's source port unless another client holds it towards the same server, then takes another of 8 candidates; with none free the packet is dropped and counted as `port_exhausted`. On the return path the reply leaves from the address and port the client sent to, even when the rule changes the port.

Both forward and return paths are handled entirely in `tc-nat-ingress`. This is IPv4 only - IPv6 uses globally routable addresses, making hairpin NAT unnecessary.

### Configuration

```yaml
nat:
  hairpin:
    enabled: true
    internal_subnet: "192.168.1.0/24"
    hairpin_snat_ip: "192.168.1.1"
```

Hairpin NAT supports hot reload - changes take effect without restarting the agent.
