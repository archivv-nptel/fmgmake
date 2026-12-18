# Incident & Root-Cause Review (December 2026 Audit)

This durable record documents concrete defects uncovered during the exhaustive read-only audit of `archivv-nptel/fmgmake` (`main` at `a4daeea`, 2 open master issues `#7`–`#8`, 80 open PRs `#9`, `#43`–`#121`), why earlier reviews and CI missed them, and the permanent controls now added.

## INC-01: 22-PR Shared-File Merge-Conflict Cluster (`#9`, `#52`–`#72`)

- **Symptom:** All 22 PRs individually merged cleanly against `main`, yet 21 of 22 had unique blobs for `.dockerignore`, and all 22 had unique blobs for `apps/web/tsconfig.json` and `apps/web/tsconfig.typecheck.json`, guaranteeing immediate merge conflicts after the first merge. All 22 also carried identical unrelated edits to `apps/web/modules/ee/workflows/lib/runner/process-workflow-run-job.render-parity.integration.test.ts:348` and `charts/formbricks/tests/fixtures/envoy-full-stack.yaml:14-16`.
- **Why CI/Review Missed It:** Per-PR checks only tested each branch against `main` in isolation, never flagging cross-PR shared-config divergence or scope creep.
- **Permanent Prevention:** Shared config updates are consolidated into a single foundation PR, and `CODEOWNERS` protects CI/config/auth paths.

## INC-02: Systemic 0/80 Persistence, Auth Middleware & UI Gap

- **Symptom:** 0/80 PRs added Prisma schema models (100% used volatile in-memory `Map` stores), 0/80 wired Formbricks session/API-key auth middleware (100% trusted raw `x-tenant-id`/`x-actor-id`/`x-actor-roles` headers), and 0/80 shipped React `.tsx` UI components.
- **Why Local Tests & CI Missed It:** Unit and route tests passed synthetic `x-tenant-id`/`x-actor-roles` headers directly to in-memory services, proving only self-contained mock behavior.
- **Permanent Prevention:** Added `apps/web/modules/api/v2/fmgmake-auth.ts` (fail-closed credential guard) with regression suite `fmgmake-auth.test.ts`, plus `scripts/ci/verify-pr-evidence.mjs` which rejects raw `x-actor-roles`/`x-actor-permissions` header trust in `apps/web/app/api/v2/fmgmake/**/handlers.ts`.

## INC-03: Critical Security & Logic Defects in Audited PRs

- **PR #81 (`core/platform-integration/service.ts:121-217`):** `parseOidcTokenPayload` base64-decoded JWTs without verifying cryptographic signatures/`iss`/`aud` and accepted unsigned `meridian.oidc.<tenant>.<actor>` strings.
- **PR #78 (`enterprise/federation/service.ts:554-569`):** `getOverview` returned all tenants' `recentEvents` unfiltered and exposed listing metrics cross-tenant.
- **PR #76 (`ai/autonomous-v2/service.ts:255-267`):** `assertWritePermission` returned early when `actor.roles.length === 0`, allowing empty-role RBAC bypass.
- **PR #85 (`handlers.ts:78-90`):** Trusted raw `x-actor-permissions` header directly, enabling trivial privilege escalation.
- **PR #51 (`ai/router/service.ts:480-488`):** `deleteTrace` decremented `tokensUsed`, allowing tenants to bypass token budgets via `DELETE`.
- **PR #49 (`core/webhook/service.ts:222,249,256`):** Returned plaintext `signingSecret` in API responses.
- **PRs #44, #49, #50, #78, #87:** Global `setDegradedMode` / `setR33Health` singleton flags allowed one tenant to trigger cross-tenant DoS.
- **Permanent Prevention:** `fmgmake-auth.test.ts` permanently guards against empty-role RBAC bypass, spoofed identity/role headers, and cross-tenant header/parameter mismatches.

## INC-04: Non-Cryptographic FNV-1a Seals & `crypto.createHash` Vitest Hazard

- **Symptom:** 13+ PRs (`#46`–`#49`, `#75`, `#78`, `#80`, `#83`, `#85`, `#87`, `#109`, `#115`, `#116`) used non-cryptographic FNV-1a hashes for HMACs, eIDAS/ESIGN seals, or AES-labeled envelopes; PR `#9` (`schema.ts:267`) and PR `#59` (`repository.ts:45`) used `crypto.createHash`, which conflicts with `apps/web/vitestSetup.ts` mocks.
- **Permanent Prevention:** Documented in `docs/engineering/verification.md` and enforced via review checklist and acceptance evidence table.

## INC-05: Upstream `pull_request_target` Workflow `startup_failure`

- **Symptom:** Repo-level `pull_request_target` workflows (`Check PR`, `Pull Request Labeler`, `PR Label Sync`) failed with `startup_failure`, leaving 80 PRs without an active required policy or verification gate.
- **Permanent Prevention:** Added read-only `pull_request` workflow `.github/workflows/fmgmake-verification-gate.yml` with `step-security/harden-runner` and explicit least-privilege permissions, plus `ci/main-rules.json` and `ci/protect-main.sh` to enforce `FmgMake Policy` and `FmgMake Verification Gate` on `main`.
