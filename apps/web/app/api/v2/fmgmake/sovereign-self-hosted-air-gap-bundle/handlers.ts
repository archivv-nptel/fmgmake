import {
  AIRGAP_ENVIRONMENT_PROFILES,
  type AirGapEndpointsConfig,
  type AirGapEnvironmentProfile,
  LICENSE_TIERS,
  type LicenseTier,
  type SovereignAirGapBundleService,
  createSovereignAirGapBundleService,
} from "../../../../../../../core/sovereign-airgap-bundle";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isEnvironmentProfile(value: unknown): value is AirGapEnvironmentProfile {
  return typeof value === "string" && (AIRGAP_ENVIRONMENT_PROFILES as readonly string[]).includes(value);
}

function isLicenseTier(value: unknown): value is LicenseTier {
  return typeof value === "string" && (LICENSE_TIERS as readonly string[]).includes(value);
}

function parseEndpoints(value: unknown): AirGapEndpointsConfig | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.llmEndpoint !== "string" ||
    typeof value.databaseEndpoint !== "string" ||
    typeof value.spicedbEndpoint !== "string" ||
    typeof value.telemetryEnabled !== "boolean" ||
    typeof value.imageRegistryEndpoint !== "string"
  ) {
    return null;
  }
  if (value.telemetryEndpoint !== null && typeof value.telemetryEndpoint !== "string") {
    return null;
  }
  return {
    llmEndpoint: value.llmEndpoint,
    databaseEndpoint: value.databaseEndpoint,
    spicedbEndpoint: value.spicedbEndpoint,
    telemetryEndpoint: value.telemetryEndpoint,
    telemetryEnabled: value.telemetryEnabled,
    imageRegistryEndpoint: value.imageRegistryEndpoint,
  };
}

function resolveTenantId(request: Request): string | null {
  const url = new URL(request.url);
  const queryTenant = url.searchParams.get("tenantId")?.trim();
  if (queryTenant !== undefined && queryTenant.length > 0) {
    return queryTenant;
  }
  const headerTenant = request.headers.get("x-tenant-id")?.trim();
  if (headerTenant !== undefined && headerTenant.length > 0) {
    return headerTenant;
  }
  return null;
}

function handleIssueLicense(
  service: SovereignAirGapBundleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const tier = body.tier;
  const environmentProfile = body.environmentProfile;
  const maxSeats = body.maxSeats;
  const maxPods = body.maxPods;
  const validDays = body.validDays;
  const nowIso = typeof body.nowIso === "string" ? body.nowIso : undefined;

  if (
    !isLicenseTier(tier) ||
    !isEnvironmentProfile(environmentProfile) ||
    typeof maxSeats !== "number" ||
    typeof maxPods !== "number" ||
    typeof validDays !== "number"
  ) {
    return Response.json({ error: "Invalid issue_offline_license parameters" }, { status: 400 });
  }

  try {
    const license = service.issueOfflineLicense({
      tenantId,
      tier,
      maxSeats,
      maxPods,
      environmentProfile,
      validDays,
      nowIso,
    });
    return Response.json({ action: "issue_offline_license", license }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to issue license";
    return Response.json({ error: message }, { status: 400 });
  }
}

function handleVerifyLicense(
  service: SovereignAirGapBundleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  if (typeof body.licenseKey !== "string" || body.licenseKey.trim().length === 0) {
    return Response.json({ error: "licenseKey is required" }, { status: 400 });
  }

  const requestedSeats = typeof body.requestedSeats === "number" ? body.requestedSeats : undefined;
  const requestedPods = typeof body.requestedPods === "number" ? body.requestedPods : undefined;
  const nowIso = typeof body.nowIso === "string" ? body.nowIso : undefined;

  const verification = service.verifyOfflineLicense({
    tenantId,
    licenseKey: body.licenseKey,
    requestedSeats,
    requestedPods,
    nowIso,
  });

  const status = verification.valid ? 200 : 403;
  return Response.json({ action: "verify_license", verification }, { status });
}

function handleBuildBundle(
  service: SovereignAirGapBundleService,
  tenantId: string,
  body: Record<string, unknown>
): Response {
  const namespace = body.namespace;
  const environmentProfile = body.environmentProfile;
  const licenseKey = body.licenseKey;
  const endpoints = parseEndpoints(body.endpoints);

  if (
    typeof namespace !== "string" ||
    !isEnvironmentProfile(environmentProfile) ||
    typeof licenseKey !== "string" ||
    endpoints === null
  ) {
    return Response.json({ error: "Invalid build_airgap_bundle parameters" }, { status: 400 });
  }

  const allowedCidrs = Array.isArray(body.allowedCidrs)
    ? body.allowedCidrs.filter((item): item is string => typeof item === "string")
    : undefined;
  const chartVersion = typeof body.chartVersion === "string" ? body.chartVersion : undefined;
  const nowIso = typeof body.nowIso === "string" ? body.nowIso : undefined;

  try {
    const bundle = service.buildAirGapBundle({
      tenantId,
      namespace,
      environmentProfile,
      endpoints,
      licenseKey,
      allowedCidrs,
      chartVersion,
      nowIso,
    });
    return Response.json({ action: "build_airgap_bundle", bundle }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to build bundle";
    const status = message.startsWith("License verification failed") ? 403 : 422;
    return Response.json({ error: message }, { status });
  }
}

export interface SovereignAirGapRouteHandlers {
  readonly GET: (request: Request) => Promise<Response>;
  readonly POST: (request: Request) => Promise<Response>;
}

export function createSovereignAirGapHandlers(
  service: SovereignAirGapBundleService = createSovereignAirGapBundleService()
): SovereignAirGapRouteHandlers {
  async function GET(request: Request): Promise<Response> {
    const tenantId = resolveTenantId(request);
    if (tenantId === null) {
      return Response.json(
        { error: "tenantId query parameter or x-tenant-id header is required" },
        { status: 400 }
      );
    }
    const inspection = service.inspectTenantAirGapState(tenantId);
    return Response.json(inspection, { status: 200 });
  }

  async function POST(request: Request): Promise<Response> {
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON request body" }, { status: 400 });
    }

    if (!isRecord(parsed)) {
      return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const bodyTenant = typeof parsed.tenantId === "string" ? parsed.tenantId.trim() : "";
    const tenantId = bodyTenant.length > 0 ? bodyTenant : resolveTenantId(request);
    if (tenantId === null) {
      return Response.json({ error: "tenantId is required" }, { status: 400 });
    }

    const action = parsed.action;
    if (action === "issue_offline_license") {
      return handleIssueLicense(service, tenantId, parsed);
    }
    if (action === "verify_license") {
      return handleVerifyLicense(service, tenantId, parsed);
    }
    if (action === "build_airgap_bundle") {
      return handleBuildBundle(service, tenantId, parsed);
    }

    return Response.json(
      {
        error: "Unsupported action. Expected issue_offline_license, verify_license, or build_airgap_bundle",
      },
      { status: 400 }
    );
  }

  return { GET, POST };
}

const defaultHandlers = createSovereignAirGapHandlers();

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
