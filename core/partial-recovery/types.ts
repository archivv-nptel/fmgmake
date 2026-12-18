export const PARTIAL_RECOVERY_TTL_MS = 1_209_600_000; // 14 days in milliseconds

export type RebacRole = "owner" | "admin" | "editor" | "viewer" | "system";

export interface ActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly RebacRole[];
}

export type DraftFieldValue = string | number | boolean | null;

export type DraftFields = Readonly<Record<string, DraftFieldValue>>;

export type PartialDraftStatus = "in_progress" | "resumed" | "completed" | "expired";

export interface EncryptedPayloadEnvelope {
  readonly algorithm: "fnv1a-xor-v1";
  readonly keyId: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly integrityMac: string;
  readonly encryptedAt: number;
}

export interface PartialSubmissionDraft {
  readonly draftId: string;
  readonly tenantId: string;
  readonly formId: string;
  readonly respondentEmail: string;
  readonly currentPageIndex: number;
  readonly totalPages: number;
  readonly status: PartialDraftStatus;
  readonly envelope: EncryptedPayloadEnvelope;
  readonly resumeTokenHash: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt: number;
  readonly resumedAt?: number;
  readonly completedAt?: number;
  readonly reminderCount: number;
}

export interface AutosaveDraftInput {
  readonly draftId?: string;
  readonly formId: string;
  readonly respondentEmail: string;
  readonly currentPageIndex: number;
  readonly totalPages: number;
  readonly fields: DraftFields;
  readonly nowMs?: number;
}

export interface AutosaveDraftResult {
  readonly draft: PartialSubmissionDraft;
  readonly resumeToken: string;
  readonly magicLinkPath: string;
}

export interface ResumeDraftResult {
  readonly draftId: string;
  readonly formId: string;
  readonly respondentEmail: string;
  readonly currentPageIndex: number;
  readonly totalPages: number;
  readonly status: PartialDraftStatus;
  readonly fields: Record<string, DraftFieldValue>;
  readonly expiresAt: number;
}

export interface PurgeExpiredResult {
  readonly purgedDraftIds: readonly string[];
  readonly purgedCount: number;
  readonly remainingCount: number;
  readonly sweptAt: number;
}

export interface CompletionLiftStats {
  readonly tenantId: string;
  readonly formId?: string;
  readonly totalDrafts: number;
  readonly resumedCount: number;
  readonly completedFromStartCount: number;
  readonly completedAfterResumeCount: number;
  readonly expiredCount: number;
  readonly baselineCompletionRate: number;
  readonly recoveredCompletionRate: number;
  readonly completionLiftPoints: number;
}

export type RecoveryReminderChannel = "R25_EMAIL" | "R03_WEBHOOK";

export interface RecoveryReminderRequest {
  readonly channel: RecoveryReminderChannel;
  readonly formId?: string;
  readonly minIdleMs?: number;
  readonly nowMs?: number;
}

export interface RecoveryReminderPayload {
  readonly reminderId: string;
  readonly channel: RecoveryReminderChannel;
  readonly tenantId: string;
  readonly formId: string;
  readonly draftId: string;
  readonly recipientEmail: string;
  readonly resumePageIndex: number;
  readonly totalPages: number;
  readonly magicLinkUrl: string;
  readonly expiresAt: number;
  readonly dispatchedAt: number;
}

export interface PartialRecoveryServiceOptions {
  readonly signingSecret?: string;
  readonly keyId?: string;
  readonly baseResumeUrl?: string;
  readonly ttlMs?: number;
}

export type PartialRecoveryErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_TOKEN"
  | "EXPIRED_DRAFT"
  | "INVALID_INPUT"
  | "ALREADY_COMPLETED";

export class PartialRecoveryError extends Error {
  readonly code: PartialRecoveryErrorCode;
  readonly statusCode: number;

  constructor(code: PartialRecoveryErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "PartialRecoveryError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
