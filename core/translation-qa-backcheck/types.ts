export const DEFAULT_PARITY_THRESHOLD = 0.95 as const;

export const SUPPORTED_LIKERT_SCALE_SIZES = [5, 7] as const;
export type LikertScaleSize = (typeof SUPPORTED_LIKERT_SCALE_SIZES)[number];

export const LIKERT_POLARITIES = ["negative", "neutral", "positive"] as const;
export type LikertPolarity = (typeof LIKERT_POLARITIES)[number];

export const LIKERT_SHIFT_ISSUES = ["label_mismatch", "polarity_inversion", "scale_length_mismatch"] as const;
export type LikertShiftIssue = (typeof LIKERT_SHIFT_ISSUES)[number];

export const AUDIT_EVENT_TYPES = ["glossary_registered", "backcheck_passed", "backcheck_failed"] as const;
export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export interface LikertAnchor {
  readonly position: number;
  readonly sourceLabel: string;
  readonly lockedTargetLabel: string;
  readonly polarity: LikertPolarity;
}

export interface LockedLikertGlossary {
  readonly glossaryId: string;
  readonly tenantId: string;
  readonly locale: string;
  readonly scaleSize: LikertScaleSize;
  readonly locked: boolean;
  readonly anchors: readonly LikertAnchor[];
  readonly version: number;
  readonly updatedAt: string;
}

export interface RegisterGlossaryInput {
  readonly tenantId: string;
  readonly locale: string;
  readonly scaleSize: LikertScaleSize;
  readonly anchors: readonly LikertAnchor[];
  readonly locked?: boolean;
}

export interface BackTranslationAdapterRequest {
  readonly translatedText: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
}

export interface BackTranslationAdapter {
  readonly adapterId: string;
  backTranslate(input: BackTranslationAdapterRequest): Promise<string> | string;
}

export interface SurveyQuestionQaItem {
  readonly questionId: string;
  readonly sourceText: string;
  readonly translatedText: string;
  readonly backTranslatedText?: string;
  readonly translatedScaleLabels?: readonly string[];
}

export interface LikertShiftFinding {
  readonly position: number;
  readonly expectedTargetLabel: string;
  readonly actualTargetLabel: string;
  readonly issue: LikertShiftIssue;
}

export interface QuestionQaEvaluation {
  readonly questionId: string;
  readonly sourceText: string;
  readonly translatedText: string;
  readonly backTranslatedText: string;
  readonly tokenOverlapScore: number;
  readonly polarityScore: number;
  readonly likertAnchorScore: number;
  readonly semanticParityScore: number;
  readonly passed: boolean;
  readonly likertShifts: readonly LikertShiftFinding[];
  readonly flags: readonly string[];
}

export interface RunBackCheckInput {
  readonly tenantId: string;
  readonly surveyId: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly threshold?: number;
  readonly items: readonly SurveyQuestionQaItem[];
  readonly requireLockedGlossary?: boolean;
}

export interface BackCheckRunResult {
  readonly runId: string;
  readonly tenantId: string;
  readonly surveyId: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly adapterId: string;
  readonly threshold: number;
  readonly overallParityScore: number;
  readonly passed: boolean;
  readonly glossaryId: string | null;
  readonly evaluations: readonly QuestionQaEvaluation[];
  readonly auditLogId: string;
  readonly auditIntegrityHash: string;
  readonly createdAt: string;
}

export interface LocalePinnedAuditLog {
  readonly logId: string;
  readonly tenantId: string;
  readonly surveyId: string | null;
  readonly pinnedLocale: string;
  readonly eventType: AuditEventType;
  readonly summary: string;
  readonly parityScore: number | null;
  readonly flagCount: number;
  readonly previousHash: string;
  readonly integrityHash: string;
  readonly recordedAt: string;
}

export interface QaQueryFilter {
  readonly surveyId?: string;
  readonly locale?: string;
}

export interface QaSummaryResponse {
  readonly tenantId: string;
  readonly surveyId: string | null;
  readonly locale: string | null;
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly failedRuns: number;
  readonly averageParityScore: number;
  readonly glossaries: readonly LockedLikertGlossary[];
  readonly runs: readonly BackCheckRunResult[];
  readonly auditLogs: readonly LocalePinnedAuditLog[];
}
