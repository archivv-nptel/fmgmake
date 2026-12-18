<!-- Follow #122 and docs/agents/feature-verification.md. Never use a closing keyword for #7 or #8. -->

## What & why

Issue and feature ID:
Before:
After:
Entry point and durable effect:

## Verification evidence

<!-- One row per issue criterion. Give a test path, an exact rerun command, counts and the observed result. -->
<!-- Show the real failing control before the fix or with the critical decision inverted locally. -->

| Criterion | Path and behavior | Command | Observed result | Failing control |
| --- | --- | --- | --- | --- |
| AC-1 | | | | |

Sanitized logs or excerpts:
Real-world verification:
Inapplicable checks and reasons:

## Merge risk

Compatibility, migrations, environment and license impact:
Security, data isolation and injection risks:
Rollout and rollback:
Open gaps:

## Mandatory checklist

- [ ] I mapped every acceptance criterion to an implementation and evidence.
- [ ] I exercised the real entry point and checked the result and side effects.
- [ ] I reproduced the defect or ran a failing control and retained regression coverage.
- [ ] I ran the baseline and applicable integration, browser, contract and security tests.
- [ ] I checked edge cases, concurrency, resource budgets and compatibility where applicable.
- [ ] I verified docs, generated files and the final diff without weakening checks.
