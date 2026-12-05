# Configuration Check

> **Edition: OSS** | **Enforcement: none, userspace** | **Domain: configuration**

A section of the configuration is checked the way a write would check it,
and nothing is written or reloaded. Each refusal names the key and the line
and column in the document sent, so an operator or a pipeline finds the
mistake before the agent does.

## How It Works

```bash
# Check a section the way a write would, writing nothing
ebpfsentinel-agent config check firewall --file firewall.yaml

# Print the JSON Schema of a section
ebpfsentinel-agent config schema ids
```

- `config check` takes the same document as `config set`, rooted at the
  section's own key, with `--file` or on standard input. It is answered even
  where writes are refused, and a refused section exits non-zero.
- `config schema` prints the JSON Schema of a section, read off the types the
  agent parses the file into, so an editor can offer the keys a section
  accepts.

The same checks are `POST /api/v1/config/{section}/validate` and
`GET /api/v1/config/{section}/schema` (see the
[REST API reference](../api-reference/rest-api.md)), and the commands are
described in the [CLI reference](../cli-reference/index.md#config).

## Related

- [Hot reload](../operations/hot-reload.md) applies a configuration that
  passed.
- [Configuration overview](../configuration/overview.md) lists every section.
