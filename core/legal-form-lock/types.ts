export type FormLifecycleStatus = "draft" | "in_review" | "locked";

export type ApprovalRole = "compliance" | "legal" | "security";

export type GovernanceRole = "form_author" | "governance_admin" | "hotfix_approver" | ApprovalRole;

export type SignoffStepStatus = "pending" | "approved" | "rejected";

export type LegalFormLockErrorCode =
  | "UNAUTHORIZED_TENANT"
  | "CROSS_TENANT_FORBIDDEN"
  | "UNAUTHORIZED_ROLE"
  | "FORM_NOT_FOUND"
  | "FORM_LOCKED_CONFLICT"
  | "INVALID_STATE_TRANSITION"
  | "OUT_OF_ORDER_SIGNOFF"
  | "VALIDATION_ERROR";

export interface FormFieldDefinition {
  readonly key: string;
  readonly label: string;
  readonly fieldType: "text" | "number" | "boolean" | "date" | "signature";
  readonly required: boolean;
  readonly legalClauseRef?: string;
}

export interface SignoffStep {
  readonly stepIndex: number;
  readonly role: ApprovalRole;
  readonly status: SignoffStepStatus;
  readonly actorId?: string;
  readonly decidedAt?: string;
  readonly comment?: string;
}

export interface HotfixMetadata {
  readonly incidentId: string;
  readonly justification: string;
  readonly approvedBy: string;
  readonly appliedAt: string;
}

export interface ImmutableFormVersion {
  readonly versionNumber: number;
  readonly versionHash: string;
  readonly parentVersionHash: string | null;
  readonly title: string;
  readonly fields: readonly FormFieldDefinition[];
  readonly lockedAt: string;
  readonly lockedBy: string;
  readonly signoffs: readonly SignoffStep[];
  readonly hotfix?: HotfixMetadata;
}

export type AuditActionType =
  | "FORM_CREATED"
  | "FORM_DRAFT_EDITED"
  | "FORM_SUBMITTED_FOR_REVIEW"
  | "SIGNOFF_STEP_APPROVED"
  | "SIGNOFF_STEP_REJECTED"
  | "FORM_LOCKED"
  | "ROGUE_EDIT_REJECTED"
  | "HOTFIX_APPLIED";

export interface AuditTrailEntry {
  readonly entryId: string;
  readonly sequence: number;
  readonly timestamp: string;
  readonly tenantId: string;
  readonly formId: string;
  readonly action: AuditActionType;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly previousEntryHash: string | null;
  readonly entryHash: string;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}

export type R03WebhookEventType =
  | "legal_form.created"
  | "legal_form.submitted_for_review"
  | "legal_form.step_approved"
  | "legal_form.step_rejected"
  | "legal_form.locked"
  | "legal_form.edit_rejected_locked"
  | "legal_form.hotfix_applied";

export interface R03WebhookPayload {
  readonly eventId: string;
  readonly specVersion: "R03";
  readonly featureCode: "R22-F68";
  readonly eventType: R03WebhookEventType;
  readonly tenantId: string;
  readonly formId: string;
  readonly status: FormLifecycleStatus;
  readonly versionNumber: number;
  readonly versionHash: string | null;
  readonly parentVersionHash: string | null;
  readonly occurredAt: string;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface LegalFormRecord {
  readonly formId: string;
  readonly tenantId: string;
  readonly title: string;
  readonly status: FormLifecycleStatus;
  readonly fields: readonly FormFieldDefinition[];
  readonly approvalChain: readonly ApprovalRole[];
  readonly signoffSteps: readonly SignoffStep[];
  readonly currentVersionNumber: number;
  readonly currentVersionHash: string | null;
  readonly versions: readonly ImmutableFormVersion[];
  readonly auditTrail: readonly AuditTrailEntry[];
  readonly webhookEvents: readonly R03WebhookPayload[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateFormInput {
  readonly tenantId: string;
  readonly formId?: string;
  readonly title: string;
  readonly fields: readonly FormFieldDefinition[];
  readonly approvalChain?: readonly ApprovalRole[];
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
}

export interface EditFormInput {
  readonly tenantId: string;
  readonly formId: string;
  readonly title?: string;
  readonly fields?: readonly FormFieldDefinition[];
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
}

export interface SubmitForReviewInput {
  readonly tenantId: string;
  readonly formId: string;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
}

export interface ApproveStepInput {
  readonly tenantId: string;
  readonly formId: string;
  readonly stepRole: ApprovalRole;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly comment?: string;
}

export interface RejectStepInput {
  readonly tenantId: string;
  readonly formId: string;
  readonly stepRole: ApprovalRole;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly reason: string;
}

export interface ApplyHotfixInput {
  readonly tenantId: string;
  readonly formId: string;
  readonly title?: string;
  readonly fields: readonly FormFieldDefinition[];
  readonly incidentId: string;
  readonly justification: string;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
}

export interface MutationResult {
  readonly form: LegalFormRecord;
  readonly emittedWebhooks: readonly R03WebhookPayload[];
}

export class LegalFormLockError extends Error {
  public readonly code: LegalFormLockErrorCode;
  public readonly statusCode: number;
  public readonly emittedWebhook?: R03WebhookPayload;

  public constructor(
    code: LegalFormLockErrorCode,
    statusCode: number,
    message: string,
    emittedWebhook?: R03WebhookPayload
  ) {
    super(message);
    this.name = "LegalFormLockError";
    this.code = code;
    this.statusCode = statusCode;
    this.emittedWebhook = emittedWebhook;
  }
}
