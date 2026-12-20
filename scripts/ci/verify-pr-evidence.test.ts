import { describe, expect, test } from "vitest";
import { validateDiffStandards, validatePrBody, validateTestReport } from "./verify-pr-evidence.mjs";

const VALID_PR_BODY = `
## Issue and scope
Part of #7 (R22-F01). Adds real authenticated v2 guard and regression tests.

## Acceptance evidence
| Criterion | Expected | Code path | Test | Result |
| --- | --- | --- | --- | --- |
| Reject spoofed headers | 401 UNAUTHENTICATED | apps/web/modules/api/v2/fmgmake-auth.ts | fmgmake-auth.test.ts | Passed |

## Verification log
- Command: \`vitest run apps/web/modules/api/v2/fmgmake-auth.test.ts\`
- Before-fix negative test failed with 200 on spoofed headers; after fix rejected with 401.

## Risks and rollout
Two-way door; no destructive migrations.

## Required checklist
- [x] I read the whole issue, discussion, acceptance criteria and relevant architecture.
- [x] Every criterion has a working implementation and observable evidence.
- [x] I tested the real user path, negative cases, boundaries and recovery.
- [x] I added meaningful unit, integration, end-to-end and regression tests as applicable.
- [x] I checked permissions, compatibility, concurrency and performance risks.
- [x] I verified builds, static checks, dependencies, documentation and release behavior.
- [x] I reported actual commands, results, skips, limitations and rollback steps.
- [x] I inspected the final diff and preserved tests, assertions, thresholds and required checks.
`;

describe("FmgMake PR Evidence & Diff Policy Gate (Positive & Negative Proofs)", () => {
  test("accepts a complete, compliant PR description", () => {
    const result = validatePrBody(VALID_PR_BODY);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("rejects auto-closing master tracker #7 or #8 and recovers when changed to Part of", () => {
    const broken = VALID_PR_BODY.replace("Part of #7", "Closes #7");
    const bad = validatePrBody(broken);
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.includes("master tracker #7"))).toBe(true);

    const fixed = validatePrBody(broken.replace("Closes #7", "Part of #7"));
    expect(fixed.ok).toBe(true);
  });

  test("rejects incomplete PR body with unchecked checklist item or missing negative proof", () => {
    const unchecked = VALID_PR_BODY.replace("- [x] I inspected", "- [ ] I inspected");
    const res1 = validatePrBody(unchecked);
    expect(res1.ok).toBe(false);
    expect(res1.errors.some((e) => e.includes("unchecked item"))).toBe(true);

    const noNegative = VALID_PR_BODY.replace(
      "Before-fix negative test failed with 200 on spoofed headers; after fix rejected with 401.",
      "Everything looked fine."
    ).replace("Reject spoofed headers | 401 UNAUTHENTICATED", "Happy path | 200 OK");
    const res2 = validatePrBody(noNegative);
    expect(res2.ok).toBe(false);
    expect(res2.errors.some((e) => e.includes("negative-case"))).toBe(true);
  });

  test("rejects skipped tests, spoofable role headers, and continue-on-error in diffs", () => {
    const badDiff = [
      "+++ b/apps/web/app/api/v2/fmgmake/demo/handlers.ts",
      '+const roles = request.headers.get("x-actor-roles");',
      "+++ b/apps/web/app/api/v2/fmgmake/demo/route.test.ts",
      // Construct a real disabled call in the synthetic diff without disabling this suite.
      ["+it", 'skip("bypasses auth check", () => {});'].join("."),
      "+++ b/.github/workflows/custom.yml",
      "+      continue-on-error: true",
    ].join("\n");

    const bad = validateDiffStandards(badDiff);
    expect(bad.ok).toBe(false);
    expect(bad.errors).toHaveLength(3);
    expect(bad.errors).toContainEqual(expect.stringContaining("forbidden skipped or focused test"));

    const cleanDiff = [
      "+++ b/apps/web/app/api/v2/fmgmake/demo/handlers.ts",
      "+const auth = await authenticateFmgMakeRequest(request, { resolvePrincipal });",
      "+++ b/apps/web/app/api/v2/fmgmake/demo/route.test.ts",
      '+test("enforces auth check", () => { expect(response.status).toBe(401); });',
    ].join("\n");
    expect(validateDiffStandards(cleanDiff).ok).toBe(true);
  });

  test("rejects zero-test or skipped-test reports and accepts clean passing reports", () => {
    expect(validateTestReport({ numTotalTests: 0, numFailedTests: 0, numPendingTests: 0 }).ok).toBe(false);
    expect(validateTestReport({ numTotalTests: 12, numFailedTests: 0, numPendingTests: 1 }).ok).toBe(false);
    expect(validateTestReport({ numTotalTests: 12, numFailedTests: 1, numPendingTests: 0 }).ok).toBe(false);
    expect(validateTestReport({ numTotalTests: 12, numFailedTests: 0, numPendingTests: 0 }).ok).toBe(true);
  });
});
