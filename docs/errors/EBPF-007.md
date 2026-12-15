---
slug: /errors/EBPF-007
title: "EBPF-007: Unsigned program load refused"
---

# EBPF-007: Unsigned program load refused

## What happened

The warden's load guard refused a program because it was not signed by a key of its keyring.

## Why

With the load guard armed, a program loaded through a BPF token runs only when its signature verifies. The object was altered, or comes from a build the keyring does not trust.

## How to fix

Install the eBPF objects of the release you run, whose signatures the warden's keyring carries.

## Check the fix

```bash
ebpfsentinel-agent ebpf status
```

lists the program as loaded.
