# Development Authorisation Record

| Field | Value |
|---|---|
| Date recorded | 10 Nov 2026 |
| Source | Instruction from the project owner (Ikram, COSMY Group) in the development session: "Official Development Start — Master Execution Command" |
| Statement | "Development Authorisation: GRANTED AND CONFIRMED BY COSMY MANAGEMENT (AS COMMUNICATED BY THE PROJECT OWNER)." The owner directs that required development decisions and approvals be treated as confirmed for the purpose of development |
| Evidence type | **Project-owner attestation.** No signed G0 pack, CORP-02 policy, CORP-03 role list, CORP-04 provider verification or team confirmation is attached |
| Recorded by | Development agent (Claude) |

## What this attestation is used for

| Activity | Gate | Allowed now? | Basis |
|---|---|---|---|
| Repository, scaffolding, code, migrations, local environment, CI, automated tests | G0 | **Yes** | Project-owner attestation of COSMY authorisation. Recorded as an **attestation**, not as signed evidence |
| Using the RECOMMENDED values in `decision-register.md` as build configuration | G0 | **Yes**, as configurable settings | Every value stays a versioned setting, so a later formal decision changes data, not code |
| Cloud infrastructure (staging or production) | G0 (CORP-04 verification) | **No** | No provider has been selected or verified. Code stays provider-neutral; local Docker only |
| Real participant data in any environment | G1 | **No** | G1-L privacy notice, B20, B22 and the hosting contract have no evidence |
| Release A production go-live, real participant onboarding | G2 | **No** | Counsel, CA, CORP-01 and named-staff evidence absent |
| Release B, live payments | G3 | **No** | Merchant activation and G3 evidence absent |

## Outstanding formal evidence (to attach when available)

1. Signed G0 sign-off pack (`g0-signoff-pack.md`, Parts A, B, D, E).
2. CORP-02 conflict-of-interest policy draft.
3. CORP-03 decision owner and role holders.
4. CORP-04 two-provider evaluation and selection.
5. Team confirmation (B16).

No signature, policy, provider answer, legal opinion or CA confirmation has been created on COSMY's behalf.
