import { describe, expect, test } from "vitest";
import {
  type BackTranslationAdapter,
  DEFAULT_PARITY_THRESHOLD,
  GlossaryLockedError,
  type LikertAnchor,
  TranslationQaBackCheckService,
  computeFnv1aHash,
} from "./index";

const SPANISH_FIVE_POINT_ANCHORS: readonly LikertAnchor[] = [
  {
    position: 1,
    sourceLabel: "Strongly Disagree",
    lockedTargetLabel: "Totalmente en desacuerdo",
    polarity: "negative",
  },
  {
    position: 2,
    sourceLabel: "Disagree",
    lockedTargetLabel: "En desacuerdo",
    polarity: "negative",
  },
  {
    position: 3,
    sourceLabel: "Neutral",
    lockedTargetLabel: "Neutral",
    polarity: "neutral",
  },
  {
    position: 4,
    sourceLabel: "Agree",
    lockedTargetLabel: "De acuerdo",
    polarity: "positive",
  },
  {
    position: 5,
    sourceLabel: "Strongly Agree",
    lockedTargetLabel: "Totalmente de acuerdo",
    polarity: "positive",
  },
] as const;

describe("TranslationQaBackCheckService (R22-F71)", () => {
  test("passes semantic parity back-check when meaning and locked 5-point Likert anchors match", async () => {
    const adapter: BackTranslationAdapter = {
      adapterId: "r38-mock-es",
      backTranslate: () => "How satisfied are you with our support response time?",
    };
    const service = new TranslationQaBackCheckService({ adapter });

    service.registerGlossary({
      tenantId: "tenant-alpha",
      locale: "es-MX",
      scaleSize: 5,
      anchors: SPANISH_FIVE_POINT_ANCHORS,
      locked: true,
    });

    const result = await service.runBackCheck({
      tenantId: "tenant-alpha",
      surveyId: "survey-csat-1",
      sourceLocale: "en-US",
      targetLocale: "es-MX",
      requireLockedGlossary: true,
      items: [
        {
          questionId: "q1",
          sourceText: "How satisfied are you with our support response time?",
          translatedText: "¿Qué tan satisfecho está con nuestro tiempo de respuesta de soporte?",
          translatedScaleLabels: SPANISH_FIVE_POINT_ANCHORS.map((a) => a.lockedTargetLabel),
        },
      ],
    });

    expect(result.passed).toBe(true);
    expect(result.threshold).toBe(DEFAULT_PARITY_THRESHOLD);
    expect(result.overallParityScore).toBe(1);
    expect(result.adapterId).toBe("r38-mock-es");
    expect(result.evaluations[0].likertShifts).toHaveLength(0);
    expect(result.evaluations[0].flags).toHaveLength(0);
  });

  test("fails semantic parity back-check when back-translation distorts meaning or inverts polarity", async () => {
    const service = new TranslationQaBackCheckService();

    const result = await service.runBackCheck({
      tenantId: "tenant-alpha",
      surveyId: "survey-nps-1",
      sourceLocale: "en-US",
      targetLocale: "fr-FR",
      items: [
        {
          questionId: "q1",
          sourceText: "I strongly agree that the onboarding process was easy and helpful.",
          translatedText: "Je ne suis pas du tout d'accord que l'intégration était utile.",
          backTranslatedText: "I strongly disagree that the onboarding process was bad and unhelpful.",
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.overallParityScore).toBeLessThan(DEFAULT_PARITY_THRESHOLD);
    expect(result.evaluations[0].polarityScore).toBe(0);
    expect(result.evaluations[0].flags).toContain("polarity_mismatch");
    expect(result.evaluations[0].flags).toContain("below_parity_threshold");
  });

  test("detects Likert scale shifts and inverted polarity against locked glossary", async () => {
    const service = new TranslationQaBackCheckService();

    service.registerGlossary({
      tenantId: "tenant-alpha",
      locale: "es-MX",
      scaleSize: 5,
      anchors: SPANISH_FIVE_POINT_ANCHORS,
      locked: true,
    });

    const invertedScale = [
      "Totalmente de acuerdo",
      "De acuerdo",
      "Neutral",
      "En desacuerdo",
      "Totalmente en desacuerdo",
    ];

    const result = await service.runBackCheck({
      tenantId: "tenant-alpha",
      surveyId: "survey-likert-shift",
      sourceLocale: "en-US",
      targetLocale: "es-MX",
      items: [
        {
          questionId: "q-scale",
          sourceText: "The checkout flow felt effortless.",
          translatedText: "El flujo de pago fue sencillo.",
          backTranslatedText: "The checkout flow felt effortless.",
          translatedScaleLabels: invertedScale,
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.evaluations[0].likertAnchorScore).toBe(0);
    expect(result.evaluations[0].flags).toContain("likert_polarity_inversion");
    expect(result.evaluations[0].flags).toContain("likert_scale_shift_detected");
    expect(result.evaluations[0].likertShifts.some((shift) => shift.issue === "polarity_inversion")).toBe(
      true
    );
  });

  test("enforces locked Likert glossary immutability and supports 7-point scales", () => {
    const service = new TranslationQaBackCheckService();

    const sevenPointAnchors: readonly LikertAnchor[] = Array.from({ length: 7 }, (_, index) => {
      const position = index + 1;
      let polarity: LikertAnchor["polarity"] = "neutral";
      if (position <= 3) {
        polarity = "negative";
      } else if (position >= 5) {
        polarity = "positive";
      }
      return {
        position,
        sourceLabel: `Level ${position}`,
        lockedTargetLabel: `Nivel ${position}`,
        polarity,
      };
    });

    const glossary = service.registerGlossary({
      tenantId: "tenant-beta",
      locale: "es-ES",
      scaleSize: 7,
      anchors: sevenPointAnchors,
      locked: true,
    });

    expect(glossary.scaleSize).toBe(7);
    expect(glossary.locked).toBe(true);
    expect(glossary.locale).toBe("es-es");

    expect(() =>
      service.registerGlossary({
        tenantId: "tenant-beta",
        locale: "es-ES",
        scaleSize: 7,
        anchors: sevenPointAnchors,
        locked: true,
      })
    ).toThrow(GlossaryLockedError);
  });

  test("records locale-pinned immutable audit logs with verifiable FNV-1a integrity chain", async () => {
    const service = new TranslationQaBackCheckService({ now: () => new Date("2026-12-18T12:00:00.000Z") });

    service.registerGlossary({
      tenantId: "tenant-audit",
      locale: "es-MX",
      scaleSize: 5,
      anchors: SPANISH_FIVE_POINT_ANCHORS,
    });

    const run = await service.runBackCheck({
      tenantId: "tenant-audit",
      surveyId: "survey-audit-1",
      sourceLocale: "en-US",
      targetLocale: "es-MX",
      items: [
        {
          questionId: "q1",
          sourceText: "How likely are you to recommend our product?",
          translatedText: "¿Qué tan probable es que recomiende nuestro producto?",
          backTranslatedText: "How likely are you to recommend our product?",
        },
      ],
    });

    const logs = service.listAuditLogs("tenant-audit", { locale: "es-MX" });
    expect(logs).toHaveLength(2);
    expect(logs[0].pinnedLocale).toBe("es-mx");
    expect(logs[1].previousHash).toBe(logs[0].integrityHash);
    expect(logs[1].integrityHash).toBe(run.auditIntegrityHash);
    expect(logs[1].integrityHash.startsWith("fnv1a-")).toBe(true);
    expect(Object.isFrozen(logs[1])).toBe(true);
    expect(service.verifyAuditChain("tenant-audit")).toBe(true);
    expect(computeFnv1aHash("deterministic-check")).toBe(computeFnv1aHash("deterministic-check"));
  });

  test("enforces strict cross-tenant isolation on glossaries, runs, and audit logs", async () => {
    const service = new TranslationQaBackCheckService();

    service.registerGlossary({
      tenantId: "tenant-one",
      locale: "es-MX",
      scaleSize: 5,
      anchors: SPANISH_FIVE_POINT_ANCHORS,
    });

    await service.runBackCheck({
      tenantId: "tenant-one",
      surveyId: "survey-private",
      sourceLocale: "en-US",
      targetLocale: "es-MX",
      items: [
        {
          questionId: "q1",
          sourceText: "Rate your overall experience.",
          translatedText: "Califica tu experiencia general.",
          backTranslatedText: "Rate your overall experience.",
        },
      ],
    });

    const tenantTwoSummary = service.getSummary("tenant-two");
    expect(tenantTwoSummary.totalRuns).toBe(0);
    expect(tenantTwoSummary.glossaries).toHaveLength(0);
    expect(tenantTwoSummary.runs).toHaveLength(0);
    expect(tenantTwoSummary.auditLogs).toHaveLength(0);
    expect(service.getGlossary("tenant-two", "es-MX")).toBeUndefined();
  });
});
