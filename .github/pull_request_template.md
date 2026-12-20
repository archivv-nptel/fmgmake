<!-- Title: Conventional Commits. Follow docs/engineering/verification.md before marking Ready for Review. -->
<!-- NEVER use Closes #7 or Closes #8 on master trackers; use "Part of #7" or "Part of #8". -->

## Issue and scope

- Linked issue / roadmap feature: `Part of #` (or `Fixes #` for standalone issues only)
- **Was:** _how it behaved before, one sentence_
- **Now:** _how it behaves after this PR, one sentence_
- **Out of scope:** _explicitly state anything deferred_

## Acceptance evidence

| Criterion | Expected | Code path | Test | Result |
| --- | --- | --- | --- | --- |
|  |  |  |  |  |

## Verification log

- Base / Head SHA & Runtime: _e.g. main (`a4daeea`) -> head, Node 24 / pnpm 11_
- Commands run: `pnpm lint`, `pnpm typecheck`, `pnpm test:root`, `vitest run ...`
- Before-fix / negative test result: _exact failing/401/403 assertion before fix, then passing result after fix_
- Evidence type & open gaps: _distinguish local, CI, manual, and simulated evidence; list any unrun checks_

## Risks and rollout

- [ ] This PR contains breaking changes
- [ ] Two-way door (revert undoes it) / One-way door (migrations or state changes)
- **Security, permissions & migrations:** _auth/RBAC, tenant isolation, Prisma migrations, rollback steps_

## Required checklist

- [ ] I read the whole issue, discussion, acceptance criteria and relevant architecture.
- [ ] Every criterion has a working implementation and observable evidence.
- [ ] I tested the real user path, negative cases, boundaries and recovery.
- [ ] I added meaningful unit, integration, end-to-end and regression tests as applicable.
- [ ] I checked permissions, compatibility, concurrency and performance risks.
- [ ] I verified builds, static checks, dependencies, documentation and release behavior.
- [ ] I reported actual commands, results, skips, limitations and rollback steps.
- [ ] I inspected the final diff and preserved tests, assertions, thresholds and required checks.
