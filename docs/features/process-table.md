# Process Table

> **Edition: OSS** | **Enforcement: none, raw tracepoints** | **Domain: process**

The process table is the one place where a pid becomes a name. Three
tracepoints fill it: `sched_process_fork` writes an entry when a process is
created, `sched_process_exec` rewrites it when it runs a program and
`sched_process_exit` removes it when the process ends. The parent and both
start times are read in the kernel at the fork or the exec, before the parent
can exit and hand its child to a reaper, and userspace adds the container
and, where the configuration allows it, the command line.

Nothing here enforces anything. The table answers "what was pid 4242", so a
flow or an alert carrying a pid is read as a name and a chain of ancestors.

## How It Works

```yaml
process_table:
  enabled: true
  capacity: 8192
  capture_command_line: false
  kernel_digest: true
```

- An entry is removed at exit, never aged out, and an exited ancestor is kept
  while its descendants run, so a chain stays whole.
- Each entry carries the digest of the file the process runs, the value a
  workload rule's `exe_hash` matches. Where the BPF LSM and IMA are both
  active the kernel takes it at the exec; elsewhere the agent reads the file.
- The command line is off by default, since it may carry secrets.

Every key, how complete a chain is per platform and what the command line
costs are on [Process table configuration](../configuration/process-table.md).

## Reading It

```bash
ebpfsentinel-agent processes list
ebpfsentinel-agent processes show 4242
```

The same reading is `GET /api/v1/processes` and `GET /api/v1/processes/{pid}`
(see the [REST API reference](../api-reference/rest-api.md#get-apiv1processes)).

## Related

- [Process detections](process-detections.md) read the table where a process
  touches the network.
- [Workload firewall](workload-firewall.md) decides rules on the identity the
  table holds.
- [Container awareness](container-awareness.md) names the container and pod
  of each entry.
