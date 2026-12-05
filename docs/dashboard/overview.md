# Overview screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens an operator lands on: what the fleet is doing now, the boards a
tenant builds for itself, and the page handed to somebody who reads it on paper.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Overview | `/` | - | Four tiles (alerts over 24 hours, hosts protected, IOC hits over 24 hours, packets analysed), the severity breakdown, the components raising the alerts, where each compliance framework stands, and traffic and alerts through time, then one line per screen with that screen's own verdict, among them the vulnerabilities line counting the exploited flaws facing outside as the Vulnerabilities screen counts them. Every panel reads a surface an agent serves. The trend is the last thing on the page. The executive summary and the posture table are tabs of their own, `/summary` and `/posture`, reading the same figures as the home, so the critical alerts waiting count the same on both: the executive summary (one page on the state of the estate: graded sentences first (at most three things to act on, then what to watch and what could not be read), then the figures, each with the window it covers, and the tenant, part of the estate and moment it was taken. Printing it, or saving it as PDF from the browser's print dialog, is the export), and the posture table (one row per protection module: whether it is switched on, on how many of the hosts that answered it is in effect, which hosts it is not, and when it last raised anything. Every cell opens the module's own screen, on the host the cell names) |
| Dashboards | `/boards` | - | The boards a tenant builds for itself: a twelve-column grid of tiles, each tile one reading on its own clock. The server caps a tenant at three boards of twelve tiles, and the screen disables a control that would pass a cap. A board is imported from or exported to a JSON or YAML file |
| Analytics | `/analytics` | licence feature `advanced-analytics` | Traffic, alerts and IOC hits over the window in the address, each measured against the window before it. Its settings are at `/analytics/edit`; see [Analytics](../features/enterprise/analytics.md) |
