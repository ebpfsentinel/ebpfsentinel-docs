---
slug: /errors/EBPF-005
title: "EBPF-005: Attach refused"
---

# EBPF-005: Attach refused

## What happened

A program loaded and could not be attached to its hook, so it does not run.

## Why

The interface does not exist or is down, another program holds the hook in a mode that excludes a second one, or the driver offers no native XDP and the configuration asked for it.

## How to fix

Check the interface names in the configuration, and the [XDP attachment mode](../configuration/agent.md#xdp-attachment-mode). The line names the interface and the hook.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as attached on the interface.
