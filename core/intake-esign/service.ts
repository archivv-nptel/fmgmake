import type {
  AuditTrailEntry,
  ComplianceProfile,
  DrainOutboxOptions,
  DrainOutboxResult,
  EnvelopeLifecycleState,
  IntakeEsignServiceOptions,
  IntakeSigner,
  IntakeWebhookPayload,
  ListEnvelopesFilter,
  OutboxHoldRecord,
  R01PdfManifestMetadata,
  R33EsignEnvelope,
  R33ServiceHealth,
  RebacActorContext,
  RebacRole,
  SealVerificationResult,
} from "./types";

export type IntakeEsignErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_PAYLOAD"
  | "INVALID_STATE";

export class IntakeEsignError extends Error {
  public readonly code: IntakeEsignErrorCode;
  public readonly httpStatus: number;

  public constructor(code: IntakeEsignErrorCode, message: string, httpStatus: number) {
    super(message);
    this.name = "IntakeEsignError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const FNV_PRIME_32 = 0x01000193;
const FNV_OFFSETS: readonly number[] = [0x811c9dc5, 0x050c5d1f, 0x9e3779b9, 0x243f6a88];

const COMPLIANCE_CONTROLS: Readonly<Record<ComplianceProfile, readonly string[]>> = {
  eIDAS: ["qualified-electronic-seal", "eu-timestamp-authority", "signer-identity-assurance"],
  ESIGN: ["consumer-consent-disclosure", "intent-to-sign-capture", "tamper-evident-audit-log"],
  HIPAA: ["phi-encryption-at-rest", "baa-covered-entity-log", "minimum-necessary-disclosure"],
};

const WRITE_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "operator"]);
const ADMIN_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin"]);

function fnv1a32Lane(input: string, offsetBasis: number): string {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME_32) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).toSorted();
    const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeFnv1aSeal(payload: unknown): string {
  const canonical = canonicalizeJson(payload);
  const segments = FNV_OFFSETS.map((offset, idx) => fnv1a32Lane(`${idx}:${canonical}`, offset));
  return `fnv1a128:${segments.join("")}`;
}

function assertActorContext(actor: RebacActorContext): void {
  if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
    throw new IntakeEsignError(
      "UNAUTHORIZED",
      "ReBAC actor context requires non-empty tenantId and actorId.",
      401
    );
  }
}

function assertWritePermission(actor: RebacActorContext): void {
  assertActorContext(actor);
  if (!WRITE_ROLES.has(actor.role)) {
    throw new IntakeEsignError(
      "FORBIDDEN",
      `Role "${actor.role}" is not permitted to mutate e-sign envelopes.`,
      403
    );
  }
}

function assertAdminPermission(actor: RebacActorContext): void {
  assertActorContext(actor);
  if (!ADMIN_ROLES.has(actor.role)) {
    throw new IntakeEsignError(
      "FORBIDDEN",
      `Role "${actor.role}" is not permitted to manage R33 service health.`,
      403
    );
  }
}

function validateWebhookPayload(payload: IntakeWebhookPayload): void {
  if (payload.submissionId.trim().length === 0 || payload.formId.trim().length === 0) {
    throw new IntakeEsignError("INVALID_PAYLOAD", "submissionId and formId must be non-empty.", 400);
  }
  if (payload.documentTitle.trim().length === 0) {
    throw new IntakeEsignError("INVALID_PAYLOAD", "documentTitle must be non-empty.", 400);
  }
  if (payload.signers.length === 0) {
    throw new IntakeEsignError(
      "INVALID_PAYLOAD",
      "At least one signer is required to create an R33 e-sign envelope.",
      400
    );
  }
}

function cloneSigner(signer: IntakeSigner): IntakeSigner {
  return Object.freeze({ ...signer });
}

function cloneAuditEntry(entry: AuditTrailEntry): AuditTrailEntry {
  return Object.freeze({ ...entry });
}

function freezeEnvelope(envelope: R33EsignEnvelope): R33EsignEnvelope {
  const manifest: R01PdfManifestMetadata = Object.freeze({
    ...envelope.manifest,
    complianceControls: Object.freeze([...envelope.manifest.complianceControls]),
  });
  const signers = Object.freeze(envelope.signers.map(cloneSigner));
  const auditTrail = Object.freeze(envelope.auditTrail.map(cloneAuditEntry));
  const outbox = envelope.outbox ? Object.freeze({ ...envelope.outbox }) : undefined;

  return Object.freeze({
    envelopeId: envelope.envelopeId,
    tenantId: envelope.tenantId,
    submissionId: envelope.submissionId,
    formId: envelope.formId,
    complianceProfile: envelope.complianceProfile,
    state: envelope.state,
    payloadSeal: envelope.payloadSeal,
    manifest,
    signers,
    createdAtMs: envelope.createdAtMs,
    updatedAtMs: envelope.updatedAtMs,
    ...(envelope.sentAtMs !== undefined ? { sentAtMs: envelope.sentAtMs } : {}),
    ...(envelope.signedAtMs !== undefined ? { signedAtMs: envelope.signedAtMs } : {}),
    ...(envelope.voidedAtMs !== undefined ? { voidedAtMs: envelope.voidedAtMs } : {}),
    ...(outbox !== undefined ? { outbox } : {}),
    auditTrail,
  });
}

function withoutOutbox(envelope: R33EsignEnvelope): Omit<R33EsignEnvelope, "outbox"> {
  return {
    envelopeId: envelope.envelopeId,
    tenantId: envelope.tenantId,
    submissionId: envelope.submissionId,
    formId: envelope.formId,
    complianceProfile: envelope.complianceProfile,
    state: envelope.state,
    payloadSeal: envelope.payloadSeal,
    manifest: envelope.manifest,
    signers: envelope.signers,
    createdAtMs: envelope.createdAtMs,
    updatedAtMs: envelope.updatedAtMs,
    ...(envelope.sentAtMs !== undefined ? { sentAtMs: envelope.sentAtMs } : {}),
    ...(envelope.signedAtMs !== undefined ? { signedAtMs: envelope.signedAtMs } : {}),
    ...(envelope.voidedAtMs !== undefined ? { voidedAtMs: envelope.voidedAtMs } : {}),
    auditTrail: envelope.auditTrail,
  };
}

function estimatePageCount(fields: Readonly<Record<string, unknown>>): number {
  const fieldCount = Object.keys(fields).length;
  return Math.max(1, Math.ceil(fieldCount / 8));
}

export class IntakeEsignService {
  private readonly nowMs: () => number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetries: number;
  private readonly envelopes = new Map<string, R33EsignEnvelope>();
  private readonly outbox = new Map<string, OutboxHoldRecord>();
  private r33Health: R33ServiceHealth;
  private sequence = 0;

  public constructor(options: IntakeEsignServiceOptions = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 5;
    this.r33Health = options.initialHealth ?? "healthy";
  }

  public getR33Health(): R33ServiceHealth {
    return this.r33Health;
  }

  public setR33Health(actor: RebacActorContext, health: R33ServiceHealth): R33ServiceHealth {
    assertAdminPermission(actor);
    this.r33Health = health;
    return this.r33Health;
  }

  public ingestIntakeWebhook(actor: RebacActorContext, payload: IntakeWebhookPayload): R33EsignEnvelope {
    assertWritePermission(actor);
    validateWebhookPayload(payload);

    const now = this.nowMs();
    const envelopeId = this.nextId("env");
    const payloadSeal = computeFnv1aSeal(payload);
    const manifest = this.buildR01Manifest(payload, payloadSeal, now);
    const isHealthy = this.r33Health === "healthy";
    const initialState: EnvelopeLifecycleState = isHealthy ? "sent_for_signature" : "queued_outbox";

    const outboxRecord = isHealthy ? undefined : this.createOutboxHold(envelopeId, actor.tenantId, now);

    const initialAudit = this.createAuditEntry({
      envelopeId,
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      action: isHealthy ? "envelope.dispatched" : "envelope.queued_outbox",
      fromState: null,
      toState: initialState,
      timestampMs: now,
      sealSnapshot: payloadSeal,
      detail: isHealthy
        ? "Dispatched directly to R33 e-sign service."
        : `Held in outbox buffer because R33 health is ${this.r33Health}.`,
    });

    const envelope = freezeEnvelope({
      envelopeId,
      tenantId: actor.tenantId,
      submissionId: payload.submissionId,
      formId: payload.formId,
      complianceProfile: payload.complianceProfile,
      state: initialState,
      payloadSeal,
      manifest,
      signers: payload.signers,
      createdAtMs: now,
      updatedAtMs: now,
      ...(isHealthy ? { sentAtMs: now } : {}),
      ...(outboxRecord !== undefined ? { outbox: outboxRecord } : {}),
      auditTrail: [initialAudit],
    });

    this.envelopes.set(envelopeId, envelope);
    if (outboxRecord !== undefined) {
      this.outbox.set(envelopeId, outboxRecord);
    }
    return envelope;
  }

  public drainOutbox(actor: RebacActorContext, options: DrainOutboxOptions = {}): DrainOutboxResult {
    assertWritePermission(actor);
    const now = this.nowMs();
    const force = options.force === true;

    const dispatched: string[] = [];
    const requeued: string[] = [];
    const exhausted: string[] = [];
    let attempted = 0;

    for (const record of Array.from(this.outbox.values())) {
      if (record.tenantId !== actor.tenantId) {
        continue;
      }
      if (!force && record.nextRetryAtMs > now) {
        continue;
      }

      attempted += 1;
      const outcome = this.processOutboxRecord(actor, record, now);
      if (outcome === "dispatched") {
        dispatched.push(record.envelopeId);
      } else if (outcome === "requeued") {
        requeued.push(record.envelopeId);
      } else {
        exhausted.push(record.envelopeId);
      }
    }

    return { attempted, dispatched, requeued, exhausted };
  }

  public markSigned(actor: RebacActorContext, envelopeId: string, signerId: string): R33EsignEnvelope {
    assertWritePermission(actor);
    const existing = this.requireTenantEnvelope(actor, envelopeId);

    if (existing.state !== "sent_for_signature") {
      throw new IntakeEsignError(
        "INVALID_STATE",
        `Cannot mark envelope in state "${existing.state}" as signed.`,
        409
      );
    }

    const signerExists = existing.signers.some((s) => s.signerId === signerId);
    if (!signerExists) {
      throw new IntakeEsignError(
        "INVALID_PAYLOAD",
        `Signer "${signerId}" is not registered on envelope "${envelopeId}".`,
        400
      );
    }

    const now = this.nowMs();
    const auditEntry = this.createAuditEntry({
      envelopeId,
      tenantId: existing.tenantId,
      actorId: actor.actorId,
      action: "envelope.signed",
      fromState: existing.state,
      toState: "signed",
      timestampMs: now,
      sealSnapshot: existing.payloadSeal,
      detail: `Envelope signed by signer "${signerId}".`,
    });

    const updated = freezeEnvelope({
      ...existing,
      state: "signed",
      updatedAtMs: now,
      signedAtMs: now,
      auditTrail: [...existing.auditTrail, auditEntry],
    });

    this.envelopes.set(envelopeId, updated);
    return updated;
  }

  public voidEnvelope(actor: RebacActorContext, envelopeId: string, reason: string): R33EsignEnvelope {
    assertWritePermission(actor);
    const existing = this.requireTenantEnvelope(actor, envelopeId);

    if (existing.state === "signed" || existing.state === "voided") {
      throw new IntakeEsignError(
        "INVALID_STATE",
        `Cannot void envelope in terminal state "${existing.state}".`,
        409
      );
    }

    const trimmedReason = reason.trim();
    const detail =
      trimmedReason.length > 0 ? `Envelope voided: ${trimmedReason}` : "Envelope voided by operator.";

    const now = this.nowMs();
    const auditEntry = this.createAuditEntry({
      envelopeId,
      tenantId: existing.tenantId,
      actorId: actor.actorId,
      action: "envelope.voided",
      fromState: existing.state,
      toState: "voided",
      timestampMs: now,
      sealSnapshot: existing.payloadSeal,
      detail,
    });

    this.outbox.delete(envelopeId);

    const updated = freezeEnvelope({
      ...withoutOutbox(existing),
      state: "voided",
      updatedAtMs: now,
      voidedAtMs: now,
      auditTrail: [...existing.auditTrail, auditEntry],
    });

    this.envelopes.set(envelopeId, updated);
    return updated;
  }

  public getEnvelope(actor: RebacActorContext, envelopeId: string): R33EsignEnvelope {
    assertActorContext(actor);
    return this.requireTenantEnvelope(actor, envelopeId);
  }

  public listEnvelopes(
    actor: RebacActorContext,
    filter: ListEnvelopesFilter = {}
  ): readonly R33EsignEnvelope[] {
    assertActorContext(actor);
    const results: R33EsignEnvelope[] = [];
    for (const envelope of this.envelopes.values()) {
      if (envelope.tenantId !== actor.tenantId) {
        continue;
      }
      if (filter.state !== undefined && envelope.state !== filter.state) {
        continue;
      }
      results.push(envelope);
    }
    return results;
  }

  public verifyPayloadSeal(
    actor: RebacActorContext,
    envelopeId: string,
    payload: IntakeWebhookPayload
  ): SealVerificationResult {
    assertActorContext(actor);
    const existing = this.requireTenantEnvelope(actor, envelopeId);
    const actualSeal = computeFnv1aSeal(payload);
    return {
      valid: actualSeal === existing.payloadSeal,
      expectedSeal: existing.payloadSeal,
      actualSeal,
    };
  }

  private processOutboxRecord(
    actor: RebacActorContext,
    record: OutboxHoldRecord,
    now: number
  ): "dispatched" | "requeued" | "exhausted" {
    const existing = this.envelopes.get(record.envelopeId);
    if (!existing || existing.state !== "queued_outbox") {
      this.outbox.delete(record.envelopeId);
      return "exhausted";
    }

    if (this.r33Health === "healthy") {
      this.dispatchHeldEnvelope(actor, existing, now);
      return "dispatched";
    }

    return this.retryHeldEnvelope(actor, existing, record, now);
  }

  private dispatchHeldEnvelope(actor: RebacActorContext, existing: R33EsignEnvelope, now: number): void {
    this.outbox.delete(existing.envelopeId);
    const auditEntry = this.createAuditEntry({
      envelopeId: existing.envelopeId,
      tenantId: existing.tenantId,
      actorId: actor.actorId,
      action: "outbox.replayed",
      fromState: "queued_outbox",
      toState: "sent_for_signature",
      timestampMs: now,
      sealSnapshot: existing.payloadSeal,
      detail: "Replayed held envelope after R33 service recovery.",
    });

    const updated = freezeEnvelope({
      ...withoutOutbox(existing),
      state: "sent_for_signature",
      updatedAtMs: now,
      sentAtMs: now,
      auditTrail: [...existing.auditTrail, auditEntry],
    });
    this.envelopes.set(existing.envelopeId, updated);
  }

  private retryHeldEnvelope(
    actor: RebacActorContext,
    existing: R33EsignEnvelope,
    record: OutboxHoldRecord,
    now: number
  ): "requeued" | "exhausted" {
    const nextRetryCount = record.retryCount + 1;
    const isExhausted = nextRetryCount >= record.maxRetries;
    const backoffDelay = this.baseRetryDelayMs * 2 ** nextRetryCount;

    const updatedRecord: OutboxHoldRecord = {
      ...record,
      retryCount: nextRetryCount,
      lastAttemptAtMs: now,
      nextRetryAtMs: now + backoffDelay,
      reason: isExhausted
        ? `Max retries (${record.maxRetries}) reached while R33 is ${this.r33Health}.`
        : `Retry ${nextRetryCount} deferred; R33 health is ${this.r33Health}.`,
    };

    const auditEntry = this.createAuditEntry({
      envelopeId: existing.envelopeId,
      tenantId: existing.tenantId,
      actorId: actor.actorId,
      action: isExhausted ? "outbox.retry_exhausted" : "outbox.retry_deferred",
      fromState: "queued_outbox",
      toState: "queued_outbox",
      timestampMs: now,
      sealSnapshot: existing.payloadSeal,
      detail: updatedRecord.reason,
    });

    const updatedEnvelope = freezeEnvelope({
      ...existing,
      updatedAtMs: now,
      outbox: updatedRecord,
      auditTrail: [...existing.auditTrail, auditEntry],
    });

    this.outbox.set(existing.envelopeId, updatedRecord);
    this.envelopes.set(existing.envelopeId, updatedEnvelope);
    return isExhausted ? "exhausted" : "requeued";
  }

  private buildR01Manifest(
    payload: IntakeWebhookPayload,
    payloadSeal: string,
    now: number
  ): R01PdfManifestMetadata {
    return {
      manifestId: this.nextId("r01"),
      schemaVersion: "r01-v1",
      documentTitle: payload.documentTitle,
      pageCount: estimatePageCount(payload.fields),
      complianceProfile: payload.complianceProfile,
      complianceControls: COMPLIANCE_CONTROLS[payload.complianceProfile],
      payloadSeal,
      generatedAtMs: now,
    };
  }

  private createOutboxHold(envelopeId: string, tenantId: string, now: number): OutboxHoldRecord {
    return {
      envelopeId,
      tenantId,
      retryCount: 0,
      maxRetries: this.maxRetries,
      nextRetryAtMs: now + this.baseRetryDelayMs,
      lastAttemptAtMs: now,
      reason: `R33 service is ${this.r33Health}; held in outbox retry buffer.`,
    };
  }

  private createAuditEntry(input: Omit<AuditTrailEntry, "entryId">): AuditTrailEntry {
    return {
      entryId: this.nextId("aud"),
      ...input,
    };
  }

  private requireTenantEnvelope(actor: RebacActorContext, envelopeId: string): R33EsignEnvelope {
    const envelope = this.envelopes.get(envelopeId);
    if (!envelope || envelope.tenantId !== actor.tenantId) {
      throw new IntakeEsignError(
        "NOT_FOUND",
        `Envelope "${envelopeId}" was not found for tenant "${actor.tenantId}".`,
        404
      );
    }
    return envelope;
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${this.sequence.toString().padStart(6, "0")}`;
  }
}

export function createDefaultIntakeEsignService(options?: IntakeEsignServiceOptions): IntakeEsignService {
  return new IntakeEsignService(options);
}
