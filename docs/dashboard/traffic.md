# Traffic screens

> **Edition: Enterprise** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens that read the traffic itself: who talks to whom, how fast, what a
packet meets on its way through a host, and what each node exposes.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Agent traffic | `/agent-traffic` | licence feature `ai-llm-security` | Which workload reached which model provider or MCP server, how often and in what shape, as each node agent files it, with how each workload was named and what the ledger never records printed in the agent's own words; see [AI security](../features/enterprise/ai-security.md) |
| Packet capture | `/capture` | - | What an agent is recording to disk; starting and stopping a capture needs the permission any configuration push needs. On an Enterprise agent captures are taken and downloaded from `/forensics`. Triggers are set at `/capture/edit` |
| Packet trace | `/trace` | permission `TracePackets` | Describes one packet and runs it through the programs the chosen host has loaded, in hook order; each stage shows its verdict and the rule behind it, and the stage it stopped at is marked. A link from a flow, an alert or a rule opens the form filled and runs nothing |
| Conntrack | `/conntrack` | - | How full the connection table is, then a sample read per source and by whether the handshake completed. The table of one host can be followed live, and flushed after a second click by whoever may push configuration, which drops every connection the node tracks. Edited at `/conntrack/edit` |
| Topology | `/topology` | - | Who talks to whom over the window, from the flows connection tracking reported, each conversation its own edge so the canvas and the table count the same flows |
| Service map | `/service-map` | - | Which service calls which, read off the requests the agents parsed, each edge with its request rate, the share that failed and its round trip. Every node opens on the page of the address it was seen at |
| TCP latency | `/tcp-latency` | - | Round trip and send latency percentiles per node from the TCP health counter, covering each agent's life since it started. Edited at `/tcp-latency/edit` |
| Flow analytics | `/flow-analytics` | - | Six panels over one query (volume through time, the source to service to destination Sankey, the busiest talkers and services, the records). Clicking a value filters every panel and clicking it again clears it. Flow export is set at `/flow-analytics/edit` |
| Package reachability | `/reachability` | licence feature `fleet-management` | Every workload an agent saw originate flows, beside the bill of materials that agent holds for it: the components an executable with a socket matched, where they connected, and those no flow joined, labelled a correlation with the agent's own list of what it cannot say. A CycloneDX or SPDX JSON document, up to 32 MiB, is handed to one agent for one workload and replaces the one it held; see [Reachable vulnerabilities](../features/enterprise/reachable-vulnerabilities.md) |
| Vulnerabilities | `/vulnerabilities` | licence feature `fleet-management` | Each scanner report an agent holds, with its findings counted per standing, most urgent first; opening one shows the findings with the agent's reasons and what moved since the first reading. A standing is what the host shows of a package, never proof a flaw can be exploited. Reports are handed to the agent's own API; the screen reads them and saves the evidence pack of the one open |
| Across tenants | `/vulnerabilities/tenants` | - | For a provider, every scanner report of every tenant it serves, the tenants with the most findings facing outside first, a partly read tenant named above the list. A session serving one tenant reads only that one |
| Exposure | `/exposure` | licence feature `fleet-management` | What each node accepts traffic on, who bound it, whether the firewall lets anything off the node reach it and whether anybody did, an unused reachable port first. Below, what changed since a date, read from the daily readings the history store keeps for 456 days. Edited at `/exposure/edit` |
