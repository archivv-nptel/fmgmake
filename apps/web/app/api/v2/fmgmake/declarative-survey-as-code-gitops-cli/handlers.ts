import {
  SurveyAsCodeGitOpsService,
  SurveyGitOpsError,
  diffSurveySpecs,
  lintSurveySpec,
  serializeCanonicalSurvey,
  validateSurveySpec,
} from "../../../../../../../core/survey-as-code-gitops";

let defaultService = new SurveyAsCodeGitOpsService();

export function resetSurveyGitOpsService(): void {
  defaultService = new SurveyAsCodeGitOpsService();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function handleError(error: unknown): Response {
  if (error instanceof SurveyGitOpsError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        details: error.details,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    },
    500
  );
}

function extractTenantId(
  request: Request,
  explicitTenantId?: unknown
): { tenantId?: string; errorResponse?: Response } {
  const headerTenant = request.headers.get("x-tenant-id")?.trim();
  if (!headerTenant) {
    return {
      errorResponse: jsonResponse({ error: "Missing x-tenant-id header", code: "UNAUTHORIZED" }, 401),
    };
  }
  if (
    typeof explicitTenantId === "string" &&
    explicitTenantId.trim().length > 0 &&
    explicitTenantId.trim() !== headerTenant
  ) {
    return {
      errorResponse: jsonResponse({ error: "Cross-tenant access forbidden", code: "FORBIDDEN" }, 403),
    };
  }
  return { tenantId: headerTenant };
}

function handleGetState(
  service: SurveyAsCodeGitOpsService,
  tenantId: string,
  surveyId: string | null
): Response {
  if (!surveyId) {
    return jsonResponse({ error: "surveyId query parameter is required", code: "BAD_REQUEST" }, 400);
  }
  const state = service.getSurveyState(tenantId, surveyId);
  return jsonResponse({ state }, 200);
}

function handleGetExport(
  service: SurveyAsCodeGitOpsService,
  tenantId: string,
  surveyId: string | null
): Response {
  if (!surveyId) {
    return jsonResponse({ error: "surveyId query parameter is required", code: "BAD_REQUEST" }, 400);
  }
  const exported = service.exportSurvey(tenantId, surveyId);
  return jsonResponse({ export: exported }, 200);
}

function handleGetAudit(
  service: SurveyAsCodeGitOpsService,
  tenantId: string,
  surveyId: string | null
): Response {
  const auditTrail = service.listAuditTrail(tenantId, surveyId ?? undefined);
  return jsonResponse({ auditTrail }, 200);
}

function handleValidateAction(body: Record<string, unknown>): Response {
  const result = validateSurveySpec(body["spec"]);
  return jsonResponse({ validation: result }, result.valid ? 200 : 400);
}

function handleLintAction(body: Record<string, unknown>): Response {
  const specValidation = validateSurveySpec(body["spec"]);
  if (!specValidation.valid || !specValidation.spec) {
    return jsonResponse(
      { error: "Invalid survey spec", code: "VALIDATION_FAILED", details: specValidation.errors },
      400
    );
  }

  let previousSpec = undefined;
  if (body["previousSpec"] !== undefined) {
    const prevValidation = validateSurveySpec(body["previousSpec"]);
    if (!prevValidation.valid || !prevValidation.spec) {
      return jsonResponse(
        {
          error: "Invalid previousSpec",
          code: "VALIDATION_FAILED",
          details: prevValidation.errors,
        },
        400
      );
    }
    previousSpec = prevValidation.spec;
  }

  const lint = lintSurveySpec(specValidation.spec, previousSpec);
  return jsonResponse({ lint }, 200);
}

function handleDiffAction(body: Record<string, unknown>): Response {
  const baseValidation = validateSurveySpec(body["baseSpec"]);
  const targetValidation = validateSurveySpec(body["targetSpec"]);

  if (!baseValidation.valid || !baseValidation.spec) {
    return jsonResponse(
      {
        error: "Invalid baseSpec",
        code: "VALIDATION_FAILED",
        details: baseValidation.errors,
      },
      400
    );
  }
  if (!targetValidation.valid || !targetValidation.spec) {
    return jsonResponse(
      {
        error: "Invalid targetSpec",
        code: "VALIDATION_FAILED",
        details: targetValidation.errors,
      },
      400
    );
  }

  const diff = diffSurveySpecs(baseValidation.spec, targetValidation.spec);
  return jsonResponse({ diff }, 200);
}

function handleSerializeAction(body: Record<string, unknown>): Response {
  const validation = validateSurveySpec(body["spec"]);
  if (!validation.valid || !validation.spec) {
    return jsonResponse(
      { error: "Invalid survey spec", code: "VALIDATION_FAILED", details: validation.errors },
      400
    );
  }
  const exported = serializeCanonicalSurvey(validation.spec);
  return jsonResponse({ export: exported }, 200);
}

function handleApplyAction(
  service: SurveyAsCodeGitOpsService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const validation = validateSurveySpec(body["spec"]);
  if (!validation.valid || !validation.spec) {
    return jsonResponse(
      { error: "Invalid survey spec", code: "VALIDATION_FAILED", details: validation.errors },
      400
    );
  }

  const commitSha = body["commitSha"];
  const prNumber = body["prNumber"];
  const actor = body["actor"];
  const branch = body["branch"];
  const allowBreaking = body["allowBreaking"];

  if (typeof commitSha !== "string" || typeof actor !== "string" || typeof prNumber !== "number") {
    return jsonResponse(
      {
        error: "commitSha (string), prNumber (number), and actor (string) are required",
        code: "BAD_REQUEST",
      },
      400
    );
  }

  const result = service.applyDeployment(tenantId, {
    spec: validation.spec,
    commitSha,
    prNumber,
    actor,
    branch: typeof branch === "string" ? branch : undefined,
    allowBreaking: typeof allowBreaking === "boolean" ? allowBreaking : undefined,
  });

  return jsonResponse({ deployment: result }, 201);
}

export async function handleGet(
  request: Request,
  service: SurveyAsCodeGitOpsService = defaultService
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const tenantCheck = extractTenantId(request, url.searchParams.get("tenantId"));
    if (tenantCheck.errorResponse || !tenantCheck.tenantId) {
      return tenantCheck.errorResponse ?? jsonResponse({ error: "Unauthorized" }, 401);
    }

    const action = url.searchParams.get("action") ?? "list";
    const surveyId = url.searchParams.get("surveyId");

    switch (action) {
      case "list":
        return jsonResponse({ surveys: service.listSurveys(tenantCheck.tenantId) }, 200);
      case "state":
        return handleGetState(service, tenantCheck.tenantId, surveyId);
      case "export":
        return handleGetExport(service, tenantCheck.tenantId, surveyId);
      case "audit":
        return handleGetAudit(service, tenantCheck.tenantId, surveyId);
      default:
        return jsonResponse({ error: `Unsupported action "${action}"`, code: "BAD_REQUEST" }, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: SurveyAsCodeGitOpsService = defaultService
): Promise<Response> {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body", code: "BAD_REQUEST" }, 400);
    }

    if (!isRecord(rawBody)) {
      return jsonResponse({ error: "Request body must be a JSON object", code: "BAD_REQUEST" }, 400);
    }

    const tenantCheck = extractTenantId(request, rawBody["tenantId"]);
    if (tenantCheck.errorResponse || !tenantCheck.tenantId) {
      return tenantCheck.errorResponse ?? jsonResponse({ error: "Unauthorized" }, 401);
    }

    const action = rawBody["action"];
    if (typeof action !== "string") {
      return jsonResponse({ error: "action field is required", code: "BAD_REQUEST" }, 400);
    }

    switch (action) {
      case "validate":
        return handleValidateAction(rawBody);
      case "lint":
        return handleLintAction(rawBody);
      case "diff":
        return handleDiffAction(rawBody);
      case "serialize":
        return handleSerializeAction(rawBody);
      case "apply":
        return handleApplyAction(service, tenantCheck.tenantId, rawBody);
      default:
        return jsonResponse({ error: `Unsupported action "${action}"`, code: "BAD_REQUEST" }, 400);
    }
  } catch (error) {
    return handleError(error);
  }
}
