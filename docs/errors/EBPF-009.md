---
slug: /errors/EBPF-009
title: "EBPF-009: eBPF load failed"
---

# EBPF-009: eBPF load failed

## What happened

A program failed to load or to be wired up, for a reason none of the other `EBPF` codes names. The line carries the error.

## Why

The error is in the line. Most often a pin path that cannot be written, or a map the program shares that another program failed to create.

## How to fix

Read the error and the lines before it: a first failure often causes the next. If nothing explains it, this is the agent's defect; report it with the log.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
