import { LegalFormLockError, LegalFormLockService } from "../../../../../../../core/legal-form-lock";
import type {
  ApprovalRole,
  FormFieldDefinition,
  GovernanceRole,
} from "../../../../../../../core/legal-form-lock";

let defaultService = new LegalFormLockService();

export function getDefaultLegalFormLockService(): LegalFormLockService {
  return defaultService;
}

export function resetDefaultLegalFormLockService(service?: LegalFormLockService): void {
  defaultService = service ?? new LegalFormLockService();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isApprovalRole(value: unknown): value is ApprovalRole {
  return value === "compliance" || value === "legal" || value === "security";
}

function isGovernanceRole(value: unknown): value is GovernanceRole {
  return (
    value === "form_author" ||
    value === "governance_admin" ||
    value === "hotfix_approver" ||
    isApprovalRole(value)
  );
}

function isFieldType(value: unknown): value is FormFieldDefinition["fieldType"] {
  return (
    value === "text" || value === "number" || value === "boolean" || value === "date" || value === "signature"
  );
}

function requireString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, `Field ${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LegalFormLockError(
      "VALIDATION_ERROR",
      400,
      `Field ${key} must be a non-empty string when provided`
    );
  }
  return value.trim();
}

function requireGovernanceRole(body: Record<string, unknown>, key: string): GovernanceRole {
  const value = body[key];
  if (!isGovernanceRole(value)) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, `Field ${key} must be a valid R22 governance role`);
  }
  return value;
}

function requireApprovalRole(body: Record<string, unknown>, key: string): ApprovalRole {
  const value = body[key];
  if (!isApprovalRole(value)) {
    throw new LegalFormLockError(
      "VALIDATION_ERROR",
      400,
      `Field ${key} must be a valid approval role (compliance, legal, security)`
    );
  }
  return value;
}

function parseFieldDefinition(raw: unknown): FormFieldDefinition {
  if (!isRecord(raw)) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, "Each form field must be an object");
  }
  const key = requireString(raw, "key");
  const label = requireString(raw, "label");
  const rawType = raw.fieldType;
  if (!isFieldType(rawType)) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, `Invalid fieldType for field ${key}`);
  }
  if (typeof raw.required !== "boolean") {
    throw new LegalFormLockError(
      "VALIDATION_ERROR",
      400,
      `Field required must be a boolean for field ${key}`
    );
  }
  const legalClauseRef = optionalString(raw, "legalClauseRef");
  return {
    key,
    label,
    fieldType: rawType,
    required: raw.required,
    legalClauseRef,
  };
}

function parseFieldsArray(raw: unknown): FormFieldDefinition[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, "fields must be a non-empty array");
  }
  return raw.map((item) => parseFieldDefinition(item));
}

function parseOptionalApprovalChain(raw: unknown): ApprovalRole[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new LegalFormLockError(
      "VALIDATION_ERROR",
      400,
      "approvalChain must be a non-empty array when provided"
    );
  }
  const chain: ApprovalRole[] = [];
  for (const item of raw) {
    if (!isApprovalRole(item)) {
      throw new LegalFormLockError("VALIDATION_ERROR", 400, "approvalChain contains an unsupported role");
    }
    chain.push(item);
  }
  return chain;
}

function extractTenantId(request: Request): string {
  const tenantId = request.headers.get("x-tenant-id");
  if (!tenantId || tenantId.trim().length === 0) {
    throw new LegalFormLockError("UNAUTHORIZED_TENANT", 401, "Missing required x-tenant-id header");
  }
  return tenantId.trim();
}

function assertBodyTenantMatches(headerTenantId: string, body: Record<string, unknown>): void {
  const bodyTenantId = body.tenantId;
  if (typeof bodyTenantId === "string" && bodyTenantId.trim() !== headerTenantId) {
    throw new LegalFormLockError(
      "CROSS_TENANT_FORBIDDEN",
      403,
      "Body tenantId does not match x-tenant-id header"
    );
  }
}

function handleCreateFormAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.createForm({
    tenantId,
    formId: optionalString(body, "formId"),
    title: requireString(body, "title"),
    fields: parseFieldsArray(body.fields),
    approvalChain: parseOptionalApprovalChain(body.approvalChain),
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
  });
  return Response.json(result, { status: 201 });
}

function handleEditFormAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const fields = body.fields === undefined ? undefined : parseFieldsArray(body.fields);
  const result = service.editForm({
    tenantId,
    formId: requireString(body, "formId"),
    title: optionalString(body, "title"),
    fields,
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
  });
  return Response.json(result, { status: 200 });
}

function handleSubmitForReviewAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.submitForReview({
    tenantId,
    formId: requireString(body, "formId"),
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
  });
  return Response.json(result, { status: 200 });
}

function handleApproveStepAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.approveStep({
    tenantId,
    formId: requireString(body, "formId"),
    stepRole: requireApprovalRole(body, "stepRole"),
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
    comment: optionalString(body, "comment"),
  });
  return Response.json(result, { status: 200 });
}

function handleRejectStepAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.rejectStep({
    tenantId,
    formId: requireString(body, "formId"),
    stepRole: requireApprovalRole(body, "stepRole"),
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
    reason: requireString(body, "reason"),
  });
  return Response.json(result, { status: 200 });
}

function handleApplyHotfixAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.applyHotfix({
    tenantId,
    formId: requireString(body, "formId"),
    title: optionalString(body, "title"),
    fields: parseFieldsArray(body.fields),
    incidentId: requireString(body, "incidentId"),
    justification: requireString(body, "justification"),
    actorId: requireString(body, "actorId"),
    actorRole: requireGovernanceRole(body, "actorRole"),
  });
  return Response.json(result, { status: 200 });
}

function dispatchPostAction(
  service: LegalFormLockService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const action = requireString(body, "action");
  switch (action) {
    case "create_form":
      return handleCreateFormAction(service, tenantId, body);
    case "edit_form":
      return handleEditFormAction(service, tenantId, body);
    case "submit_for_review":
      return handleSubmitForReviewAction(service, tenantId, body);
    case "approve_step":
      return handleApproveStepAction(service, tenantId, body);
    case "reject_step":
      return handleRejectStepAction(service, tenantId, body);
    case "apply_hotfix":
      return handleApplyHotfixAction(service, tenantId, body);
    default:
      throw new LegalFormLockError("VALIDATION_ERROR", 400, `Unsupported action: ${action}`);
  }
}

function buildErrorResponse(error: unknown): Response {
  if (error instanceof LegalFormLockError) {
    return Response.json(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        emittedWebhook: error.emittedWebhook ?? null,
      },
      { status: error.statusCode }
    );
  }
  return Response.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing legal form lock request",
      },
    },
    { status: 500 }
  );
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, "Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new LegalFormLockError("VALIDATION_ERROR", 400, "Request body must be a JSON object");
  }
  return parsed;
}

function handleGetView(
  service: LegalFormLockService,
  tenantId: string,
  formId: string,
  view: string | null
): Response {
  const form = service.getForm(tenantId, formId);
  switch (view) {
    case "audit":
      return Response.json(
        { formId: form.formId, tenantId: form.tenantId, auditTrail: form.auditTrail },
        { status: 200 }
      );
    case "webhooks":
      return Response.json(
        {
          formId: form.formId,
          tenantId: form.tenantId,
          webhookEvents: form.webhookEvents,
        },
        { status: 200 }
      );
    default:
      return Response.json({ form }, { status: 200 });
  }
}

export async function handleGet(
  request: Request,
  service: LegalFormLockService = defaultService
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const url = new URL(request.url);
    const formId = url.searchParams.get("formId");
    if (formId && formId.trim().length > 0) {
      return handleGetView(service, tenantId, formId.trim(), url.searchParams.get("view"));
    }
    const forms = service.listForms(tenantId);
    return Response.json({ tenantId, total: forms.length, forms }, { status: 200 });
  } catch (error) {
    return buildErrorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: LegalFormLockService = defaultService
): Promise<Response> {
  try {
    const tenantId = extractTenantId(request);
    const body = await parseJsonObject(request);
    assertBodyTenantMatches(tenantId, body);
    return dispatchPostAction(service, tenantId, body);
  } catch (error) {
    return buildErrorResponse(error);
  }
}
