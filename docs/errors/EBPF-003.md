---
slug: /errors/EBPF-003
title: "EBPF-003: Program refused by the verifier"
---

# EBPF-003: Program refused by the verifier

## What happened

The kernel verifier refused a program. The log line carries the end of the verifier log.

## Why

The verifier proves every program safe before it runs. A program it accepts on one kernel can be refused on another, whose verifier reasons differently.

## How to fix

Run `ebpfsentinel-agent ebpf host-check` and check the kernel matches the [requirements](../kernel/requirements.md). If it does, this is the agent's defect: report it with the verifier log the line carries.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
