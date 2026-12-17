import {
  type AggregationMode,
  BILLING_ENTITLEMENTS_TABLE,
  BillingMeteringError,
  BillingMeteringService,
  METERING_ADAPTER_MODE,
  METERING_CLOUDEVENT_TYPE,
  METERING_CONTRACT,
  METERING_OWNERSHIP,
  type PlanTier,
} from "../../../../../../../billing/metering/index";

const VALID_PLAN_TIERS: ReadonlySet<string> = new Set<PlanTier>(["free", "starter", "pro", "enterprise"]);

const VALID_AGGREGATION_MODES: ReadonlySet<string> = new Set<AggregationMode>([
  "sum",
  "max",
  "last_during_period",
]);

let sharedMeteringService = new BillingMeteringService();

export function getMeteringService(): BillingMeteringService {
  return sharedMeteringService;
}

export function resetMeteringService(service?: BillingMeteringService): void {
  sharedMeteringService = service ?? new BillingMeteringService();
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

function readOptionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  return typeof value === "number" ? value : undefined;
}

function readOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key];
  return typeof value === "boolean" ? value : undefined;
}

function readMetadata(
  obj: Record<string, unknown>
): Readonly<Record<string, string | number | boolean>> | undefined {
  const raw = obj["metadata"];
  if (!isRecord(raw)) {
    return undefined;
  }
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      clean[k] = v;
    }
  }
  return clean;
}

function parseOrganizationIdFromRequest(request: Request, url: URL): string | undefined {
  const fromQuery = url.searchParams.get("organizationId")?.trim();
  if (fromQuery && fromQuery.length > 0) {
    return fromQuery;
  }
  const fromHeader = request.headers.get("x-organization-id")?.trim();
  if (fromHeader && fromHeader.length > 0) {
    return fromHeader;
  }
  return undefined;
}

function handleCaughtError(error: unknown): Response {
  if (error instanceof BillingMeteringError) {
    return errorResponse(error.code, error.message, error.statusCode);
  }
  return errorResponse("INTERNAL_ERROR", "Unexpected billing metering failure.", 500);
}

export async function handleGet(
  request: Request,
  service: BillingMeteringService = getMeteringService()
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const organizationId = parseOrganizationIdFromRequest(request, url);
    if (!organizationId) {
      return errorResponse(
        "MISSING_ORGANIZATION_ID",
        "organizationId query parameter or x-organization-id header is required.",
        400
      );
    }

    const action = url.searchParams.get("action") ?? "summary";
    const periodKey = url.searchParams.get("periodKey") ?? undefined;

    if (action === "evaluate") {
      const metricKey = url.searchParams.get("metricKey")?.trim();
      if (!metricKey) {
        return errorResponse(
          "MISSING_METRIC_KEY",
          "metricKey query parameter is required when action=evaluate.",
          400
        );
      }
      const requestedRaw = url.searchParams.get("requestedQuantity");
      let requestedQuantity = 0;
      if (requestedRaw !== null) {
        requestedQuantity = Number(requestedRaw);
        if (!Number.isFinite(requestedQuantity)) {
          return errorResponse("INVALID_QUANTITY", "requestedQuantity must be a valid number.", 400);
        }
      }
      const evaluation = service.evaluateEntitlement({
        organizationId,
        metricKey,
        periodKey,
        requestedQuantity,
      });
      return jsonResponse({ evaluation }, 200);
    }

    if (action === "rollups") {
      return jsonResponse(
        {
          organizationId,
          rollups: service.getRollups(organizationId, periodKey),
        },
        200
      );
    }

    if (action === "alerts") {
      return jsonResponse(
        {
          organizationId,
          alerts: service.listAlerts(organizationId, periodKey),
        },
        200
      );
    }

    if (action === "events") {
      return jsonResponse(
        {
          organizationId,
          cloudEventType: METERING_CLOUDEVENT_TYPE,
          events: service.getEmittedCloudEvents(organizationId),
        },
        200
      );
    }

    if (action === "summary") {
      return jsonResponse(
        {
          organizationId,
          table: BILLING_ENTITLEMENTS_TABLE,
          ownership: METERING_OWNERSHIP,
          contract: METERING_CONTRACT,
          adapterMode: METERING_ADAPTER_MODE,
          cloudEventType: METERING_CLOUDEVENT_TYPE,
          entitlements: service.listEntitlements(organizationId),
          rollups: service.getRollups(organizationId, periodKey),
          alerts: service.listAlerts(organizationId, periodKey),
        },
        200
      );
    }

    return errorResponse("UNSUPPORTED_ACTION", `Unsupported GET action: "${action}".`, 400);
  } catch (error) {
    return handleCaughtError(error);
  }
}

function handleUpsertEntitlementPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: BillingMeteringService
): Response {
  const metricKey = readOptionalString(rawBody, "metricKey");
  const planTierRaw = readOptionalString(rawBody, "planTier");
  const hardLimit = readOptionalNumber(rawBody, "hardLimit");
  const aggregationModeRaw = readOptionalString(rawBody, "aggregationMode");

  if (!metricKey || !planTierRaw || !VALID_PLAN_TIERS.has(planTierRaw) || hardLimit === undefined) {
    return errorResponse(
      "INVALID_ENTITLEMENT_PAYLOAD",
      "metricKey, valid planTier (free|starter|pro|enterprise), and numeric hardLimit are required.",
      400
    );
  }

  if (aggregationModeRaw !== undefined && !VALID_AGGREGATION_MODES.has(aggregationModeRaw)) {
    return errorResponse(
      "INVALID_AGGREGATION_MODE",
      "aggregationMode must be sum, max, or last_during_period.",
      400
    );
  }

  const entitlement = service.upsertEntitlement({
    organizationId,
    planTier: planTierRaw as PlanTier,
    metricKey,
    hardLimit,
    softLimitRatio: readOptionalNumber(rawBody, "softLimitRatio"),
    aggregationMode: aggregationModeRaw as AggregationMode | undefined,
    allowOverage: readOptionalBoolean(rawBody, "allowOverage"),
    stripeCustomerId: readOptionalString(rawBody, "stripeCustomerId"),
    stripeSubscriptionId: readOptionalString(rawBody, "stripeSubscriptionId"),
  });
  return jsonResponse({ entitlement }, 200);
}

function handleIngestUsagePost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: BillingMeteringService
): Response {
  const idempotencyKey = readOptionalString(rawBody, "idempotencyKey");
  const metricKey = readOptionalString(rawBody, "metricKey");
  const quantity = readOptionalNumber(rawBody, "quantity");

  if (!idempotencyKey || !metricKey || quantity === undefined) {
    return errorResponse(
      "INVALID_USAGE_PAYLOAD",
      "idempotencyKey, metricKey, and numeric quantity are required.",
      400
    );
  }

  const result = service.ingestUsageEvent({
    organizationId,
    idempotencyKey,
    metricKey,
    quantity,
    timestampIso: readOptionalString(rawBody, "timestampIso"),
    stripeCustomerId: readOptionalString(rawBody, "stripeCustomerId"),
    stripeMeterEventName: readOptionalString(rawBody, "stripeMeterEventName"),
    metadata: readMetadata(rawBody),
  });
  return jsonResponse(result, result.deduplicated ? 200 : 201);
}

function handleEvaluateEntitlementPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: BillingMeteringService
): Response {
  const metricKey = readOptionalString(rawBody, "metricKey");
  if (!metricKey) {
    return errorResponse("MISSING_METRIC_KEY", "metricKey is required for evaluate_entitlement.", 400);
  }
  const evaluation = service.evaluateEntitlement({
    organizationId,
    metricKey,
    periodKey: readOptionalString(rawBody, "periodKey"),
    requestedQuantity: readOptionalNumber(rawBody, "requestedQuantity"),
  });
  return jsonResponse({ evaluation }, 200);
}

function handleFlushRollupsPost(
  rawBody: Record<string, unknown>,
  organizationId: string,
  service: BillingMeteringService
): Response {
  const periodKey = readOptionalString(rawBody, "periodKey");
  if (!periodKey) {
    return errorResponse(
      "MISSING_PERIOD_KEY",
      "periodKey (YYYY-MM) is required for flush_stripe_rollups.",
      400
    );
  }
  const payloads = service.buildStripeMeterRollups(organizationId, periodKey);
  return jsonResponse({ organizationId, periodKey, payloads }, 200);
}

export async function handlePost(
  request: Request,
  service: BillingMeteringService = getMeteringService()
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse("INVALID_JSON", "Request body must be valid JSON.", 400);
  }

  if (!isRecord(rawBody)) {
    return errorResponse("INVALID_BODY", "Request body must be a JSON object.", 400);
  }

  try {
    const headerOrgId = request.headers.get("x-organization-id")?.trim();
    const bodyOrgId = readOptionalString(rawBody, "organizationId")?.trim();
    const organizationId = bodyOrgId || headerOrgId;
    if (!organizationId) {
      return errorResponse(
        "MISSING_ORGANIZATION_ID",
        "organizationId in body or x-organization-id header is required.",
        400
      );
    }

    const action = readOptionalString(rawBody, "action") ?? "ingest_usage";
    switch (action) {
      case "upsert_entitlement":
        return handleUpsertEntitlementPost(rawBody, organizationId, service);
      case "ingest_usage":
        return handleIngestUsagePost(rawBody, organizationId, service);
      case "evaluate_entitlement":
        return handleEvaluateEntitlementPost(rawBody, organizationId, service);
      case "flush_stripe_rollups":
        return handleFlushRollupsPost(rawBody, organizationId, service);
      default:
        return errorResponse("UNSUPPORTED_ACTION", `Unsupported POST action: "${action}".`, 400);
    }
  } catch (error) {
    return handleCaughtError(error);
  }
}
