# Bharat UCO Exchange

B2B operating platform for used cooking oil (UCO) collection, aggregation, trading, and related operations.

**Legal entity:** COSMY Group  
**Product:** Bharat UCO Exchange  
**Legacy name:** COSMY UCO Exchange (UCOEX)

## Repository status

This repository is the new home for Bharat UCO Exchange. The repository was created separately from `cosmy-bos`; the latter is a distinct COSMY ERP/BOS codebase and is not copied here.

The previously reviewed UCOEX application source and M4 implementation commits are not present in the accessible GitHub repositories at initialisation. No application implementation is represented as migrated or complete. The application source migration is a blocking prerequisite for Increment 2 implementation.

## Architecture constraints

The authoritative product specification remains `cosmy-master-plan-v3.2.md` (3,063 lines, as previously recorded). It must be placed in `docs/spec/` from the exact committed source before implementation decisions are made.

Current architectural constraints recorded for continuity:

- Modular monolith.
- Next.js frontend, NestJS API, PostgreSQL 16.
- `pg-boss` for durable background jobs.
- Private object storage.
- Mumbai cloud region target; provider selection/verification remains an open decision.
- Organisation-level authorization; cross-organisation resource access must not disclose existence.
- Financial ledgers are append-only; corrections use reversals or superseding entries.
- Quantities use `NUMERIC(14,3)` kilograms; monetary amounts use integer paise.
- COSMY does not hold, route, escrow, or wallet buyer-seller UCO settlement funds.
- Separate financial flows: Academy gateway receipts, buyer-seller direct settlement, and COSMY commission.
- DealPass contact reveal requires both organisation owners to accept the same current version/hash.
- No automatic collection confirmation, reservation release, dispute decision, or rejection of late evidence.
- Versioned/effective-dated settings require maker-checker.
- G0–G3 release gates must not be bypassed.

These are continuity notes, not a substitute for the committed v3.2 specification. Any ambiguity must be checked against that source.

## Current delivery governance

- M4 Increment 1: reviewed, but not accepted.
- M4 Increment 2: development authorised by the product owner on 18 November 2026.
- Six-day delivery target: 24 November 2026.
- Acceptance findings and stability gates remain visible; deadline pressure does not waive security, financial integrity, or release gates.

## Required source migration

Before application changes begin:

1. Recover the exact repository/history containing the reviewed M4 commits `cddd262`, `9406588`, `ff5f5eb`, and `7447e5f`.
2. Verify commit ancestry, source tree, migration files, test files, and Increment 1 report.
3. Preserve source history where feasible; otherwise import a verified source snapshot with an explicit provenance record.
4. Never copy the unrelated COSMY ERP/BOS tree from `cosmy-bos` into this repository.

## Initial work areas

- `docs/spec/` — authoritative product specification and decision register.
- `docs/architecture/` — architecture decisions and system boundaries.
- `docs/governance/` — release gates, open decisions, acceptance findings.
- `planning/` — six-day execution plan, milestones, risks and evidence.
- `apps/`, `packages/`, `database/` — application source to be imported from the verified UCOEX source repository.

## Security

Do not commit secrets, production credentials, customer data, private keys, database dumps, or real participant evidence. Use synthetic fixtures and environment-variable templates.
