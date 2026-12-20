# CI, Policy & Branch Protection Controls

## 1. Automated Controls (In Repository)

| Control                             | File                                                                                    | Purpose                                                                                                                                                                                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FmgMake Policy**                  | `.github/workflows/fmgmake-verification-gate.yml` (`fmgmake-policy`)                    | Runs on read-only `pull_request` + `push` to `main`. Enforces `check-workflows.mjs`, `check-catalog.mjs`, `check-adr-numbers.mjs`, `check-local-refs.mjs`, and `scripts/ci/verify-pr-evidence.mjs` on PR body + diff.                                                            |
| **FmgMake Verification Gate**       | `.github/workflows/fmgmake-verification-gate.yml` (`fmgmake-verification-gate`)         | Stable final required check (`if: always()`, fails if `fmgmake-policy` did not succeed). Executes policy & auth regression suites and validates JSON test reports (>0 tests, 0 failures, 0 skips).                                                                               |
| **PR Evidence & Diff Validator**    | `scripts/ci/verify-pr-evidence.mjs`                                                     | Rejects missing template sections, auto-close keywords on master trackers (`#7`/`#8`), unchecked checklist items, missing negative-case proof, `it.skip`/`it.only`, `TODO`/`FIXME`, `continue-on-error: true`, and spoofable `x-actor-roles`/`x-actor-permissions` header reads. |
| **Policy & Auth Regression Suites** | `scripts/ci/verify-pr-evidence.test.ts`, `apps/web/modules/api/v2/fmgmake-auth.test.ts` | Proves both positive acceptance and targeted rejection of bad PR bodies, bad diffs, bad test reports, spoofed headers, empty-role RBAC bypass, and cross-tenant access.                                                                                                          |
| **Sensitive Path Ownership**        | `CODEOWNERS`                                                                            | Requires owner review on `.github/workflows/`, `scripts/ci/`, `ci/`, `docs/engineering/`, `fmgmake-auth.ts`, `AGENTS.md`, and `CONTRIBUTING.md`.                                                                                                                                 |

## 2. Host-Side Activation (Requires Repository Admin `GITHUB_TOKEN`)

Because this sandbox does not hold a GitHub admin token, host-side ruleset activation and standing-issue pinning are **inactive / unverified on GitHub** until an administrator runs:

```bash
# 1. Install and verify active main branch ruleset
./ci/protect-main.sh archivv-nptel/fmgmake ci/main-rules.json

# 2. Create/update and pin the standing guide issue
./ci/install-standing-guide.sh archivv-nptel/fmgmake ci/standing-guide-issue.md
```
