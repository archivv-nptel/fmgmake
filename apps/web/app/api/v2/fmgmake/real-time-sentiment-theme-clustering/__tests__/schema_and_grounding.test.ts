import { describe, expect, test } from "vitest";
import { runDeterministicHeuristicInference } from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_adapter";
import {
  F04_DETERMINISTIC_FALLBACK_BUDGET_MS,
  OpenMlsDowngradeError,
  assertValidOpenMlsContext,
  calibrateConfidence,
  verifySourceSpan,
} from "../../../../../../../../core/real-time/real_time_sentiment_theme_clustering_schema";

describe("R22-F04 Schema, Confidence Calibration & Source-Span Grounding", () => {
  test("verifies exact source-span grounding and flags hallucinated spans", () => {
    const text = "The checkout page was slow and confusing on mobile.";
    const valid = verifySourceSpan(text, {
      responseId: "resp_1",
      startOffset: 22,
      endOffset: 26,
      quotedText: "slow",
      verified: false,
    });
    expect(valid.verified).toBe(true);

    const hallucinated = verifySourceSpan(text, {
      responseId: "resp_1",
      startOffset: 0,
      endOffset: 10,
      quotedText: "fabricated",
      verified: true,
    });
    expect(hallucinated.verified).toBe(false);
  });

  test("calibrates confidence monotonically within [0.05, 0.99] and rejects OpenMLS downgrades", () => {
    const low = calibrateConfidence(0.2, 1);
    const high = calibrateConfidence(0.9, 5);
    expect(low).toBeGreaterThanOrEqual(0.05);
    expect(high).toBeLessThanOrEqual(0.99);
    expect(high).toBeGreaterThan(low);

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_f04_ok",
        epoch: 2,
        ciphersuite: "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).not.toThrow();

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_f04_bad",
        epoch: 2,
        ciphersuite: "EXPORT_DES_40",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);
  });

  test("runs deterministic heuristic clustering with verified spans in < 35ms", () => {
    const started = performance.now();
    const output = runDeterministicHeuristicInference({
      tenantId: "tenant_h",
      surveyId: "surv_h",
      maxThemes: 5,
      minConfidence: 0.5,
      correlationId: "corr_h",
      responses: [
        { responseId: "r1", text: "Checkout was slow and caused a timeout error", locale: "en-US" },
        { responseId: "r2", text: "Support team was very helpful and responsive", locale: "en-US" },
        { responseId: "r3", text: "Upgrade pricing felt expensive and unclear", locale: "en-US" },
        { responseId: "r4", text: "Fast dashboard, great onboarding wizard", locale: "en-US" },
      ],
    });
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(F04_DETERMINISTIC_FALLBACK_BUDGET_MS);
    expect(output.scores).toHaveLength(4);
    expect(output.themes.length).toBeGreaterThanOrEqual(3);
    for (const theme of output.themes) {
      expect(theme.groundedSpans.every((sp) => sp.verified)).toBe(true);
    }
  });
});
