# Workload Firewall Rules

A firewall rule normally names addresses and ports. A workload rule names the thing that opened the connection as well: an executable, a systemd unit, a cgroup or a container. It is decided by the `cgroup-workload-firewall` programs at the moment the task calls `connect()`, `sendmsg()` or `bind()`, before a packet exists, which is why it needs no LSM, no kernel boot flag and no `lsm=bpf` on the kernel command line. Every other firewall rule on the node keeps working exactly as before.

A rule that names a workload lives in the same `firewall.rules` list as every other rule, with one extra block:

```yaml
firewall:
  rules:
    - id: allow-curl-to-registry
      priority: 100
      action: allow
      protocol: tcp
      dst_ip: 10.20.0.0/16
      dst_port: 443
      workload:
        exe: /usr/bin/curl
        mode: enforce
```

## The matchers

| Field | Type | Matching | Example |
|-------|------|----------|---------|
| `exe` | string | Exact, absolute path of the executable the task is running | `/usr/bin/curl` |
| `exe_hash` | string | Exact digest of the executable, source included: `sha256:<hex>` for the SHA-256 of its contents, `fsverity-sha256:<hex>` for its fs-verity digest | `sha256:e3b0c442...b855` |
| `unit` | string | Exact systemd unit name, derived from the task's cgroup path | `nginx.service` |
| `cgroup` | string | Absolute cgroup v2 path, matching that cgroup **and everything under it** | `/system.slice/nginx.service` |
| `container` | string | Container name as the runtime gave it, a full container id, or an id prefix of at least 12 characters | `payments-api` |
| `cgroup_label` | string | Exact value of the `user.ebpfsentinel.workload` extended attribute on the task's own cgroup directory, at most 63 bytes; see [A label on the cgroup](#a-label-on-the-cgroup) | `payments-batch` |
| `pods` | label selector | Labels of the pod the task runs in, as `match_labels` and `match_expressions` with the Kubernetes meaning | `match_labels: {app: api}` |
| `namespaces` | label selector | Labels of that pod's namespace, in the same shape; a namespace is named by its name through `kubernetes.io/metadata.name` | `match_labels: {kubernetes.io/metadata.name: payments}` |
| `service_account` | string | Exact name of the service account the pod runs as | `api` |
| `parent` | string | Absolute path of the executable the task's direct parent runs | `/usr/bin/cron` |
| `ancestor` | string | Absolute path of an executable any process above the task runs, the parent included | `/usr/sbin/nginx` |
| `mode` | string | `observe` (default) or `enforce` | `enforce` |

A virtual machine is not a workload here: its sockets are in its own kernel, where no hook of the host runs, so a `workload` naming a `guest` is refused with that reason. Scope an [IDS rule](ids.md#guests) to the guest instead, which is decided on its tap device. A selector must name at least one of the eleven, and never both `parent` and `ancestor`. Naming several is an AND: every matcher present must be true of the same task. A matcher may not be empty, may not carry a control character and may not exceed 4096 bytes; `exe`, `cgroup`, `parent` and `ancestor` must be absolute paths. A label selector is refused where the API server would refuse it: `In` and `NotIn` need values, `Exists` and `DoesNotExist` take none, and the operator is spelt as the API spells it. The three Kubernetes matchers need the [Kubernetes enricher](../features/container-awareness.md) running on the node, and its `ClusterRole` reading `namespaces` as well as `pods`; on a node without it a rule naming them loads, matches no task, and the agent says so at startup. A pod's labels, its namespace's labels and its service account are read as the watches report them, not only when a process starts: a relabelled pod or namespace is resolved again about a second after the change, so a long-running server enters or leaves a rule without restarting. The block refuses unknown keys, so a misspelled matcher fails the load rather than quietly producing a rule that names no workload.

### Three semantics worth knowing before writing one

- **A fact the agent could not read never matches.** If the node cannot tell which executable a task is running, a rule naming `exe` does not apply to it. A rule firing on "we do not know" is a refusal nobody can explain.
- **A rule naming a workload and no address is about that workload anywhere.** Leave `dst_ip` and `dst_port` out and the rule decides every connection that workload opens.
- **A rule naming both is the intersection**: that workload, to that destination.

### Selecting by pod, namespace and service account

The three Kubernetes matchers read like a `NetworkPolicy`, with two
differences worth stating before the first rule. A selector left out does not
narrow anything, so `pods` alone matches that label in every namespace rather
than in one; and a selector written as `{}` matches every pod and never a
process outside one, so `pods: {}` is how a rule says "any pod, not the host".

One label on the pod:

```yaml
- id: api-to-database
  priority: 45
  action: allow
  protocol: tcp
  dst_ip: 10.96.14.7/32
  dst_port: 5432
  workload:
    pods:
      match_labels: {app.kubernetes.io/name: api}
      match_expressions:
        - {key: track, operator: NotIn, values: [canary]}
    mode: enforce
```

Every pod of a namespace, picked by its name:

```yaml
- id: sandbox-no-egress
  priority: 50
  action: deny
  workload:
    namespaces:
      match_labels: {kubernetes.io/metadata.name: sandbox}
    mode: enforce
```

One service account, held to one namespace because the same name elsewhere is
another account:

```yaml
- id: backup-to-object-store
  priority: 40
  action: allow
  protocol: tcp
  dst_port: 443
  workload:
    service_account: backup
    namespaces:
      match_labels: {kubernetes.io/metadata.name: storage}
    mode: enforce
```

A pod that names no service account runs as `default`, and that is the name
the rule compares. A selector that matches no pod on a node is not an error:
the rule loads, decides nothing there, and starts deciding the moment a
matching pod is scheduled or relabelled. Under the operator, a rule matching
no running pod anywhere is reported on the policy rather than left to be
found by the traffic it never stopped.

**From the first connection.** A pod is named in the kernel by its cgroups,
not by its tasks. The agent writes the masks of every live container cgroup
from what the enricher knows of the pod, at start and again whenever the pod
metadata changes, and writes the pod's own cgroup the same way. A task whose
container cgroup carries no mask yet, a container that has just started in a
pod already named, is decided by the masks of the cgroups above it, so it is
refused at its first `connect()`. A container the pod status does not list yet
is found by the pod uid its cgroup path carries. Processes that were running
before the agent started are named this way too, without waiting for them to
fork or exec. A selector naming `exe` and nothing but a `parent` or an
`ancestor` beside it is decided in the kernel from the file the calling task
runs, read at the call, so a binary refused by path is refused from its first
connection too. A path is looked up where the agent sees it; a path inside a
container's image is learned from the first exec of it the agent reads, and
the processes started from that file after it are decided in the kernel. The
file is recorded as the kernel holds it, which under overlayfs is the
overlay's device rather than the layer's a `stat` reports. A container the
status does not list yet in a pod declaring a single container, and no init or
ephemeral one, is that container, so a rule naming `container` decides it from
the start as well. Three windows remain: an
agent that has just started decides a pod only once its pod watch has listed
the node's pods; `exe` alongside a `unit`, a `cgroup`, a `container` or
Kubernetes matchers, `exe_hash`, and `container` in a pod of several
containers are read at exec, so a rule naming them decides a task from the
call after that read; and where the kernel's BTF does not describe a task's
executable, `exe` is read at exec as well, which the start-up log says.

**Across a reload.** Each selector keeps the bit it held under the previous
document, so a mask already written in the kernel goes on meaning the same
rule while the new document is replayed over running tasks; a cgroup the new
document no longer names is cleared at the end of that replay.

### A label on the cgroup

A runtime, an orchestrator or a person can name a workload by writing one extended attribute on its cgroup directory, without the agent knowing the unit, the container or the image behind it:

```bash
setfattr -n user.ebpfsentinel.workload -v payments-batch /sys/fs/cgroup/system.slice/batch.service
```

```yaml
    - id: batch-no-internet
      action: deny
      workload:
        cgroup_label: payments-batch
        mode: enforce
```

The convention is fixed: the attribute is `user.ebpfsentinel.workload`, in the `user.` namespace because it is the only one the kernel lets a program read off a cgroup, and its value is the label, at most 63 bytes and no control character. Writing it needs write access to the cgroup directory, which on cgroup v2 is root or the user the cgroup was delegated to; a rule naming a label is therefore as trustworthy as whatever may write that directory, and a delegated subtree can label itself. Only the task's own cgroup is read, never a cgroup above it, so a label on a pod slice does not name the containers under it: label the leaf, or use `cgroup` for a subtree.

The label is read on two paths, and the [capability](../operations/compatibility.md) `cgroup_labels` says which one a host uses:

- **In the kernel**, at the call, with the kfunc `bpf_cgroup_read_xattr`, where the kernel declares it, its BTF gives the two fields the read goes through, and the verifier accepts the programs reading it. The kfunc is built only into a kernel configured with the BPF LSM (`CONFIG_BPF_LSM`), though the LSM need not be active at boot, and the read needs the agent's `CAP_PERFMON`. A label written on a cgroup the agent has never resolved, or after it resolved it, decides the next call. Only a rule whose selector names `cgroup_label` alone is decided there; a label combined with another matcher goes through the second path.
- **By the agent**, off the cgroup directory, every time it resolves a cgroup: when a task in it executes a program, when a container starts and when the policy is loaded or reloaded. This path runs on every host, kernel path or not. A label set after that is seen at the next resolve. A label removed keeps matching until then on both paths wherever the agent had already read it, because its own answer is still held for the cgroup; only a label the kernel alone had seen stops matching at once.

Where `cgroup_labels` is inactive, `ebpfsentinel-agent ebpf kernel-features` and `GET /api/v1/ebpf/kernel-features` give the reason, and the agent logs at startup which path reads the label. A value longer than 63 bytes reads as no label on both paths, so a rule naming it never matches it.

### Selecting by what a task was started under

`parent` and `ancestor` name a process by where it came from rather than by what it is: the `curl` a CI runner starts, the shell a web server spawns, anything a scheduler launches.

```yaml
firewall:
  rules:
    - id: nothing-under-nginx-dials-out
      priority: 10
      action: deny
      workload:
        ancestor: /usr/sbin/nginx
        mode: enforce
    - id: cron-jobs-reach-the-backup-host-only
      priority: 20
      action: deny
      dst_port: 443
      workload:
        parent: /usr/sbin/cron
        exe: /usr/bin/curl
        mode: enforce
```

The first rule refuses every connection made by any process below `nginx`, however deep: `curl` started by a shell started by `nginx` is under `nginx`, while `nginx` itself is not. The second is an AND like every other selector: `curl`, whose direct parent is `cron`.

- **Decided at the call, on the live chain.** The kernel walks the calling task's parents when it calls `connect()`, `sendmsg()` or `bind()`, up to 16 levels, and compares the executable each one runs with the path in the rule. Nothing is recorded per task beforehand, so a process started before the rule was loaded is judged like any other.
- **Recognised by the file, not by the name.** The path is resolved to its file when the policy loads, and each later execution of that path records the file it actually ran, so a package upgrade replacing the binary is still recognised. A path that does not exist when the policy loads is named in a warning, and the rule matches nothing until the file is executed.
- **Name the file, never a link to it.** A process runs as the path the kernel reports, which is never a link: `/usr/bin/python3` runs as `/usr/bin/python3.12`, and on a merged `/usr` `/bin/bash` runs as `/usr/bin/bash`. A path reaching its file through a link is named in a warning with the file it reaches and matches nothing, as an `exe` naming a link does; `readlink -f` gives the path to write.
- **A parent that exits hands its children to init.** The kernel re-parents an orphan to the nearest subreaper or to PID 1, so a daemon that double-forks and lets its intermediate process exit leaves no trace of who started it. A lineage rule is about the chain as it stands at the call.
- **A chain deeper than 16 is cut, never guessed.** The walk stops at the bound and counts `lineage_truncated`; an ancestor above it is not seen, so a rule naming it does not apply.
- **The walk needs the kernel's type information.** Where the agent cannot read the offsets of the task structure from BTF, it says so at startup and no lineage rule applies to anything, rather than every lineage rule applying to everything.
- **Only the firewall's address rules take a lineage.** A link, a cgroup and a learning window belong to a cgroup rather than to one task, so an IDS rule's `workload`, a QoS selector and a learning scope refuse `parent` and `ancestor`, and so does a rule carrying `fqdn`, whose answers are credited to a cgroup too.

### Matchers a workload rule may not carry

There is no packet at the socket layer, so ten matchers are refused at load time with the reason on the line that has to be edited: `src_ip` (and `src_alias`), `src_port` (and `src_port_alias`), `vlan_id`, `src_mac`, `dst_mac`, `state`, `flags`, `icmp_type` and `icmp_code`, `dscp_match` and `dscp_mark`, and `interfaces`. The kernel has chosen neither a source address, a source port nor a route when `connect()` is called, and there is no frame to read a tag, an address or a flag from. The `reject` action is refused for the same reason: there is no packet to answer with a reset, so a workload rule either allows or denies, and a denied task gets `EPERM` from its own syscall like any other error.

## Destinations by name

A destination that is a host name rather than an address goes in `fqdn`, inside the `workload` block:

```yaml
firewall:
  workload_dns:
    resolvers: ["10.96.0.10"]
    grace_secs: 30
  rules:
    - id: allow-dns-to-cluster-resolver
      priority: 90
      action: allow
      protocol: udp
      dst_ip: 10.96.0.10/32
      dst_port: 53
      workload:
        container: payments
        mode: enforce
    - id: allow-payments-to-psp
      priority: 100
      action: allow
      protocol: tcp
      dst_port: 443
      workload:
        container: payments
        fqdn: ["api.psp.example", "*.cdn.psp.example"]
        mode: enforce
    - id: deny-payments-elsewhere
      priority: 200
      action: deny
      workload:
        container: payments
        mode: enforce
```

| Field | Type | Default | Meaning |
|-------|------|---------|---------|
| `workload.fqdn` | list of strings | `[]` | Names this rule opens. An exact name, or `*.` followed by a domain of at least two labels |
| `firewall.workload_dns.resolvers` | list of addresses or CIDRs | `[]` | The resolvers whose answers are believed. Required as soon as one rule carries `fqdn` |
| `firewall.workload_dns.grace_secs` | integer | `30` | Seconds an address stays open past its record's TTL, at most `300` |

The address of a name is not written in the rule because it is whatever the resolver answered. So the agent reads the DNS traffic of every workload a rule names, on its way in and out of the workload's own sockets, and opens each address in an answer **for the cgroup that asked and for no other**. An address learned by one pod is never reused for another pod, even one that asked for the same name a moment later. An answer is believed only when all of these hold:

- it came from one of `resolvers`;
- it answers a query that same cgroup sent, with the same transaction id and port, less than five seconds earlier;
- it names what was asked;
- it reports success.

CNAME chains are followed for up to eight hops.

**TTL and grace.** Each address stays open for its record's own TTL, capped at one day, plus `grace_secs`. The grace covers the gap between the moment a cached answer lapses and the moment the application asks again. The expiry is checked by the kernel at every `connect()` and `sendmsg()`, so a lapsed address stops opening connections at that instant. A reload drops every learned address, and the workload learns them again from its next resolution.

**Wildcards.** `*.example.com` matches `api.example.com` and nothing deeper. One leftmost label is the only wildcard that can be decided precisely from the name a workload asked for, so every other shape is refused at load time, with the reason, on the line that names it: `*`, `api.*.example.com`, `*example.com` and a wildcard directly under a top-level domain such as `*.com`.

**What a rule by name requires.** A rule carrying `fqdn` must `allow`. It cannot also carry `dst_ip` or `dst_alias`, and its selector cannot be `exe`, `parent` or `ancestor`, because an answer is credited to the cgroup whose socket received it and a cgroup can run several executables. The workload also needs a rule letting it reach its resolver on port 53, as in the first rule above, or its queries are refused before they are asked.

### What a rule by name does not see

- **A resolution the agent did not read opens nothing, and the connection is refused.** That covers DNS over HTTPS, DNS over TLS, DNS over TCP, a resolver not listed in `resolvers`, an address written into the application's configuration, and a name resolved by a sidecar or a node-local cache running in another cgroup. An application that bypasses the cluster resolver fails closed rather than being guessed at. Only the first 512 bytes of a UDP answer are read, and whatever a longer answer carries past them opens nothing.
- **An address shared by many names is opened for every one of them.** A content delivery network serves thousands of names from the same addresses, so once `api.psp.example` resolves to one of them, any other site behind that address is reachable from that pod until the grant lapses. The allowance is coarser than the rule reads, and the rule cannot make it finer, because the connection carries an address and not a name.
- **A connection already open outlives its grant.** Only new connections and new datagrams consult it. A long-lived connection keeps running after the address has lapsed.
- **Capacity is bounded.** At most 16384 addresses are open at once across the node. Past that, a new answer is logged and its address stays closed. The kernel copies DNS packets through a ring buffer: a packet that does not fit is counted under `dns_lost` and teaches nothing, which again lands on the closed side.

## Destinations by remote workload

A destination that is a workload on another node goes in `peer`, inside the `workload` block, in place of `dst_ip`. From Professional up (licence feature `fleet-management`): the addresses of the other nodes reach a node through the console, as the list served at `/api/v1/agent/remote-identities`, and a node holding no list names no remote workload.

```yaml
firewall:
  rules:
    - id: allow-api-to-db
      priority: 100
      action: allow
      protocol: tcp
      dst_port: 5432
      workload:
        pods:
          match_labels: { app: api }
        peer:
          kind: pod
          pods:
            match_labels: { app: db }
          namespaces:
            match_labels: { kubernetes.io/metadata.name: shop }
        mode: enforce
    - id: deny-api-elsewhere-in-cluster
      priority: 200
      action: deny
      workload:
        pods:
          match_labels: { app: api }
        peer:
          kind: pod
        mode: enforce
```

| Field | Type | Meaning |
|-------|------|---------|
| `workload.peer.kind` | `host`, `container`, `pod` or `guest` | What sits behind the remote address |
| `workload.peer.container` | string | The container, by name or by an id prefix of at least twelve characters |
| `workload.peer.pods` | label selector | Labels of the remote pod |
| `workload.peer.namespaces` | label selector | Labels of the remote pod's namespace |
| `workload.peer.service_account` | string | The service account the remote pod runs as |
| `workload.peer.guest` | string | The guest, by the name its hypervisor gives it |

`peer` names at least one matcher, and every matcher it carries must hold. A rule carrying it cannot also carry `dst_ip`, `dst_alias` or `fqdn`, and covers `tcp`, `udp` or `any`.

**Two ends decide a TCP connection.** The node a connection leaves decides it at `connect()` against the destination address, which always works. The node it arrives at decides it again on the SYN, against the source address and the workload the connection is for, which refuses a connection the source node let through because it runs an older policy, or no agent at all. `GET /api/v1/firewall/workload/peers` lists every rule naming a remote workload and says, for each, `both` or `source` with the reason.

A rule is decided where the connection leaves **and nowhere else** when:

- its source is named by `exe`, `unit`, `cgroup`, `parent` or `ancestor`, none of which a remote address carries;
- it covers UDP, which has no handshake to refuse;
- the remote workload is a `guest`, whose sockets live in its own kernel;
- an `allow` rule above it, decided on facts the destination cannot read, would have let the connection through first.

### Behind a source NAT the destination cannot know

A connection that crosses a source NAT arrives from the address of the node or of the gateway that translated it, which names a host and no workload. The end it arrives at then has nothing to match a source selector against and **refuses nothing**: the rule is enforced on the node the connection leaves, and only there. That covers a CNI masquerading pod traffic between nodes, a cloud NAT gateway, and a `kube-proxy` or service mesh that rewrites the source. A deployment that needs the destination to decide keeps pod addresses routed end to end.

### What a remote workload rule does not see

- **A workload on the same node is not in the list.** The list names the other nodes' addresses only, so a rule naming a remote workload matches nothing for a pod next door; name that one with a local selector.
- **The list is as current as the console.** A pod that moved is named at its new address once the console has read both nodes and handed the list on, every thirty seconds; between the two, the old address keeps its old name. A node cut off from the console keeps its last list, and `age_seconds` says how old it is.
- **Capacity is bounded.** At most 65,536 remote addresses are named; past that, an address stays unnamed, a rule naming its workload does not match it, and `refused` counts it.

## Modes

`mode` defaults to `observe`, deliberately. An observing rule counts what it would have refused and lets the syscall through, so the first policy anybody writes cannot take an application offline. Turning a rule to `enforce` changes which counter moves, not how much.

The document is also what attaches the programs: they are loaded at start either way, and a configuration with no workload rule attaches nothing, unless [quarantining](response.md) is turned on, which rides the same programs and attaches them on its own. The reload that brings the first workload rule attaches them, so the rule is decided without a restart; a reload whose rule enforces is rejected if the kernel refuses that attach. A configuration whose workload rules are in `enforce` mode stops the agent on a host where the hooks did not attach, rather than running on with an enforcement policy that is not being enforced. On a reload, a document that cannot be applied is rejected whole and the rules already in force are left alone.

The same programs carry out the cluster's `NetworkPolicy` when `container.kubernetes.network_policy.mode` asks for it, and that mode loads them on its own as well. A connection then has to be allowed by both: the policy is asked first, then the workload rules. See [Kubernetes NetworkPolicy](../features/network-policy.md).

At most 64 workload rules may be in force at once. The ceiling is a kernel-side bitmap, one bit per rule, and it is checked when the policy is published.

## An example per platform

### A systemd unit

Everything `nginx.service` opens, to anywhere, refused unless it is to the upstream pool. Two rules, the ordinary priority order deciding which one wins:

```yaml
firewall:
  rules:
    - id: allow-nginx-upstream
      priority: 100
      action: allow
      protocol: tcp
      dst_ip: 10.30.0.0/24
      dst_port: 8080
      workload:
        unit: nginx.service
        mode: enforce
    - id: deny-nginx-elsewhere
      priority: 200
      action: deny
      workload:
        unit: nginx.service
        mode: enforce
```

`unit` is read from the task's cgroup path, so it works for anything systemd started, including a unit started in a slice of its own.

### A Docker container

By name while the policy is being written, which survives a `docker rm` and a recreate:

```yaml
firewall:
  rules:
    - id: observe-payments-egress
      priority: 150
      action: deny
      workload:
        container: payments-api
        mode: observe
```

By id when the rule must name one specific container and nothing else, a prefix of at least 12 characters being enough:

```yaml
      workload:
        container: 3f2a9c1b4d7e
```

A container matcher needs the container resolver, which is on by default; see [Container Awareness](container.md). The whole of a Docker container, including anything it spawns, can also be named through its cgroup:

```yaml
      workload:
        cgroup: /system.slice/docker-3f2a9c1b4d7e8a....scope
```

### A Kubernetes pod

The `container` matcher carries the container name from the pod spec, not the pod name, because that is what the runtime labels the cgroup with:

```yaml
firewall:
  rules:
    - id: allow-api-to-database
      priority: 100
      action: allow
      protocol: tcp
      dst_ip: 10.96.14.7/32
      dst_port: 5432
      workload:
        container: api
        mode: enforce
    - id: deny-api-elsewhere
      priority: 200
      action: deny
      workload:
        container: api
        mode: enforce
```

A whole pod, every container in it, is a cgroup rule against the pod slice:

```yaml
      workload:
        cgroup: /kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod9f3c....slice
```

A cgroup matcher includes everything under the path, so the pod slice covers each container's own scope without naming them.

## Processes allowed to resolve

A tunnel over DNS needs a process that speaks DNS to the network itself. On most hosts only one or two do: the local stub resolver, the cluster's DNS server, perhaps a monitoring probe. Every other process asks one of them. `firewall.dns_clients` writes that down as policy: the listed clients may send DNS anywhere, every process may send it to the listed resolvers, and any other DNS a process sends is refused, or counted while the block observes.

```yaml
firewall:
  dns_clients:
    enabled: true
    mode: observe                 # observe | enforce, default observe
    priority: 1                   # the allowances; the refusal takes the next priority
    resolvers:
      - 127.0.0.53                # systemd-resolved's stub
      - 10.96.0.10                # the cluster DNS Service
    clients:
      - exe: /usr/lib/systemd/systemd-resolved
      - pods:
          match_labels:
            k8s-app: kube-dns
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Expand the block into workload rules. |
| `mode` | `observe` | `observe` counts what would be refused, `enforce` refuses it. One mode for the whole block. |
| `priority` | `1` | Priority of the allowances, at least 1. The refusal sits at `priority + 1`, so an operator rule at a priority between the two is never reached: give your own DNS rules a lower number. |
| `resolvers` | `[]` | Addresses or networks every process may send DNS to. |
| `clients` | `[]` | Workloads that may send DNS anywhere, written like a rule's `workload` block without `mode` and `fqdn`. |

DNS here is what the port says: 53 over UDP and TCP, and 853, which is DNS over TLS on TCP and DNS over QUIC on UDP. The block is not a mechanism of its own. It is expanded into ordinary workload rules decided in the same `connect()` and `sendmsg()` hooks, listed beside your own rules under ids starting with `dns-clients-` (an operator rule may not take one), and counted against the 64-rule ceiling: two rules per resolver, two per client, two for the agent and two for the refusal. The agent itself is always allowed, by its own executable, because it resolves its feeds and endpoints and a block written without it in mind would otherwise cut it off on the first switch to `enforce`.

A block naming neither a resolver nor a client is refused at load, since in `enforce` it would leave nothing on the host able to resolve but the agent.

The [learning mode](../features/learning-mode.md) needs no special case: a resolver a workload asked during the window is one of its learned destinations, written as an allow on port 53 before the workload's closing deny, like any other.

### What the DNS rule does not see

The agent says the same four things wherever it reports the block: `ebpfsentinel-agent ebpf kernel-features` prints them under the workload firewall, and [`GET /api/v1/ebpf/kernel-features`](../api-reference/rest-api.md#get-apiv1ebpfkernel-features) carries them as `workload_firewall.dns_rule.not_covered`.

- **DNS over HTTPS is HTTPS.** A query sent to a DoH endpoint on port 443 is a TLS connection like any other, and nothing on the port tells it apart. The block does not cover it, and a process allowed to reach the internet on 443 can resolve through it. A workload rule naming that process's destinations, or the [executable allow-list](#executables-allowed-to-reach-the-network), is what narrows it.
- **A resolver reached through a proxy is the proxy's traffic.** A query carried by an HTTP or SOCKS proxy leaves the process as a connection to the proxy, on the proxy's port, and is decided as that.
- **A resolver on a port other than 53 or 853** is not DNS to this block.
- **A listed resolver forwards for everybody.** Allowing every process to reach the stub resolver is what keeps the host working, and a tunnel encoded in names still travels through it. The block narrows who speaks DNS to the network; the Enterprise [DNS entropy detection](enterprise.md) is what reads the names.

## Executables allowed to reach the network

A workload rule is decided against what the agent learned about a task from `/proc`, apart from the path a bare `exe` selector names, which is read in the kernel. That leaves a window for every other fact: a process that executes and connects before the agent has read it carries no identity yet, and is counted under `unresolved`. An allow-list cannot live with that window, because the window is exactly where something unexpected starts. `firewall.network_executables` closes it by moving the decision into the kernel, at the `socket_create`, `socket_connect`, `socket_sendmsg`, `socket_recvmsg` and `socket_accept` security module hooks, where the executable is read from the task making the call, and at `task_prctl`, where a task outside the set is refused the replacement of that executable.

**This needs the BPF LSM active at boot.** A program attached at a security module hook loads only where the kernel was built with `CONFIG_BPF_LSM=y` and booted with `bpf` among its active modules, which is the `lsm=` boot parameter and not a kernel version. Distributions and host providers set it differently, so check your own host before relying on it:

```bash
ebpfsentinel-agent ebpf host-check
```

It answers as any user, with no agent running, and prints the exact `lsm=` value to set when the module is missing. See [The BPF LSM](../kernel/requirements.md#the-bpf-lsm-a-boot-parameter-not-a-version).

```yaml
firewall:
  network_executables:
    enabled: true
    mode: observe                       # observe (default) or enforce
    executables:
      - /usr/sbin/sshd
      - /usr/bin/curl
      - /usr/lib/apt/methods/http
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | `bool` | `false` | Turn the list on |
| `mode` | `string` | `observe` | `observe` reports what would be refused and lets it through; `enforce` refuses it |
| `executables` | `[string]` | `[]` | Absolute paths, at most 1024, none listed twice; an empty list is refused when `enabled` is on |

What the hooks decide, and what they leave alone:

- Every use of an internet socket is decided, not only its creation: a send, a receive and an accept are refused to an executable outside the set, whoever opened the socket. A socket opened by a listed parent and handed down across `exec`, passed over a unix socket, or opened by a service manager for socket activation is therefore usable only by a listed executable. List each program that touches the network itself: under OpenSSH 9.8 and later the per-connection `sshd-session` as well as `sshd`, and a socket-activated service's own binary as well as the manager's. Switching to `enforce` takes effect on connections already open: an unlisted program loses them at its next send or receive, the SSH session you switched it from included when `sshd` is not listed, which is why `observe` comes first and its alerts name every program the list would cut off. Each send and receive costs one lookup in the set.

- The executable is the file the task's memory map names, which `prctl(PR_SET_MM_EXE_FILE)` and `prctl(PR_SET_MM_MAP)` can replace, the second for an unprivileged user inside a user namespace it owns. A task outside the set is refused both in `enforce`, and reported like any other call it makes in `observe`, so it cannot take a listed program's identity; a listed task keeps the call, for a checkpoint and restore tool among others. `PR_SET_MM_MAP` is refused whole, since the descriptor it carries is read again by the kernel after the hook.
- Only `AF_INET` and `AF_INET6` sockets are decided. A local socket is not the network, and refusing one would break the node long before it protected anything.
- Sockets the kernel opens for itself, and calls from a kernel thread, which has no executable, are never decided.
- The agent's own executable is always in the set, whatever the list says.
- A task whose executable the kernel cannot read is outside the set, and counted under `unreadable`. A list that opened whenever a read failed would be open to anybody able to make it fail.

The identity compared is the executable's **inode and the device** it lives on, not its path. The agent stats each listed path when it starts, and again every thirty seconds, so a package upgrade that replaces a binary with a new file is picked up within half a minute; in enforce mode that half minute is the upgraded binary being refused. A copy of a listed binary elsewhere is a different file and is outside the set, a symlink names the file it points at, and a path that does not exist yet is reported at startup and added as soon as it appears. The paths are resolved in the agent's own mount view: under a container runtime, a path names the file the agent sees, so a container's own image is not covered by naming a path inside it. The list is read at startup, and changing it takes a restart: a reload of a file that changed it answers `firewall.network_executables` in `pending_restart`.

On a host where the BPF LSM is not active, an observing list is skipped with a warning and the reason is reported, while an **enforcing list refuses to start the agent**, because an operator who asked for enforcement and got none would not otherwise find out.

Counters are published under `ebpfsentinel_packets_total{interface="EXEC_NET_METRICS"}`: `checked`, `allowed`, `refused`, `would_refuse`, `unreadable` and `event_lost`. Each call outside the set raises an alert under the rule `network-executables` naming the process, the executable's device and inode and whether the call was refused; a process is reported at most once a minute per hook, while the counters stay exact. Whether the list is attached, its mode and how many executables it holds are in the `network_executables` block of [`/api/v1/ebpf/kernel-features`](../api-reference/rest-api.md) and in `ebpfsentinel-agent ebpf kernel-features`.

## An executable path is forgeable, a digest is not

`exe` is the path the kernel reports for the running binary, and anything that can write a file can arrange for a path to look like the one in the rule: copy a binary to `/usr/bin/curl` on a writable mount, bind-mount over it, or run from a namespace where that path is something else. A rule naming `exe` alone is therefore an operational control - it stops the normal behaviour of normal software, which is what most egress incidents are made of - and it is not an identity.

`exe_hash` names the bytes instead of the place. At every exec the agent opens the file the process is running, through the process's own `/proc/<pid>/exe` link so it is the file actually mapped even if its name has since moved, and obtains its digest in one of two ways:

- **fs-verity**, where the file has it on. The kernel answers the digest it already holds without the agent reading anything, the file cannot be written while verity is on, and every page the process maps is checked against that digest, so the answer holds for as long as the process runs. `fsverity digest <file>` prints the same value, written `fsverity-sha256:<hex>`. Only SHA-256 verity files are measured this way; a file built with another algorithm falls through to the contents.
- **The contents** everywhere else: the SHA-256 of the file, what `sha256sum <file>` prints and what a release's `SHA256SUMS` lists, written `sha256:<hex>`. It is read once per file and remembered against the device, the inode, the size and both change times, so a second exec of the same binary costs one `fstat` and a binary rewritten in place is read again. A file above 256 MiB is not read and carries no digest.

Where the BPF LSM and IMA are both active, the contents digest is taken by the kernel at the exec instead, from IMA's SHA-256 of the file, and kept until the file is written; the value is the same, and the agent reads only what the kernel did not hash. That also gives a rootless agent the digest of another user's executable. See [Executable digests](process-table.md#executable-digests).

The prefix is part of the value and the two never match each other, because they are different functions of the same file: write the rule with the one your hosts produce, which `ebpfsentinel-agent processes --output json` shows for any running task under `identity.exe_hash`. The usual source of a value is the package or image you deploy, hashed once at build time.

```yaml
- id: allow-pinned-curl-to-registry
  priority: 100
  action: allow
  protocol: tcp
  dst_ip: 10.20.0.0/16
  dst_port: 443
  workload:
    exe: /usr/bin/curl
    exe_hash: "sha256:<the digest of the curl you ship>"
    mode: enforce
```

The rule that matters is the first semantic above: **a task the agent could not hash is not matched**. That happens where the file was larger than the bound, where the process exited before the read, and on a rootless agent for any process it may not open: the warden hands it the path and the inode of another user's executable but not a descriptor on it, so such a task carries a path and no digest. A rule allowing by digest then refuses rather than opens, and an alert or a flow carries `exe_hash` only where a digest was obtained, so a reader can always see which identity matched.

What each one holds against somebody who can write files on the node:

- **Other bytes under an allowed name** fail a rule carrying `exe_hash`: replacing `/usr/bin/curl`, copying another program to that path or bind-mounting over it changes the digest, and the task is no longer matched.
- **An allowed binary under another name** keeps its digest, because renaming or copying a file does not change its bytes. A rule naming `exe_hash` alone still matches that copy wherever it runs from; a rule naming both `exe` and `exe_hash` requires the path and the bytes together, which is the form to use where the location matters too.
- **A digest says what the bytes are, not what they are made to do.** An allowed interpreter or a general client such as `curl` reaches whatever its arguments and its script tell it to, so a pinned digest narrows who may connect and the destination fields of the rule still decide where.
- **The executables allowed to reach the network** compare the device and the inode rather than a path or a digest. A copy elsewhere is outside the set, but a hard link to a listed file is the same inode and inside it, and a listed file rewritten in place keeps its inode and stays in the set with whatever bytes it now holds. That list is therefore as strong as the write permissions on the files it names, which is what a read-only or fs-verity root filesystem settles.
- **A task can replace the executable its memory map names**, which is what `exe`, `parent` and `ancestor` read in the kernel: `prctl(PR_SET_MM_EXE_FILE)` with `CAP_SYS_RESOURCE`, or `prctl(PR_SET_MM_MAP)` by an unprivileged user inside a user namespace it owns, once the task has unmapped its own file. It is then judged as the program it named. The workload firewall runs on cgroup hooks and refuses nothing at that call, which is our gap. Where the BPF LSM is active, two other programs close it for what they decide: [the executables allowed to reach the network](#executables-allowed-to-reach-the-network) refuse the replacement to any task outside their list, and a host rule in force naming an executable refuses it to every task.

IMA is not read. Its measurement list is a log of what the host's own policy chose to measure, readable as root from securityfs, keyed by path and appended to for the whole boot; answering "what is this process running" from it would mean a policy the agent does not control and a path to join on, which is the very thing a digest is meant to stop trusting.

The `unit`, `cgroup`, `cgroup_label` and `container` matchers are not paths and do not share the forging weakness, though they are only as trustworthy as whatever can create a unit or start a container on the node.

## What it costs and what it reports

Counters are published under `ebpfsentinel_packets_total{interface="WORKLOAD_METRICS"}`, one slot per hook plus `allowed`, `refused`, `would_refuse`, `unresolved`, `no_rule`, `event_lost`, `dns_lost` and `lineage_truncated`, `dns_lost` being DNS packets the kernel could not hand to the agent and `lineage_truncated` a chain of parents longer than the walk reads. Each denial also increments `ebpfsentinel_workload_denials_total{rule_id, mode}` and raises an alert naming the rule, the workload and the destination. `unresolved` is the task that executed and connected before the policy learned what it was; it is counted rather than hidden.

To see what a given workload may reach, ask the agent rather than reading the document:

```bash
ebpfsentinel-agent firewall reach --exe /usr/bin/curl
ebpfsentinel-agent firewall workload
ebpfsentinel-agent firewall fqdn
```

A container on a Docker host can also carry its rules in its own labels, with `container.docker.label_policy` on: they become rules of this same policy, selected by the container's id and examined after every rule in this file. The vocabulary is on the [Docker deployment page](../operations/deployment/docker.md#policy-on-the-containers-labels).

`firewall fqdn`, and `GET /api/v1/firewall/workload/fqdn` behind it, lists every name each rule by name has resolved, when it was last refreshed and when it lapses, and shows a pattern nothing has resolved as `never resolved` rather than leaving it out: a rule allowing a name nobody resolves is usually a typo, not a quiet success. Under the Kubernetes operator the same reading, summed over every agent the policy selects, is written to the `FirewallPolicy` status.

See the [CLI reference](../cli-reference/index.md) for these commands, and [Socket Attribution](attribution.md) for the hooks that name the task in the first place.
