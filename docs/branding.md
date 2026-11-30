# Branding and legacy identifiers

Rebrand completed 1 December 2026.

| | Use |
|---|---|
| Product name (full and short) | **Bharat UCO Exchange** |
| Academy | **Bharat UCO Academy** (Release B, not built yet) |
| Legal entity and platform operator | **COSMY Group**: the party that verifies businesses, charges commission, employs staff and signs gates |
| COSMY Group's internal aggregation unit | **COSMY Aggregation** (an entity name, CORP-01; unchanged) |
| Legacy product names (do not use in new text) | COSMY UCO Exchange, COSMY UCOEX, UCOEX |

## Rules for new text

- Say **Bharat UCO Exchange** for the product or platform: "published on Bharat UCO Exchange", "How Bharat UCO Exchange works", "Bharat UCO Exchange support".
- Say **COSMY Group** when the legal entity or operator acts or is responsible: "Verified by COSMY Group", "COSMY Group commission", "COSMY Group staff", "COSMY Group Compliance", "COSMY Group does not process, hold or verify these funds".
- Verification by COSMY Group is never described as a government licence or registry check.
- E-mails: the subject ends with `| Bharat UCO Exchange`, and the footer reads "Bharat UCO Exchange is operated by COSMY Group."
- Logo: the existing droplet mark, unchanged, with the wordmark **BHARAT / UCO EXCHANGE**. Components `BrandMark` and `BrandLogo` (`apps/web/src/components/icons.tsx`).

## Legacy technical identifiers (kept on purpose)

These keep the old name because changing them would break compatibility. They are not shown to users as branding.

| Identifier | Where | Why it stays |
|---|---|---|
| `@ucoex/api`, `@ucoex/web`, `@ucoex/shared`, `@ucoex/database` | Workspace package names, imports, `pnpm --filter`, CI | Internal; renaming touches every import, the lockfile and CI for no user benefit |
| `ucoex`, `ucoex_test`, `ucoex_owner`, `ucoex_app`; `ucoex_apply_grants()`, `ucoex_append_only_tables` | Database names, roles and functions; applied migrations | Persisted and referenced by applied migrations, which must not change |
| `ucoex-local`, `ucoex-test` | Storage bucket prefixes (`S3_BUCKET_PREFIX` default) | Existing objects live in these buckets; a new prefix would orphan stored files |
| `ucoex-pg`, `ucoex-s3`, compose project `ucoex-local`, local storage key `ucoex_local` | Local Docker volumes and the dev-only storage credential | Renaming would detach developers' local data |
| `ucoex_rt`, `ucoex_csrf` | Refresh and CSRF cookies | Renaming signs everyone out and breaks CSRF checks during a rollout |
| `ucoex.org`, `ucoex.signup_type` | Browser storage keys | Renaming loses each user's selected organization and sign-up choice |
| `ucoex-api` / `ucoex` | Access-token issuer and audience | Renaming invalidates every live access token at deploy |
| `ucoex:*` | Internal NestJS metadata keys | Not visible anywhere |
| `UCOEX_ALLOW_UNSUPPORTED_NODE` | Test diagnostics environment variable | Referenced by documentation and reports |
| `isCosmyInternalUnit` / `is_cosmy_internal_unit`, org type `operator` | Database column and API field | Persisted; refers to COSMY Group's own units, which is correct |
| `COSMY_AGG_SEPARATION`, `cosmy-drop` | Gate item code, SVG gradient id | Codes stored with sign-offs, and an internal id |
| `MAIL_FROM` default `no-reply@bharatucoex.local` | Local development only | Updated; real senders come from configuration |

If any of these is renamed later, do it as a planned migration with a compatibility period: dual-read cookies and keys, accept both token audiences, copy bucket objects.

## Documents deliberately not rebranded

- `docs/spec/cosmy-master-plan-v3.2.md` and earlier versions (the approved canonical specification), and the planning registers and reports. They are governance records, and some are protected.
- Applied database migrations: immutable, including seed text such as "pending formal COSMY approval".
- Code comments that refer to the "COSMY reference" design screens.
