import {
  ComplianceLicenseError,
  type DeploymentTier,
  OpenWeightVocModelRouterService,
  TenantIsolationError,
  type VocFeedbackInput,
} from "../../../../../../../core/open-weight-voc-models";

const VALID_TIERS = new Set<string>(["budget", "balanced", "enterprise"]);

const defaultService = new OpenWeightVocModelRouterService();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeploymentTier(value: unknown): value is DeploymentTier {
  return typeof value === "string" && VALID_TIERS.has(value);
}

function resolveTenantId(request: Request, bodyTenant?: unknown): string | null {
  if (typeof bodyTenant === "string" && bodyTenant.trim().length > 0) {
    return bodyTenant.trim();
  }
  const headerTenant = request.headers.get("x-tenant-id");
  if (headerTenant && headerTenant.trim().length > 0) {
    return headerTenant.trim();
  }
  const url = new URL(request.url);
  const queryTenant = url.searchParams.get("tenantId");
  if (queryTenant && queryTenant.trim().length > 0) {
    return queryTenant.trim();
  }
  return null;
}

function parseFeedbackResponses(raw: unknown): VocFeedbackInput[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const parsed: VocFeedbackInput[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      return null;
    }
    if (typeof entry.customerId !== "string" || typeof entry.text !== "string") {
      return null;
    }
    parsed.push({
      responseId: typeof entry.responseId === "string" ? entry.responseId : undefined,
      customerId: entry.customerId,
      text: entry.text,
      rating: typeof entry.rating === "number" ? entry.rating : undefined,
    });
  }
  return parsed;
}

function parseStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      result.push(item);
    }
  }
  return result;
}

function handleValidateModelLicense(
  body: Record<string, unknown>,
  service: OpenWeightVocModelRouterService
): Response {
  if (typeof body.modelName !== "string" || body.modelName.trim().length === 0) {
    return Response.json({ error: "modelName must be a non-empty string." }, { status: 400 });
  }
  const result = service.validateModelLicense({
    modelName: body.modelName,
    licenseOverride: typeof body.licenseOverride === "string" ? body.licenseOverride : undefined,
  });
  const status = result.allowed ? 200 : 422;
  return Response.json({ action: "validate_model_license", result }, { status });
}

function handleSelectComboEconomics(
  body: Record<string, unknown>,
  service: OpenWeightVocModelRouterService
): Response {
  if (!isDeploymentTier(body.tier)) {
    return Response.json({ error: "tier must be one of budget, balanced, or enterprise." }, { status: 400 });
  }
  if (typeof body.responseCount !== "number" || !Number.isFinite(body.responseCount)) {
    return Response.json({ error: "responseCount must be a finite number." }, { status: 400 });
  }
  const economics = service.calculateComboEconomics({
    tier: body.tier,
    responseCount: body.responseCount,
    revenuePer100kUsd: typeof body.revenuePer100kUsd === "number" ? body.revenuePer100kUsd : undefined,
  });
  return Response.json({ action: "select_combo_economics", economics }, { status: 200 });
}

function handleRunVocPipeline(
  request: Request,
  body: Record<string, unknown>,
  service: OpenWeightVocModelRouterService
): Response {
  const tenantId = resolveTenantId(request, body.tenantId);
  if (!tenantId) {
    return Response.json(
      { error: "tenantId is required via body, x-tenant-id header, or query parameter." },
      { status: 400 }
    );
  }
  if (!isDeploymentTier(body.tier)) {
    return Response.json({ error: "tier must be one of budget, balanced, or enterprise." }, { status: 400 });
  }
  const responses = parseFeedbackResponses(body.responses);
  if (!responses) {
    return Response.json(
      { error: "responses must be an array of { customerId, text, rating? } objects." },
      { status: 400 }
    );
  }

  try {
    const run = service.runVocPipeline({
      tenantId,
      tier: body.tier,
      responses,
      requestedModels: parseStringArray(body.requestedModels),
      jaccardThreshold: typeof body.jaccardThreshold === "number" ? body.jaccardThreshold : undefined,
      revenuePer100kUsd: typeof body.revenuePer100kUsd === "number" ? body.revenuePer100kUsd : undefined,
    });
    return Response.json({ action: "run_voc_pipeline", run }, { status: 200 });
  } catch (error) {
    if (error instanceof ComplianceLicenseError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          modelName: error.modelName,
          license: error.license,
          recommendedAlternative: error.recommendedAlternative,
        },
        { status: 422 }
      );
    }
    if (error instanceof TenantIsolationError) {
      return Response.json({ error: error.message, code: error.code }, { status: 400 });
    }
    throw error;
  }
}

export function handleGet(
  request: Request,
  service: OpenWeightVocModelRouterService = defaultService
): Response {
  const snapshot = service.getModelRegistrySnapshot();
  const tenantId = resolveTenantId(request);
  const runs = tenantId ? service.listTenantPipelineRuns(tenantId) : [];
  return Response.json(
    {
      tenantId,
      registry: snapshot,
      runs,
    },
    { status: 200 }
  );
}

export async function handlePost(
  request: Request,
  service: OpenWeightVocModelRouterService = defaultService
): Promise<Response> {
  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  if (!isRecord(parsedBody) || typeof parsedBody.action !== "string") {
    return Response.json({ error: "Request body must include a valid action string." }, { status: 400 });
  }

  if (parsedBody.action === "validate_model_license") {
    return handleValidateModelLicense(parsedBody, service);
  }
  if (parsedBody.action === "select_combo_economics") {
    return handleSelectComboEconomics(parsedBody, service);
  }
  if (parsedBody.action === "run_voc_pipeline") {
    return handleRunVocPipeline(request, parsedBody, service);
  }

  return Response.json(
    {
      error: `Unsupported action "${parsedBody.action}". Expected validate_model_license, select_combo_economics, or run_voc_pipeline.`,
    },
    { status: 400 }
  );
}
