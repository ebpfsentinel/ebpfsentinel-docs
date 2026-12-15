---
slug: /errors/EBPF-004
title: "EBPF-004: Map creation refused"
---

# EBPF-004: Map creation refused

## What happened

The kernel refused to create a map, and the program that uses it did not load.

## Why

Locked memory is limited for the agent's user, or the map asks for more entries than the host has memory for.

## How to fix

Lower the table sizes the configuration sets, or raise the memory limit of the agent's service. The [map reference](../kernel/maps.md) gives the memory each map takes.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
