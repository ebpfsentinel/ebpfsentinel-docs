---
slug: /errors/EBPF-006
title: "EBPF-006: Kernel module not loaded"
---

# EBPF-006: Kernel module not loaded

## What happened

A program calls kfuncs registered by a kernel module that is not loaded, so the agent did not load it. The line names the module and the programs that need it.

## Why

Minimal images load `nf_conntrack`, `fou` or `xfrm_interface` only when something asks for them.

## How to fix

Load the module now and at every boot, as the [prerequisites](../getting-started/prerequisites.md#kernel-modules) show, then restart the agent:

```bash
modprobe nf_conntrack
```

## Check the fix

```bash
ebpfsentinel-agent ebpf kernel-features
```

lists no degraded program, and the program loads.
