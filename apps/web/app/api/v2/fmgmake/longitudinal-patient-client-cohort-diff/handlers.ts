import {
  CohortDiffError,
  defaultCohortDiffService,
  pseudonymizeSubjectRef,
} from "../../../../../../../core/longitudinal-cohort-diff";
import type {
  AssessmentInstrument,
  ClinicalNoteAuthorRole,
  ComplianceEnvelope,
  ImprovementDirection,
  LongitudinalCohortDiffService,
  PseudonymizationScheme,
  R25ReminderChannel,
  R38ClinicalSummaryMetadata,
} from "../../../../../../../core/longitudinal-cohort-diff";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a non-empty string`);
  }
  return value;
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a string`);
  }
  return value;
}

function readRequiredNumber(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a finite number`);
  }
  return value;
}

function readOptionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a finite number`);
  }
  return value;
}

function readRequiredBoolean(obj: Record<string, unknown>, key: string): boolean {
  const value = obj[key];
  if (typeof value !== "boolean") {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a boolean`);
  }
  return value;
}

function readOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be a boolean`);
  }
  return value;
}

function readOptionalStringArray(obj: Record<string, unknown>, key: string): readonly string[] | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must be an array of strings`);
  }
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new CohortDiffError("INVALID_INPUT", 400, `Field '${key}' must contain only strings`);
    }
    items.push(entry);
  }
  return items;
}

function parseInstrument(value: unknown): AssessmentInstrument {
  switch (value) {
    case "PHQ-9":
    case "GAD-7":
    case "NPS":
    case "CSAT":
    case "CUSTOM":
      return value;
    default:
      throw new CohortDiffError(
        "INVALID_INPUT",
        400,
        "Field 'instrument' must be one of PHQ-9, GAD-7, NPS, CSAT, CUSTOM"
      );
  }
}

function parseImprovementDirection(value: unknown): ImprovementDirection | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "lower_is_better" || value === "higher_is_better") {
    return value;
  }
  throw new CohortDiffError(
    "INVALID_INPUT",
    400,
    "Field 'improvementDirection' must be lower_is_better or higher_is_better"
  );
}

function parsePseudonymizationScheme(value: unknown): PseudonymizationScheme {
  switch (value) {
    case "fnv1a_salted_token":
    case "external_pseudonym":
      return value;
    default:
      throw new CohortDiffError(
        "INVALID_INPUT",
        400,
        "Field 'pseudonymizationScheme' must be fnv1a_salted_token or external_pseudonym"
      );
  }
}

function parseReminderChannel(value: unknown): R25ReminderChannel | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "encrypted_portal" || value === "sms_deidentified" || value === "clinician_queue") {
    return value;
  }
  throw new CohortDiffError(
    "INVALID_INPUT",
    400,
    "Field 'reminderChannel' must be encrypted_portal, sms_deidentified, or clinician_queue"
  );
}

function parseAuthorRole(value: unknown): ClinicalNoteAuthorRole {
  switch (value) {
    case "clinician":
    case "care_coordinator":
    case "client_success":
      return value;
    default:
      throw new CohortDiffError(
        "INVALID_INPUT",
        400,
        "Field 'authorRole' must be clinician, care_coordinator, or client_success"
      );
  }
}

function parseComplianceEnvelope(raw: unknown): ComplianceEnvelope {
  if (!isRecord(raw)) {
    throw new CohortDiffError("INVALID_INPUT", 400, "Field 'compliance' must be an object");
  }
  return {
    hipaaBaaActive: readRequiredBoolean(raw, "hipaaBaaActive"),
    r08E2eeEnabled: readRequiredBoolean(raw, "r08E2eeEnabled"),
    encryptionKeyRef: readRequiredString(raw, "encryptionKeyRef"),
    pseudonymizationScheme: parsePseudonymizationScheme(raw["pseudonymizationScheme"]),
    rawPiiStripped: readRequiredBoolean(raw, "rawPiiStripped"),
  };
}

function parseOptionalComplianceEnvelope(raw: unknown): ComplianceEnvelope | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return parseComplianceEnvelope(raw);
}

function parseR38Metadata(raw: unknown): R38ClinicalSummaryMetadata | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    throw new CohortDiffError("INVALID_INPUT", 400, "Field 'r38ClinicalSummary' must be an object");
  }
  return {
    enabled: readRequiredBoolean(raw, "enabled"),
    noteId: readRequiredString(raw, "noteId"),
    cipherTextHash: readRequiredString(raw, "cipherTextHash"),
    encryptionKeyRef: readRequiredString(raw, "encryptionKeyRef"),
    authorRole: parseAuthorRole(raw["authorRole"]),
    updatedAt: readRequiredString(raw, "updatedAt"),
    tags: readOptionalStringArray(raw, "tags") ?? [],
  };
}

function requireTenantHeader(request: Request): string {
  const headerValue = request.headers.get("x-tenant-id");
  if (headerValue === null || headerValue.trim().length === 0) {
    throw new CohortDiffError("UNAUTHORIZED_TENANT", 401, "Missing x-tenant-id header");
  }
  return headerValue.trim();
}

function assertNoTenantMismatch(headerTenantId: string, payloadTenantId: unknown): void {
  if (
    typeof payloadTenantId === "string" &&
    payloadTenantId.trim().length > 0 &&
    payloadTenantId.trim() !== headerTenantId
  ) {
    throw new CohortDiffError("CROSS_TENANT_ACCESS", 403, "Cross-tenant tenantId mismatch");
  }
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new CohortDiffError("INVALID_INPUT", 400, "Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new CohortDiffError("INVALID_INPUT", 400, "Request body must be a JSON object");
  }
  return parsed;
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof CohortDiffError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.statusCode });
  }
  return Response.json({ error: "Internal server error", code: "INTERNAL_ERROR" }, { status: 500 });
}

function handleCreateCohortAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: LongitudinalCohortDiffService
): Response {
  const cohort = service.createCohort(tenantId, {
    cohortId: readOptionalString(body, "cohortId"),
    name: readRequiredString(body, "name"),
    instrument: parseInstrument(body["instrument"]),
    improvementDirection: parseImprovementDirection(body["improvementDirection"]),
    clinicalImprovementThreshold: readOptionalNumber(body, "clinicalImprovementThreshold"),
    minScore: readOptionalNumber(body, "minScore"),
    maxScore: readOptionalNumber(body, "maxScore"),
    expectedMilestones: readOptionalStringArray(body, "expectedMilestones"),
    compliance: parseComplianceEnvelope(body["compliance"]),
    r38ClinicalSummary: parseR38Metadata(body["r38ClinicalSummary"]),
    createdAt: readOptionalString(body, "createdAt"),
  });
  return Response.json({ cohort }, { status: 201 });
}

function handleRecordAssessmentAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: LongitudinalCohortDiffService
): Response {
  const assessment = service.recordAssessment(tenantId, {
    cohortId: readRequiredString(body, "cohortId"),
    pseudonymousSubjectId: readRequiredString(body, "pseudonymousSubjectId"),
    milestone: readRequiredString(body, "milestone"),
    score: readRequiredNumber(body, "score"),
    recordedAt: readOptionalString(body, "recordedAt"),
    compliance: parseOptionalComplianceEnvelope(body["compliance"]),
    r38ClinicalSummary: parseR38Metadata(body["r38ClinicalSummary"]),
  });
  return Response.json({ assessment }, { status: 201 });
}

function handleComputeDiffAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: LongitudinalCohortDiffService
): Response {
  const summary = service.computeCohortDiff(tenantId, {
    cohortId: readRequiredString(body, "cohortId"),
    baselineMilestone: readOptionalString(body, "baselineMilestone"),
    targetMilestone: readRequiredString(body, "targetMilestone"),
    asOf: readOptionalString(body, "asOf"),
    autoTriggerR25Reminders: readOptionalBoolean(body, "autoTriggerR25Reminders"),
    reminderChannel: parseReminderChannel(body["reminderChannel"]),
  });
  return Response.json({ summary }, { status: 200 });
}

function handleDispatchR25Action(
  tenantId: string,
  body: Record<string, unknown>,
  service: LongitudinalCohortDiffService
): Response {
  const result = service.dispatchR25Reminders(tenantId, {
    cohortId: readRequiredString(body, "cohortId"),
    targetMilestone: readOptionalString(body, "targetMilestone"),
    dispatchedAt: readOptionalString(body, "dispatchedAt"),
  });
  return Response.json({ dispatch: result }, { status: 200 });
}

function handlePseudonymizeAction(tenantId: string, body: Record<string, unknown>): Response {
  const rawSubjectRef = readRequiredString(body, "rawSubjectRef");
  const pseudonymousSubjectId = pseudonymizeSubjectRef(tenantId, rawSubjectRef);
  return Response.json(
    {
      tenantId,
      pseudonymousSubjectId,
      pseudonymizationScheme: "fnv1a_salted_token",
    },
    { status: 200 }
  );
}

export async function handleGet(
  request: Request,
  service: LongitudinalCohortDiffService = defaultCohortDiffService
): Promise<Response> {
  try {
    const tenantId = requireTenantHeader(request);
    const url = new URL(request.url);
    assertNoTenantMismatch(tenantId, url.searchParams.get("tenantId"));

    const cohortId = url.searchParams.get("cohortId");
    if (cohortId === null || cohortId.trim().length === 0) {
      const cohorts = service.listCohorts(tenantId);
      return Response.json({ tenantId, count: cohorts.length, cohorts }, { status: 200 });
    }

    const targetMilestone = url.searchParams.get("targetMilestone");
    if (targetMilestone !== null && targetMilestone.trim().length > 0) {
      const autoTriggerParam = url.searchParams.get("autoTriggerR25");
      const summary = service.computeCohortDiff(tenantId, {
        cohortId,
        baselineMilestone: url.searchParams.get("baselineMilestone") ?? undefined,
        targetMilestone,
        asOf: url.searchParams.get("asOf") ?? undefined,
        autoTriggerR25Reminders: autoTriggerParam === null ? undefined : autoTriggerParam !== "false",
      });
      return Response.json({ summary }, { status: 200 });
    }

    const snapshot = service.getCohortSnapshot(tenantId, cohortId);
    return Response.json({ snapshot }, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  service: LongitudinalCohortDiffService = defaultCohortDiffService
): Promise<Response> {
  try {
    const tenantId = requireTenantHeader(request);
    const body = await parseJsonObject(request);
    assertNoTenantMismatch(tenantId, body["tenantId"]);

    const action = readRequiredString(body, "action");
    switch (action) {
      case "create_cohort":
        return handleCreateCohortAction(tenantId, body, service);
      case "record_assessment":
        return handleRecordAssessmentAction(tenantId, body, service);
      case "compute_diff":
        return handleComputeDiffAction(tenantId, body, service);
      case "dispatch_r25_reminders":
        return handleDispatchR25Action(tenantId, body, service);
      case "pseudonymize_subject":
        return handlePseudonymizeAction(tenantId, body);
      default:
        throw new CohortDiffError("INVALID_ACTION", 400, `Unsupported action: ${action}`);
    }
  } catch (error) {
    return toErrorResponse(error);
  }
}
