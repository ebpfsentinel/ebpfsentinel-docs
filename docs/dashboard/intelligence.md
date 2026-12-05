# Intelligence screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens that read what the agents learn from traffic and from feeds:
application-layer alerts through the frameworks, DNS, TLS fingerprints,
indicators and their sources.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Alert enrichment | `/l7-enrichment` | licence feature `advanced-dlp` | Application-layer alerts grouped by MITRE technique, with the OWASP categories and PCI DSS controls the same alerts touch. Alerts enrichment could not map are listed last; see [L7 alert enrichment](../features/enterprise/l7-alert-enrichment.md) |
| Application attacks | `/l7-inspection` | licence feature `advanced-dlp` | What the content scanner is allowed to look at, led by the rule allowlist, and what it caught. It is not a WAF: the first request is seen and may reach the application, the source is then blocked in the kernel. Edited at `/l7-inspection/edit`; see [L7 deep inspection](../features/enterprise/l7-deep-inspection.md) |
| DNS | `/dns-intel` | - | What is asked for, what the blocklist refuses, what is distrusted by reputation but still resolved, and the cache, which can be emptied. Edited at `/dns-intel/edit`. The names that read as generated (DGA) open from it, at `/dns-intel/entropy` |
| JA4 fingerprints | `/ja4` | - | What the fingerprint caches hold and the ports feeding them, so a count of zero reads as nothing captured or no such traffic. Counts only |
| TLS intelligence | `/tls-intel` | licence feature `tls-intelligence` | Known-bad fingerprints, rare ones, policy breaches and quantum readiness, the hosts appearing in more than one called out first. Edited at `/tls-intel/edit`; see [TLS intelligence](../features/enterprise/tls-intelligence.md) |
| Threat intelligence feeds | `/threatintel` | permission `ManageThreatIntel` | One card per configured feed; the indicator browser is the next tab, at `/threatintel/indicators`. A feed's loaded count is unknown until the indicator set is loaded on purpose; an agent that did not answer is named. Edited at `/threatintel/edit` |
| Intelligence platforms | `/threatintel/platforms` | licence feature `threat-intel-platforms` | What a TAXII collection and a MISP instance handed over, per source and per type, with the source's health and the agent's own table of what the engine acts on. The screen reads; imports are configured at `/threatintel/platforms/edit`. It opens from the feeds tab, and keeps its own gate, so a reader without `ManageThreatIntel` still reaches it by its address; see [Threat intelligence platforms](../features/enterprise/threat-intel-platforms.md) |
| GeoIP | `/geoip` | - | Agents enabled without a loaded database first, then a lookup asking each agent what it resolves one address to. Edited at `/geoip/edit` |
| IOC search | `/search` | - | Asks the history store whether an address, a name or a digest was ever seen on the fleet. Nothing searched, nothing found and no history store are three different messages. The answer exports as CSV or JSON |
| Post-quantum TLS | `/pq-tls` | - | The key exchange on the console's own connection to each agent: in the clear, classical, or hybrid post-quantum. Edited at `/pq-tls/edit` |
| Cryptography | `/crypto` | licence feature `compliance-reports`, permission `ViewCompliance` | The share of the network's connections that were post-quantum, classical, legacy TLS or clear text over time, for the estate and its busiest workloads, then the key exchange each agent's own links accept. It sits beside Post-quantum TLS under the Cryptography entry of the rail |
