# Access and licence screens

> **Edition: Enterprise** - screens of the [dashboard](../features/enterprise/dashboard.md)

The screens about who reaches the console and under which licence the
agents run. Sign-in itself goes through the identity provider; see
[Authentication flow](../configuration/dashboard.md#authentication-flow).

| Screen | Path | Needs | What it does |
|--------|------|-------|--------------|
| Sessions | `/admin/sessions` | permission `ManageSessions` | The operators signed in to this tenant. Signing one out everywhere stops every session token they hold, at once on this replica and within seconds on the others, and their next sign-in works as usual. The action is offered only where the server accepts it, and a refusal says why |
| Auditor tokens | `/admin/auditor-tokens` | permission `IssueAuditorToken` | Issues a read-only, time-limited way in for an outside auditor. The redeem URL is shown once, at issue, with a copy button; the server never returns it again. A token is revoked from the list |
| Profile | `/profile` | - | Who the session is signed in as (email, subject, role, tenant and how many tenants it reaches), read-only because name and email belong to the identity provider; the language and theme this console keeps; switching tenant and signing out |
| Licence | `/licence` | - | The licence the agents of this tenant hold, as they report it about themselves: the organisation, the expiry date, the features, the agent and core ceilings, whether it allows air-gapped use, and its fingerprint. The console checks signatures when it admits an agent to the pool, and this screen shows the reported licence, which the line under the name says; see [Licence](../features/enterprise/license.md) |
