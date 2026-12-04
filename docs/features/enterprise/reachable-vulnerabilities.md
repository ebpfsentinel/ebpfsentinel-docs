# Reachable Vulnerabilities

> **Edition: Professional and above** | licence feature `fleet-management`

## What it answers

Which of the findings a vulnerability scanner listed name a package this host
runs, listens with and lets the outside reach. The scanner is one the console
runs for you, Trivy or Grype against databases kept on the console's own
deployment (see [Scanning from the console](#scanning-from-the-console)), or
your own, its report handed to the agent. Either way the report, CycloneDX,
SPDX, Trivy, Grype or Harbor JSON, lands on the agent; each finding is joined
with the packages the agent read installed on the host, and each joined
installation is given six facts read off the host at the moment the report is
asked for: whether a live process `runs` a program of the package, whether one
has it `mapped`, whether that process `listens`, whether its socket
`received_traffic`, whether it is `reachable_from_outside` through the packet
firewall, and whether the policy has it `blocked_by_policy`. Each fact is
`yes`, `no` or `not_read`, with the sentence naming what it was read off.

The findings are then put in order without a score. Each takes a standing, from
`exposed_and_used` down to `not_mapped`; within a standing, the flaws you state
are being exploited in the wild (listed in the CISA Known Exploited
Vulnerabilities catalogue, handed beside the report) come first, and each position carries
the reasons that placed it, so a report of a thousand findings shrinking to the dozen that
face outside can be defended line by line in a review. Every five minutes the
facts are read again and what moved, a library a new release now loads, a port
that opened, a policy that stopped blocking, is listed as drift. An evidence
pack for PCI DSS 4.0, NIS2, DORA and ISO/IEC 27001 separates what the scanner
asserted from what the agent observed.

The dashboard's **Vulnerabilities** screen counts the findings per standing for
every report the estate holds, and a provider reselling under the partner
agreement reads the same counts across the tenants its session serves. The
overview carries the screen's sentence as one of its lines, the exploited
flaws facing outside first, over the same reports and with the same figure
(see [The screen, the overview and the rollup](#the-screen-the-overview-and-the-rollup)).

## What it costs

A report is at most 64 MiB and 200,000 findings, kept on disk beside the
fleet's SBOMs and read again at start; findings past the cap and duplicates are
counted, never dropped silently, and a record that cannot become a finding is
listed with its reason. The facts are re-read for every held report every five
minutes, off the same package inventory and socket table the agent already
keeps, and at most 4,096 changes are kept per report.

## What it needs

- **A scanner.** The console's (below), or yours. The agent itself ships no
  vulnerability database and fetches no feed. Distributions backport fixes
  without moving the upstream version, so matching versions against an
  advisory feed is wrong in both directions unless the distribution trackers
  are read and refreshed daily, which is a scanner's whole job, left to the
  scanners' maintainers; the reasoning is in
  [Installed Packages](../installed-packages.md#why-there-is-no-vulnerability-database).
- **The package inventory**, which reads the `dpkg`, `rpm` and `apk`
  databases of the host and of every container on it, and the modules each
  running Go program says it was built from. A finding in an
  ecosystem the inventory does not read, npm or PyPI for instance, is listed as
  `ecosystem_not_read` rather than joined.
- **The socket hooks**, for the four socket facts. Where they are not attached
  those facts are `not_read`, never `no`, and the finding ranks above what is
  known to be quiet.
- No kernel condition beyond the 6.18 floor.

## Scanning from the console

The dashboard carries two scanners, [Trivy](https://github.com/aquasecurity/trivy)
and [Grype](https://github.com/anchore/grype), and keeps their databases on its
own deployment, so an estate with no scanner of its own gets the ranking above
without installing one, and no node downloads an advisory feed. For each
package root an agent reports (the host, each container, any other root) the
console reads the root's bill of materials from the agent, as
`GET /api/v1/surface/packages/{pid}/sbom` writes it (CycloneDX 1.6, every
package URL naming its distribution), runs the scanner on it offline against
the database it keeps, and hands the report back to the agent's import under
the name `<scanner>-<root>`: `trivy-host`, `grype-<container id>`,
`trivy-root-<pid>`, each replacing the previous one. A scanned report is
therefore read, joined, ranked, compared for drift and packed for the auditor
exactly as an imported one. Only agents whose licence carries
`fleet-management` take the report.

The block that turns it on is `vulnerability_scanning` in the dashboard's
configuration, every key in
[Dashboard configuration](../../configuration/dashboard.md#vulnerability_scanning-optional).
Without it the console keeps no database and scans nothing.

### What a chart install turns on

The Helm chart writes the block by default, as Harbor does with Trivy: the
console keeps Trivy's database on a volume of its own, fetched from Aqua's
publication every six hours, with CISA's catalogue of known exploited
vulnerabilities beside it, and scans every agent once a day with Trivy, the
scanner of every tenant that chose none. Every scan reads that local copy
offline: no scan calls a service outside the deployment, and no host's
package inventory leaves it. Grype is offered and stays off until it is
listed. The volume (10Gi on the cluster's default StorageClass,
ReadWriteMany for more than one replica), turning the scan off, the air gap
overlay and what an uninstall removes are on
[Dashboard on Kubernetes](../../operations/deployment/dashboard-kubernetes.md#vulnerability-scanning).
The example configuration the dashboard ships, `config/examples/dashboard.yaml`,
holds the same block.

### Choosing the scanner

The console keeps a database for each scanner `scanners` lists: `trivy`
alone unless the list says otherwise, `grype` only where it is listed. Its
`scan.default_scanner` is the scanner of every tenant that chose none, with
or without a schedule: without one it still names the scanner the tenant's
settings show, so a schedule added later changes no tenant's settings. A
tenant administrator (or the platform administrator) may choose the tenant's
own among the scanners the console keeps, or give the choice back to the
default; a choice whose database the console no longer keeps falls back to
the default. Every reader of the tenant sees which scanner runs and on what
schedule:

```bash
curl https://dashboard.example.org/api/v1/acme/vulnerability-scans
curl -X PUT -H 'Content-Type: application/json' \
  --data-binary '{"scanner":"grype"}' \
  https://dashboard.example.org/api/v1/acme/vulnerability-scans/scanner
```

Trivy and Grype read the same bill of materials and may still disagree on a
package: each has its own matching rules and its own database. Changing the
scanner writes reports under the new scanner's names at the next pass and
leaves the old scanner's reports on the agent.

### Reports from a previous scanner

The **Vulnerabilities** screen lists each report with the tool that wrote it
and its state. A report the console wrote (`<scanner>-<root>`) whose scanner
is no longer the tenant's, about a root of the same agent the current scanner
has also reported on, is marked **previous scanner** and left out of every
figure: the verdict and the counts read one report per root, the current
scanner's, so a root is never counted twice under two databases. A root the
current scanner has not reached yet keeps its old report counted, since it is
still the only reading of that root, and a report you handed over yourself is
never marked, since its name says no root. Where the tenant's scanner cannot
be read nothing is set aside: counting a root twice costs less than hiding
one.

A previous-scanner report stays on the agent until someone takes it back.
With the permission `PushAgentConfig` each row of the table has a delete
action, and one action, confirmed first, deletes every previous-scanner
report of the tenant. Each deletion is its own request, recorded on the
audit trail under the person's name with the report and the agent it named
(`each_scanner_report_taken_back_is_its_own_audit_line` in the dashboard's
`crates/dashboard-server/src/auth/e2e_test.rs`); a host that does not answer
is counted as failed and its report kept. The screen calls the agent's own
`DELETE /api/v1/flows/reachability/scanner-reports?name=` through the
console.

### Scanning now and on a schedule

With `scan.interval_seconds` (an hour to a week, a day in the shipped example
and in the chart) the replica holding the lease scans every agent of every
tenant on that interval. Leave it out and the console scans when asked, and
when a database changes (below). An administrator scans one agent now with:

```bash
curl -X POST \
  https://dashboard.example.org/api/v1/acme/vulnerability-scans/trivy/<agent id>
```

The answer names the database the scan read (the SHA-256 of its archive) and,
per root, whether the agent took the report. One scan runs at a time per
agent: a second request for the same agent is refused at once with 409, never
queued. A scan is also refused with 409 when no database is installed for its
scanner, when the agent reports no root to scan, or when the block is absent;
with 404 for a scanner the console does not keep or an agent it does not know;
with 429 when the console already runs `scan.max_concurrent` scans; with 502
when the agent cannot be read or refuses the report; with 504 when a run
passes `scan.timeout_seconds`, in which case no further root of that agent is
started. Each run is bounded in wall time and in threads
(`scan.threads_per_scan`, the scanner's `GOMAXPROCS`), because the scanners
share the console's CPU with every tenant; that is also why scanning now and
replacing a database are the platform administrator's, or the tenant
administrator's on a console serving that one tenant alone.

### The databases and their age

Online, the console fetches each database from its publisher on its own
interval: Trivy's from `ghcr.io/aquasecurity/trivy-db:2` (rebuilt by Aqua
every six hours), Grype's from `grype.anchore.io` (rebuilt once a day). The
archive is checked against the digest its publisher's index states before it
replaces the one in use, a scan already reading the old one keeps it, and the
replica holding the lease downloads for every replica, all of which mount the
same `db_dir`. Each database is answered with its build time, its age counted
from that build and whether it is past its `stale_after_hours` (72 hours
unless written otherwise):

```bash
curl https://dashboard.example.org/api/v1/acme/vulnerability-databases
```

A clean scan against an old database is not clean: a database the console
could not refresh keeps being used, and its age says so.

### A newer database rescans the hosts

A database is fetched whether or not a scan schedule is configured, and a
newer one re-reads the hosts it bears on, schedule or not. Every ten minutes
the replica holding the lease compares each database in use with the one it
saw last, fetched or uploaded alike. A new scanner database rescans every
agent holding a `<scanner>-<root>` report of that scanner; a new catalogue
rescans every agent holding a report of the console's from either scanner,
so the ranking follows. Each rescan runs with the scanner that made the
report, within `scan.max_concurrent`, and leaves alone a report written since
the database arrived. It is recorded on the audit trail under the console's
own account, naming the database that asked for it.

### An air-gapped console

Set `online: false` and the console downloads nothing; a database then arrives
as an upload. On a machine that reaches the publisher, build a bundle, an
uncompressed tar holding the publisher's index and the archive it names:

```bash
# Trivy
oras manifest fetch ghcr.io/aquasecurity/trivy-db:2 > manifest.json
oras blob fetch --output db.tar.gz \
  ghcr.io/aquasecurity/trivy-db@<the layer digest in manifest.json>
tar -cf trivy-bundle.tar manifest.json db.tar.gz

# Grype
curl -fsSLo latest.json https://grype.anchore.io/databases/v6/latest.json
curl -fsSLO https://grype.anchore.io/databases/v6/<the path in latest.json>
tar -cf grype-bundle.tar latest.json <the archive's file name>
```

then carry it across and upload it with an administrator's session:

```bash
curl -X PUT --data-binary @trivy-bundle.tar \
  https://dashboard.example.org/api/v1/acme/vulnerability-databases/trivy
```

The upload is checked against the digest its own index states and refused
whole (422) when it does not match, or 413 past `max_archive_bytes`; the
database in use is untouched either way. The upload is audited, and its age
is read off the build time its index states, not off the day it was carried in.

### Exploited in the wild first

Beside the scanners' databases the console keeps CISA's
[Known Exploited Vulnerabilities](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)
catalogue, whatever `scanners` says, fetched every six hours from the file
CISA publishes, or uploaded as is in an air gap:

```bash
curl -fsSLO https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json
curl -X PUT --data-binary @known_exploited_vulnerabilities.json \
  https://dashboard.example.org/api/v1/acme/vulnerability-databases/kev
```

Each scan hands the agent, with the report, the identifiers of its findings
the catalogue lists, matched on each finding's own identifier and on every
alias its scanner gives it (below), in the catalogue's spelling. Those rank
first within their standing, never above it: a flaw exploited somewhere on a package no process maps stays below one
the internet reaches. CISA publishes no signature or digest for the file, so
TLS to `www.cisa.gov` is all that vouches for it, and a file that does not read
whole as CISA writes it is refused and the one in use kept. When the catalogue
changes, every host holding a report of the console's is scanned again (see
[A newer database rescans the hosts](#a-newer-database-rescans-the-hosts)). The
catalogue is a list of flaws exploited somewhere, not an observation of this
host. FIRST's exploit prediction score (EPSS) is not used.

### Every identifier of a finding

A scanner often files a flaw under one identifier and relates others to it:
Grype files many open-source flaws under their GHSA and gives the CVE in
`relatedVulnerabilities`, Trivy files them under the CVE and gives the GHSA
in `VendorIDs`. The agent keeps those as the finding's `aliases`, and the
findings table shows them in an **Also known as** column beside the
identifier, so an auditor finds the flaw under whichever identifier their
own tracker uses. CISA's catalogue names CVEs, so a flaw filed under its
GHSA is stated exploited through its CVE alias, on the console when it
builds the list handed with the report and on the agent when it ranks. The
finding then carries `exploited_as`, the identifiers the list named as the
report spells them, and the screen reads **Exploited as** with them.

| Format | Where the aliases are read |
|--------|----------------------------|
| Trivy JSON | `VendorIDs` of each vulnerability |
| Grype JSON | `relatedVulnerabilities[].id` of each match |
| CycloneDX | `vulnerabilities[].references[].id`, a reference naming the finding itself left out |
| SPDX 2 | none |
| Harbor | none |

The console's own scans write Trivy's and Grype's native JSON, so both
carry aliases. A CycloneDX document carries them only where its writer
lists another source in `references`: Trivy writes no reference and Grype
names the finding itself, so a CycloneDX report from either carries none
(`cyclonedx_references_naming_the_finding_itself_are_no_alias`, beside
`grype_files_a_flaw_under_its_ghsa_and_gives_the_cve_as_related` and
`trivy_files_a_flaw_under_its_cve_and_gives_the_ghsa_as_a_vendor_id`, in the
enterprise agent's `crates/enterprise-domain/src/vulnerability/import.rs`,
read from reports the real tools wrote with the fixtures'
`generate-real.sh`). An SPDX 2 document lists each advisory as one
`SECURITY` reference of the package, a locator and nothing else, and
relates no advisory to another
([SPDX 2.3, external repository identifiers](https://spdx.github.io/spdx-spec/v2.3/external-repository-identifiers/)),
so a CVE and its GHSA listed both are two findings. Harbor's vulnerability
item names its flaw by `id`, and its `links` are pages about the flaw: the
agent reads no identifier out of a page address, so a Harbor report carries
no alias. That one is our gap. The aliases of a finding are sorted, each
kept once whatever its case, never the identifier itself, and at most 32.

### The screen, the overview and the rollup

The report open on the **Vulnerabilities** screen says where its findings
came from: for a report of the console's, the scanner that wrote it and the
database it read, with its schema and the date it was built, or that it was
read against an earlier edition when the database was replaced since; for a
report you handed over, the tool it names, which read its own database.

The overview's line for the screen reads the same reports as the screen, one
per root (the tenant's current scanner's, as above), and says the same
sentence over the same figure: the flaws facing outside that are being
exploited first, then the critical ones facing outside, then the high ones,
then the critical ones reachable from inside or not placed. When whether a
flaw is exploited cannot be told, because the console holds no catalogue or
an agent holding a counted report is too old to state it, the exploited
figure says so rather than reading nought; with nothing critical or high
facing outside the line stays good: an answer nobody could give is not
counted as a flaw.

The provider's view across tenants (`/vulnerabilities/tenants`) counts, for
each root of each agent, the latest scan of the console's, whichever scanner
wrote it; it does not read each tenant's scanner choice, which the tenant's
own screen weighs. A report handed over by hand always counts (`rolls a
tenant up on the latest scan of each root, whichever scanner wrote it` in
the dashboard's `web/src/app/contexts/traffic/domain/vulnerability.domain.spec.ts`).

### Keeping your own scanner

The console's scan is an offer, not a gate. An estate that scans in its CI or
keeps a scanner of its own goes on handing its reports to the agent, as
[Importing your scanner's report](fleet-management.md#importing-your-scanners-report)
describes, under names of its own; the two sit side by side on the agent and
read the same. To give your tool exactly what the console's scanners read,
export the inventory of a root in the scanners' formats, CycloneDX 1.6 or SPDX
2.3, with `ebpfsentinel-agent surface sbom <pid>` or
`GET /api/v1/surface/packages/{pid}/sbom` (see
[Installed Packages](../installed-packages.md#software-bill-of-materials)), and
pass the flaws your tool marks as exploited in `exploited` when you hand the
report back.

### Licences of what the console runs

The dashboard image carries the scanners' release binaries, each pinned and
verified at build against the signature its project publishes. The databases
are not in the image: the console fetches them, or you upload them, on your
deployment.

- **Trivy**: Apache-2.0, Aqua Security.
- **Grype**: Apache-2.0, Anchore. Grype's logo is CC BY 4.0 and is not used.
- **Trivy's vulnerability database** aggregates upstream feeds that keep their
  own terms, among them the
  [GitHub Advisory Database](https://github.com/github/advisory-database)
  (CC BY 4.0), [Red Hat's security data](https://access.redhat.com/security/data)
  (CC BY 4.0, credit Red Hat), the
  [Go vulnerability database](https://github.com/golang/vulndb) (BSD-3-Clause),
  GitLab Advisories Community (MIT) and the NVD (public domain). Trivy's
  separate Java database is not offered.
- **Grype's vulnerability database** is built by Anchore's Apache-2.0 tooling
  from the same family of public feeds, each under its publisher's terms.
  Grype's database also carries exploit prediction scores; the console reads
  nothing from that table.
- Neither Aqua nor Anchore states a licence for its database as a whole: each
  feed keeps the terms its publisher gives it, and the console fetches the
  database onto your deployment rather than distributing it.
- **CISA Known Exploited Vulnerabilities**: CC0 1.0.

The credit these terms ask is given where the findings are shown. Under the
reports, the **Vulnerabilities** screen carries a **Sources** note naming
the GitHub Advisory Database and Red Hat security data (CC BY 4.0, each
with its source and licence linked), the NVD with its notice, CISA's
catalogue, and the Trivy and Grype databases the deployment keeps (a
scanner's database is credited where the console keeps it or a report of
it is on the screen, both where that cannot be read). The NVD notice is
shown word for word, in English in every language of the console: "This
product uses data from the NVD API but is not endorsed or certified by the
NVD." The console never calls that API; Aqua and Anchore do, building the
databases it downloads. The list is one constant, `VULNERABILITY_SOURCES` in
the dashboard's
`web/src/app/contexts/traffic/domain/vulnerability-sources.domain.ts`.

## What it is not

- **Not a scanner of our own.** The console runs Trivy or Grype as their
  maintainers release them, against their publishers' databases; nothing here
  matches a version against an advisory. Severity and fixed version are the
  scanner's words, carried unchanged.
- **Not proof of exploitability.** A standing orders findings by what the host
  shows a way to; it never says a flaw can be exploited, and the screen says so
  above its counts. `exploited` is the list handed with the report, read from
  a catalogue of flaws exploited somewhere, not an observation of this host.
- **Not attribution to a library call.** A library mapped into a process is
  reached only through that process, and the report cannot tell which library
  made a call.

The full reference, every field, every reason and every route, is
[Importing your scanner's report](fleet-management.md#importing-your-scanners-report)
in Fleet Management.
