# Mandatory Feature Implementation, Testing & Verification Guide

This is the canonical engineering standard for `archivv-nptel/fmgmake`. Every contributor — human or AI — must follow this guide before marking a pull request ready for review.

## 1. Local Baseline & Verification Commands

Run all commands from the repository root (`pnpm@11.7.0`, Node 24/26):

```bash
# Locked dependency install
pnpm install --frozen-lockfile

# Repository policy & workflow hardening checks
node scripts/check-workflows.mjs
node scripts/check-catalog.mjs
node scripts/check-adr-numbers.mjs
node scripts/check-local-refs.mjs

# Formatting, type-aware lint, and typecheck
pnpm format:check
pnpm lint
pnpm typecheck

# Root & workspace test suites (must report >0 tests, 0 failures, 0 unauthorized skips)
pnpm test:root
pnpm test

# PR Evidence, Diff Standards & Test Report Policy Gate
node scripts/ci/verify-pr-evidence.mjs \
  --pr-body /tmp/pr-body.md \
  --diff /tmp/pr.diff \
  --test-report /tmp/report.json
```

## 2. 4-Layer Vertical Completion Standard (No Shallow Scaffolds)

A roadmap feature is **not complete** until all four vertical layers are implemented, wired, and verified:

1. **Persistence (Prisma / PostgreSQL):** Real models and migrations in `packages/database/schema.prisma`. Do not ship in-memory `Map` stores as production persistence.
2. **Domain Logic & Real Cryptography:** Real business logic using WebCrypto/Node `HMAC-SHA256`, `AES-256-GCM`, or verified OIDC JWKS. Never use non-cryptographic FNV-1a hashes for signatures, seals, or encryption.
3. **Authenticated API & Server-Side RBAC:** Every Next.js App Router route under `apps/web/app/api/v2/fmgmake/**` must authenticate requests through `apps/web/modules/api/v2/fmgmake-auth.ts` (backed by Formbricks API keys or NextAuth sessions). Never trust raw `x-tenant-id`, `x-actor-id`, `x-actor-roles`, or `x-actor-permissions` headers.
4. **UI, Integration & Regression Tests:** Real `.tsx` UI components wired into `apps/web` (where user-facing) plus unit, integration, and negative-case regression tests.

## 3. Issue & Tracker Rules

- **Never** use `Closes #7`, `Fixes #7`, `Closes #8`, or `Fixes #8` in PR bodies or commit messages. Issues `#7` and `#8` are master trackers — always use `Part of #7 (R22-FXX)` or `Part of #8 (R22-FXX)`.
- Keep PRs in **Draft** until every section of `.github/pull_request_template.md` is populated with real commands and observed outcomes.
- Never commit unrelated file changes (e.g., `.dockerignore`, `apps/web/tsconfig.json`, `envoy-full-stack.yaml`, or unrelated integration tests) into a feature branch; shared build/config updates belong in dedicated foundation PRs.

## 4. Mandatory Testing Proof

Every PR must demonstrate:

- **Positive path:** Observable assertion for each acceptance criterion.
- **Negative path / before-fix proof:** Concrete failing or `401`/`403`/`400` rejection case (e.g., anonymous request, spoofed header, cross-tenant IDOR, role downgrade, invalid input).
- **Zero hidden failures:** No `it.skip`/`test.skip`/`describe.skip`/`it.only`, no `continue-on-error: true` in required workflows, and no unresolved `TODO`/`FIXME` in added source lines.
