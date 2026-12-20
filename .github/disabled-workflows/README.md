# Disabled workflows

These GitHub Actions workflows came from PureCutCNC and are switched off in
BilldCAM by moving them out of `.github/workflows/` (GitHub only runs files in
that folder).

They either publish to PureCutCNC's own website and download pages
(`deploy*.yml`, `manual-impact.yml`), manage PureCutCNC's issue backlog
(`backlog-hygiene.yml`, `flake-digest.yml`), or run nightly jobs that open
issues on failure (`*-nightly.yml`). BilldCAM does not have those sites or
that process yet.

To bring one back, adapt it to BilldCAM (repository names, secrets, download
URLs) and move it back into `.github/workflows/`.

The checks that run on every pull request (`pr-check.yml`,
`gcode-conformance.yml`, `qtplasmac-sim.yml`, `native-unit-tests-pr.yml`,
`fast-lane-guard.yml`) are still active.
