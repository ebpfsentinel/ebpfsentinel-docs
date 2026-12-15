---
slug: /errors/EBPF-008
title: "EBPF-008: eBPF object malformed for this kernel"
---

# EBPF-008: eBPF object malformed for this kernel

## What happened

An object file did not parse, or could not be relocated against this kernel's BTF, and its program did not load.

## Why

The object is truncated or from another release, or the kernel's BTF lacks a type the object refers to.

## How to fix

Reinstall the objects of the release you run, and check that `/sys/kernel/btf/vmlinux` exists on the host.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
