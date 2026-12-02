# ebpfsentinel-docs

User documentation for the agent, the enterprise layer, the operator and the customer portal,
built with Docusaurus. Last updated: 2026-11-06. Cross-repo rules live in `../CLAUDE.md`.

## Layout

- `docs/` - the pages: `getting-started/`, `tutorials/`, `features/` (one page per capability,
  `features/enterprise/` for the licensed ones), `configuration/`, `api-reference/`,
  `cli-reference/`, `kernel/`, `operations/`, `integrations/`, `compliance/`, `architecture/`,
  `portal/`, `dashboard/` (one page per console context, every screen of its sidebar), `development/`, `examples/`, plus `intro.md` and `faq.md`.
- `sidebars.ts` - every page is reachable from it; a page missing there is a page nobody finds.
- `scripts/` - one checker or generator per fact the pages state about another tree.
- `.github/workflows/ci.yml` - checks out `ebpfsentinel`, `ebpfsentinel-enterprise` and
  `ebpfsentinel-operator` (and the console server crate) beside this tree (through `SIBLING_READ_TOKEN`), runs every check, then
  `typecheck` and `build`.

## A number on a page is read from the tree it describes

The pages describe code that lives elsewhere, so every fact that can drift is either generated
from the sibling or checked against it, and CI fails when the sibling moved and the page did not:

| Script | Holds |
|---|---|
| `check:feature-counts` | counts marked `<!-- feature-count: <kind> -->` (programs, REST routes, CLI subcommands, algorithms, ATT&CK techniques) |
| `check:metrics`, `check:ebpf-metric-slots` | every metric name and kernel counter slot a page names exists |
| `check:rest-routes`, `check:vendored-openapi` | routes named on a page exist; the vendored OpenAPI is the agent's |
| `check:request-bodies` | every JSON body a page sends (curl, `--json`, a request fence) is one its route's schema accepts |
| `check:config-keys` | every key the OSS and enterprise configuration loaders accept is printed under its struct by a page (dotted path, YAML block, or a reference table its headings or page tie to the struct), never counted by a bare word another block names |
| `check:env-vars` | every `EBPFSENTINEL_*` variable a page names is spelt in a non-Markdown file of a product tree (agent, enterprise, operator, console, the website's `get/install.sh`), or carries its reason in `scripts/env-vars.toml` |
| `check:feature-suites` | every page under `docs/features/` (and the few selling pages outside it the website matrix links) names in `scripts/feature-suites.toml` the suites behind it (OSS, enterprise, operator lanes, console server tests), each existing and holding a test that requests a route, reads a metric, runs a subcommand, sets a key or applies a kind the page names, or naming the one test that carries it (`<suite>#<test title>`, printed as `pinned:` for a reader; `--why` prints what each suite was matched on) |
| `check:cli-reference`, `check:cli-invocations` | every subcommand and every command written in a page parses |
| `check:grpc-reference`, `check:crd-reference`, `check:mitre-coverage`, `check:suricata-keywords`, `check:sigma-fields`, `check:intel-objects` | generated reference tables, `generate:*` rewrites them |
| `check:above-the-floor`, `check:kernel-matrices` | the capability table from the agent's `capabilities.json`, and the kernel floor wherever a matrix states one, held to the agent's `kernel_probe.rs` |
| `check:lockdown-programs` | the programs `lockdown=confidentiality` refuses on the agent and warden page, from the agent's `tests/integration/lockdown-programs.toml`, the list its lockdown suite runs |
| `check:cni-matrix`, `check:host-rule-limits`, `check:shipped-host-rules` | the CNI coexistence matrix and the host rule tables, generated from the sources |
| `check:enterprise-tiers` | the tier in each `features/enterprise/` edition header and the overview's `Lowest tier` column, from the website's `licence.generated.ts`; every licensed page has an overview row |
| `check:dashboard-screens` | every screen path the console's navigation model (`web/src/app/layout/nav-model.ts`) lists is named by a page under `docs/dashboard/`, and every console path those pages name sits at or under a listed one |
| `check:no-waf-claim`, `check:no-protection-claim` | the agent is never called a WAF, mass encryption is never sold as protection |
| `check:no-typographic-dash` | none of the four typographic dashes in any tracked file |
| `check:pinned-actions` | every third-party action a workflow names is pinned to a commit (`owner/repo@<sha> # vX.Y.Z`) |

The `lint` job runs lychee, markdownlint-cli2 and cspell over the pages, configured in
`.lychee.toml`, `.markdownlint-cli2.jsonc` and `cspell.json`; a word the tree uses and no
dictionary knows goes in `cspell-words.txt`. On a commit lychee checks the links inside the tree
only (`--offline`); remote sites are checked by `links.yml` every Monday and on demand, and a
failure there opens or updates one issue (`.github/actions/lane-issue`), closed by the next green
run. A `github.com/.../blob/...` link is checked on `raw.githubusercontent.com` (`remap` in
`.lychee.toml`), which answers 404 for a missing file and does not shed runners with a 503.

`check:rest-routes`, `check:config-keys`, `check:env-vars` and `check:feature-suites` are surface gates (meta `docs/COVERAGE.md`): what a page
does not name carries a line in `scripts/rest-routes.toml` / `scripts/config-keys.toml` / `scripts/env-vars.toml` / `scripts/feature-suites.toml` (`suites`, `reason`
or `gap`, the gap count equal to `gap_ceiling`), and each prints one summary line the meta runner
`scripts/audit-surfaces.sh` collects.
`check:dashboard-screens` prints the same line with no manifest: every screen is named by a page or it fails.

When a check fails, regenerate (`pnpm generate:<name>`) or fix the page; never edit a generated
table by hand and never loosen a checker to make a page pass.

## Writing rules

- A capability the kernel may refuse states its condition in the same paragraph as the claim:
  the BPF LSM needs `bpf` in `lsm=`, the page says what runs without it, and gives
  `ebpfsentinel-agent ebpf host-check` as the command that answers for the reader's host.
- A tutorial starts from the release asset (`ebpfsentinel-demo.tar.gz`, the tarballs, the chart
  from `ebpfsentinel-release`), never from a `git clone`; the clone is how a contributor builds.
- Self-serve: written contact is an exception path, never a step.
- No story or epic reference, no version other than what the release stamps.
- Licensed features name the licence feature that gates them and live under `features/enterprise/`.
- A limitation ("cannot", "without", "only if") cites a test or an upstream source; otherwise it is the agent's gap and the page says so, never that the other tool cannot. A claim about how a feature behaves without a socket, a mount or a privilege names the deployments it holds in (packages, compose, chart, operator) and is checked against `ebpfsentinel/tests/integration/host-paths.toml`.

## Commands

```bash
pnpm install
pnpm start                 # local preview
pnpm typecheck && pnpm build
pnpm run check:feature-counts   # any single check; CI runs them all with the siblings beside this tree
```
