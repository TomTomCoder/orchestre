# Project status — <project name>

Copy this file to `docs/etat-projet.md` at the root of the repository. The orchestre mod's « Projet » (project) tab
re-reads it whenever it changes (or every 10 seconds).

Summary in one or two lines: current goal, next deadline.

<!-- One entry per finished task, most recent at the bottom. 3 lines at most per entry.
     Exact header format: ## [YYYY-MM-DD] [agent] [status]
     Usual statuses: done, partial, failed. -->

## [2026-11-28] [api-builder] [done]
Done: /v1/orders endpoint and its tests (12 passing).
Still to do: pagination of lists.
Watch out: migration 0042 must be applied before deploying.

## [2026-11-28] [ui-sonnet] [partial]
Done: order screen, empty and error states.
Still to do: keyboard accessibility of the date picker.
Watch out: depends on migration 0042.
