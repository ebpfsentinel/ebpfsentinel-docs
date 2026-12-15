# ebpfsentinel-docs

The user documentation of eBPFsentinel: the open-source agent, the enterprise
layer, the Kubernetes operator and the customer portal. It is a
[Docusaurus](https://docusaurus.io/) site published at
<https://docs.ebpfsentinel.io>. This README is for people changing the pages;
readers start at the site.

## Working on the site

```bash
pnpm install
pnpm start        # local preview with live reload
pnpm typecheck
pnpm build        # the static site, as CI builds it
```

Pages live under `docs/`, one folder per section. Every page is listed in
`sidebars.ts`; a page missing there is a page nobody finds.

## Checks

The pages describe code that lives in other repositories, so every fact that
can drift is generated from that code or checked against it. The scripts in
`scripts/` expect the sibling repositories (`ebpfsentinel`,
`ebpfsentinel-enterprise`, `ebpfsentinel-operator`, `ebpfsentinel-dashboard`,
`ebpfsentinel-website`, `ebpfsentinel-release`) checked out beside this one,
which is how CI runs them. The table lists every `check:*` script of
`package.json`; `CLAUDE.md` holds the same list with what each one reads.

```bash
pnpm run check:feature-counts   # any single check
```

| Check | Holds |
|---|---|
| `check:feature-counts` | counts marked `<!-- feature-count: <kind> -->` |
| `check:metrics`, `check:ebpf-metric-slots` | metric names and kernel counter slots exist |
| `check:rest-routes`, `check:vendored-openapi`, `check:request-bodies` | routes, the vendored OpenAPI document and JSON bodies match the agent |
| `check:route-commands` | the enterprise command named beside each route exists and calls it |
| `check:config-keys` | every configuration key the loaders accept is documented |
| `check:env-vars` | every `EBPFSENTINEL_*` variable a page names exists in a product tree |
| `check:error-pages` | every code of the agent and enterprise error catalogues has its page under `docs/errors/`, listed by the index |
| `check:feature-suites` | every feature page names the test suites behind it |
| `check:cli-reference`, `check:cli-invocations` | every subcommand and command on a page parses |
| `check:grpc-reference`, `check:crd-reference`, `check:mitre-coverage`, `check:suricata-keywords`, `check:sigma-fields`, `check:intel-objects` | generated reference tables |
| `check:above-the-floor`, `check:kernel-matrices` | kernel capability tables and the kernel floor |
| `check:lockdown-programs`, `check:cni-matrix`, `check:host-rule-limits`, `check:shipped-host-rules` | tables generated from the agent's sources |
| `check:enterprise-tiers` | the tier of every licensed page, from the website's price table |
| `check:dashboard-screens` | every screen of the console's navigation is named by a page under `docs/dashboard/` |
| `check:licence-grace` | the licence grace window printed on the operator and licence pages equals the code's |
| `check:media-copy` | the clips in `static/media/` match the website's render manifest |
| `check:no-waf-claim`, `check:no-protection-claim`, `check:no-typographic-dash`, `check:no-planning-reference` | wording rules |
| `check:feature-editions` | every page under `docs/features/` opens with `> **Edition: ...**` under its title, OSS first outside `features/enterprise/` |
| `check:doc-versions` | every stable release in `ebpfsentinel-release/releases/` has its snapshot, newest first |
| `check:pinned-actions` | every third-party action a workflow names is pinned to a commit |

A generated table is rewritten with the matching `pnpm run generate:<name>`,
never edited by hand. When a check fails, fix the page or regenerate; do not
loosen the checker.

## Publishing and versions

`ci.yml` publishes `main` to <https://docs.ebpfsentinel.io> once every check
passes: its `deploy` job leases a credential from OpenBao (repository variable
`BAO_ADDR`, role `docs-deploy`), syncs `build/` to the bucket and purges the
Edge Services cache. Without `BAO_ADDR` the job fails rather than passing with
nothing published.

The site documents the release a reader installed. When a release manifest in
`ebpfsentinel-release/releases/` turns `stable`, check out the product trees at
the commits it names and freeze the pages:

```bash
npm run version:cut -- <release>
```

The script refuses unless `ebpfsentinel`, `ebpfsentinel-enterprise`,
`ebpfsentinel-operator` and `ebpfsentinel-dashboard` sit at the manifest's
refs, runs every check against them, then writes `versions.json`,
`versioned_docs/` and `versioned_sidebars/`; commit the three together. The
newest stable release is served at the root and `main` under `/next/`; before
the first one, the root serves `main`. `check:doc-versions` fails while a stable
release has no snapshot.

## Licence

The documentation, code samples included, is licensed under
[Creative Commons Attribution 4.0 International](LICENSE) (CC BY 4.0); the
build scripts of the site are under Apache-2.0. The
software it describes carries its own licences: the open-source agent is
AGPL-3.0, the enterprise layer, the operator and the console are proprietary.
