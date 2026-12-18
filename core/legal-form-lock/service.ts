import { LegalFormLockError } from "./types";
import type {
  ApplyHotfixInput,
  ApprovalRole,
  ApproveStepInput,
  AuditActionType,
  AuditTrailEntry,
  CreateFormInput,
  EditFormInput,
  FormFieldDefinition,
  GovernanceRole,
  ImmutableFormVersion,
  LegalFormRecord,
  MutationResult,
  R03WebhookEventType,
  R03WebhookPayload,
  RejectStepInput,
  SignoffStep,
  SubmitForReviewInput,
} from "./types";

const DEFAULT_APPROVAL_CHAIN: readonly ApprovalRole[] = ["compliance", "legal", "security"];

const FNV_OFFSET_BASIS_A = 0x811c9dc5;
const FNV_OFFSET_BASIS_B = 0x050c5d1f;
const FNV_PRIME = 0x01000193;

function fnv1a32(input: string, offsetBasis: number): string {
  let hash = offsetBasis >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeFnv1aHash(payload: string): string {
  const partA = fnv1a32(payload, FNV_OFFSET_BASIS_A);
  const partB = fnv1a32(payload, FNV_OFFSET_BASIS_B);
  return `fnv1a-${partA}${partB}`;
}

function canonicalizeValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalizeValue(item));
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).toSorted(([keyA], [keyB]) => keyA.localeCompare(keyB));
    const pairs = entries.map(([key, val]) => `${JSON.stringify(key)}:${canonicalizeValue(val)}`);
    return `{${pairs.join(",")}}`;
  }
  return "null";
}

export function computeCanonicalFnv1aHash(value: unknown): string {
  return computeFnv1aHash(canonicalizeValue(value));
}

function assertNonEmptyText(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, `${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function cloneFields(fields: readonly FormFieldDefinition[]): FormFieldDefinition[] {
  if (fields.length === 0) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, "Form must define at least one field");
  }
  return fields.map((field) => ({
    key: assertNonEmptyText(field.key, "field.key"),
    label: assertNonEmptyText(field.label, "field.label"),
    fieldType: field.fieldType,
    required: field.required,
    legalClauseRef: field.legalClauseRef,
  }));
}

function buildPendingSignoffSteps(chain: readonly ApprovalRole[]): SignoffStep[] {
  return chain.map((role, index) => ({
    stepIndex: index,
    role,
    status: "pending",
  }));
}

function assertCanAuthor(role: GovernanceRole): void {
  if (role !== "form_author" && role !== "governance_admin") {
    throw new LegalFormLockError(
      "UNAUTHORIZED_ROLE",
      403,
      `Role ${role} is not permitted to author or submit regulated forms`
    );
  }
}

function createAuditEntry(params: {
  readonly existingTrail: readonly AuditTrailEntry[];
  readonly timestamp: string;
  readonly tenantId: string;
  readonly formId: string;
  readonly action: AuditActionType;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}): AuditTrailEntry {
  const sequence = params.existingTrail.length + 1;
  const lastEntry = params.existingTrail[params.existingTrail.length - 1];
  const previousEntryHash = lastEntry ? lastEntry.entryHash : null;
  const entryHash = computeCanonicalFnv1aHash({
    sequence,
    timestamp: params.timestamp,
    tenantId: params.tenantId,
    formId: params.formId,
    action: params.action,
    actorId: params.actorId,
    actorRole: params.actorRole,
    previousEntryHash,
    details: params.details,
  });
  return {
    entryId: `aud-${params.formId}-${String(sequence).padStart(4, "0")}`,
    sequence,
    timestamp: params.timestamp,
    tenantId: params.tenantId,
    formId: params.formId,
    action: params.action,
    actorId: params.actorId,
    actorRole: params.actorRole,
    previousEntryHash,
    entryHash,
    details: params.details,
  };
}

function createWebhookPayload(params: {
  readonly sequence: number;
  readonly eventType: R03WebhookEventType;
  readonly form: {
    readonly tenantId: string;
    readonly formId: string;
    readonly status: LegalFormRecord["status"];
    readonly currentVersionNumber: number;
    readonly currentVersionHash: string | null;
  };
  readonly parentVersionHash: string | null;
  readonly occurredAt: string;
  readonly actorId: string;
  readonly actorRole: GovernanceRole;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}): R03WebhookPayload {
  const eventId = `r03-${params.form.formId}-${String(params.sequence).padStart(4, "0")}`;
  return {
    eventId,
    specVersion: "R03",
    featureCode: "R22-F68",
    eventType: params.eventType,
    tenantId: params.form.tenantId,
    formId: params.form.formId,
    status: params.form.status,
    versionNumber: params.form.currentVersionNumber,
    versionHash: params.form.currentVersionHash,
    parentVersionHash: params.parentVersionHash,
    occurredAt: params.occurredAt,
    actorId: params.actorId,
    actorRole: params.actorRole,
    metadata: params.metadata,
  };
}

function findNextPendingStep(steps: readonly SignoffStep[]): SignoffStep | undefined {
  return steps.find((step) => step.status === "pending");
}

function validateStepDecision(
  form: LegalFormRecord,
  stepRole: ApprovalRole,
  actorRole: GovernanceRole
): SignoffStep {
  if (form.status !== "in_review") {
    throw new LegalFormLockError(
      "INVALID_STATE_TRANSITION",
      409,
      `Form ${form.formId} is in status ${form.status} and cannot accept signoff decisions`
    );
  }
  const nextPending = findNextPendingStep(form.signoffSteps);
  if (!nextPending) {
    throw new LegalFormLockError(
      "INVALID_STATE_TRANSITION",
      409,
      `Form ${form.formId} has no pending signoff steps`
    );
  }
  if (nextPending.role !== stepRole) {
    throw new LegalFormLockError(
      "OUT_OF_ORDER_SIGNOFF",
      409,
      `Sequential signoff required: expected ${nextPending.role} before ${stepRole}`
    );
  }
  if (actorRole !== nextPending.role) {
    throw new LegalFormLockError(
      "UNAUTHORIZED_ROLE",
      403,
      `Role ${actorRole} cannot sign off on ${nextPending.role} step`
    );
  }
  return nextPending;
}

export class LegalFormLockService {
  private readonly forms = new Map<string, LegalFormRecord>();
  private readonly nowProvider: () => string;
  private idCounter = 0;

  public constructor(nowProvider?: () => string) {
    this.nowProvider = nowProvider ?? (() => new Date().toISOString());
  }

  public createForm(input: CreateFormInput): MutationResult {
    const tenantId = assertNonEmptyText(input.tenantId, "tenantId");
    const actorId = assertNonEmptyText(input.actorId, "actorId");
    const title = assertNonEmptyText(input.title, "title");
    assertCanAuthor(input.actorRole);

    const fields = cloneFields(input.fields);
    const chain =
      input.approvalChain && input.approvalChain.length > 0
        ? [...input.approvalChain]
        : [...DEFAULT_APPROVAL_CHAIN];
    const formId = input.formId ? assertNonEmptyText(input.formId, "formId") : this.generateFormId(tenantId);

    const existing = this.forms.get(formId);
    if (existing) {
      throw new LegalFormLockError("VALIDATION_ERROR", 409, `Form ${formId} already exists`);
    }

    const timestamp = this.nowProvider();
    const auditEntry = createAuditEntry({
      existingTrail: [],
      timestamp,
      tenantId,
      formId,
      action: "FORM_CREATED",
      actorId,
      actorRole: input.actorRole,
      details: { title, fieldCount: fields.length, chainLength: chain.length },
    });
    const webhook = createWebhookPayload({
      sequence: 1,
      eventType: "legal_form.created",
      form: {
        tenantId,
        formId,
        status: "draft",
        currentVersionNumber: 0,
        currentVersionHash: null,
      },
      parentVersionHash: null,
      occurredAt: timestamp,
      actorId,
      actorRole: input.actorRole,
      metadata: { title, approvalChain: chain.join(">") },
    });

    const record: LegalFormRecord = {
      formId,
      tenantId,
      title,
      status: "draft",
      fields,
      approvalChain: chain,
      signoffSteps: buildPendingSignoffSteps(chain),
      currentVersionNumber: 0,
      currentVersionHash: null,
      versions: [],
      auditTrail: [auditEntry],
      webhookEvents: [webhook],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.forms.set(formId, record);
    return { form: record, emittedWebhooks: [webhook] };
  }

  public getForm(tenantId: string, formId: string): LegalFormRecord {
    const safeTenant = assertNonEmptyText(tenantId, "tenantId");
    const safeFormId = assertNonEmptyText(formId, "formId");
    const record = this.forms.get(safeFormId);
    if (!record) {
      throw new LegalFormLockError("FORM_NOT_FOUND", 404, `Form ${safeFormId} not found`);
    }
    if (record.tenantId !== safeTenant) {
      throw new LegalFormLockError(
        "CROSS_TENANT_FORBIDDEN",
        403,
        `Tenant ${safeTenant} is not authorized to access form ${safeFormId}`
      );
    }
    return record;
  }

  public listForms(tenantId: string): readonly LegalFormRecord[] {
    const safeTenant = assertNonEmptyText(tenantId, "tenantId");
    const tenantForms = Array.from(this.forms.values()).filter((record) => record.tenantId === safeTenant);
    return tenantForms.toSorted((left, right) => left.formId.localeCompare(right.formId));
  }

  public editForm(input: EditFormInput): MutationResult {
    const form = this.getForm(input.tenantId, input.formId);
    const actorId = assertNonEmptyText(input.actorId, "actorId");

    if (form.status === "locked") {
      return this.rejectLockedEdit(form, actorId, input.actorRole);
    }
    if (form.status !== "draft") {
      throw new LegalFormLockError(
        "INVALID_STATE_TRANSITION",
        409,
        `Form ${form.formId} cannot be edited while in status ${form.status}`
      );
    }
    assertCanAuthor(input.actorRole);

    const nextTitle = input.title ? assertNonEmptyText(input.title, "title") : form.title;
    const nextFields = input.fields ? cloneFields(input.fields) : form.fields;
    const timestamp = this.nowProvider();
    const auditEntry = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "FORM_DRAFT_EDITED",
      actorId,
      actorRole: input.actorRole,
      details: { title: nextTitle, fieldCount: nextFields.length },
    });

    const updated: LegalFormRecord = {
      ...form,
      title: nextTitle,
      fields: nextFields,
      auditTrail: [...form.auditTrail, auditEntry],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);
    return { form: updated, emittedWebhooks: [] };
  }

  public submitForReview(input: SubmitForReviewInput): MutationResult {
    const form = this.getForm(input.tenantId, input.formId);
    const actorId = assertNonEmptyText(input.actorId, "actorId");
    assertCanAuthor(input.actorRole);

    if (form.status !== "draft") {
      throw new LegalFormLockError(
        "INVALID_STATE_TRANSITION",
        409,
        `Only draft forms can be submitted for review (current status: ${form.status})`
      );
    }

    const timestamp = this.nowProvider();
    const auditEntry = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "FORM_SUBMITTED_FOR_REVIEW",
      actorId,
      actorRole: input.actorRole,
      details: { approvalChain: form.approvalChain.join(">") },
    });
    const webhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 1,
      eventType: "legal_form.submitted_for_review",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: "in_review",
        currentVersionNumber: form.currentVersionNumber,
        currentVersionHash: form.currentVersionHash,
      },
      parentVersionHash: form.currentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole: input.actorRole,
      metadata: { nextRequiredRole: form.approvalChain[0] ?? "compliance" },
    });

    const updated: LegalFormRecord = {
      ...form,
      status: "in_review",
      signoffSteps: buildPendingSignoffSteps(form.approvalChain),
      auditTrail: [...form.auditTrail, auditEntry],
      webhookEvents: [...form.webhookEvents, webhook],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);
    return { form: updated, emittedWebhooks: [webhook] };
  }

  public approveStep(input: ApproveStepInput): MutationResult {
    const form = this.getForm(input.tenantId, input.formId);
    const actorId = assertNonEmptyText(input.actorId, "actorId");
    const targetStep = validateStepDecision(form, input.stepRole, input.actorRole);
    const timestamp = this.nowProvider();

    const updatedSteps: SignoffStep[] = form.signoffSteps.map((step) => {
      if (step.stepIndex !== targetStep.stepIndex) {
        return step;
      }
      return {
        ...step,
        status: "approved",
        actorId,
        decidedAt: timestamp,
        comment: input.comment,
      };
    });

    const stepAudit = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "SIGNOFF_STEP_APPROVED",
      actorId,
      actorRole: input.actorRole,
      details: {
        stepIndex: targetStep.stepIndex,
        stepRole: targetStep.role,
        comment: input.comment ?? null,
      },
    });
    const stepWebhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 1,
      eventType: "legal_form.step_approved",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: "in_review",
        currentVersionNumber: form.currentVersionNumber,
        currentVersionHash: form.currentVersionHash,
      },
      parentVersionHash: form.currentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole: input.actorRole,
      metadata: { stepIndex: targetStep.stepIndex, stepRole: targetStep.role },
    });

    const hasRemaining = Boolean(findNextPendingStep(updatedSteps));
    if (hasRemaining) {
      const updated: LegalFormRecord = {
        ...form,
        signoffSteps: updatedSteps,
        auditTrail: [...form.auditTrail, stepAudit],
        webhookEvents: [...form.webhookEvents, stepWebhook],
        updatedAt: timestamp,
      };
      this.forms.set(form.formId, updated);
      return { form: updated, emittedWebhooks: [stepWebhook] };
    }

    return this.finalizeLock({
      form,
      updatedSteps,
      stepAudit,
      stepWebhook,
      actorId,
      actorRole: input.actorRole,
      timestamp,
    });
  }

  public rejectStep(input: RejectStepInput): MutationResult {
    const form = this.getForm(input.tenantId, input.formId);
    const actorId = assertNonEmptyText(input.actorId, "actorId");
    const reason = assertNonEmptyText(input.reason, "reason");
    const targetStep = validateStepDecision(form, input.stepRole, input.actorRole);
    const timestamp = this.nowProvider();

    const updatedSteps: SignoffStep[] = form.signoffSteps.map((step) => {
      if (step.stepIndex !== targetStep.stepIndex) {
        return step;
      }
      return {
        ...step,
        status: "rejected",
        actorId,
        decidedAt: timestamp,
        comment: reason,
      };
    });

    const auditEntry = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "SIGNOFF_STEP_REJECTED",
      actorId,
      actorRole: input.actorRole,
      details: { stepIndex: targetStep.stepIndex, stepRole: targetStep.role, reason },
    });
    const webhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 1,
      eventType: "legal_form.step_rejected",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: "draft",
        currentVersionNumber: form.currentVersionNumber,
        currentVersionHash: form.currentVersionHash,
      },
      parentVersionHash: form.currentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole: input.actorRole,
      metadata: { stepRole: targetStep.role, reason },
    });

    const updated: LegalFormRecord = {
      ...form,
      status: "draft",
      signoffSteps: updatedSteps,
      auditTrail: [...form.auditTrail, auditEntry],
      webhookEvents: [...form.webhookEvents, webhook],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);
    return { form: updated, emittedWebhooks: [webhook] };
  }

  public applyHotfix(input: ApplyHotfixInput): MutationResult {
    const form = this.getForm(input.tenantId, input.formId);
    const actorId = assertNonEmptyText(input.actorId, "actorId");
    const incidentId = assertNonEmptyText(input.incidentId, "incidentId");
    const justification = assertNonEmptyText(input.justification, "justification");

    if (input.actorRole !== "hotfix_approver") {
      throw new LegalFormLockError(
        "UNAUTHORIZED_ROLE",
        403,
        `Role ${input.actorRole} is not authorized for hotfix fast-track`
      );
    }
    if (form.status !== "locked" || !form.currentVersionHash) {
      throw new LegalFormLockError(
        "INVALID_STATE_TRANSITION",
        409,
        `Hotfix fast-track is only valid for locked forms (current status: ${form.status})`
      );
    }

    const nextTitle = input.title ? assertNonEmptyText(input.title, "title") : form.title;
    const nextFields = cloneFields(input.fields);
    const nextVersionNumber = form.currentVersionNumber + 1;
    const parentVersionHash = form.currentVersionHash;
    const timestamp = this.nowProvider();
    const versionHash = computeCanonicalFnv1aHash({
      tenantId: form.tenantId,
      formId: form.formId,
      versionNumber: nextVersionNumber,
      parentVersionHash,
      title: nextTitle,
      fields: nextFields,
      incidentId,
      justification,
    });

    const newVersion: ImmutableFormVersion = {
      versionNumber: nextVersionNumber,
      versionHash,
      parentVersionHash,
      title: nextTitle,
      fields: nextFields,
      lockedAt: timestamp,
      lockedBy: actorId,
      signoffs: form.signoffSteps,
      hotfix: {
        incidentId,
        justification,
        approvedBy: actorId,
        appliedAt: timestamp,
      },
    };

    const auditEntry = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "HOTFIX_APPLIED",
      actorId,
      actorRole: input.actorRole,
      details: {
        incidentId,
        justification,
        versionNumber: nextVersionNumber,
        versionHash,
        parentVersionHash,
      },
    });
    const webhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 1,
      eventType: "legal_form.hotfix_applied",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: "locked",
        currentVersionNumber: nextVersionNumber,
        currentVersionHash: versionHash,
      },
      parentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole: input.actorRole,
      metadata: { incidentId, justification },
    });

    const updated: LegalFormRecord = {
      ...form,
      title: nextTitle,
      fields: nextFields,
      currentVersionNumber: nextVersionNumber,
      currentVersionHash: versionHash,
      versions: [...form.versions, newVersion],
      auditTrail: [...form.auditTrail, auditEntry],
      webhookEvents: [...form.webhookEvents, webhook],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);
    return { form: updated, emittedWebhooks: [webhook] };
  }

  private finalizeLock(params: {
    readonly form: LegalFormRecord;
    readonly updatedSteps: readonly SignoffStep[];
    readonly stepAudit: AuditTrailEntry;
    readonly stepWebhook: R03WebhookPayload;
    readonly actorId: string;
    readonly actorRole: GovernanceRole;
    readonly timestamp: string;
  }): MutationResult {
    const { form, updatedSteps, stepAudit, stepWebhook, actorId, actorRole, timestamp } = params;
    const nextVersionNumber = form.currentVersionNumber + 1;
    const parentVersionHash = form.currentVersionHash;
    const versionHash = computeCanonicalFnv1aHash({
      tenantId: form.tenantId,
      formId: form.formId,
      versionNumber: nextVersionNumber,
      parentVersionHash,
      title: form.title,
      fields: form.fields,
    });

    const lockedVersion: ImmutableFormVersion = {
      versionNumber: nextVersionNumber,
      versionHash,
      parentVersionHash,
      title: form.title,
      fields: form.fields,
      lockedAt: timestamp,
      lockedBy: actorId,
      signoffs: updatedSteps,
    };

    const trailWithStep = [...form.auditTrail, stepAudit];
    const lockAudit = createAuditEntry({
      existingTrail: trailWithStep,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "FORM_LOCKED",
      actorId,
      actorRole,
      details: {
        versionNumber: nextVersionNumber,
        versionHash,
        parentVersionHash,
      },
    });
    const lockWebhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 2,
      eventType: "legal_form.locked",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: "locked",
        currentVersionNumber: nextVersionNumber,
        currentVersionHash: versionHash,
      },
      parentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole,
      metadata: {
        signoffCount: updatedSteps.length,
        immutable: true,
      },
    });

    const updated: LegalFormRecord = {
      ...form,
      status: "locked",
      signoffSteps: updatedSteps,
      currentVersionNumber: nextVersionNumber,
      currentVersionHash: versionHash,
      versions: [...form.versions, lockedVersion],
      auditTrail: [...trailWithStep, lockAudit],
      webhookEvents: [...form.webhookEvents, stepWebhook, lockWebhook],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);
    return { form: updated, emittedWebhooks: [stepWebhook, lockWebhook] };
  }

  private rejectLockedEdit(form: LegalFormRecord, actorId: string, actorRole: GovernanceRole): never {
    const timestamp = this.nowProvider();
    const auditEntry = createAuditEntry({
      existingTrail: form.auditTrail,
      timestamp,
      tenantId: form.tenantId,
      formId: form.formId,
      action: "ROGUE_EDIT_REJECTED",
      actorId,
      actorRole,
      details: {
        currentVersionNumber: form.currentVersionNumber,
        currentVersionHash: form.currentVersionHash,
        reason: "Locked form rejects live edits without hotfix fast-track",
      },
    });
    const webhook = createWebhookPayload({
      sequence: form.webhookEvents.length + 1,
      eventType: "legal_form.edit_rejected_locked",
      form: {
        tenantId: form.tenantId,
        formId: form.formId,
        status: form.status,
        currentVersionNumber: form.currentVersionNumber,
        currentVersionHash: form.currentVersionHash,
      },
      parentVersionHash: form.currentVersionHash,
      occurredAt: timestamp,
      actorId,
      actorRole,
      metadata: { blockedAction: "edit_form" },
    });

    const updated: LegalFormRecord = {
      ...form,
      auditTrail: [...form.auditTrail, auditEntry],
      webhookEvents: [...form.webhookEvents, webhook],
      updatedAt: timestamp,
    };
    this.forms.set(form.formId, updated);

    throw new LegalFormLockError(
      "FORM_LOCKED_CONFLICT",
      409,
      `Form ${form.formId} is locked at version ${form.currentVersionNumber}; live edits are rejected. Use audited hotfix fast-track.`,
      webhook
    );
  }

  private generateFormId(tenantId: string): string {
    this.idCounter += 1;
    const suffix = computeFnv1aHash(`${tenantId}:${this.idCounter}`).slice(6, 14);
    return `lfl-${String(this.idCounter).padStart(4, "0")}-${suffix}`;
  }
}
