import {
  ANOMALY_METRIC_TYPES,
  AnomalyForbiddenError,
  AnomalyNotFoundError,
  AnomalySentimentSpikeService,
  AnomalyValidationError,
} from "../../../../../../../core/anomaly-sentiment-spike";
import type {
  AlertSeverity,
  AnomalyMetricType,
  ConfigureMonitorInput,
  EvaluateWindowInput,
} from "../../../../../../../core/anomaly-sentiment-spike";

export const defaultAnomalyService = new AnomalySentimentSpikeService();

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, { status });
}

function getTenantIdFromRequest(request: Request): string | null {
  const header = request.headers.get("x-tenant-id");
  if (header === null) {
    return null;
  }
  const trimmed = header.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMetricType(value: unknown): value is AnomalyMetricType {
  return typeof value === "string" && (ANOMALY_METRIC_TYPES as readonly string[]).includes(value);
}

function isAlertSeverity(value: unknown): value is AlertSeverity {
  return value === "warning" || value === "critical";
}

function optionalString(body: Record<string, unknown>, fieldName: string): string | undefined {
  const value = body[fieldName];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AnomalyValidationError(`${fieldName} must be a string`);
  }
  return value;
}

function optionalNumber(body: Record<string, unknown>, fieldName: string): number | undefined {
  const value = body[fieldName];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number") {
    throw new AnomalyValidationError(`${fieldName} must be a number`);
  }
  return value;
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof AnomalyForbiddenError) {
    return jsonResponse({ error: error.message }, 403);
  }
  if (error instanceof AnomalyNotFoundError) {
    return jsonResponse({ error: error.message }, 404);
  }
  if (error instanceof AnomalyValidationError) {
    return jsonResponse({ error: error.message }, 400);
  }
  return jsonResponse({ error: "Internal server error" }, 500);
}

function parseConfigureMonitorBody(body: Record<string, unknown>): ConfigureMonitorInput {
  if (typeof body.name !== "string") {
    throw new AnomalyValidationError("name must be a string");
  }
  if (!isMetricType(body.metricType)) {
    throw new AnomalyValidationError(`metricType must be one of: ${ANOMALY_METRIC_TYPES.join(", ")}`);
  }

  const monitorId = optionalString(body, "monitorId");
  const channel = optionalString(body, "channel");
  const minSampleSize = optionalNumber(body, "minSampleSize");
  const warningZThreshold = optionalNumber(body, "warningZThreshold");
  const criticalZThreshold = optionalNumber(body, "criticalZThreshold");
  const now = optionalString(body, "now");

  return {
    ...(monitorId !== undefined ? { monitorId } : {}),
    name: body.name,
    metricType: body.metricType,
    ...(channel !== undefined ? { channel } : {}),
    ...(minSampleSize !== undefined ? { minSampleSize } : {}),
    ...(warningZThreshold !== undefined ? { warningZThreshold } : {}),
    ...(criticalZThreshold !== undefined ? { criticalZThreshold } : {}),
    ...(now !== undefined ? { now } : {}),
  };
}

function parseOptionalNumberArray(value: unknown, field: string): readonly number[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "number")) {
    throw new AnomalyValidationError(`${field} must be an array of numbers`);
  }
  return value;
}

function parseOptionalStringArray(value: unknown, field: string): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new AnomalyValidationError(`${field} must be an array of strings`);
  }
  return value;
}

function parseEvaluateWindowBody(body: Record<string, unknown>): EvaluateWindowInput {
  if (
    typeof body.monitorId !== "string" ||
    typeof body.windowStart !== "string" ||
    typeof body.windowEnd !== "string"
  ) {
    throw new AnomalyValidationError("monitorId, windowStart, and windowEnd must be strings");
  }
  if (typeof body.currentMean !== "number" || typeof body.currentSampleCount !== "number") {
    throw new AnomalyValidationError("currentMean and currentSampleCount must be numbers");
  }
  const baselineValues = parseOptionalNumberArray(body.baselineValues, "baselineValues");
  const baselineMean = optionalNumber(body, "baselineMean");
  const baselineStdDev = optionalNumber(body, "baselineStdDev");
  const sampleComments = parseOptionalStringArray(body.sampleComments, "sampleComments");
  const evaluatedAt = optionalString(body, "evaluatedAt");

  return {
    monitorId: body.monitorId,
    windowStart: body.windowStart,
    windowEnd: body.windowEnd,
    currentMean: body.currentMean,
    currentSampleCount: body.currentSampleCount,
    ...(baselineValues !== undefined ? { baselineValues } : {}),
    ...(baselineMean !== undefined ? { baselineMean } : {}),
    ...(baselineStdDev !== undefined ? { baselineStdDev } : {}),
    ...(sampleComments !== undefined ? { sampleComments } : {}),
    ...(evaluatedAt !== undefined ? { evaluatedAt } : {}),
  };
}

function parseGetFilters(url: URL): {
  view: string;
  monitorId: string | undefined;
  metricType: AnomalyMetricType | undefined;
  severity: AlertSeverity | undefined;
  limit: number | undefined;
} {
  const view = url.searchParams.get("view") ?? "all";
  const monitorId = url.searchParams.get("monitorId") ?? undefined;
  const rawMetricType = url.searchParams.get("metricType");
  const rawSeverity = url.searchParams.get("severity");
  const rawLimit = url.searchParams.get("limit");

  let metricType: AnomalyMetricType | undefined;
  if (rawMetricType !== null) {
    if (!isMetricType(rawMetricType)) {
      throw new AnomalyValidationError(`metricType must be one of: ${ANOMALY_METRIC_TYPES.join(", ")}`);
    }
    metricType = rawMetricType;
  }

  let severity: AlertSeverity | undefined;
  if (rawSeverity !== null) {
    if (!isAlertSeverity(rawSeverity)) {
      throw new AnomalyValidationError("severity must be warning or critical");
    }
    severity = rawSeverity;
  }

  let limit: number | undefined;
  if (rawLimit !== null) {
    const parsedLimit = Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      throw new AnomalyValidationError("limit must be a positive integer");
    }
    limit = parsedLimit;
  }

  return { view, monitorId, metricType, severity, limit };
}

export async function handleGet(request: Request, service: AnomalySentimentSpikeService): Promise<Response> {
  const tenantId = getTenantIdFromRequest(request);
  if (tenantId === null) {
    return jsonResponse({ error: "Missing x-tenant-id header" }, 401);
  }
  try {
    const url = new URL(request.url);
    const queryTenantId = url.searchParams.get("tenantId");
    if (queryTenantId !== null && queryTenantId.trim() !== tenantId) {
      return jsonResponse({ error: "Cross-tenant access denied" }, 403);
    }
    const { view, monitorId, metricType, severity, limit } = parseGetFilters(url);
    const monitorOpts = metricType !== undefined ? { metricType } : {};
    const alertOpts = {
      ...(monitorId !== undefined ? { monitorId } : {}),
      ...(severity !== undefined ? { severity } : {}),
      ...(metricType !== undefined ? { metricType } : {}),
      ...(limit !== undefined ? { limit } : {}),
    };
    switch (view) {
      case "monitors":
        return jsonResponse({ tenantId, monitors: service.listMonitors(tenantId, monitorOpts) }, 200);
      case "alerts":
        return jsonResponse({ tenantId, alerts: service.listAlerts(tenantId, alertOpts) }, 200);
      case "all":
        return jsonResponse(
          {
            tenantId,
            monitors: service.listMonitors(tenantId, monitorOpts),
            alerts: service.listAlerts(tenantId, alertOpts),
          },
          200
        );
      default:
        return jsonResponse({ error: `Unsupported view "${view}". Use all, monitors, or alerts` }, 400);
    }
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}

export async function handlePost(request: Request, service: AnomalySentimentSpikeService): Promise<Response> {
  const tenantId = getTenantIdFromRequest(request);
  if (tenantId === null) {
    return jsonResponse({ error: "Missing x-tenant-id header" }, 401);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body" }, 400);
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse({ error: "Request body must be a JSON object" }, 400);
  }

  if (
    parsedBody.tenantId !== undefined &&
    (typeof parsedBody.tenantId !== "string" || parsedBody.tenantId.trim() !== tenantId)
  ) {
    return jsonResponse({ error: "Cross-tenant access denied" }, 403);
  }

  const action = typeof parsedBody.action === "string" ? parsedBody.action : "";

  try {
    switch (action) {
      case "configure_monitor": {
        const input = parseConfigureMonitorBody(parsedBody);
        const monitor = service.configureMonitor(tenantId, input);
        return jsonResponse({ monitor }, 201);
      }
      case "evaluate_window": {
        const input = parseEvaluateWindowBody(parsedBody);
        const evaluation = service.evaluateWindow(tenantId, input);
        return jsonResponse({ evaluation }, 200);
      }
      default:
        return jsonResponse(
          {
            error: 'Unsupported action. Expected "configure_monitor" or "evaluate_window"',
          },
          400
        );
    }
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}

export function createRouteHandlers(service: AnomalySentimentSpikeService): {
  readonly GET: (request: Request) => Promise<Response>;
  readonly POST: (request: Request) => Promise<Response>;
} {
  return {
    GET: (request: Request) => handleGet(request, service),
    POST: (request: Request) => handlePost(request, service),
  };
}
