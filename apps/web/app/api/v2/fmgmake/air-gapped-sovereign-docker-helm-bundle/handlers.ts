import {
  SOVEREIGN_API_CONTRACT,
  SOVEREIGN_DEPS,
  SOVEREIGN_FEATURE_ID,
  SOVEREIGN_OWNER,
  SOVEREIGN_OWNERSHIP_ROLE,
  SOVEREIGN_OWNERSHIP_TIER,
  SOVEREIGN_TABLE_NAME,
  SovereignBundleService,
  SovereignError,
} from "../../../../../../../deploy/sovereign/index";
import type {
  AirGappedBundleInput,
  ClusterLiveState,
  HelmChartSpec,
  OciImagePin,
  RebacContext,
  SovereignPermission,
} from "../../../../../../../deploy/sovereign/index";

const defaultService = new SovereignBundleService();

const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<SovereignPermission>([
  "sovereign:read",
  "sovereign:write",
  "sovereign:reconcile",
  "sovereign:rollback",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readStringRecord(raw: unknown): Readonly<Record<string, string>> | null {
  if (!isRecord(raw)) {
    return null;
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string") {
      return null;
    }
    result[k] = v;
  }
  return result;
}

function isSovereignPermission(value: string): value is SovereignPermission {
  return ALLOWED_PERMISSIONS.has(value);
}

function extractRebacContext(request: Request): RebacContext | null {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (!tenantId || !actorId) {
    return null;
  }
  const rawPerms = request.headers.get("x-permissions") ?? "";
  const permissions: SovereignPermission[] = [];
  for (const token of rawPerms.split(",")) {
    const trimmed = token.trim();
    if (isSovereignPermission(trimmed)) {
      permissions.push(trimmed);
    }
  }
  return { tenantId, actorId, permissions };
}

function parseSingleImage(raw: unknown): OciImagePin | null {
  if (!isRecord(raw)) {
    return null;
  }
  const name = readString(raw, "name");
  const registry = readString(raw, "registry");
  const repository = readString(raw, "repository");
  const digest = readString(raw, "digest");
  if (!name || !registry || !repository || !digest) {
    return null;
  }
  return {
    name,
    registry,
    repository,
    tag: readOptionalString(raw, "tag"),
    digest,
  };
}

function parseImages(raw: unknown): readonly OciImagePin[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const images: OciImagePin[] = [];
  for (const item of raw) {
    const parsed = parseSingleImage(item);
    if (!parsed) {
      return null;
    }
    images.push(parsed);
  }
  return images;
}

function parseSingleChart(raw: unknown): HelmChartSpec | null {
  if (!isRecord(raw)) {
    return null;
  }
  const chartName = readString(raw, "chartName");
  const version = readString(raw, "version");
  const chartDigest = readString(raw, "chartDigest");
  const repositoryUrl = readString(raw, "repositoryUrl");
  if (!chartName || !version || !chartDigest || !repositoryUrl) {
    return null;
  }
  return {
    chartName,
    version,
    chartDigest,
    valuesHash: readOptionalString(raw, "valuesHash"),
    repositoryUrl,
  };
}

function parseHelmCharts(raw: unknown): readonly HelmChartSpec[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const charts: HelmChartSpec[] = [];
  for (const item of raw) {
    const parsed = parseSingleChart(item);
    if (!parsed) {
      return null;
    }
    charts.push(parsed);
  }
  return charts;
}

function parseEgressEndpoints(raw: unknown): readonly string[] | undefined | null {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const endpoints: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return null;
    }
    endpoints.push(item);
  }
  return endpoints;
}

function parseBundleInput(body: Record<string, unknown>): AirGappedBundleInput | null {
  const releaseVersion = readString(body, "releaseVersion");
  const clusterId = readString(body, "clusterId");
  const namespace = readString(body, "namespace");
  const internalRegistryHost = readString(body, "internalRegistryHost");
  const gitCommitSha = readString(body, "gitCommitSha");
  if (!releaseVersion || !clusterId || !namespace || !internalRegistryHost || !gitCommitSha) {
    return null;
  }
  const images = parseImages(body["images"]);
  const helmCharts = parseHelmCharts(body["helmCharts"]);
  const egressEndpoints = parseEgressEndpoints(body["egressEndpoints"]);
  if (!images || !helmCharts || egressEndpoints === null) {
    return null;
  }
  return {
    releaseId: readOptionalString(body, "releaseId"),
    releaseVersion,
    clusterId,
    namespace,
    internalRegistryHost,
    gitCommitSha,
    images,
    helmCharts,
    egressEndpoints,
  };
}

function parseLiveState(raw: unknown): ClusterLiveState | null {
  if (!isRecord(raw)) {
    return null;
  }
  const clusterId = readString(raw, "clusterId");
  const namespace = readString(raw, "namespace");
  const activeReleaseVersion = readString(raw, "activeReleaseVersion");
  const activeManifestDigest = readString(raw, "activeManifestDigest");
  const runningImageDigests = readStringRecord(raw["runningImageDigests"]);
  const installedChartVersions = readStringRecord(raw["installedChartVersions"]);
  if (
    !clusterId ||
    !namespace ||
    !activeReleaseVersion ||
    !activeManifestDigest ||
    !runningImageDigests ||
    !installedChartVersions
  ) {
    return null;
  }
  return {
    clusterId,
    namespace,
    activeReleaseVersion,
    activeManifestDigest,
    runningImageDigests,
    installedChartVersions,
  };
}

function errorToResponse(err: unknown): Response {
  if (err instanceof SovereignError) {
    return Response.json({ error: err.code, message: err.message }, { status: err.statusCode });
  }
  return Response.json(
    { error: "INTERNAL_ERROR", message: "Unexpected sovereign bundle error." },
    { status: 500 }
  );
}

function handleBuildAction(
  service: SovereignBundleService,
  ctx: RebacContext,
  body: Record<string, unknown>
): Response {
  const input = parseBundleInput(body);
  if (!input) {
    return Response.json(
      { error: "INVALID_INPUT", message: "Invalid air-gapped bundle payload." },
      { status: 400 }
    );
  }
  const result = service.buildAndRegisterBundle(ctx, input);
  return Response.json(result, { status: 201 });
}

function handleVerifyAction(
  service: SovereignBundleService,
  ctx: RebacContext,
  body: Record<string, unknown>
): Response {
  const input = parseBundleInput(body);
  if (!input) {
    return Response.json(
      { error: "INVALID_INPUT", message: "Invalid bundle verification payload." },
      { status: 400 }
    );
  }
  const verification = service.verifyBundle(ctx, input);
  const status = verification.valid ? 200 : 422;
  return Response.json(verification, { status });
}

function handleReconcileAction(
  service: SovereignBundleService,
  ctx: RebacContext,
  body: Record<string, unknown>
): Response {
  const releaseId = readString(body, "releaseId");
  const liveState = parseLiveState(body["liveState"]);
  const rawBoot = body["bootDurationMs"];
  if (!releaseId || !liveState || typeof rawBoot !== "number") {
    return Response.json({ error: "INVALID_INPUT", message: "Invalid reconcile payload." }, { status: 400 });
  }
  const simulateFailure = body["simulateFailure"] === true;
  const result = service.reconcileRelease(ctx, {
    releaseId,
    liveState,
    simulateFailure,
    bootDurationMs: rawBoot,
  });
  return Response.json(result, { status: 200 });
}

function handleDriftAction(
  service: SovereignBundleService,
  ctx: RebacContext,
  body: Record<string, unknown>
): Response {
  const releaseId = readString(body, "releaseId");
  const liveState = parseLiveState(body["liveState"]);
  if (!releaseId || !liveState) {
    return Response.json(
      { error: "INVALID_INPUT", message: "Invalid drift detection payload." },
      { status: 400 }
    );
  }
  const report = service.detectClusterDrift(ctx, releaseId, liveState);
  return Response.json(report, { status: 200 });
}

function dispatchPostAction(
  service: SovereignBundleService,
  ctx: RebacContext,
  body: Record<string, unknown>
): Response {
  const action = readString(body, "action") ?? "build";
  if (action === "build") {
    return handleBuildAction(service, ctx, body);
  }
  if (action === "verify") {
    return handleVerifyAction(service, ctx, body);
  }
  if (action === "reconcile") {
    return handleReconcileAction(service, ctx, body);
  }
  if (action === "drift") {
    return handleDriftAction(service, ctx, body);
  }
  return Response.json(
    { error: "UNSUPPORTED_ACTION", message: `Unsupported action: ${action}` },
    { status: 400 }
  );
}

export async function handleGet(
  request: Request,
  service: SovereignBundleService = defaultService
): Promise<Response> {
  const ctx = extractRebacContext(request);
  if (!ctx) {
    return Response.json(
      { error: "UNAUTHORIZED", message: "Missing x-tenant-id or x-actor-id headers." },
      { status: 401 }
    );
  }
  try {
    const url = new URL(request.url);
    const view = url.searchParams.get("view") ?? "releases";
    const clusterId = url.searchParams.get("clusterId") ?? undefined;
    const releaseId = url.searchParams.get("releaseId");
    if (releaseId) {
      return Response.json({ release: service.getRelease(ctx, releaseId) }, { status: 200 });
    }
    if (view === "sla") {
      return Response.json({ sla: service.getSlaSummary(ctx, clusterId) }, { status: 200 });
    }
    if (view === "events") {
      return Response.json({ events: service.listCloudEvents(ctx) }, { status: 200 });
    }
    return Response.json(
      {
        featureId: SOVEREIGN_FEATURE_ID,
        owner: SOVEREIGN_OWNER,
        deps: SOVEREIGN_DEPS,
        ownershipTier: SOVEREIGN_OWNERSHIP_TIER,
        apiContract: SOVEREIGN_API_CONTRACT,
        ownershipRole: SOVEREIGN_OWNERSHIP_ROLE,
        tableName: SOVEREIGN_TABLE_NAME,
        releases: service.listReleases(ctx, clusterId),
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    return errorToResponse(err);
  }
}

export async function handlePost(
  request: Request,
  service: SovereignBundleService = defaultService
): Promise<Response> {
  const ctx = extractRebacContext(request);
  if (!ctx) {
    return Response.json(
      { error: "UNAUTHORIZED", message: "Missing x-tenant-id or x-actor-id headers." },
      { status: 401 }
    );
  }
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }
  if (!isRecord(rawBody)) {
    return Response.json(
      { error: "INVALID_INPUT", message: "Request body must be a JSON object." },
      { status: 400 }
    );
  }
  try {
    return dispatchPostAction(service, ctx, rawBody);
  } catch (err: unknown) {
    return errorToResponse(err);
  }
}

export function createSovereignHandlers(service?: SovereignBundleService): {
  readonly GET: (request: Request) => Promise<Response>;
  readonly POST: (request: Request) => Promise<Response>;
} {
  const instance = service ?? new SovereignBundleService();
  return {
    GET: (request: Request) => handleGet(request, instance),
    POST: (request: Request) => handlePost(request, instance),
  };
}
