---
slug: /errors/EBPF-002
title: "EBPF-002: Helper missing on this kernel"
---

# EBPF-002: Helper missing on this kernel

## What happened

A program calls a helper this kernel does not offer for its program type, and the kernel refused the load.

## Why

The helper exists in a later kernel, or this kernel was built without the option behind it.

## How to fix

Run a kernel that offers the helper; the [helper table](../kernel/helpers.md) names the option behind each one.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
