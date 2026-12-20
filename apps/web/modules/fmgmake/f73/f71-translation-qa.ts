import { sha256Hex } from "../crypto";
import type { TranslationQaRecord } from "./prisma-repositories";
import type { TranslationQaCreateInput } from "./schemas";

export interface TranslationQaCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f71.translation_qa.evaluated";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly surveyLocaleKey: string;
    readonly semanticParityScore: number;
    readonly parityPassed: boolean;
    readonly likertScaleDriftDetected: boolean;
    readonly localePinnedSha256: string;
  };
}

export interface TranslationQaEvaluationResult {
  readonly recordData: Omit<TranslationQaRecord, "id" | "createdAt" | "updatedAt">;
  readonly missingGlossaryTerms: readonly string[];
  readonly event: TranslationQaCloudEvent;
}

const SEMANTIC_PARITY_THRESHOLD = 0.95;

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function computeSemanticParityScore(sourceText: string, backTranslatedText: string): number {
  const sourceTokens = tokenizeNormalized(sourceText);
  const backTokens = tokenizeNormalized(backTranslatedText);
  if (sourceTokens.length === 0 || backTokens.length === 0) {
    return 0;
  }

  const sourceSet = new Set(sourceTokens);
  const backSet = new Set(backTokens);
  let shared = 0;
  for (const token of sourceSet) {
    if (backSet.has(token)) {
      shared += 1;
    }
  }
  const unionSize = new Set([...sourceSet, ...backSet]).size;
  const jaccard = unionSize === 0 ? 0 : shared / unionSize;

  const lengthRatio =
    Math.min(sourceTokens.length, backTokens.length) / Math.max(sourceTokens.length, backTokens.length);
  const rawScore = jaccard * 0.75 + lengthRatio * 0.25;
  return Number(Math.min(1, Math.max(0, rawScore)).toFixed(4));
}

function findMissingGlossaryTerms(backTranslatedText: string, lockedGlossary: readonly string[]): string[] {
  const normalizedBack = backTranslatedText.toLowerCase();
  return lockedGlossary.filter((term) => !normalizedBack.includes(term.toLowerCase()));
}

export async function evaluateTranslationQaBackCheck(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: TranslationQaCreateInput;
  readonly degraded?: boolean;
}): Promise<TranslationQaEvaluationResult> {
  const semanticParityScore = computeSemanticParityScore(
    params.input.sourceText,
    params.input.backTranslatedText
  );
  const missingGlossaryTerms = findMissingGlossaryTerms(
    params.input.backTranslatedText,
    params.input.lockedLikertGlossary
  );
  const likertScaleDriftDetected = missingGlossaryTerms.length > 0;
  const parityPassed = semanticParityScore > SEMANTIC_PARITY_THRESHOLD && !likertScaleDriftDetected;

  const localePinnedSha256 = await sha256Hex(
    JSON.stringify({
      tenantId: params.tenantId,
      surveyLocaleKey: params.input.surveyLocaleKey,
      sourceLocale: params.input.sourceLocale,
      targetLocale: params.input.targetLocale,
      sourceText: params.input.sourceText,
      backTranslatedText: params.input.backTranslatedText,
      lockedLikertGlossary: params.input.lockedLikertGlossary,
    })
  );

  const degraded = Boolean(params.degraded) || !parityPassed;

  return {
    recordData: {
      tenantId: params.tenantId,
      surveyLocaleKey: params.input.surveyLocaleKey,
      sourceLocale: params.input.sourceLocale,
      targetLocale: params.input.targetLocale,
      semanticParityScore,
      parityPassed,
      likertScaleDriftDetected,
      glossaryTermsJson: {
        lockedLikertGlossary: params.input.lockedLikertGlossary,
        missingGlossaryTerms,
      },
      localePinnedSha256,
      degraded,
      createdBy: params.actorId,
    },
    missingGlossaryTerms,
    event: {
      specversion: "1.0",
      id: `f71-${localePinnedSha256.slice(0, 16)}`,
      source: "/api/v2/fmgmake/automated-translation-qa-back-check",
      type: "fmgmake.r22.f71.translation_qa.evaluated",
      time: new Date().toISOString(),
      subject: params.input.surveyLocaleKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        surveyLocaleKey: params.input.surveyLocaleKey,
        semanticParityScore,
        parityPassed,
        likertScaleDriftDetected,
        localePinnedSha256,
      },
    },
  };
}
