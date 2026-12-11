# Family fork of Immich

This repo is a fork of [immich-app/immich](https://github.com/immich-app/immich) (branch `family`, based on tag v3.4.2, remote `upstream`). It turns Immich into one shared family photo library: every member sees the same photos, people and albums, with invite links and a family tree built on face-recognition people.

If an `internal/` folder exists, it is the maintainers' private planning repo. Read `internal/project-log/current.md`, `internal/project-log/glossary.md` and `internal/docs/` first, every session. Never copy anything from `internal/` into this public repo.

## Rules
- Never touch a production server, its database or its photo folders. Work only with local copies.
- This fork is family-first (owner decision 2026-12-11): one server is one family, and the product is built for that, not kept compatible with stock Immich's per-user model. Change upstream files where the family design needs it, and list every upstream file you change in `family/upstream-touches.md` with the reason. Fork-only code still goes in `server/src/family/` and `web/src/lib/family/`, with its own migrations. Merge upstream only for features that fit the family design, ML models and security fixes, and expect conflicts in the files that file lists.
- Public fork docs live in `family/`.
- The Flutter app, upstream's docs site, the command-line uploader and Immich's release tooling were removed; `family/REMOVED_UPSTREAM` lists them. Don't bring them back. The fork's iPhone app is a separate repo.
- AGPL-3.0: keep license headers. No telemetry, no new third-party services. Secrets only in env files, never in the repo.
- Commits: small and clear. Do not add any additional authors; only the owner is attributed.
