# Contributing to FmgMake

Read the [Mandatory Feature Implementation, Testing & Verification Guide](docs/agents/feature-verification.md) before starting any change. [Pinned issue #122](https://github.com/archivv-nptel/fmgmake/issues/122) carries the same requirements. They apply equally to people and AI agents.

1. Review [coding standards](CODING_STANDARDS.md), the complete issue and existing callers. Trace the real path from input through authorization to its observable effect. Record each acceptance criterion.
2. Demonstrate the bug or missing behavior with a failing control. Implement the complete path and verify success, boundary conditions, rejection, recovery, persistence and backwards compatibility. Keep regression tests.
3. Run the [baseline commands and applicable suites](docs/agents/feature-verification.md#required-baseline-for-every-feature-and-fix) sequentially on the current base. Include integration, browser, contract, dependency, security, race and resource checks that apply. Report actual results and limitations.
4. Complete the [PR checklist](.github/pull_request_template.md) with evidence for each criterion. Keep tracker issues open. Use a separate issue for standalone bugs and avoid posting sensitive details publicly.
5. Reviewers must independently check the issue, real-world behavior and final diff. Never merge with a missing gate, unresolved gap, disabled test or weakened assertion. A passing run alone cannot establish completeness.

See the [verification audit](docs/agents/verification-audit.md) for the failure history, controls and remaining review obligations.
