# Pull Request previews

The production site is built from `main`. Open PRs from branches in this
repository are published as separate static snapshots:

- Preview index: https://hb-studio-dev.github.io/satellite-sound/previews/
- PR #1: https://hb-studio-dev.github.io/satellite-sound/previews/pr-1/

Opening, updating, reopening or closing a same-repository PR rebuilds previews.
A regular production deployment also rebuilds them. Closed PRs are removed;
preview publication does not merge any PR's source into main.

Previews use their own index, scripts, config, vendor assets, FLAC files and
generated audio manifest. Orbital CSV data is copied from the current main
deployment to keep positions current. They share the Pages origin (and therefore
browser storage) with production. Only same-repository PRs are published; fork
PRs are excluded. Preview code is never executed by the privileged Actions
workflow. The build skips a preview if it contains unsafe entries or exceeds
the remaining 900 MiB total deployment budget.

If a preview does not appear immediately, check the **Satellite Sound - Update
and Deploy** workflow in Actions. The usual GitHub Pages deployment rules and
public visibility also apply to preview URLs.
