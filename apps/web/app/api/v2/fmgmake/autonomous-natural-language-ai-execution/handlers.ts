import {
  type AutonomousNlExecutionService,
  type McpToolName,
  type R38GuardrailCheckInput,
  type ServiceErrorCode,
  type TargetEnvironment,
  autonomousNlExecutionService,
  isMcpToolName,
} from "../../../../../../../core/autonomous-nl-execution";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: JsonRecord, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function readOptionalString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readOptionalNumber(record: JsonRecord, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringArray(record: JsonRecord, key: string): readonly string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((item): item is string => typeof item === "string");
}

function readTools(record: JsonRecord): readonly McpToolName[] | undefined {
  const value = record.requestedTools;
  if (!Array.isArray(value)) {
    return undefined;
  }
  const filtered = value.filter((item): item is McpToolName => isMcpToolName(item));
  return filtered.length > 0 ? filtered : undefined;
}

function readTargetEnvironment(record: JsonRecord): TargetEnvironment | undefined {
  const value = record.targetEnvironment;
  if (value === "staging" || value === "production") {
    return value;
  }
  return undefined;
}

function readGuardrails(record: JsonRecord): R38GuardrailCheckInput | undefined {
  const raw = record.guardrails;
  if (!isRecord(raw)) {
    return undefined;
  }
  return {
    authzedRebacStrict: typeof raw.authzedRebacStrict === "boolean" ? raw.authzedRebacStrict : undefined,
    piiScrubVerbatims: typeof raw.piiScrubVerbatims === "boolean" ? raw.piiScrubVerbatims : undefined,
    surveyFrequencyDays: readOptionalNumber(raw, "surveyFrequencyDays"),
    cohortSize: readOptionalNumber(raw, "cohortSize"),
  };
}

function mapErrorStatus(code: ServiceErrorCode): number {
  if (code === "VALIDATION_ERROR") {
    return 400;
  }
  if (code === "TENANT_FORBIDDEN") {
    return 403;
  }
  if (code === "NOT_FOUND") {
    return 404;
  }
  if (code === "INVALID_STATE") {
    return 409;
  }
  return 422;
}

function handlePlanAction(body: JsonRecord, service: AutonomousNlExecutionService): Response {
  const result = service.planExecution({
    tenantId: readString(body, "tenantId"),
    actorId: readString(body, "actorId"),
    prompt: readString(body, "prompt"),
    targetEnvironment: readTargetEnvironment(body),
    requestedTools: readTools(body),
    targetLocales: readStringArray(body, "targetLocales"),
    verbatims: readStringArray(body, "verbatims"),
    guardrails: readGuardrails(body),
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code, error: result.error },
      { status: mapErrorStatus(result.code) }
    );
  }
  return Response.json({ ok: true, plan: result.data }, { status: 201 });
}

function handleApproveAction(body: JsonRecord, service: AutonomousNlExecutionService): Response {
  const result = service.approveHitl({
    tenantId: readString(body, "tenantId"),
    executionId: readString(body, "executionId"),
    approverId: readString(body, "approverId"),
    decisionNote: readOptionalString(body, "decisionNote"),
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code, error: result.error },
      { status: mapErrorStatus(result.code) }
    );
  }
  return Response.json({ ok: true, plan: result.data }, { status: 200 });
}

function handlePauseAction(body: JsonRecord, service: AutonomousNlExecutionService): Response {
  const result = service.pauseExecution({
    tenantId: readString(body, "tenantId"),
    executionId: readString(body, "executionId"),
    actorId: readString(body, "actorId"),
    reason: readOptionalString(body, "reason"),
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code, error: result.error },
      { status: mapErrorStatus(result.code) }
    );
  }
  return Response.json({ ok: true, plan: result.data }, { status: 200 });
}

function handleRollbackAction(body: JsonRecord, service: AutonomousNlExecutionService): Response {
  const result = service.rollbackExecution({
    tenantId: readString(body, "tenantId"),
    executionId: readString(body, "executionId"),
    actorId: readString(body, "actorId"),
    targetVersion: readOptionalNumber(body, "targetVersion"),
    reason: readOptionalString(body, "reason"),
  });

  if (!result.ok) {
    return Response.json(
      { ok: false, code: result.code, error: result.error },
      { status: mapErrorStatus(result.code) }
    );
  }
  return Response.json({ ok: true, plan: result.data }, { status: 200 });
}

export async function handleGet(
  request: Request,
  service: AutonomousNlExecutionService = autonomousNlExecutionService
): Promise<Response> {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";

  if (!tenantId) {
    return Response.json(
      { ok: false, code: "VALIDATION_ERROR", error: "tenantId query parameter is required" },
      { status: 400 }
    );
  }

  const executionId = url.searchParams.get("executionId")?.trim();
  if (executionId) {
    const plan = service.getPlan(tenantId, executionId);
    if (!plan) {
      return Response.json(
        { ok: false, code: "NOT_FOUND", error: "Execution plan not found for tenant" },
        { status: 404 }
      );
    }
    return Response.json(
      {
        ok: true,
        tenantId,
        plan,
        auditLog: service.listAuditLog(tenantId, executionId),
      },
      { status: 200 }
    );
  }

  return Response.json(
    {
      ok: true,
      tenantId,
      plans: service.listPlans(tenantId),
      auditLog: service.listAuditLog(tenantId),
    },
    { status: 200 }
  );
}

export async function handlePost(
  request: Request,
  service: AutonomousNlExecutionService = autonomousNlExecutionService
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { ok: false, code: "VALIDATION_ERROR", error: "Invalid JSON request body" },
      { status: 400 }
    );
  }

  if (!isRecord(rawBody)) {
    return Response.json(
      { ok: false, code: "VALIDATION_ERROR", error: "Request body must be a JSON object" },
      { status: 400 }
    );
  }

  const action = readString(rawBody, "action");
  if (action === "plan_nl_execution") {
    return handlePlanAction(rawBody, service);
  }
  if (action === "approve_hitl") {
    return handleApproveAction(rawBody, service);
  }
  if (action === "pause_execution") {
    return handlePauseAction(rawBody, service);
  }
  if (action === "rollback_execution") {
    return handleRollbackAction(rawBody, service);
  }

  return Response.json(
    {
      ok: false,
      code: "VALIDATION_ERROR",
      error:
        "Unsupported action. Expected plan_nl_execution, approve_hitl, pause_execution, or rollback_execution",
    },
    { status: 400 }
  );
}
