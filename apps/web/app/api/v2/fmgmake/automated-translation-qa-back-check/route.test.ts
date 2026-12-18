import { beforeEach, describe, expect, test } from "vitest";
import { resetHandlerState } from "./handlers";
import { GET, POST } from "./route";

const ROUTE_URL = "http://localhost/api/v2/fmgmake/automated-translation-qa-back-check";

const LOCKED_ES_ANCHORS = [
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

function buildPostRequest(payload: Record<string, unknown>): Request {
  return new Request(ROUTE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("API /api/v2/fmgmake/automated-translation-qa-back-check (R22-F71)", () => {
  beforeEach(() => {
    resetHandlerState();
  });

  test("POST register_glossary registers a locked glossary and returns 409 on locked overwrite", async () => {
    const firstResponse = await POST(
      buildPostRequest({
        action: "register_glossary",
        tenantId: "tenant-api-1",
        locale: "es-MX",
        scaleSize: 5,
        locked: true,
        anchors: LOCKED_ES_ANCHORS,
      })
    );

    expect(firstResponse.status).toBe(201);
    const firstBody = (await firstResponse.json()) as {
      ok: boolean;
      glossary: { locale: string; locked: boolean; scaleSize: number };
    };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.glossary.locale).toBe("es-mx");
    expect(firstBody.glossary.locked).toBe(true);
    expect(firstBody.glossary.scaleSize).toBe(5);

    const duplicateResponse = await POST(
      buildPostRequest({
        action: "register_glossary",
        tenantId: "tenant-api-1",
        locale: "es-MX",
        scaleSize: 5,
        locked: true,
        anchors: LOCKED_ES_ANCHORS,
      })
    );
    expect(duplicateResponse.status).toBe(409);
  });

  test("POST run_backcheck passes faithful translations and records FNV-1a audit hash", async () => {
    await POST(
      buildPostRequest({
        action: "register_glossary",
        tenantId: "tenant-api-1",
        locale: "es-MX",
        scaleSize: 5,
        anchors: LOCKED_ES_ANCHORS,
      })
    );

    const response = await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-api-1",
        surveyId: "survey-100",
        sourceLocale: "en-US",
        targetLocale: "es-MX",
        requireLockedGlossary: true,
        items: [
          {
            questionId: "q1",
            sourceText: "How satisfied are you with delivery speed?",
            translatedText: "¿Qué tan satisfecho está con la velocidad de entrega?",
            backTranslatedText: "How satisfied are you with delivery speed?",
            translatedScaleLabels: LOCKED_ES_ANCHORS.map((a) => a.lockedTargetLabel),
          },
        ],
      })
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      result: { passed: boolean; overallParityScore: number; auditIntegrityHash: string };
    };
    expect(body.ok).toBe(true);
    expect(body.result.passed).toBe(true);
    expect(body.result.overallParityScore).toBe(1);
    expect(body.result.auditIntegrityHash.startsWith("fnv1a-")).toBe(true);
  });

  test("POST run_backcheck flags Likert scale shift and inverted polarity", async () => {
    await POST(
      buildPostRequest({
        action: "register_glossary",
        tenantId: "tenant-api-1",
        locale: "es-MX",
        scaleSize: 5,
        anchors: LOCKED_ES_ANCHORS,
      })
    );

    const response = await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-api-1",
        surveyId: "survey-101",
        sourceLocale: "en-US",
        targetLocale: "es-MX",
        items: [
          {
            questionId: "q2",
            sourceText: "The interface is intuitive.",
            translatedText: "La interfaz es intuitiva.",
            backTranslatedText: "The interface is intuitive.",
            translatedScaleLabels: [
              "Totalmente de acuerdo",
              "De acuerdo",
              "Neutral",
              "En desacuerdo",
              "Totalmente en desacuerdo",
            ],
          },
        ],
      })
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      result: {
        passed: boolean;
        evaluations: Array<{ flags: string[] }>;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.result.passed).toBe(false);
    expect(body.result.evaluations[0].flags).toContain("likert_polarity_inversion");
  });

  test("POST list_logs filters locale-pinned audit logs by tenantId, surveyId, and locale", async () => {
    await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-api-1",
        surveyId: "survey-a",
        sourceLocale: "en-US",
        targetLocale: "es-MX",
        items: [
          {
            questionId: "q1",
            sourceText: "Rate our support team.",
            translatedText: "Califica a nuestro equipo de soporte.",
            backTranslatedText: "Rate our support team.",
          },
        ],
      })
    );

    await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-api-1",
        surveyId: "survey-b",
        sourceLocale: "en-US",
        targetLocale: "fr-FR",
        items: [
          {
            questionId: "q1",
            sourceText: "Rate our support team.",
            translatedText: "Évaluez notre équipe d'assistance.",
            backTranslatedText: "Rate our support team.",
          },
        ],
      })
    );

    const logsResponse = await POST(
      buildPostRequest({
        action: "list_logs",
        tenantId: "tenant-api-1",
        surveyId: "survey-a",
        locale: "es-MX",
      })
    );

    expect(logsResponse.status).toBe(200);
    const body = (await logsResponse.json()) as {
      ok: boolean;
      chainValid: boolean;
      auditLogs: Array<{ surveyId: string | null; pinnedLocale: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.chainValid).toBe(true);
    expect(body.auditLogs).toHaveLength(1);
    expect(body.auditLogs[0].surveyId).toBe("survey-a");
    expect(body.auditLogs[0].pinnedLocale).toBe("es-mx");
  });

  test("GET returns tenant-scoped QA summary and rejects missing tenantId with 400", async () => {
    const missingTenantResponse = await GET(new Request(ROUTE_URL));
    expect(missingTenantResponse.status).toBe(400);

    await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-summary",
        surveyId: "survey-summary-1",
        sourceLocale: "en-US",
        targetLocale: "de-DE",
        items: [
          {
            questionId: "q1",
            sourceText: "Was the billing clear?",
            translatedText: "War die Abrechnung klar?",
            backTranslatedText: "Was the billing clear?",
          },
        ],
      })
    );

    const summaryResponse = await GET(
      new Request(`${ROUTE_URL}?tenantId=tenant-summary&surveyId=survey-summary-1&locale=de-DE`)
    );
    expect(summaryResponse.status).toBe(200);
    const body = (await summaryResponse.json()) as {
      ok: boolean;
      chainValid: boolean;
      summary: { totalRuns: number; passedRuns: number; averageParityScore: number };
    };
    expect(body.ok).toBe(true);
    expect(body.chainValid).toBe(true);
    expect(body.summary.totalRuns).toBe(1);
    expect(body.summary.passedRuns).toBe(1);
    expect(body.summary.averageParityScore).toBe(1);
  });

  test("enforces strict cross-tenant isolation across POST and GET routes", async () => {
    await POST(
      buildPostRequest({
        action: "register_glossary",
        tenantId: "tenant-isolated-a",
        locale: "es-MX",
        scaleSize: 5,
        anchors: LOCKED_ES_ANCHORS,
      })
    );

    await POST(
      buildPostRequest({
        action: "run_backcheck",
        tenantId: "tenant-isolated-a",
        surveyId: "survey-secret",
        sourceLocale: "en-US",
        targetLocale: "es-MX",
        items: [
          {
            questionId: "q1",
            sourceText: "How helpful was the guide?",
            translatedText: "¿Qué tan útil fue la guía?",
            backTranslatedText: "How helpful was the guide?",
          },
        ],
      })
    );

    const tenantBGet = await GET(new Request(`${ROUTE_URL}?tenantId=tenant-isolated-b`));
    expect(tenantBGet.status).toBe(200);
    const tenantBSummary = (await tenantBGet.json()) as {
      summary: { totalRuns: number; glossaries: unknown[]; auditLogs: unknown[] };
    };
    expect(tenantBSummary.summary.totalRuns).toBe(0);
    expect(tenantBSummary.summary.glossaries).toHaveLength(0);
    expect(tenantBSummary.summary.auditLogs).toHaveLength(0);

    const tenantBLogs = await POST(
      buildPostRequest({
        action: "list_logs",
        tenantId: "tenant-isolated-b",
      })
    );
    const logsBody = (await tenantBLogs.json()) as { auditLogs: unknown[] };
    expect(logsBody.auditLogs).toHaveLength(0);
  });
});
