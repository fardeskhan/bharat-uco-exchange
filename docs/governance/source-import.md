# Source import record: UCOEX into Bharat UCO Exchange

**Date:** 18 November 2026
**Method:** Git merge of two unrelated histories (`git merge --allow-unrelated-histories`). No commit was rewritten, squashed or re-authored. Every original commit keeps its hash, author, date and tree.

## What was merged

| Side | Branch / tip | Commits | Content |
|---|---|---|---|
| UCOEX working source | `feat/m0-foundation` at `7447e5f3365ca3d004ab34f7c7a04fa6f852c7da` | 13 (`48c43bc` … `7447e5f`) | 186 tracked files: `apps/`, `packages/`, `database/` (14 migration files), `infrastructure/`, `planning/`, specifications |
| Bharat UCO Exchange initial history | `main` at `2a998f463a2c1f773f59b086a68df22f778a5621` | 3 (`b7a8f0b`, `737027d`, `2a998f4`) | `README.md`, `docs/spec/cosmy-master-plan-v3.2.md` |

The UCOEX history contains the four reviewed M4 / security commits named in the initial README:

| Commit | Subject |
|---|---|
| `cddd262` | chore(security): least-privilege recovery-code grants; M4 plan |
| `9406588` | feat(m4): DealPass and commission schema with database controls |
| `ff5f5eb` | feat(m4): DealPass, quality and commission obligation lifecycles |
| `7447e5f` | feat(m4): commission rules, ledger posting and determinations |

Ancestry: `7447e5f` → `ff5f5eb` → `9406588` → `cddd262` → `ee3bc7d` → … → `48c43bc` (root). These are the exact commits whose files were delivered, hashed and reviewed in the M4 Increment 1 source review (11–18 November 2026).

## Conflicts and how they were resolved

- `README.md` (added on both sides): combined. The Bharat README's product name, architecture constraints, governance and security notes are kept; its "Repository status" section is updated to say the source is now imported; the UCOEX setup, test and database-role sections are kept unchanged.
- No other path overlapped.

## Specification copies

| Path | Origin | Blob | Lines | Note |
|---|---|---|---|---|
| `cosmy-master-plan-v3.2.md` | UCOEX `48c43bc` | `70d796afa03dca2c980ebc7a319d348ddd3ca902` (SHA-256 `ca57fc58adf3ddbb858ba0fc87734b0406a69452af5c4d9817a733bbf32fc747`) | 3,063 | The exact source reviewed. Cited by code comments and planning documents. |
| `docs/spec/cosmy-master-plan-v3.2.md` | Bharat `737027d`, edited in `2a998f4` | `7652129c9c2780cf347af0fd02c3c7971e81a227` | 3,062 | Identical text except that the final empty line is absent (`git diff` shows one deleted blank line at the end). |

Both copies are kept as they were. Neither was edited during the import. The root copy remains the reference for line citations in the review register.

## Checks performed before pushing

- Full-history scan (`git grep` over every commit) for private keys, GitHub/AWS/OpenAI-style tokens and Slack tokens: no match.
- Tracked environment files: only `.env.example`, which holds local-only placeholder values (`*_local_only`) and empty key fields.
- Target repository visibility checked: private.
- Local, uncommitted working-tree changes (two planning documents under review, `database/scripts/seed-dev-m2.js`, gitignored evidence logs under `planning/reports/evidence/`) were **not** included in the import.

## What this import does not change

- M4 Increment 1 remains **not accepted**. Its review findings are carried forward unchanged (see `planning/reports/m4-increment-2.md` and the open-issues register).
- No release gate (G0–G3) is affected. No cloud environment, real participant data or production configuration was introduced.
