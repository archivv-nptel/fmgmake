import {
  type BenchmarkMetadataValue,
  EdgePerfOptimizationService,
  PERF_BENCHMARK_TABLE,
  PERF_OWNERSHIP,
  type StreamChunkSample,
} from "../../../../../../../core/perf/index";

let perfServiceInstance = new EdgePerfOptimizationService();

export function getPerfService(): EdgePerfOptimizationService {
  return perfServiceInstance;
}

export function resetPerfServiceForTests(service?: EdgePerfOptimizationService): void {
  perfServiceInstance = service ?? new EdgePerfOptimizationService();
}

function jsonResponse(payload: unknown, status: number): Response {
  return Response.json(payload, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractOrganizationId(request: Request, body?: Record<string, unknown>): string | null {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("organizationId")?.trim();
  if (fromQuery !== undefined && fromQuery.length > 0) {
    return fromQuery;
  }

  const fromHeader = request.headers.get("x-organization-id")?.trim();
  if (fromHeader !== undefined && fromHeader.length > 0) {
    return fromHeader;
  }

  if (body !== undefined && typeof body["organizationId"] === "string") {
    const fromBody = body["organizationId"].trim();
    if (fromBody.length > 0) {
      return fromBody;
    }
  }

  return null;
}

function parseNumberArray(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const parsed: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0) {
      return null;
    }
    parsed.push(item);
  }
  return parsed;
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const parsed: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return null;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      parsed.push(trimmed);
    }
  }
  return parsed;
}

function parseStreamChunks(value: unknown): StreamChunkSample[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error("streamChunks must be an array");
  }
  const chunks: StreamChunkSample[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item["chunkIndex"] !== "number" ||
      typeof item["byteLength"] !== "number" ||
      typeof item["latencyMs"] !== "number"
    ) {
      throw new Error("Each streamChunk must include numeric chunkIndex, byteLength, and latencyMs");
    }
    chunks.push({
      chunkIndex: item["chunkIndex"],
      byteLength: item["byteLength"],
      latencyMs: item["latencyMs"],
    });
  }
  return chunks;
}

function parseMetadata(value: unknown): Record<string, BenchmarkMetadataValue> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("metadata must be a key-value object");
  }
  const result: Record<string, BenchmarkMetadataValue> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      result[k] = v;
    }
  }
  return result;
}

export async function handleGet(request: Request): Promise<Response> {
  const organizationId = extractOrganizationId(request);
  if (organizationId === null) {
    return jsonResponse(
      {
        ok: false,
        error: "Missing required organizationId (provide ?organizationId=... or x-organization-id header).",
      },
      400
    );
  }

  const url = new URL(request.url);
  const endpointParam = url.searchParams.get("endpoint")?.trim();
  const limitParam = url.searchParams.get("limit");
  const includeEvents = url.searchParams.get("includeEvents") === "true";

  let limit: number | undefined;
  if (limitParam !== null && limitParam.trim().length > 0) {
    const parsedLimit = Number(limitParam);
    if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
      return jsonResponse({ ok: false, error: "limit must be a positive integer." }, 400);
    }
    limit = parsedLimit;
  }

  const service = getPerfService();
  const runs = service.listBenchmarkRuns(organizationId, {
    endpoint: endpointParam !== undefined && endpointParam.length > 0 ? endpointParam : undefined,
    limit,
  });
  const cacheStats = service.getCacheStats(organizationId);
  const latestRun = runs[0];

  return jsonResponse(
    {
      ok: true,
      ownership: PERF_OWNERSHIP,
      table: PERF_BENCHMARK_TABLE,
      organizationId,
      cacheStats,
      runs,
      latestSla: latestRun?.sla ?? null,
      ...(includeEvents ? { events: service.getEmittedEvents(organizationId) } : {}),
    },
    200
  );
}

function handleRecordBenchmarkPost(parsedBody: Record<string, unknown>, organizationId: string): Response {
  const endpoint = typeof parsedBody["endpoint"] === "string" ? parsedBody["endpoint"].trim() : "";
  if (endpoint.length === 0) {
    return jsonResponse({ ok: false, error: "endpoint is required for record_benchmark." }, 400);
  }
  const baselineLatenciesMs = parseNumberArray(parsedBody["baselineLatenciesMs"]);
  const optimizedLatenciesMs = parseNumberArray(parsedBody["optimizedLatenciesMs"]);
  if (baselineLatenciesMs === null || optimizedLatenciesMs === null) {
    return jsonResponse(
      {
        ok: false,
        error:
          "baselineLatenciesMs and optimizedLatenciesMs must be non-empty arrays of non-negative numbers.",
      },
      400
    );
  }
  const service = getPerfService();
  const { run, event } = service.recordBenchmarkRun({
    organizationId,
    endpoint,
    baselineLatenciesMs,
    optimizedLatenciesMs,
    streamChunks: parseStreamChunks(parsedBody["streamChunks"]),
    cacheHitRate: typeof parsedBody["cacheHitRate"] === "number" ? parsedBody["cacheHitRate"] : undefined,
    coalescedRequests:
      typeof parsedBody["coalescedRequests"] === "number" ? parsedBody["coalescedRequests"] : undefined,
    targetReductionPercent:
      typeof parsedBody["targetReductionPercent"] === "number"
        ? parsedBody["targetReductionPercent"]
        : undefined,
    metadata: parseMetadata(parsedBody["metadata"]),
  });
  return jsonResponse({ ok: true, run, event }, 201);
}

function handleEvaluateSlaPost(parsedBody: Record<string, unknown>, organizationId: string): Response {
  const baselineP95Ms = parsedBody["baselineP95Ms"];
  const optimizedP95Ms = parsedBody["optimizedP95Ms"];
  if (typeof baselineP95Ms !== "number" || typeof optimizedP95Ms !== "number") {
    return jsonResponse({ ok: false, error: "baselineP95Ms and optimizedP95Ms must be numbers." }, 400);
  }
  const target = parsedBody["targetReductionPercent"];
  const { evaluation, event } = getPerfService().evaluateSla(
    organizationId,
    baselineP95Ms,
    optimizedP95Ms,
    typeof target === "number" ? target : undefined
  );
  return jsonResponse({ ok: true, evaluation, event }, 200);
}

function handleInvalidateTagsPost(parsedBody: Record<string, unknown>, organizationId: string): Response {
  const tags = parseStringArray(parsedBody["tags"]);
  if (tags === null || tags.length === 0) {
    return jsonResponse({ ok: false, error: "tags must be a non-empty array of strings." }, 400);
  }
  return jsonResponse({ ok: true, ...getPerfService().invalidateTags(organizationId, tags) }, 200);
}

async function handleCacheProbePost(
  parsedBody: Record<string, unknown>,
  organizationId: string
): Promise<Response> {
  const key = typeof parsedBody["key"] === "string" ? parsedBody["key"].trim() : "";
  if (key.length === 0) {
    return jsonResponse({ ok: false, error: "key is required for cache_probe." }, 400);
  }
  const service = getPerfService();
  const tags = parsedBody["tags"] !== undefined ? (parseStringArray(parsedBody["tags"]) ?? []) : [];
  const ttlMs = typeof parsedBody["ttlMs"] === "number" ? parsedBody["ttlMs"] : undefined;
  const staleWhileRevalidateMs =
    typeof parsedBody["staleWhileRevalidateMs"] === "number"
      ? parsedBody["staleWhileRevalidateMs"]
      : undefined;
  const payloadValue = parsedBody["value"] !== undefined ? parsedBody["value"] : { key };
  const result = await service.readCached(
    { organizationId, key, tags, ttlMs, staleWhileRevalidateMs },
    async () => payloadValue
  );
  return jsonResponse({ ok: true, result, cacheStats: service.getCacheStats(organizationId) }, 200);
}

export async function handlePost(request: Request): Promise<Response> {
  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON request body." }, 400);
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse({ ok: false, error: "Request body must be a JSON object." }, 400);
  }

  const organizationId = extractOrganizationId(request, parsedBody);
  if (organizationId === null) {
    return jsonResponse(
      {
        ok: false,
        error: "Missing required organizationId in request body, query, or x-organization-id header.",
      },
      400
    );
  }

  const action = typeof parsedBody["action"] === "string" ? parsedBody["action"].trim() : "record_benchmark";
  try {
    switch (action) {
      case "record_benchmark":
        return handleRecordBenchmarkPost(parsedBody, organizationId);
      case "evaluate_sla":
        return handleEvaluateSlaPost(parsedBody, organizationId);
      case "invalidate_tags":
        return handleInvalidateTagsPost(parsedBody, organizationId);
      case "cache_probe":
        return await handleCacheProbePost(parsedBody, organizationId);
      default:
        return jsonResponse(
          {
            ok: false,
            error: `Unsupported action "${action}". Supported actions: record_benchmark, evaluate_sla, invalidate_tags, cache_probe.`,
          },
          400
        );
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unexpected perf handler error.";
    return jsonResponse({ ok: false, error: message }, 400);
  }
}
