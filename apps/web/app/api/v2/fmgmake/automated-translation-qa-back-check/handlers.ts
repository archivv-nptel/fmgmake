import { NextResponse } from "next/server";
import {
  GlossaryLockedError,
  type LikertAnchor,
  type LikertPolarity,
  type LikertScaleSize,
  type SurveyQuestionQaItem,
  TranslationQaValidationError,
  getDefaultTranslationQaBackCheckService,
  resetDefaultTranslationQaBackCheckService,
} from "../../../../../../../core/translation-qa-backcheck";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: JsonRecord, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new TranslationQaValidationError(`${key} must be a non-empty string.`);
  }
  return value.trim();
}

function readOptionalString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new TranslationQaValidationError(`${key} must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseScaleSize(value: unknown): LikertScaleSize {
  if (value === 5 || value === 7) {
    return value;
  }
  throw new TranslationQaValidationError("scaleSize must be 5 or 7.");
}

function parsePolarity(value: unknown): LikertPolarity {
  if (value === "negative" || value === "neutral" || value === "positive") {
    return value;
  }
  throw new TranslationQaValidationError("polarity must be negative, neutral, or positive.");
}

function parseAnchors(rawAnchors: unknown): readonly LikertAnchor[] {
  if (!Array.isArray(rawAnchors)) {
    throw new TranslationQaValidationError("anchors must be an array.");
  }

  return rawAnchors.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new TranslationQaValidationError(`anchors[${index}] must be an object.`);
    }
    const position = entry.position;
    if (typeof position !== "number" || !Number.isInteger(position)) {
      throw new TranslationQaValidationError(`anchors[${index}].position must be an integer.`);
    }
    return {
      position,
      sourceLabel: readRequiredString(entry, "sourceLabel"),
      lockedTargetLabel: readRequiredString(entry, "lockedTargetLabel"),
      polarity: parsePolarity(entry.polarity),
    };
  });
}

function parseOptionalStringArray(value: unknown, fieldName: string): readonly string[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new TranslationQaValidationError(`${fieldName} must be an array of strings.`);
  }
  return value;
}

function parseSurveyItems(rawItems: unknown): readonly SurveyQuestionQaItem[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new TranslationQaValidationError("items must be a non-empty array.");
  }

  return rawItems.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new TranslationQaValidationError(`items[${index}] must be an object.`);
    }
    return {
      questionId: readRequiredString(entry, "questionId"),
      sourceText: readRequiredString(entry, "sourceText"),
      translatedText: readRequiredString(entry, "translatedText"),
      backTranslatedText: readOptionalString(entry, "backTranslatedText"),
      translatedScaleLabels: parseOptionalStringArray(
        entry.translatedScaleLabels,
        `items[${index}].translatedScaleLabels`
      ),
    };
  });
}

function handleRegisterGlossary(body: JsonRecord): NextResponse {
  const service = getDefaultTranslationQaBackCheckService();
  const lockedRaw = body.locked;
  if (lockedRaw !== undefined && typeof lockedRaw !== "boolean") {
    throw new TranslationQaValidationError("locked must be a boolean.");
  }

  const glossary = service.registerGlossary({
    tenantId: readRequiredString(body, "tenantId"),
    locale: readRequiredString(body, "locale"),
    scaleSize: parseScaleSize(body.scaleSize),
    anchors: parseAnchors(body.anchors),
    locked: lockedRaw,
  });

  return NextResponse.json({ ok: true, glossary }, { status: 201 });
}

async function handleRunBackCheck(body: JsonRecord): Promise<NextResponse> {
  const service = getDefaultTranslationQaBackCheckService();
  const thresholdRaw = body.threshold;
  if (thresholdRaw !== undefined && typeof thresholdRaw !== "number") {
    throw new TranslationQaValidationError("threshold must be a number.");
  }
  const requireLockedRaw = body.requireLockedGlossary;
  if (requireLockedRaw !== undefined && typeof requireLockedRaw !== "boolean") {
    throw new TranslationQaValidationError("requireLockedGlossary must be a boolean.");
  }

  const result = await service.runBackCheck({
    tenantId: readRequiredString(body, "tenantId"),
    surveyId: readRequiredString(body, "surveyId"),
    sourceLocale: readRequiredString(body, "sourceLocale"),
    targetLocale: readRequiredString(body, "targetLocale"),
    threshold: thresholdRaw,
    requireLockedGlossary: requireLockedRaw,
    items: parseSurveyItems(body.items),
  });

  return NextResponse.json({ ok: true, result }, { status: 200 });
}

function handleListLogs(body: JsonRecord): NextResponse {
  const service = getDefaultTranslationQaBackCheckService();
  const tenantId = readRequiredString(body, "tenantId");
  const surveyId = readOptionalString(body, "surveyId");
  const locale = readOptionalString(body, "locale");

  const auditLogs = service.listAuditLogs(tenantId, { surveyId, locale });
  const chainValid = service.verifyAuditChain(tenantId);

  return NextResponse.json({ ok: true, tenantId, chainValid, auditLogs }, { status: 200 });
}

function mapErrorResponse(error: unknown): NextResponse {
  if (error instanceof GlossaryLockedError) {
    return NextResponse.json({ ok: false, error: error.message, code: error.code }, { status: 409 });
  }
  if (error instanceof TranslationQaValidationError) {
    return NextResponse.json({ ok: false, error: error.message, code: error.code }, { status: 400 });
  }
  return NextResponse.json({ ok: false, error: "Internal server error." }, { status: 500 });
}

export async function handleGet(request: Request): Promise<NextResponse> {
  try {
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";
    if (!tenantId) {
      throw new TranslationQaValidationError("tenantId query parameter is required.");
    }
    const surveyId = url.searchParams.get("surveyId")?.trim() || undefined;
    const locale = url.searchParams.get("locale")?.trim() || undefined;

    const service = getDefaultTranslationQaBackCheckService();
    const summary = service.getSummary(tenantId, { surveyId, locale });
    const chainValid = service.verifyAuditChain(tenantId);

    return NextResponse.json({ ok: true, chainValid, summary }, { status: 200 });
  } catch (error) {
    return mapErrorResponse(error);
  }
}

export async function handlePost(request: Request): Promise<NextResponse> {
  try {
    const rawBody: unknown = await request.json();
    if (!isRecord(rawBody)) {
      throw new TranslationQaValidationError("Request body must be a JSON object.");
    }

    const action = rawBody.action;
    if (action === "register_glossary") {
      return handleRegisterGlossary(rawBody);
    }
    if (action === "run_backcheck") {
      return await handleRunBackCheck(rawBody);
    }
    if (action === "list_logs") {
      return handleListLogs(rawBody);
    }

    throw new TranslationQaValidationError(
      "action must be one of: register_glossary, run_backcheck, list_logs."
    );
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ ok: false, error: "Invalid JSON request body." }, { status: 400 });
    }
    return mapErrorResponse(error);
  }
}

export function resetHandlerState(): void {
  resetDefaultTranslationQaBackCheckService();
}
