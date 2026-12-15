# Advanced RBAC

> **Edition: Professional and above** (`advanced-rbac`)

## Overview

Fine-grained per-domain, per-resource permissions with custom roles, inheritance, and subject-to-role assignments. Extends the OSS three-tier model (admin/operator/viewer) with one permission domain per area of the API, resource prefix constraints with wildcard support, and automatic HTTP middleware enforcement.

## Security Domains

Permissions are scoped to these domains, one per area of the API:

| Domain | Description |
|--------|-------------|
| `firewall` | Firewall rules |
| `ids` | Intrusion detection |
| `ips` | Intrusion prevention |
| `l7` | Layer 7 filtering |
| `dlp` | Data loss prevention |
| `dns` | DNS intelligence |
| `ddos` | Anti-DDoS protection |
| `nat` | Network address translation |
| `qos` | Quality of service |
| `conntrack` | Connection tracking |
| `routing` | Routing rules |
| `alerts` | Alert management |
| `audit` | Audit logs |
| `config` | Configuration |
| `ratelimit` | Rate limiting |
| `threatintel` | Threat intelligence |
| `loadbalancer` | Load balancer |
| `trace` | Packet trace through the loaded programs |
| `investigation` | Bounded investigations of one workload: reading them, and starting or stopping one |

## Permission Hierarchy

Three permission levels with automatic inheritance:

| Permission | Satisfies |
|------------|-----------|
| `Admin` | Admin, Write, Read |
| `Write` | Write, Read |
| `Read` | Read only |

`Admin` satisfies all checks. `Write` satisfies `Read` checks. This is enforced by `DomainPermission::satisfies(required)`.

## Permission Grants

Grants follow the format `domain:permission` or `domain:permission:resource_prefix`:

```
firewall:read                # Read all firewall rules
firewall:write               # Create/update all firewall rules
firewall:write:team-a-*      # Write only rules with IDs starting with "team-a-"
ids:admin                    # Full admin access to IDS
dlp:read                     # Read DLP patterns
!firewall:write:prod-*       # Refuse writes on rules with IDs starting with "prod-"
```

### Resource Patterns

A grant can carry a pattern naming the resources it reaches. The pattern names
the whole identifier rather than its start, and `*` stands for any run of
characters, including none:

| Pattern | Names |
|---------|-------|
| none | every resource in the domain |
| `team-a-rule1` | that identifier and nothing else |
| `team-a-*` | every identifier beginning with `team-a-` |
| `*-prod` | every identifier ending with `-prod` |
| `a*b*c` | a star is read wherever it sits, not only at the end |
| `*` | every resource, which is what carrying no pattern already means |

A backslash escapes the character after it, so `\*` is a literal star and `\\`
is a literal backslash. Both are refused in practice, because the literal an
escape yields has to be a character an identifier can carry and neither of
those is.

### A Pattern That Can Never Match Is Refused

A pattern is read when the role is written rather than when a request is
answered, so a grant naming resources that cannot exist is refused by name
instead of silently never applying. A pattern is refused when:

- the domain names no resource of its own. `conntrack` holds flows the kernel
  keeps and nobody named, reached as one table, so any pattern on it is refused.
- it carries a character no identifier can. An identifier is alphanumeric plus
  `-` and `_`, so `team a`, `team/a` and `team\*` are all refused.
- it is empty, because an identifier never is.
- its literal part is longer than the 256 characters an identifier can be.

The refusal names the pattern, the domain and the reason. It applies wherever a
role arrives: the HTTP API answers `400` and stores nothing, and a role in the
configuration file is skipped at startup with the reason on a warning line, so
the rest of the file still loads.

A pattern nobody can read, which is a backslash escaping nothing or a backslash
at the very end, matches no resource at all. It is refused at the same moment
for the same reason, so a role in force never carries one.

### Permit and Forbid

A grant permits by default. A leading `!` makes it a forbid, and a forbid always
wins:

- A permit covers everything **at or below** the level it names, so
  `firewall:write` answers a read.
- A forbid covers everything **at or above** the level it names, so
  `!firewall:write` refuses write and admin and leaves read alone.
- There is no priority number and no ordering. A forbid reaching the question
  refuses it whatever any permit says, so the answer does not depend on the
  order the grants were written in or on the order a parent chain is walked in.
- A forbid carrying a resource prefix narrows the resources it names, exactly as
  a permit does, so it does not answer a question that names no resource.

A grant written before forbids existed is a permit and is stored, served and
read back unchanged.

## A Grant That Applies Only Somewhere

A grant may carry one condition, and it is read only where that condition
holds. Without a condition a grant applies to every request, which is what
every grant written before conditions existed does and goes on doing.

There are three conditions and there is no fourth, because a condition is a
closed vocabulary rather than a language:

| Condition | Written as | Holds when |
|-----------|-----------|------------|
| `within_tenant` | `{ when: within_tenant, tenant: acme }` | the request is being made in that tenant |
| `source_cidr` | `{ when: source_cidr, network: 10.0.0.0, prefix_len: 8 }` | the connection was accepted from inside that network |
| `time_window` | `{ when: time_window, from: ..., until: ... }` | the moment sits inside that half-open window |

There is deliberately no expression, no operator, no `and` and no `or`. A role
needing two conditions writes two grants, which is a thing an operator can read
and a thing the decision log can name; a grammar would be a second vocabulary
to parse, to escape and to get wrong, and an unparseable condition on a forbid
is a permission nobody meant to give.

### A condition is not spelled into the grant string

The colon form stays exactly what it was. A grant with a condition is written
as a mapping carrying that same string plus the condition beside it, in the
configuration file and over the API alike:

```yaml
grants:
  - "firewall:read"                    # applies everywhere
  - grant: "firewall:write"            # applies in one tenant
    when:
      when: within_tenant
      tenant: acme
```

The same two shapes go over the wire, so a role read back from
`GET /api/v1/rbac/roles/{id}` can be sent to `PUT` unchanged.

### A fact the request does not carry makes the condition fail

Three facts are read off the request and no others: the tenant, taken from the
verified claims rather than from a header anybody can set; the address, taken
from the peer of the connection rather than from a forwarded header, because a
forwarded header is written by whoever is talking to us; and the moment.

A condition asking about a fact the request does not carry does **not** hold.
A request with no tenant on it does not satisfy `within_tenant`, so the grant
is simply not read. That is the safe direction for a permit and it is also the
safe direction for a forbid, because a forbid that stops applying leaves
whatever the rest of the role says rather than widening it: a conditional
forbid narrows a role where its condition holds and nowhere else, which is what
it was written to say.

### A condition that can hold nowhere is refused when it is written

A window ending at or before it starts, a prefix fixing more bits than the
address it is written on, an empty tenant identifier - each is refused when the
grant is stored, by the same check that refuses a resource pattern nobody can
match. A role carrying one is refused whole rather than stored with the grant
dropped, so a role is never loaded short of something its author wrote.

### What a listing shows

`GET /api/v1/rbac/roles/{id}/effective-grants` answers what a role holds rather
than what the asking request satisfies, so a conditional grant is in that
listing whoever asks and wherever from. A permission check is the other
question and is answered for the request making it, so the same grant is read
there only where its condition holds.

A decision naming a conditional grant says the condition too, so the log line
answers why the grant applied here and not on the request before it:

```text
RBAC access decision role=acme-operator domain=firewall permission=write decision=allowed grant=firewall:write within tenant acme on acme-operator
```

### The licence is answered once, at the door

Conditions ride the `advanced-rbac` feature like the rest of this page, and
that is checked when the request reaches the route rather than again when each
grant is evaluated. Re-checking it at evaluation time would mean a lapsed
licence turning a conditional grant into an unconditional one, which is a
licence expiry widening somebody's access.

## Built-in Roles

Three non-deletable built-in roles. They are enforced on every request to
the enterprise API whatever the licence carries: without `advanced-rbac`
the same check runs against these three roles only, so a `viewer`
credential is refused every write. The licence feature adds custom roles,
assignments and conditions, never the check itself.

| Role | Grants | Description |
|------|--------|-------------|
| `admin` | All domains, admin permission | Full access |
| `operator` | All domains, write permission | Read/write all |
| `viewer` | All domains, read permission | Read-only all |

## Custom Roles

Define organization-specific roles with explicit grants and optional inheritance:

> A mistake in this block stops the agent: an unknown key, a value of the wrong type
> or a section that fails its own consistency rules is refused by name at startup rather
> than answered with defaults, because defaults would leave the feature off in an agent
> that reports itself healthy. See
> [what happens when the section is wrong](../../configuration/enterprise.md#what-happens-when-the-section-is-wrong).
>
> A custom role is the one thing here that is skipped rather than fatal: a role
> whose grants cannot be read, that duplicates an id, that names a parent the agent
> has not loaded yet or that would close an inheritance cycle is logged by name at
> `warn` and left out, and the agent serves the rest of the set. Roles are added in
> the order they are written, so a parent listed below its child is not yet known
> when the child is read and it is the child that goes: write a parent above the
> roles inheriting from it.

```yaml
enterprise:
  advanced_rbac:
    enabled: true
    custom_roles:
      - id: firewall-operator
        name: "Firewall Operator"
        grants:
          - "firewall:admin"
          - "ids:read"
          - "dlp:read"
        parent: viewer

      - id: team-a-operator
        name: "Team A Operator"
        grants:
          - "firewall:write:team-a-*"
          - "ids:write:team-a-*"
        parent: viewer

      - id: staging-operator
        name: "Staging Operator"
        grants:
          - "!firewall:write:prod-*"
          - "!ids:write:prod-*"
        parent: operator

      - id: soc-analyst
        name: "SOC Analyst"
        grants:
          - "alerts:read"
          - "audit:read"
          - "ids:read"
          - "threatintel:read"

      - id: acme-operator
        name: "Acme Operator"
        grants:
          - grant: "firewall:write"
            when:
              when: within_tenant
              tenant: acme
          - grant: "ids:read"
            when:
              when: source_cidr
              network: 10.0.0.0
              prefix_len: 8
```

## Role Inheritance

Roles can inherit grants from a parent role:

- `parent` field references another role (builtin or custom)
- Inherited grants are **merged** with explicit grants (deduplicated)
- A child narrows what a parent grants with a forbid, which is the only way to
  keep a child of `operator` off a set of resources
- Maximum inheritance depth: **10** (prevents pathological chains)
- Circular inheritance is detected and rejected
- Built-in roles cannot have parents
- `GET /api/v1/rbac/roles/{id}/effective-grants` resolves the full grant set

### Validation

`validate_role()` enforces:

- Parent role must exist
- No circular references
- Inheritance depth within limit
- Built-in roles cannot have parents

### Hot-Reload

`POST /api/v1/rbac/roles/reload` performs atomic two-pass reload:

1. Insert all roles (check for duplicates)
2. Validate inheritance (parent refs, cycles, depth)
3. On success: replace all custom roles, keep built-in
4. On failure: no changes applied (atomic rollback)

`PUT /api/v1/rbac/roles` is the older spelling of the same call, kept for one
release and marked deprecated. A `PUT` on a collection promises to replace it,
and this call reloads the custom roles while leaving the built-in ones in place,
which is why the action has an address of its own.

## Subject-to-Role Assignments

Map user identities (JWT `sub` claim or API key name) to roles:

```json
POST /api/v1/rbac/assignments
{ "subject": "user-123", "role_id": "firewall-operator" }
```

An assignment is removed by naming the pair in the path, with no request body:

```
DELETE /api/v1/rbac/assignments/user-123/firewall-operator
```

A subject can have multiple roles. Access is granted if **any** assigned role provides the required permission.

## HTTP Middleware

`rbac_enforcement_middleware` automatically enforces RBAC on all API requests:

### Path-to-Domain Mapping

| API Path | Security Domain |
|----------|----------------|
| `/api/v1/firewall/*` | `Firewall` |
| `/api/v1/ids/*` | `Ids` |
| `/api/v1/dlp/*`, `/api/v1/enterprise/dlp/*` | `Dlp` |
| `/api/v1/alerts/*`, `/api/v1/enterprise/alerts/*` | `Alerts` |
| `/api/v1/l7/*`, `/api/v1/enterprise/l7/*` | `L7` |
| `/api/v1/rbac/*`, `/api/v1/config/*`, `/api/v1/license/*` | `Config` |
| `/api/v1/enterprise/tenants/*`, `/api/v1/ebpf/*` | `Config` |
| `/swagger-ui`, `/api-docs/*` | `Config` |
| ... | (every domain mapped) |

### An unrecognised path is refused

The table above is matched by prefix and is written by hand, so it is one edit
behind every route somebody mounts. A path it does not recognise is **refused
with 403**, whoever asks, including an admin:

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/API-005",
  "title": "Permission denied",
  "status": 403,
  "detail": "access denied: this path maps to no security domain",
  "code": "API-005"
}
```

Failing closed is the only safe direction here. A path with no domain has no
permission anybody could hold, so there is nothing to check an admin against
either, and passing it through would make every newly mounted route reachable
by any authenticated principal regardless of role until somebody noticed the
missing entry. Refusing instead makes the cost of a missing entry the route
itself, which the person who mounted it discovers immediately.

The mapping is not left to a review. A test enumerates every path the agent
mounts, reading them off the binary's own source, and fails when any of them
maps to no domain, so a route added without a table entry breaks the build
rather than being reachable by a viewer.

### The only path served without authorization

| Path | Why |
|------|-----|
| `GET /metrics` | The Prometheus scrape probe, which must answer before any principal exists |

That is the whole list. It lives in one constant, `RBAC_EXEMPT_PATHS`, whose
exact contents are pinned by a test, so adding a second exemption is a
deliberate edit to both the constant and the test rather than something that
can happen by accident. The enterprise API port mounts no liveness or readiness
path of its own; container probes use the OSS agent's HTTP port.

### Method-to-Permission Mapping

| Request | Permission |
|---------|------------|
| GET, HEAD, OPTIONS | `Read` |
| POST, PUT, PATCH, DELETE | `Write` |
| Any method that rewrites the role model | `Admin` |

`DELETE` maps to `Write` because the permission model has three levels -
`Read`, `Write`, `Admin` - and no `Delete` of its own. This is a deliberate
limit rather than an oversight: a role that may modify a resource may also
remove it, so a role granted `Write` on a domain can delete within that domain.
Where deletion must be held apart from modification, grant `Write` to nobody
and put the mutating routes behind `Admin`, which is what the RBAC management
routes themselves do. Separating the two would mean a fourth permission level
in every role definition, every stored grant and every inheritance resolution,
which is a change to the grant model rather than to this table.

### Rewriting the role model costs `Admin`, not `Write`

Every control-plane path maps to the `Config` domain, and the built-in
`operator` role holds `Write` on every domain including `Config`. Deciding on
the method alone would therefore make `POST /api/v1/rbac/assignments` a
`Config:Write` that an `operator` already holds - so an `operator` could assign
itself `admin` and hold everything. The role model is what every other check is
made against, so the routes that rewrite it are raised to `Admin` before the
check is made.

The raised routes are: creating, updating, deleting and reloading roles, and
assigning or unassigning them. Everything else under `/api/v1/rbac` - `check`,
`filter`, list, get, effective-grants - reads the model and keeps the permission
its method maps to. Which of the two a route is, is declared on the route
itself: every path on that surface is named in one list or the other, method
included, exactly as it is mounted. A route named in neither fails the build
rather than being passed over, so a new route on the role model surface costs
`Admin` or costs what its method maps to because somebody decided it does, and
never because a path happened to begin with the right word.

The raise lives in the middleware rather than in each handler, so a route
mounted without a check of its own cannot be reached under-permissioned. An
`operator` denied here reads the same refusal as any other:

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/API-002",
  "title": "Role does not allow this call",
  "status": 403,
  "detail": "access denied: role 'operator' lacks admin permission for config",
  "code": "API-002"
}
```

### Every decision names the grant behind it

An access decision is logged with the grant that settled it and the role that
grant is written on, so an answer nobody expected is traced without reading the
whole inheritance chain back by hand. A denial is logged at `info` and an allow
at `debug`, both carrying the same `grant` field:

```text
RBAC access decision role=team-a domain=firewall permission=write decision=allowed grant=firewall:admin on platform
RBAC access decision role=team-a domain=firewall permission=admin decision=denied grant=!firewall:write on team-a
RBAC access decision role=viewer domain=dlp permission=read decision=denied grant=no grant
```

The three answers are different things to be told. The first names the permit
that gave the access and the ancestor role it was inherited from, rather than
the role that was asked about. The second names the forbid that took it. The
third says that nothing in the role speaks about the question at all, which is
a role that was never given the permission rather than one that had it taken
away.

### Assignment changes are attributed

A role assignment or unassignment is recorded in the agent's audit trail with
the principal that made it, taken from the same caller resolution the
authorization check used, so the recorded author cannot differ from the one the
decision was made against. A JWT principal is named by its role
(`role:admin`) or, where the token carries no role, by its subject
(`subject:ops@example.com`); a deployment running with authentication off is
recorded as `unattributed` rather than as nobody:

```text
rbac: assigned role 'firewall-operator' to 'user-123' by role:admin
rbac: unassigned role 'viewer' from 'user-123' by subject:ops@example.com
```

The change is never refused because the trail could not be written: an agent
whose audit store is unavailable still applies the assignment and records the
line to its log.

### What survives a restart

Built-in roles are rebuilt by the engine at every start, and custom roles named
in `enterprise.advanced_rbac.custom_roles` are read back out of the
configuration file, so neither depends on any stored state.

Everything created through the API - a custom role, and a subject-to-role
assignment - is written to a redb file beside the response and tenant state,
`/var/lib/ebpfsentinel/rbac_state.redb`, and read back at startup. The agent
creates that directory, owner-only, when it is missing. Where it cannot, the
API goes on answering and the startup log says that what it creates will not
survive a restart; the file is never moved to the temporary directory, which on
most hosts is gone at the next reboot. Two rules apply to that reading:

- A configured role wins over a persisted one carrying the same id, because the
  file is what the operator edits and the store is what the API wrote. The
  shadowed row is logged.
- An assignment naming a role the registry no longer holds is dropped rather
  than restored, so recreating a deleted role id cannot revive the access that
  went with it.

A write the store refuses is rolled back before the caller is answered and the
call returns `503`, so a role the API said it created is a role the next start
will still have. An agent whose store could not be opened at all logs that roles
and assignments created through the API will not survive a restart, and
otherwise serves normally.

### Deleting a role

A role another role inherits from cannot be deleted. Grant resolution walks
parent ids, so removing a parent would leave every child resolving to nothing
and denying in silence; the deletion is refused with `409` naming the children
instead. Remove or reparent them first.

Deleting a role also removes it from every subject it was assigned to, in the
same change, so the assignment cannot outlive the role it names.

### Error Response

```json
{
  "type": "https://docs.ebpfsentinel.io/errors/API-002",
  "title": "Role does not allow this call",
  "status": 403,
  "detail": "access denied: role 'viewer' lacks write permission for firewall",
  "code": "API-002"
}
```

## REST API

### Role Management

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `GET` | `/api/v1/rbac/roles` | `rbac roles` | viewer | advanced-rbac | List all roles. |
| `POST` | `/api/v1/rbac/roles` | `rbac add-role` | admin | advanced-rbac | Create custom role (201). |
| `GET` | `/api/v1/rbac/roles/{id}` | `rbac role` | viewer | advanced-rbac | Role details (404 if not found). |
| `PUT` | `/api/v1/rbac/roles/{id}` | `rbac set-role` | admin | advanced-rbac | Update custom role (403 for built-in). |
| `DELETE` | `/api/v1/rbac/roles/{id}` | `rbac delete-role` | admin | advanced-rbac | Delete custom role (403 for built-in, 409 if another role inherits from it, 204 on success). Assignments naming it go with it. |
| `GET` | `/api/v1/rbac/roles/{id}/effective-grants` | `rbac grants` | viewer | advanced-rbac | Resolved grants with inheritance. |
| `PUT` | `/api/v1/rbac/roles` | `rbac set-roles` | admin | advanced-rbac | Deprecated, kept for one release: same as `POST /api/v1/rbac/roles/reload`. |
| `POST` | `/api/v1/rbac/roles/reload` | `rbac reload` | admin | advanced-rbac | Bulk reload all custom roles (atomic). |

### Permission Checking

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/rbac/check` | `rbac check` | operator | advanced-rbac | Check permission (`{ role_id, domain, permission, resource_id? }`). |
| `POST` | `/api/v1/rbac/filter` | `rbac filter` | operator | advanced-rbac | Filter accessible resources (`{ role_id, domain, resource_ids }`). |

### Subject Assignments

| Method | Path | Command | Role | License feature | Description |
|--------|------|---------|------|-----------------|-------------|
| `POST` | `/api/v1/rbac/assignments` | `rbac assign` | admin | advanced-rbac | Assign role to subject (201). |
| `DELETE` | `/api/v1/rbac/assignments` | none | admin | advanced-rbac | Deprecated, kept for one release: remove role from subject (204). The body is optional; `?subject=&role_id=` does the same. |
| `GET` | `/api/v1/rbac/assignments/{subject}` | `rbac assignments` | viewer | advanced-rbac | List roles for subject. |
| `DELETE` | `/api/v1/rbac/assignments/{subject}/{role_id}` | `rbac unassign` | admin | advanced-rbac | Remove role from subject (204). No request body. |

## Feature Gating

Advanced RBAC requires a valid license with the `advanced-rbac` feature. Without a license, the OSS three-tier model (admin/operator/viewer) is used without per-domain granularity.
