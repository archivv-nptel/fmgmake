# Mandatory Feature Implementation, Testing & Verification Guide

> **Standing Governance Issue (Keep Open & Pinned)** — Synchronized with [`docs/engineering/verification.md`](../docs/engineering/verification.md).

Every human and AI contributor working on `archivv-nptel/fmgmake` must satisfy this standard before marking any PR Ready for Review:

1. **4-Layer Vertical Completion:** Ship real Prisma models/migrations (no volatile in-memory `Map` stores), real cryptography (`HMAC-SHA256` / `AES-256-GCM` / JWKS — never FNV-1a for security seals), authenticated Next.js routes via `apps/web/modules/api/v2/fmgmake-auth.ts` (never trusting raw `x-tenant-id`/`x-actor-roles`/`x-actor-permissions` headers), and real React UI + integration tests.
2. **Master Tracker Safety:** Never write `Closes #7` or `Closes #8` in PRs or commits. Always use `Part of #7 (R22-FXX)` or `Part of #8 (R22-FXX)`.
3. **Mandatory Verification Commands:**
   - `node scripts/check-workflows.mjs && node scripts/check-catalog.mjs && node scripts/check-adr-numbers.mjs && node scripts/check-local-refs.mjs`
   - `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:root && pnpm test`
   - `node scripts/ci/verify-pr-evidence.mjs --pr-body <file> --diff <file> --test-report <file>`
4. **PR Evidence Standard:** Complete all sections of `.github/pull_request_template.md`, including an Acceptance Evidence table, before-fix/negative-case proof, exact commands/results, and all 8 checked items. Keep incomplete PRs in Draft.
5. **Required Checks:** `FmgMake Policy` and `FmgMake Verification Gate` must both pass on the latest commit SHA before merge.
