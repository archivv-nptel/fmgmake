import { z } from "zod";

export const FEATURE_ID = "R22-F07" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.hipaa_gdpr_zero_pii_consent_forms.v1" as const;

export const CONSENT_REGIMES = ["HIPAA_BAA", "GDPR_ART6", "GDPR_ART9"] as const;

export const ConsentRegimeSchema = z.enum(CONSENT_REGIMES);
export type ConsentRegime = z.infer<typeof ConsentRegimeSchema>;

export type ConsentStatus = "ACTIVE" | "ERASED";

export type PiiViolationKind = "EMAIL" | "SSN" | "PHONE" | "MRN";

export interface PiiDetectionResult {
  readonly detected: boolean;
  readonly kinds: readonly PiiViolationKind[];
  readonly fields: readonly string[];
}

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface ConsentReceipt {
  readonly receiptId: string;
  readonly tenantId: string;
  readonly subjectPseudonym: string;
  readonly regime: ConsentRegime;
  readonly policyVersion: string;
  readonly purposeCode: string;
  readonly status: ConsentStatus;
  readonly retentionDays: number;
  readonly expiresAt: string;
  readonly recordedAt: string;
  readonly recordedBy: string;
  readonly idempotencyKey: string;
  readonly cloudEventType: typeof CLOUD_EVENT_TYPE;
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly erasedAt: string | null;
  readonly erasedBy: string | null;
  readonly erasureReason: string | null;
  readonly tombstoneHash: string | null;
}

export const RecordConsentInputSchema = z.object({
  tenantId: z.string().trim().min(1).optional(),
  subjectToken: z.string().trim().min(1).max(256),
  regime: ConsentRegimeSchema,
  policyVersion: z.string().trim().min(1).max(64),
  purposeCode: z.string().trim().min(1).max(64),
  retentionDays: z.number().int().min(1).max(3650).default(365),
  idempotencyKey: z.string().trim().min(1).max(128),
  notes: z.string().max(500).optional(),
});

export type RecordConsentInput = z.input<typeof RecordConsentInputSchema>;

export const VerifyConsentInputSchema = z.object({
  tenantId: z.string().trim().min(1).optional(),
  subjectToken: z.string().trim().min(1).max(256),
  regime: ConsentRegimeSchema,
  policyVersion: z.string().trim().min(1).max(64).optional(),
});

export type VerifyConsentInput = z.input<typeof VerifyConsentInputSchema>;

export const SetDegradedModeInputSchema = z.object({
  tenantId: z.string().trim().min(1).optional(),
  degraded: z.boolean(),
  reason: z.string().trim().min(1).max(256).optional(),
});

export type SetDegradedModeInput = z.input<typeof SetDegradedModeInputSchema>;

export const EraseConsentInputSchema = z.object({
  receiptId: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(256).optional(),
});

export type EraseConsentInput = z.input<typeof EraseConsentInputSchema>;

export type ConsentErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "PII_DETECTED"
  | "NOT_FOUND"
  | "DEGRADED_MODE_BLOCKED";

export class ConsentLedgerError extends Error {
  readonly code: ConsentErrorCode;
  readonly status: number;
  readonly details: readonly string[];

  constructor(code: ConsentErrorCode, status: number, message: string, details: readonly string[] = []) {
    super(message);
    this.name = "ConsentLedgerError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface RecordConsentResult {
  readonly receipt: ConsentReceipt;
  readonly deduplicated: boolean;
}

export interface ConsentVerificationResult {
  readonly valid: boolean;
  readonly subjectPseudonym: string;
  readonly regime: ConsentRegime;
  readonly activeReceiptId: string | null;
  readonly policyVersion: string | null;
  readonly expiresAt: string | null;
}

export interface DegradedModeState {
  readonly degraded: boolean;
  readonly reason: string | null;
  readonly updatedAt: string | null;
  readonly updatedBy: string | null;
}

export interface RetentionPurgeResult {
  readonly erasedCount: number;
  readonly receiptIds: readonly string[];
}

export interface ConsentLedgerSummary {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly cloudEventType: typeof CLOUD_EVENT_TYPE;
  readonly tenantId: string;
  readonly degradedMode: DegradedModeState;
  readonly totalReceipts: number;
  readonly activeReceipts: number;
  readonly erasedReceipts: number;
  readonly blockedPiiAttempts: number;
  readonly regimeCounts: Record<ConsentRegime, number>;
  readonly dueForErasureCount: number;
  readonly recentReceipts: readonly ConsentReceipt[];
}
