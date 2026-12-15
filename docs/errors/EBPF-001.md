---
slug: /errors/EBPF-001
title: "EBPF-001: eBPF object unreadable"
---

# EBPF-001: eBPF object unreadable

## What happened

The agent could not read a program's object file from its eBPF directory, and that program did not load.

## Why

The object files are installed beside the agent, under `/usr/local/lib/ebpfsentinel` by default. The directory is missing, incomplete, or from another release.

## How to fix

Reinstall the package or image of the release you run, which installs the objects with the binary. Objects from another release are not interchangeable.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
