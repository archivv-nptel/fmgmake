export const STRICT_MIN_ANONYMITY_K = 5;
export const R08_E2EE_PROTOCOL = "R08-E2EE-v1";
export const R38_THEME_SCHEMA_VERSION = "R38-EX-THEME-v1";

export type ExActorRole = "hr_admin" | "ex_analyst" | "people_manager" | "employee";

export type ExSurveyMode = "pulse" | "review_360";

export type ExCycleStatus = "active" | "closed";

export type ThemeSentimentBand = "positive" | "neutral" | "concern";

export type UnitDispositionStatus = "published" | "rolled_up" | "suppressed";

export interface RebacActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly ExActorRole[];
  readonly allowedOrgUnitIds?: readonly string[];
}

export interface OrgUnit {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface R08E2eeEnvelopeMetadata {
  readonly protocol: typeof R08_E2EE_PROTOCOL;
  readonly keyId: string;
  readonly algorithm: "AES-256-GCM" | "XChaCha20-Poly1305";
  readonly ciphertextDigest: string;
  readonly nonce: string;
  readonly encryptedAt: string;
}

export interface ExSurveyCycle {
  readonly id: string;
  readonly tenantId: string;
  readonly title: string;
  readonly mode: ExSurveyMode;
  readonly kThreshold: number;
  readonly status: ExCycleStatus;
  readonly orgUnits: readonly OrgUnit[];
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface CreateCycleInput {
  readonly title: string;
  readonly mode: ExSurveyMode;
  readonly kThreshold?: number;
  readonly orgUnits: readonly OrgUnit[];
  readonly createdAt?: string;
}

export interface SubmitResponseInput {
  readonly cycleId: string;
  readonly orgUnitId: string;
  readonly respondentId: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly themes: readonly string[];
  readonly e2eeEnvelope: R08E2eeEnvelopeMetadata;
  readonly submittedAt?: string;
}

export interface StoredExResponse {
  readonly id: string;
  readonly tenantId: string;
  readonly cycleId: string;
  readonly orgUnitId: string;
  readonly respondentHash: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly themes: readonly string[];
  readonly e2eeEnvelope: R08E2eeEnvelopeMetadata;
  readonly submittedAt: string;
}

export interface SubmitResponseReceipt {
  readonly submissionId: string;
  readonly cycleId: string;
  readonly orgUnitId: string;
  readonly e2eeProtocol: typeof R08_E2EE_PROTOCOL;
  readonly e2eeKeyId: string;
  readonly recordedAt: string;
}

export interface AnonymizedUnitAggregate {
  readonly unitId: string;
  readonly unitName: string;
  readonly absorbedUnitIds: readonly string[];
  readonly uniqueRespondentCount: number;
  readonly dimensionAverages: Readonly<Record<string, number>>;
  readonly overallAverage: number;
  readonly e2eeVerifiedCount: number;
}

export interface UnitDisposition {
  readonly unitId: string;
  readonly unitName: string;
  readonly disposition: UnitDispositionStatus;
  readonly rolledUpIntoUnitId: string | null;
}

export interface R08E2eeAuditSummary {
  readonly protocol: typeof R08_E2EE_PROTOCOL;
  readonly verifiedEnvelopeCount: number;
  readonly keyIds: readonly string[];
  readonly allVerified: boolean;
}

export interface AnonymizedThemeSummary {
  readonly theme: string;
  readonly mentionCount: number;
  readonly uniqueRespondentCount: number;
  readonly averageScore: number;
  readonly sentimentBand: ThemeSentimentBand;
}

export interface R38AnonymizedThemePayload {
  readonly schemaVersion: typeof R38_THEME_SCHEMA_VERSION;
  readonly cycleId: string;
  readonly tenantId: string;
  readonly kThreshold: number;
  readonly suppressed: boolean;
  readonly themes: readonly AnonymizedThemeSummary[];
}

export interface ExAggregateReport {
  readonly cycleId: string;
  readonly tenantId: string;
  readonly title: string;
  readonly mode: ExSurveyMode;
  readonly kThreshold: number;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly totalUniqueRespondents: number | null;
  readonly publishedUnits: readonly AnonymizedUnitAggregate[];
  readonly unitDispositions: readonly UnitDisposition[];
  readonly e2eeSummary: R08E2eeAuditSummary;
  readonly r38ThemePayload: R38AnonymizedThemePayload;
}

export type ExSuiteErrorCode = "VALIDATION_ERROR" | "FORBIDDEN_TENANT" | "FORBIDDEN_ROLE" | "NOT_FOUND";

export class ExSuiteError extends Error {
  public readonly code: ExSuiteErrorCode;
  public readonly statusCode: number;

  public constructor(code: ExSuiteErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "ExSuiteError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
