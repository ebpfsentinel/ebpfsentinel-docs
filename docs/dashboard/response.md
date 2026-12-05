# Response screens

> **Edition: Professional and above** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens where alerts turn into an action, on the host or outside the platform.

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Automated response | `/response` | - | Actions held for a person first, each approved or refused, then the policies by priority (the first match acts), each with its own execution record, the containments in force, revoked one by one, and the trail of what happened. Whoever may push configuration contains one address by hand on the host the screen is on, for a stated time. Edited at `/response/edit`; see [Automated response](../features/enterprise/automated-response.md) |
| SOAR | `/soar` | licence feature `automated-response` | The webhooks this tenant's alerts leave through: list, create and delete, which is what the agent serves. An endpoint is changed by deleting it and adding its replacement. Creating and deleting need `PushAgentConfig`, since a webhook carries the tenant's alert data. Settings are at `/soar/edit` |
| SIEM export | `/siem` | licence feature `siem-integration` | What reaches the collector, and a retroactive look: addresses pasted from a feed are replayed against the agent's buffered events, which needs `PushAgentConfig`. Edited at `/siem/edit`; see [SIEM integration](../features/enterprise/siem-integration.md) |
