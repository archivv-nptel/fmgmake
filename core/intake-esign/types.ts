export type ComplianceProfile = "eIDAS" | "ESIGN" | "HIPAA";

export type EnvelopeLifecycleState = "queued_outbox" | "sent_for_signature" | "signed" | "voided";

export type R33ServiceHealth = "healthy" | "degraded" | "down";

export type RebacRole = "owner" | "admin" | "operator" | "auditor" | "viewer";

export interface RebacActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly role: RebacRole;
  readonly permissions?: readonly string[];
}

export interface IntakeSigner {
  readonly signerId: string;
  readonly fullName: string;
  readonly email: string;
  readonly role: string;
}

export interface IntakeWebhookPayload {
  readonly submissionId: string;
  readonly formId: string;
  readonly submittedAtMs: number;
  readonly complianceProfile: ComplianceProfile;
  readonly documentTitle: string;
  readonly signers: readonly IntakeSigner[];
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface R01PdfManifestMetadata {
  readonly manifestId: string;
  readonly schemaVersion: "r01-v1";
  readonly documentTitle: string;
  readonly pageCount: number;
  readonly complianceProfile: ComplianceProfile;
  readonly complianceControls: readonly string[];
  readonly payloadSeal: string;
  readonly generatedAtMs: number;
}

export interface AuditTrailEntry {
  readonly entryId: string;
  readonly envelopeId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly action: string;
  readonly fromState: EnvelopeLifecycleState | null;
  readonly toState: EnvelopeLifecycleState;
  readonly timestampMs: number;
  readonly sealSnapshot: string;
  readonly detail: string;
}

export interface OutboxHoldRecord {
  readonly envelopeId: string;
  readonly tenantId: string;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly nextRetryAtMs: number;
  readonly lastAttemptAtMs: number;
  readonly reason: string;
}

export interface R33EsignEnvelope {
  readonly envelopeId: string;
  readonly tenantId: string;
  readonly submissionId: string;
  readonly formId: string;
  readonly complianceProfile: ComplianceProfile;
  readonly state: EnvelopeLifecycleState;
  readonly payloadSeal: string;
  readonly manifest: R01PdfManifestMetadata;
  readonly signers: readonly IntakeSigner[];
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly sentAtMs?: number;
  readonly signedAtMs?: number;
  readonly voidedAtMs?: number;
  readonly outbox?: OutboxHoldRecord;
  readonly auditTrail: readonly AuditTrailEntry[];
}

export interface DrainOutboxOptions {
  readonly force?: boolean;
}

export interface DrainOutboxResult {
  readonly attempted: number;
  readonly dispatched: readonly string[];
  readonly requeued: readonly string[];
  readonly exhausted: readonly string[];
}

export interface SealVerificationResult {
  readonly valid: boolean;
  readonly expectedSeal: string;
  readonly actualSeal: string;
}

export interface ListEnvelopesFilter {
  readonly state?: EnvelopeLifecycleState;
}

export interface IntakeEsignServiceOptions {
  readonly nowMs?: () => number;
  readonly baseRetryDelayMs?: number;
  readonly maxRetries?: number;
  readonly initialHealth?: R33ServiceHealth;
}
