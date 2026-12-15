# Host Rules Configuration

A host rule names an intention from the [catalogue](../features/host-rules.md),
the values its fields must hold, and what to do when one event matches. Rules
are read once at startup, with the rest of the file, and every rule is checked
against the field registry then: a rule that loads is a rule every matcher of
which can be true of some event.

## Configuration

```yaml
response:
  kill_process:
    enabled: true          # what `kill_process` in `then` needs

host_rules:
  rules:
    - id: shell-under-web-server
      description: an interactive shell started below the web server
      severity: high
      workload:
        ancestor: /usr/sbin/nginx
      when:
        process.starts:
          exe: [/bin/sh, /bin/bash, /usr/bin/dash]
      then: [alert, kill_process]
      mode: enforce
    - id: setuid-transition
      severity: critical
      when:
        process.starts:
          uid: 0
          uid_ne_field: parent_uid

    - id: shell-then-fetcher
      description: a shell, then a download tool below it
      when:
        process.starts:
          exe: [/bin/sh, /bin/bash]
      followed_by:
        within: 30s
        process.starts:
          exe: [/usr/bin/curl, /usr/bin/wget]

    - id: fork-burst
      description: one process starting many short-lived children
      when:
        process.starts:
          count:
            min: 50
            within: 10s
            per: host

    - id: fetcher-from-tmp
      when:
        any_of:
          - process.starts:
              exe_matches: /tmp/*
          - process.starts:
              exe_on_disk: false
```

## Reference

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `rules` | list | `[]` | The rules, at most 1024, each identifier used once |
| `shipped` | bool | `false` | Load the [rules the agent ships](#shipped-rules) beside `rules`, each in shadow; the default configuration file and the `k3s-node` and `proxmox-host` profiles turn it on |
| `rules[].id` | string | required | Letters, digits, `-` and `_`, at most 128 characters; the `rule_id` of every alert it raises |
| `rules[].description` | string | none | Written into the alert message in place of the intention's name |
| `rules[].severity` | string | `medium` | `low`, `medium`, `high` or `critical` |
| `rules[].workload` | map | none | A [workload selector](workload-firewall.md#the-matchers), every matcher of it true of the process the event is about |
| `rules[].when` | map | required | One intention and its matchers, or one `any_of` listing alternatives |
| `rules[].followed_by` | map | none | A second step: `within` and one intention and its matchers, or one `any_of` |
| `rules[].then` | list | `[alert]` | `alert`, and `kill_process` to stop the process the event is about |
| `rules[].mode` | string | `shadow` | `shadow` counts what the rule would have done and does none of it; `enforce` does what `then` says |

## Shipped rules

`shipped: true` loads fifteen rules the agent carries, written in the syntax on
this page, from
[`host_rules_shipped.yaml`](https://github.com/ebpfsentinel/ebpfsentinel/blob/main/crates/infrastructure/src/config/host_rules_shipped.yaml).
Each is a detection every engine of the category carries, so none of them is
sold. Each starts in [shadow](#shadow-and-enforce) and stops nothing: a
promotion writes it into `rules` with `mode: enforce` under a name of its own,
since a rule written with a shipped identifier is refused as a duplicate.

<!-- BEGIN GENERATED SHIPPED HOST RULES -->

| Rule | Intentions | Severity | What it catches |
|---|---|---|---|
| `shipped-reverse-shell` | `process.starts`, then `process.connects` | critical | A shell that opens a connection within seconds of starting |
| `shipped-shell-from-web-server` | `process.starts` | high | A shell started by a web server or an application runtime |
| `shipped-web-server-child-connects-out` | `process.starts`, then `process.connects` | high | A program started by a web server that connects out on its own |
| `shipped-fileless-exec` | `process.starts` | critical | A program started from an executable with no file on disk |
| `shipped-fileless-connect` | `process.connects` | critical | A connection opened by a program whose executable has no file on disk |
| `shipped-exec-from-temporary-directory` | `process.starts` | high | A program started from a world-writable temporary directory |
| `shipped-connect-fan-out` | `process.connects`, counted | high | One process connecting to many distinct addresses in seconds, the shape of a scan |
| `shipped-dns-tunnel-shape` | `process.resolves`, counted | high | One process asking for many distinct TXT names in a minute |
| `shipped-hidden-port` | `port.hidden` | critical | A listening port the kernel holds and the socket listing omits |
| `shipped-hidden-process` | `process.hidden` | critical | A process the kernel holds and the process listing omits |
| `shipped-foreign-bpf-program` | `bpf.foreign_program` | high | An eBPF program on the network path that the agent did not load |
| `shipped-ssh-authorized-keys-change` | `file.changes`, `file.appears` | high | A change to a file listing who may sign in over SSH |
| `shipped-scheduled-task-change` | `file.changes`, `file.appears` | medium | A change to a cron table or a systemd timer, the usual way to come back after a reboot |
| `shipped-preload-change` | `file.changes`, `file.appears` | critical | A change to the file that makes the dynamic linker load a library into every program |
| `shipped-setuid-bit-set` | `file.permissions_change` | high | A file given the set-user-id bit, which runs it as its owner |

<!-- END GENERATED SHIPPED HOST RULES -->

A rule on an intention this build does not deliver loads and reads
`not_applicable` in `GET /api/v1/host-rules` until a source exists for it.
The reverse shell, the executable with no file and the server's descendant
connecting out are also the process table's
[detections](process-table.md), which alert today; promoting the rule as well
raises the same finding twice.

The hidden port and hidden process sweeps hand each finding to the rules the
sweep it first appears in, with no process: a port or a pid the listings omit
has nothing in the process table to describe it, so a rule on `port.hidden`
or `process.hidden` matches on the finding's own fields, `kill_process` stops
nothing for it, and the reading counts it against the host rather than a
workload. The sweeps raise their own alert whatever the rules say, so
`shipped-hidden-port` and `shipped-hidden-process` start as a count of what
they would have raised, and promoting either is a second alert on the same
finding, under the rule's id and severity.

## Profiles

The enterprise agent also takes rules from the
[content channel](../features/enterprise/content-channel.md), by name rather
than by text. A profile is a name, and the rules it stands for are content:

```yaml
enterprise:
  host_rules:
    profiles: [web-server, database]
    exclude: [profile-database-child-connects-out]
```

| Profile | What it is for |
|---|---|
| `web-server` | A host serving web traffic: nginx, Apache, PHP-FPM, Caddy or an application runtime behind them |
| `database` | A host running a database server: PostgreSQL, MySQL, MariaDB, MongoDB, Redis or ClickHouse |
| `kubernetes-node` | A Kubernetes node: the kubelet, a container runtime and the pods it starts |

- The rules a profile expands to are loaded beside `rules` and the shipped
  ones, count against the same bound of 1024, and may not take a name already
  written there. They carry identifiers starting `profile-`.
- A rule an estate does not want is named in `exclude`, rather than copied out
  and edited.
- Every delivered rule is in [shadow](#shadow-and-enforce), and a library
  carrying one in force is refused whole: content never decides what the agent
  does to a process. Putting one in force is the operator's act, on its reading.
- The library is read again when its set moves, through the channel, an import,
  a rollback or a pin, within a minute and without a restart. The readings of
  every shadow rule start again then, and a rule promoted while the agent ran
  stays in force only if the new set carries it exactly as it was.
- A library that is refused, or that does not load beside the written rules,
  leaves the rules running as they are and is logged. A profile the library in
  force does not carry is logged by name and the others load. With no library
  applied, only the written and shipped rules run.

The library ships with every paid plan from Professional upward, and the
engine evaluating it is the open source one on this page.

### Exceptions

A workload that does on purpose what a rule looks for, a CI runner starting
shells or a backup job reading every database file, is named once rather than
carved out of each rule:

```yaml
enterprise:
  host_rules:
    profiles: [web-server]
    exceptions:
      - id: ci-runners
        rules: [profile-web-server-starts-a-shell]   # every rule when empty
        workload:
          service_account: ci-runner
      - id: backups
        workload:
          namespaces:
            match_labels: {team: ops}
```

- The `workload` is written as a rule's, and must name `pods`, `namespaces` or
  a `service_account`: an exception is a workload the cluster names, never a
  path a process can take. A `guest` is refused.
- A match an exception leaves alone raises nothing, records nothing in the
  shadow reading and is counted as `exempted` rather than `matched`, so how
  much an exception hides stays visible.
- At most 256 exceptions, each naming at most as many rules as a rule list may
  hold, identifiers unique.
- A process in no pod is never under an exception.

### Tenants

An estate running several tenants gives each its own profiles. A tenant is one
of `enterprise.tenants`, with the namespaces its workloads run in:

```yaml
enterprise:
  tenants:
    tenants:
      - id: acme
        namespaces: [shop, shop-db]
  host_rules:
    profiles: [kubernetes-node]
    tenants:
      - tenant: acme
        profiles: [web-server, database]
        exclude: [profile-database-child-connects-out]
    exceptions:
      - id: ci
        tenant: acme
        workload:
          service_account: ci-runner
```

- A tenant's rules carry the tenant's identifier in front of the library's,
  `acme-profile-web-server-starts-a-shell`, and match only in its namespaces:
  a process in another tenant's namespace, or in none, is never theirs.
- The estate's own `profiles` match every workload and come first. A tenant's
  exception names rules as the library names them, silences only that tenant's
  rules inside its namespaces, and never an estate rule.
- A tenant must be defined with at least one namespace, and an exception naming
  a tenant must name one given profiles here. A tenant exception naming a rule
  the tenant was not given leaves the rules running as they are and is logged.

## Shadow and enforce

A rule is in shadow unless it says `mode: enforce`. A shadow rule is evaluated
like any other, and where it would have raised an alert or stopped a process it
does neither: it counts the event against the workload it would have hit, its
container, else its cgroup, else its systemd unit. That reading is what to weigh
before trusting a rule on a node, and it is what `GET /api/v1/host-rules` and
`ebpfsentinel-agent host-rules` show beside each shadow rule.

- A reading names at most 32 workloads, the first ones seen; events about any
  other are counted as `unsampled` rather than displacing a workload already
  named.
- A process in no container, cgroup or unit is counted under no name, and the
  CLI shows it as `host`.
- The readings start with the agent, at `shadow_since_ns`, and are not kept
  across a restart.
- A rule is put in force by writing `mode: enforce` and restarting the agent.
  The enterprise agent also puts one in force while it runs, on the reading it
  was decided on; see
  [Putting a host rule in force](../features/enterprise/fleet-management.md#putting-a-host-rule-in-force).
- `kill_process` in force signals the process at once where the kernel lets
  the agent name its target (`immediate: true` in the `process_signal` block
  of `GET /api/v1/ebpf/kernel-features`). Elsewhere it signals the process at
  its next system call, within `response.kill_process.window_ms` of the start,
  and a process blocked in one long call for the whole window, such as a
  `sleep` of several seconds, is not reached and is reported as a
  [survivor](response.md), and runs on.
- `matched` counts the matches of every rule, in force or in shadow;
  `dropped` only ever concerns a rule in force, a shadow rule raising nothing;
  `exempted` counts the matches an enterprise [exception](#exceptions) left
  alone, which are in neither.

The mode is the firewall's: a [shadow firewall rule](firewall.md) counts what it
would have decided the same way, and both are named `shadow` and `enforce`.

## Matchers

Each key of an intention's map is a field of that intention, optionally
followed by a suffix. Every key must hold; a list of values means any one of
them.

| Key | Holds when the field | Fields |
|-----|----------------------|--------|
| `<field>` or `<field>_in` | equals one of the values | every type |
| `<field>_not_in` | equals none of the values | every type |
| `<field>_matches` | matches one of the globs, `*` any run of characters, `?` one | text, path and digest |
| `<field>_regex` | contains a match of one of the regular expressions | text, path and digest |
| `<field>_gt`, `<field>_lt` | is above, below the one value | integer and port |
| `<field>_eq_field`, `<field>_ne_field` | equals, differs from the other field named, of the same intention and type | every type |

A field the event does not carry is a mismatch for every matcher,
`<field>_not_in` included: a value nobody could read is neither one a rule
lists nor one it excludes. An empty map matches every event of its intention.

`any_of` sits once, at the top of `when`, and lists alternatives, each an
intention with its matchers; it does not nest. The rule holds when one
alternative does.

## Regular expressions

`_regex` takes the syntax of Rust's `regex` crate. It searches the text rather
than matching all of it, so `^` and `$` are written when the whole value is
meant, where a glob is anchored at both ends without saying so. The engine runs
in time linear in the text and has no backtracking, no lookaround and no
backreference, so no pattern can be written whose cost explodes on a crafted
path.

Glob stays the default because what a regular expression costs is memory: a
pattern may compile to 512 KiB and cache another 512 KiB while it searches,
where a glob holds its own characters. Per event the two are close, tens of
nanoseconds either way on a path. A pattern that compiles larger is refused at
load, and the refusal says what usually causes it: a counted repetition of a
Unicode class such as `\w{200}`, which `(?-u)` or a narrower class shrinks.

## Counts

`count` sits inside an intention, beside its matchers, and makes the block hold
only on the event that brings enough matching events into the window. It is
four typed fields and nothing else.

| Key | Default | Description |
|-----|---------|-------------|
| `min` | required | How many events, from 2 to 1024 |
| `within` | required | The window, written like a sequence's: a whole number followed by `ms`, `s`, `m` or `h`, at most `1h`, inclusive at both ends |
| `per` | `process` | What the events are grouped by: `process`, `workload` (its container, else its cgroup, else its systemd unit) or `host` |
| `distinct` | none | One field of the intention: count distinct values of it rather than events |

- The window slides: each event leaves it when it is older than `within`, so
  three events in any ten seconds reach `min: 3`, not three events in the same
  ten-second slot.
- `distinct` is what separates two hundred writes to one log from two hundred
  files written: the first is one distinct `path`.
- The group starts again from nothing once it fires, so a burst raises one
  alert for every `min` events rather than one for every event past `min`.
- An event with nothing to group by is not counted: no process for
  `per: process`, no workload for `per: workload`, no value of the `distinct`
  field.
- A node holds at most 8192 groups and 262144 events across every count. An
  event arriving with either bound reached by groups still in their window is
  not counted, and is counted as `counting_refused` by `GET /api/v1/host-rules`
  rather than evicting a group that is still counting.
- A count may sit in `when`, including the first step of a sequence, and not in
  `followed_by`: a sequence closes on one event.

## Sequences

`followed_by` makes a rule two steps: `when` opens it, and an event matching
`followed_by` closes it within the window, about the same process or one
started below it. The alert is raised on the second event, names the process
of the second event, says which first step it followed, and `kill_process`
stops that process.

| Key | Description |
|-----|-------------|
| `within` | Required. A whole number followed by `ms`, `s`, `m` or `h`, above zero and at most `1h`; inclusive |
| an intention, or `any_of` | Required. The second step, written like `when` |

- `workload` scopes the first step only: the second is tied to it by the
  process tree, so a selector naming the shell would otherwise refuse the
  `curl` it starts.
- One first step closes once. A process matching the first step again while
  it waits starts the window again.
- One event never both opens and closes the same rule: the second steps are
  tried first.
- A node holds at most 8192 first steps across every rule. One arriving with
  the set full of steps whose window is still open is not held, and is counted
  as `pending_refused` by `GET /api/v1/host-rules` rather than evicting a step
  that waits.
- Two steps is the limit. Whatever came before the first is in the ancestry
  the alert carries, and a third step is a second rule.

## What is refused at load

- A field the intention does not carry, with the list of those it does, and an
  unknown intention, with the list of known ones.
- A value of the wrong type, an address that does not parse, a glob on a
  number, `_gt` or `_lt` on text, and two fields of different types compared.
- A regular expression that does not parse, with the engine's reason, or that
  compiles to more than 512 KiB.
- `count` without `min` or `within`, `min: 1`, `min` above 1024, a `per`
  outside the three, a `distinct` field the intention does not carry, a
  `per: process` or `per: workload` on an intention whose event names no
  process, a count in `followed_by`, and `kill_process` on a count not
  `per: process`, which many processes reach together.
- `followed_by` without `within`, a window over an hour, a `followed_by` inside
  `followed_by`, a `workload` inside it, and either step on an intention whose
  event names no process: a sequence follows a process.
- `kill_process` on an intention whose event names no process, and on
  `process.ends`, whose process has already ended.
- `kill_process` while `response.kill_process.enabled` is `false`, so a
  configuration never reads as a containment that does not happen.
- `refuse` beside `kill_process`, beside `followed_by`, and on an intention
  other than `process.starts`, `process.connects`, `process.listens`,
  `process.chroots`, `crypto_socket.binds`, `process.gains_root`,
  `kernel_module.loads`, `process.traces` and `process.mounts`: the kernel
  decides on one event,
  at the hook the intention maps to.
- Any rule while `process_table.enabled` is `false`: the rules are evaluated on
  the process table's events.
- A `workload` naming a `guest`: a virtual machine runs its processes in its own
  kernel.

## What a rule cannot say

The syntax is closed on purpose: a limit is relieved by a typed field or a new
intention, never by grammar. A rule running into one of these is refused at load
with the limit's own words and what to write instead, and this table is
generated from the same rows the refusals are built from.

<!-- BEGIN GENERATED HOST RULE LIMITS -->

| Limit | Written as | Instead |
|---|---|---|
| There is no expression language | `when` or `followed_by` written as text, such as `exe = /bin/sh and uid = 0`, or a `condition`, `match`, `expression` or `filter` key beside them | Write a map of matchers, every key holding at once, a list of values meaning any one of them, and one `any_of` at the top of `when` listing alternatives |
| A rule fires on an event, never on the absence of one | `not_followed_by` or `unless_followed_by` | Under the load an attacker creates every first step left unanswered would fire, so the alerts would grow with the attack; write the first step as a rule of its own and read what came after it in the process tree its alert carries |
| A sequence is two steps | `followed_by` inside `followed_by` | What came before the first step is in the ancestry the alert carries, so write the last two steps as the rule and a third step as a second rule |
| `any_of` does not nest | `any_of` inside an entry of `any_of`, or inside an intent | List every alternative, each an intent with its matchers, in the one `any_of` at the top of `when` or of `followed_by` |
| Two fields compare for equality only | `<field>_gt_field` or `<field>_lt_field` | Compare a field with a value through `_gt` or `_lt`, `_eq_field` and `_ne_field` comparing two fields, and open an issue naming the field an ordering would need, since ordering two fields is where arithmetic starts |
| A rule names an intent of the catalogue | An intent the agent does not ship | Ask for one through an issue, or send the events through the OCSF export to an engine that holds the one you need |
| A count has a window | `count` without `within` | Give it `within`, the window its events must fall in, such as `within: 60s` and at most an hour, since a counter with no window is a gauge and a gauge is a metric rather than a rule |

<!-- END GENERATED HOST RULE LIMITS -->

## What is evaluated in this build

`process.starts` and `process.ends` reach the rules, from the
[process table](process-table.md): an exec is evaluated once the table holds
the new program, an exit before the entry is purged. The six file intentions
come from the [file watch](file-watch.md#host-rules), `port.hidden` and
`process.hidden` from the hidden sweeps, and `process.chroots`,
`crypto_socket.binds` and, through the BPF LSM only, `process.gains_root`,
`kernel_module.loads`, `process.traces` and `process.mounts` from the refusal
program, which also decides `refuse`
on `process.starts`, `process.connects` and `process.listens` in the kernel.
Under the BPF LSM a send that carries its own address, a UDP `sendto` or a
TCP Fast Open `sendto`, is decided as the connect to that address, so a
datagram socket that never connects is held to the same `refuse`. While a
rule refuses or counts a connect, a send on a socket already connected is
decided as the connect to its peer's port, and while one refuses or counts a
listen, an accept is decided as the bind of the listening port: an executable
a rule names cannot take over a socket another opened for it, handed down
across `exec` or passed over a unix socket. A rule switched to `enforce` so
also cuts the connections the executable already holds on that port, and
every send and accept of the host then costs one lookup. The `sys_enter`
fallback reads `connect` and not `sendto`, and reports none of these sends
or accepts. While a rule in `enforce` that refuses names an executable, as
the one deciding or as an exemption, the BPF LSM refuses every task but the
agent and the warden `prctl(PR_SET_MM_EXE_FILE)` and `prctl(PR_SET_MM_MAP)`:
both replace the file a process is recognised by, the second for an
unprivileged user inside a user namespace it owns, so a process could
otherwise shed the rule or take the exemption. The refusals are counted
`executable_replaced` and raise no alert.
A rule naming any other intention loads and is reported `not_applicable` by
`GET /api/v1/host-rules`, with the sentence saying no source delivers it.

- `command_line` is carried only with `process_table.capture_command_line`,
  and is the redacted line: a pattern written against a password value never
  matches.
- `exe_on_disk` is read from `/proc` when a rule names it, and only then.
- `parent_exe` and `parent_uid` are those of the parent the table holds; a
  process whose parent it never saw carries neither.
- `exit_code` is never carried: the exit notification holds no status, so a
  rule naming it matches nothing and should not be written yet.
- An exit for a pid already reused by a newer process reaches no rule.

A match raises an alert of component `host_rule` with the rule's identifier,
severity and the process's workload block and lineage. An alert lost to a full
alert queue is counted as `dropped` by `GET /api/v1/host-rules`, and so are
the first steps waiting, as `pending`, and the counts running, as `counting`.
A counted rule's alert ends with what was counted, such as
`, 50 events within 10s per host`.
