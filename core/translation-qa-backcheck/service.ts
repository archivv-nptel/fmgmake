import {
  type AuditEventType,
  type BackCheckRunResult,
  type BackTranslationAdapter,
  DEFAULT_PARITY_THRESHOLD,
  type LikertAnchor,
  type LikertPolarity,
  type LikertScaleSize,
  type LikertShiftFinding,
  type LocalePinnedAuditLog,
  type LockedLikertGlossary,
  type QaQueryFilter,
  type QaSummaryResponse,
  type QuestionQaEvaluation,
  type RegisterGlossaryInput,
  type RunBackCheckInput,
  type SurveyQuestionQaItem,
} from "./types";

const FNV_OFFSET_BASIS_32 = 0x811c9dc5;
const FNV_PRIME_32 = 0x01000193;
const GENESIS_HASH = "fnv1a-0000000000000000" as const;

const NEGATIVE_TOKENS = new Set([
  "no",
  "not",
  "never",
  "none",
  "neither",
  "nor",
  "without",
  "hardly",
  "rarely",
  "disagree",
  "dissatisfied",
  "unlikely",
  "poor",
  "bad",
  "worst",
  "cannot",
  "cant",
  "dont",
  "doesnt",
  "didnt",
  "isnt",
  "arent",
  "wasnt",
  "werent",
  "wont",
  "unhappy",
  "unsatisfied",
]);

const POSITIVE_TOKENS = new Set([
  "yes",
  "agree",
  "satisfied",
  "likely",
  "good",
  "great",
  "excellent",
  "best",
  "always",
  "often",
  "happy",
  "positive",
  "recommend",
]);

export class TranslationQaValidationError extends Error {
  readonly code = "TRANSLATION_QA_VALIDATION_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "TranslationQaValidationError";
  }
}

export class GlossaryLockedError extends Error {
  readonly code = "GLOSSARY_LOCKED_ERROR" as const;

  constructor(tenantId: string, locale: string) {
    super(
      `Likert glossary for tenant "${tenantId}" and locale "${locale}" is locked and cannot be overwritten.`
    );
    this.name = "GlossaryLockedError";
  }
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME_32) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeFnv1aHash(payload: string): string {
  const high = fnv1a32(payload, FNV_OFFSET_BASIS_32);
  const low = fnv1a32(`r22-f71:${payload}:${payload.length}`, FNV_OFFSET_BASIS_32 ^ 0x9e3779b9);
  return `fnv1a-${high}${low}`;
}

export function normalizeLocale(locale: string): string {
  const cleaned = locale.trim().toLowerCase().replace(/_/g, "-");
  if (!cleaned) {
    throw new TranslationQaValidationError("Locale must be a non-empty string.");
  }
  return cleaned;
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new TranslationQaValidationError(`${fieldName} must be a non-empty string.`);
  }
  return trimmed;
}

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function normalizeLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function tokenizeText(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ");
  return normalized.split(/\s+/).filter((token) => token.length > 0);
}

function buildTokenCounts(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

export function computeTokenOverlapScore(sourceText: string, backTranslatedText: string): number {
  const sourceTokens = tokenizeText(sourceText);
  const backTokens = tokenizeText(backTranslatedText);
  if (sourceTokens.length === 0 && backTokens.length === 0) {
    return 1;
  }
  if (sourceTokens.length === 0 || backTokens.length === 0) {
    return 0;
  }

  const sourceCounts = buildTokenCounts(sourceTokens);
  const backCounts = buildTokenCounts(backTokens);
  let shared = 0;

  for (const [token, count] of sourceCounts.entries()) {
    const other = backCounts.get(token) ?? 0;
    shared += Math.min(count, other);
  }

  return roundScore((2 * shared) / (sourceTokens.length + backTokens.length));
}

function summarizePolarity(tokens: readonly string[]): {
  readonly negCount: number;
  readonly posCount: number;
  readonly netSign: -1 | 0 | 1;
} {
  let negCount = 0;
  let posCount = 0;

  for (const token of tokens) {
    if (NEGATIVE_TOKENS.has(token)) {
      negCount += 1;
    } else if (POSITIVE_TOKENS.has(token)) {
      posCount += 1;
    }
  }

  const net = posCount - negCount;
  let netSign: -1 | 0 | 1 = 0;
  if (net > 0) {
    netSign = 1;
  } else if (net < 0) {
    netSign = -1;
  }

  return { negCount, posCount, netSign };
}

export function computePolarityScore(sourceText: string, backTranslatedText: string): number {
  const sourceSummary = summarizePolarity(tokenizeText(sourceText));
  const backSummary = summarizePolarity(tokenizeText(backTranslatedText));

  if (
    sourceSummary.netSign !== 0 &&
    backSummary.netSign !== 0 &&
    sourceSummary.netSign !== backSummary.netSign
  ) {
    return 0;
  }

  if (sourceSummary.negCount % 2 !== backSummary.negCount % 2) {
    return 0.25;
  }

  return 1;
}

function isOppositePolarity(expected: LikertPolarity, actual: LikertPolarity): boolean {
  return (
    (expected === "negative" && actual === "positive") || (expected === "positive" && actual === "negative")
  );
}

function findMatchedAnchorByLabel(
  anchors: readonly LikertAnchor[],
  normalizedActual: string
): LikertAnchor | undefined {
  return anchors.find((anchor) => normalizeLabel(anchor.lockedTargetLabel) === normalizedActual);
}

function evaluateLikertScaleLabels(
  translatedScaleLabels: readonly string[] | undefined,
  glossary: LockedLikertGlossary | undefined
): { readonly score: number; readonly shifts: readonly LikertShiftFinding[] } {
  if (!translatedScaleLabels || translatedScaleLabels.length === 0 || !glossary) {
    return { score: 1, shifts: [] };
  }

  const orderedAnchors = glossary.anchors.toSorted((a, b) => a.position - b.position);
  const shifts: LikertShiftFinding[] = [];

  if (translatedScaleLabels.length !== glossary.scaleSize) {
    shifts.push({
      position: 0,
      expectedTargetLabel: `${glossary.scaleSize}-point scale`,
      actualTargetLabel: `${translatedScaleLabels.length}-point scale`,
      issue: "scale_length_mismatch",
    });
  }

  let matchedCount = 0;
  let hasPolarityInversion = false;

  for (let index = 0; index < orderedAnchors.length; index += 1) {
    const anchor = orderedAnchors[index];
    const actualRaw = translatedScaleLabels[index] ?? "";
    const normalizedExpected = normalizeLabel(anchor.lockedTargetLabel);
    const normalizedActual = normalizeLabel(actualRaw);

    if (normalizedActual === normalizedExpected) {
      matchedCount += 1;
      continue;
    }

    const swappedAnchor = findMatchedAnchorByLabel(orderedAnchors, normalizedActual);
    const inverted =
      swappedAnchor !== undefined && isOppositePolarity(anchor.polarity, swappedAnchor.polarity);
    if (inverted) {
      hasPolarityInversion = true;
    }

    shifts.push({
      position: anchor.position,
      expectedTargetLabel: anchor.lockedTargetLabel,
      actualTargetLabel: actualRaw,
      issue: inverted ? "polarity_inversion" : "label_mismatch",
    });
  }

  const denominator = Math.max(orderedAnchors.length, translatedScaleLabels.length);
  const rawScore = denominator > 0 ? matchedCount / denominator : 1;
  const score = hasPolarityInversion ? 0 : roundScore(rawScore);

  return { score, shifts };
}

function validateGlossaryAnchors(
  scaleSize: LikertScaleSize,
  anchors: readonly LikertAnchor[]
): readonly LikertAnchor[] {
  if (anchors.length !== scaleSize) {
    throw new TranslationQaValidationError(
      `Expected exactly ${scaleSize} anchors for a ${scaleSize}-point Likert glossary, received ${anchors.length}.`
    );
  }

  const ordered = anchors.toSorted((a, b) => a.position - b.position);
  const expectedPositions = Array.from({ length: scaleSize }, (_, index) => index + 1);

  for (let index = 0; index < expectedPositions.length; index += 1) {
    const anchor = ordered[index];
    const expectedPosition = expectedPositions[index];
    if (anchor.position !== expectedPosition) {
      throw new TranslationQaValidationError(
        `Likert anchors must cover positions 1..${scaleSize} without gaps or duplicates.`
      );
    }
    requireNonEmpty(anchor.sourceLabel, `anchors[${index}].sourceLabel`);
    requireNonEmpty(anchor.lockedTargetLabel, `anchors[${index}].lockedTargetLabel`);
  }

  return ordered.map((anchor) =>
    Object.freeze({
      position: anchor.position,
      sourceLabel: anchor.sourceLabel.trim(),
      lockedTargetLabel: anchor.lockedTargetLabel.trim(),
      polarity: anchor.polarity,
    })
  );
}

function buildAuditPayload(fields: {
  readonly logId: string;
  readonly tenantId: string;
  readonly surveyId: string | null;
  readonly pinnedLocale: string;
  readonly eventType: AuditEventType;
  readonly summary: string;
  readonly parityScore: number | null;
  readonly flagCount: number;
  readonly previousHash: string;
  readonly recordedAt: string;
}): string {
  return JSON.stringify([
    fields.logId,
    fields.tenantId,
    fields.surveyId,
    fields.pinnedLocale,
    fields.eventType,
    fields.summary,
    fields.parityScore,
    fields.flagCount,
    fields.previousHash,
    fields.recordedAt,
  ]);
}

function buildItemFlags(params: {
  readonly semanticParityScore: number;
  readonly threshold: number;
  readonly polarityScore: number;
  readonly likertShifts: readonly LikertShiftFinding[];
}): readonly string[] {
  const flags: string[] = [];
  if (params.semanticParityScore < params.threshold) {
    flags.push("below_parity_threshold");
  }
  if (params.polarityScore < 1) {
    flags.push("polarity_mismatch");
  }
  const hasInversion = params.likertShifts.some((shift) => shift.issue === "polarity_inversion");
  if (hasInversion) {
    flags.push("likert_polarity_inversion");
  }
  if (params.likertShifts.length > 0) {
    flags.push("likert_scale_shift_detected");
  }
  return flags;
}

export function createLocalDeterministicBackTranslationAdapter(): BackTranslationAdapter {
  return {
    adapterId: "r38-local-deterministic",
    backTranslate(input): string {
      return input.translatedText;
    },
  };
}

export class TranslationQaBackCheckService {
  private readonly adapter: BackTranslationAdapter;
  private readonly now: () => Date;
  private readonly glossariesByKey = new Map<string, LockedLikertGlossary>();
  private readonly runsByTenant = new Map<string, BackCheckRunResult[]>();
  private readonly auditLogsByTenant = new Map<string, LocalePinnedAuditLog[]>();
  private sequence = 0;

  constructor(options?: { readonly adapter?: BackTranslationAdapter; readonly now?: () => Date }) {
    this.adapter = options?.adapter ?? createLocalDeterministicBackTranslationAdapter();
    this.now = options?.now ?? (() => new Date());
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${this.sequence}`;
  }

  private glossaryKey(tenantId: string, locale: string): string {
    return `${tenantId}::${locale}`;
  }

  private appendAuditLog(input: {
    readonly tenantId: string;
    readonly surveyId: string | null;
    readonly pinnedLocale: string;
    readonly eventType: AuditEventType;
    readonly summary: string;
    readonly parityScore: number | null;
    readonly flagCount: number;
  }): LocalePinnedAuditLog {
    const existingLogs = this.auditLogsByTenant.get(input.tenantId) ?? [];
    const previousHash =
      existingLogs.length > 0 ? existingLogs[existingLogs.length - 1].integrityHash : GENESIS_HASH;
    const logId = this.nextId("qa_audit");
    const recordedAt = this.now().toISOString();

    const payload = buildAuditPayload({
      logId,
      tenantId: input.tenantId,
      surveyId: input.surveyId,
      pinnedLocale: input.pinnedLocale,
      eventType: input.eventType,
      summary: input.summary,
      parityScore: input.parityScore,
      flagCount: input.flagCount,
      previousHash,
      recordedAt,
    });

    const entry: LocalePinnedAuditLog = Object.freeze({
      logId,
      tenantId: input.tenantId,
      surveyId: input.surveyId,
      pinnedLocale: input.pinnedLocale,
      eventType: input.eventType,
      summary: input.summary,
      parityScore: input.parityScore,
      flagCount: input.flagCount,
      previousHash,
      integrityHash: computeFnv1aHash(payload),
      recordedAt,
    });

    this.auditLogsByTenant.set(input.tenantId, [...existingLogs, entry]);
    return entry;
  }

  registerGlossary(input: RegisterGlossaryInput): LockedLikertGlossary {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const locale = normalizeLocale(input.locale);
    const key = this.glossaryKey(tenantId, locale);
    const existing = this.glossariesByKey.get(key);

    if (existing?.locked) {
      throw new GlossaryLockedError(tenantId, locale);
    }

    const anchors = validateGlossaryAnchors(input.scaleSize, input.anchors);
    const glossary: LockedLikertGlossary = Object.freeze({
      glossaryId: existing?.glossaryId ?? this.nextId("glossary"),
      tenantId,
      locale,
      scaleSize: input.scaleSize,
      locked: input.locked ?? true,
      anchors: Object.freeze(anchors),
      version: (existing?.version ?? 0) + 1,
      updatedAt: this.now().toISOString(),
    });

    this.glossariesByKey.set(key, glossary);
    this.appendAuditLog({
      tenantId,
      surveyId: null,
      pinnedLocale: locale,
      eventType: "glossary_registered",
      summary: `Registered ${glossary.scaleSize}-point Likert glossary (${glossary.locked ? "locked" : "unlocked"}) for locale ${locale}.`,
      parityScore: null,
      flagCount: 0,
    });

    return glossary;
  }

  getGlossary(tenantId: string, locale: string): LockedLikertGlossary | undefined {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const normalizedLocale = normalizeLocale(locale);
    return this.glossariesByKey.get(this.glossaryKey(normalizedTenant, normalizedLocale));
  }

  listGlossaries(tenantId: string, locale?: string): readonly LockedLikertGlossary[] {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const normalizedLocale = locale ? normalizeLocale(locale) : null;
    const matches: LockedLikertGlossary[] = [];

    for (const glossary of this.glossariesByKey.values()) {
      if (glossary.tenantId !== normalizedTenant) {
        continue;
      }
      if (normalizedLocale && glossary.locale !== normalizedLocale) {
        continue;
      }
      matches.push(glossary);
    }

    return matches.toSorted((a, b) => a.locale.localeCompare(b.locale));
  }

  private async evaluateQuestion(params: {
    readonly item: SurveyQuestionQaItem;
    readonly sourceLocale: string;
    readonly targetLocale: string;
    readonly threshold: number;
    readonly glossary: LockedLikertGlossary | undefined;
  }): Promise<QuestionQaEvaluation> {
    const questionId = requireNonEmpty(params.item.questionId, "item.questionId");
    const sourceText = requireNonEmpty(params.item.sourceText, "item.sourceText");
    const translatedText = requireNonEmpty(params.item.translatedText, "item.translatedText");

    const backTranslatedText =
      params.item.backTranslatedText !== undefined
        ? requireNonEmpty(params.item.backTranslatedText, "item.backTranslatedText")
        : await this.adapter.backTranslate({
            translatedText,
            sourceLocale: params.sourceLocale,
            targetLocale: params.targetLocale,
          });

    const tokenOverlapScore = computeTokenOverlapScore(sourceText, backTranslatedText);
    const polarityScore = computePolarityScore(sourceText, backTranslatedText);
    const likertResult = evaluateLikertScaleLabels(params.item.translatedScaleLabels, params.glossary);

    const semanticParityScore = roundScore(
      0.5 * tokenOverlapScore + 0.25 * polarityScore + 0.25 * likertResult.score
    );

    const flags = buildItemFlags({
      semanticParityScore,
      threshold: params.threshold,
      polarityScore,
      likertShifts: likertResult.shifts,
    });

    const passed =
      semanticParityScore >= params.threshold && polarityScore === 1 && likertResult.shifts.length === 0;

    return Object.freeze({
      questionId,
      sourceText,
      translatedText,
      backTranslatedText,
      tokenOverlapScore,
      polarityScore,
      likertAnchorScore: likertResult.score,
      semanticParityScore,
      passed,
      likertShifts: Object.freeze(likertResult.shifts),
      flags: Object.freeze(flags),
    });
  }

  async runBackCheck(input: RunBackCheckInput): Promise<BackCheckRunResult> {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const surveyId = requireNonEmpty(input.surveyId, "surveyId");
    const sourceLocale = normalizeLocale(input.sourceLocale);
    const targetLocale = normalizeLocale(input.targetLocale);
    const threshold = input.threshold ?? DEFAULT_PARITY_THRESHOLD;

    if (threshold <= 0 || threshold > 1) {
      throw new TranslationQaValidationError("threshold must be between 0 (exclusive) and 1.");
    }
    if (input.items.length === 0) {
      throw new TranslationQaValidationError("items must contain at least one survey question.");
    }

    const glossary = this.getGlossary(tenantId, targetLocale);
    if (input.requireLockedGlossary && !glossary?.locked) {
      throw new TranslationQaValidationError(
        `A locked Likert glossary is required for tenant "${tenantId}" and locale "${targetLocale}".`
      );
    }

    const evaluations: QuestionQaEvaluation[] = [];
    for (const item of input.items) {
      const evaluation = await this.evaluateQuestion({
        item,
        sourceLocale,
        targetLocale,
        threshold,
        glossary,
      });
      evaluations.push(evaluation);
    }

    const totalScore = evaluations.reduce((sum, item) => sum + item.semanticParityScore, 0);
    const overallParityScore = roundScore(totalScore / evaluations.length);
    const totalFlags = evaluations.reduce((sum, item) => sum + item.flags.length, 0);
    const passed = evaluations.every((item) => item.passed) && overallParityScore >= threshold;

    const auditLog = this.appendAuditLog({
      tenantId,
      surveyId,
      pinnedLocale: targetLocale,
      eventType: passed ? "backcheck_passed" : "backcheck_failed",
      summary: `Back-check for survey ${surveyId} (${sourceLocale} -> ${targetLocale}) ${passed ? "passed" : "failed"} with parity ${overallParityScore}.`,
      parityScore: overallParityScore,
      flagCount: totalFlags,
    });

    const result: BackCheckRunResult = Object.freeze({
      runId: this.nextId("qa_run"),
      tenantId,
      surveyId,
      sourceLocale,
      targetLocale,
      adapterId: this.adapter.adapterId,
      threshold,
      overallParityScore,
      passed,
      glossaryId: glossary?.glossaryId ?? null,
      evaluations: Object.freeze(evaluations),
      auditLogId: auditLog.logId,
      auditIntegrityHash: auditLog.integrityHash,
      createdAt: auditLog.recordedAt,
    });

    const existingRuns = this.runsByTenant.get(tenantId) ?? [];
    this.runsByTenant.set(tenantId, [...existingRuns, result]);
    return result;
  }

  listAuditLogs(tenantId: string, filter?: QaQueryFilter): readonly LocalePinnedAuditLog[] {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const normalizedLocale = filter?.locale ? normalizeLocale(filter.locale) : null;
    const surveyIdFilter = filter?.surveyId?.trim() || null;
    const logs = this.auditLogsByTenant.get(normalizedTenant) ?? [];

    return logs.filter((entry) => {
      if (normalizedLocale && entry.pinnedLocale !== normalizedLocale) {
        return false;
      }
      if (surveyIdFilter && entry.surveyId !== surveyIdFilter) {
        return false;
      }
      return true;
    });
  }

  verifyAuditChain(tenantId: string): boolean {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const logs = this.auditLogsByTenant.get(normalizedTenant) ?? [];
    let expectedPrevious = GENESIS_HASH as string;

    for (const entry of logs) {
      if (entry.previousHash !== expectedPrevious) {
        return false;
      }
      const recomputed = computeFnv1aHash(buildAuditPayload(entry));
      if (recomputed !== entry.integrityHash) {
        return false;
      }
      expectedPrevious = entry.integrityHash;
    }

    return true;
  }

  getSummary(tenantId: string, filter?: QaQueryFilter): QaSummaryResponse {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const normalizedLocale = filter?.locale ? normalizeLocale(filter.locale) : null;
    const surveyIdFilter = filter?.surveyId?.trim() || null;

    const allRuns = this.runsByTenant.get(normalizedTenant) ?? [];
    const runs = allRuns.filter((run) => {
      if (surveyIdFilter && run.surveyId !== surveyIdFilter) {
        return false;
      }
      if (normalizedLocale && run.targetLocale !== normalizedLocale) {
        return false;
      }
      return true;
    });

    const passedRuns = runs.filter((run) => run.passed).length;
    const failedRuns = runs.length - passedRuns;
    const averageParityScore =
      runs.length > 0
        ? roundScore(runs.reduce((sum, run) => sum + run.overallParityScore, 0) / runs.length)
        : 0;

    return {
      tenantId: normalizedTenant,
      surveyId: surveyIdFilter,
      locale: normalizedLocale,
      totalRuns: runs.length,
      passedRuns,
      failedRuns,
      averageParityScore,
      glossaries: this.listGlossaries(normalizedTenant, normalizedLocale ?? undefined),
      runs,
      auditLogs: this.listAuditLogs(normalizedTenant, filter),
    };
  }
}

let defaultService = new TranslationQaBackCheckService();

export function getDefaultTranslationQaBackCheckService(): TranslationQaBackCheckService {
  return defaultService;
}

export function resetDefaultTranslationQaBackCheckService(): void {
  defaultService = new TranslationQaBackCheckService();
}
