import {
  ExperimentStratifiedSamplingService,
  InMemoryR16AssignmentProvider,
  StratifiedSamplingError,
  ValidationError,
} from "../../../../../../../core/experiment-stratified-sampling";

let defaultProvider = new InMemoryR16AssignmentProvider(true);
let defaultService = new ExperimentStratifiedSamplingService(defaultProvider);

export function resetDefaultSamplingState(): void {
  defaultProvider = new InMemoryR16AssignmentProvider(true);
  defaultService = new ExperimentStratifiedSamplingService(defaultProvider);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ValidationError(`Field "${key}" must be a string`);
  }
  return value;
}

function readRequiredString(body: Record<string, unknown>, key: string): string {
  const value = readOptionalString(body, key);
  if (value === undefined || value.trim().length === 0) {
    throw new ValidationError(`Field "${key}" is required`);
  }
  return value;
}

function readOptionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ValidationError(`Field "${key}" must be a finite number`);
  }
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new ValidationError(`Field "${key}" must be a boolean`);
  }
  return value;
}

function readOptionalStringArray(body: Record<string, unknown>, key: string): readonly string[] | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ValidationError(`Field "${key}" must be an array of strings`);
  }
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new ValidationError(`Field "${key}" must contain only strings`);
    }
    items.push(entry);
  }
  return items;
}

function extractTenantId(request: Request): string | null {
  const raw = request.headers.get("x-tenant-id");
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ValidationError("Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ValidationError("Request body must be a JSON object");
  }
  return parsed;
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof StratifiedSamplingError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.statusCode });
  }
  return Response.json({ error: "Internal server error", code: "INTERNAL_ERROR" }, { status: 500 });
}

function handleCreateExperiment(
  service: ExperimentStratifiedSamplingService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const experimentId = readRequiredString(body, "experimentId");
  const name = readRequiredString(body, "name");
  const perArmQuota = readOptionalNumber(body, "perArmQuota");
  if (perArmQuota === undefined) {
    throw new ValidationError('Field "perArmQuota" is required');
  }
  const config = service.createExperiment({
    tenantId,
    experimentId,
    name,
    arms: readOptionalStringArray(body, "arms"),
    perArmQuota,
    maxSkewPct: readOptionalNumber(body, "maxSkewPct"),
    samplingRate: readOptionalNumber(body, "samplingRate"),
  });
  return Response.json({ experiment: config }, { status: 201 });
}

function handleEvaluateSample(
  service: ExperimentStratifiedSamplingService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const result = service.evaluateSample({
    tenantId,
    experimentId: readRequiredString(body, "experimentId"),
    subjectId: readRequiredString(body, "subjectId"),
    r16VariantHash: readOptionalString(body, "r16VariantHash"),
    r16Arm: readOptionalString(body, "r16Arm"),
    r16ServiceOffline: readOptionalBoolean(body, "r16ServiceOffline"),
    r07ExposureEventId: readOptionalString(body, "r07ExposureEventId"),
  });
  return Response.json({ result }, { status: 200 });
}

function handleCorrelateExposure(
  service: ExperimentStratifiedSamplingService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const correlation = service.correlateExposureEvent({
    tenantId,
    experimentId: readRequiredString(body, "experimentId"),
    subjectId: readRequiredString(body, "subjectId"),
    r07ExposureEventId: readRequiredString(body, "r07ExposureEventId"),
    r16VariantHash: readOptionalString(body, "r16VariantHash"),
    arm: readOptionalString(body, "arm"),
  });
  return Response.json({ correlation }, { status: 201 });
}

function handleSetR16Availability(
  provider: InMemoryR16AssignmentProvider,
  body: Record<string, unknown>
): Response {
  const available = readOptionalBoolean(body, "available");
  if (available === undefined) {
    throw new ValidationError('Field "available" must be a boolean');
  }
  provider.setAvailable(available);
  return Response.json({ r16Available: provider.isAvailable() }, { status: 200 });
}

function dispatchPostAction(
  service: ExperimentStratifiedSamplingService,
  provider: InMemoryR16AssignmentProvider,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const action = readRequiredString(body, "action");
  switch (action) {
    case "create_experiment":
      return handleCreateExperiment(service, tenantId, body);
    case "evaluate_sample":
      return handleEvaluateSample(service, tenantId, body);
    case "correlate_exposure":
      return handleCorrelateExposure(service, tenantId, body);
    case "set_r16_availability":
      return handleSetR16Availability(provider, body);
    default:
      throw new ValidationError(`Unsupported action "${action}"`);
  }
}

export async function handleGet(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (tenantId === null) {
    return Response.json({ error: "Missing x-tenant-id header", code: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const experimentId = url.searchParams.get("experimentId");
    if (experimentId !== null && experimentId.trim().length > 0) {
      const telemetry = defaultService.getTelemetry(tenantId, experimentId);
      return Response.json({ telemetry }, { status: 200 });
    }
    const experiments = defaultService.listExperiments(tenantId);
    return Response.json({ tenantId, experiments }, { status: 200 });
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (tenantId === null) {
    return Response.json({ error: "Missing x-tenant-id header", code: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const body = await parseJsonBody(request);
    return dispatchPostAction(defaultService, defaultProvider, tenantId, body);
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}
