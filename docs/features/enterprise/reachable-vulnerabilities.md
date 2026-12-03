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
agreement reads the same counts across the tenants its session serves.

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

### Choosing the scanner

The console keeps a database for each scanner `scanners` lists, `trivy`,
`grype` or both. Its `scan.default_scanner` is the scanner every tenant's
scheduled scans run with. A tenant administrator (or the platform
administrator) may choose the tenant's own among the scanners the console
keeps, or give the choice back to the default; a choice whose database the
console no longer keeps falls back to the default. Every reader of the tenant
sees which scanner runs and on what schedule:

```bash
curl https://dashboard.example.org/api/v1/acme/vulnerability-scans
curl -X PUT -H 'Content-Type: application/json' \
  --data-binary '{"scanner":"grype"}' \
  https://dashboard.example.org/api/v1/acme/vulnerability-scans/scanner
```

Trivy and Grype read the same bill of materials and may still disagree on a
package: each has its own matching rules and its own database. Changing the
scanner writes reports under the new scanner's names at the next pass and
leaves the old scanner's reports on the agent, where
`DELETE /api/v1/flows/reachability/scanner-reports?name=` forgets them.

### Scanning now and on a schedule

With `scan.interval_seconds` (an hour to a week, a day in the shipped example)
the replica holding the lease scans every agent of every tenant on that
interval. Leave it out and the console scans only when asked. An administrator
scans one agent now with:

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
the catalogue lists, and those rank first within their standing, never above
it: a flaw exploited somewhere on a package no process maps stays below one
the internet reaches. CISA publishes no signature or digest for the file, so
TLS to `www.cisa.gov` is all that vouches for it, and a file that does not read
whole as CISA writes it is refused and the one in use kept. When the catalogue
changes, the scheduled scan runs again at once so the ranking follows. The
catalogue is a list of flaws exploited somewhere, not an observation of this
host. FIRST's exploit prediction score (EPSS) is not used.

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
  GitLab Advisories Community (MIT) and the NVD (public domain). This product
  uses the NVD API but is not endorsed or certified by the NVD. Trivy's
  separate Java database is not offered.
- **Grype's vulnerability database** is built by Anchore's Apache-2.0 tooling
  from the same family of public feeds, each under its publisher's terms.
  Grype's database also carries exploit prediction scores; the console reads
  nothing from that table.
- Neither Aqua nor Anchore states a licence for its database as a whole: each
  feed keeps the terms its publisher gives it, and the console fetches the
  database onto your deployment rather than distributing it.
- **CISA Known Exploited Vulnerabilities**: CC0 1.0.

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
