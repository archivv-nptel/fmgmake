import {
  CONTRACT_ID,
  CONTRACT_VERSION,
  FEATURE_ID,
  isPlainObject,
  validateHybridSearchRequest,
  validateUpsertIndexRequest,
} from "../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_schema";
import {
  type AuthContext,
  R24HybridSearchService,
  TenantAuthorizationError,
} from "../../../../../../../search/meili/r24_hybrid_lexical_vector_search_adapter_service";

let activeService: R24HybridSearchService | null = null;

export function createDefaultHybridSearchService(): R24HybridSearchService {
  return new R24HybridSearchService();
}

export function getHybridSearchService(): R24HybridSearchService {
  if (activeService === null) {
    activeService = createDefaultHybridSearchService();
  }
  return activeService;
}

export function setHybridSearchServiceForTests(service: R24HybridSearchService): void {
  activeService = service;
}

export function resetHybridSearchServiceForTests(): void {
  activeService = null;
}

function buildContractHeaders(): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-contract-id": CONTRACT_ID,
    "x-contract-version": CONTRACT_VERSION,
    "x-feature-id": FEATURE_ID,
  };
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: buildContractHeaders(),
  });
}

function parseCsvHeader(raw: string | null): readonly string[] {
  if (raw === null || raw.trim().length === 0) {
    return [];
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function extractAuthContext(request: Request): AuthContext | null {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }

  const roles = parseCsvHeader(request.headers.get("x-actor-roles"));
  const explicitAllowed = parseCsvHeader(request.headers.get("x-allowed-tenants"));
  const allowedTenants = explicitAllowed.length > 0 ? explicitAllowed : [tenantId];

  return {
    actorId,
    tenantId,
    roles: roles.length > 0 ? roles : ["search:reader"],
    allowedTenants,
  };
}

function handleDomainError(err: unknown): Response {
  if (err instanceof TenantAuthorizationError) {
    return jsonResponse(
      {
        error: err.code,
        message: err.message,
        contractId: CONTRACT_ID,
        featureId: FEATURE_ID,
      },
      err.statusCode
    );
  }
  const message = err instanceof Error ? err.message : "Internal hybrid search error.";
  return jsonResponse(
    {
      error: "INTERNAL_SEARCH_ERROR",
      message,
      contractId: CONTRACT_ID,
      featureId: FEATURE_ID,
    },
    500
  );
}

export async function handleGet(request: Request): Promise<Response> {
  const auth = extractAuthContext(request);
  if (auth === null) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message: "Missing required authentication headers: x-tenant-id and x-actor-id.",
        contractId: CONTRACT_ID,
        featureId: FEATURE_ID,
      },
      401
    );
  }

  const url = new URL(request.url);
  const targetTenantId = url.searchParams.get("tenantId")?.trim() || auth.tenantId;
  const indexName = url.searchParams.get("indexName")?.trim() || undefined;
  const query = url.searchParams.get("q")?.trim() || "";
  const topKParam = url.searchParams.get("topK");

  const service = getHybridSearchService();

  try {
    if (query.length > 0) {
      const parsedTopK =
        topKParam !== null && topKParam.trim().length > 0 ? Number.parseInt(topKParam, 10) : undefined;
      const validation = validateHybridSearchRequest({
        tenantId: targetTenantId,
        indexName: indexName ?? "default",
        query,
        ...(parsedTopK !== undefined ? { topK: parsedTopK } : {}),
      });
      if (!validation.ok) {
        return jsonResponse(
          {
            error: "VALIDATION_ERROR",
            errors: validation.errors,
            contractId: CONTRACT_ID,
            featureId: FEATURE_ID,
          },
          400
        );
      }
      const searchResult = await service.search(auth, validation.value);
      return jsonResponse(searchResult, 200);
    }

    const status = service.getStatus(auth, targetTenantId, indexName);
    return jsonResponse(status, 200);
  } catch (err: unknown) {
    return handleDomainError(err);
  }
}

type PostAction = "search" | "upsert" | "unknown";

function resolvePostAction(body: Record<string, unknown>): PostAction {
  const rawAction = body["action"];
  if (rawAction === undefined || rawAction === "search") {
    return "search";
  }
  if (rawAction === "upsert") {
    return "upsert";
  }
  return "unknown";
}

export async function handlePost(request: Request): Promise<Response> {
  const auth = extractAuthContext(request);
  if (auth === null) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message: "Missing required authentication headers: x-tenant-id and x-actor-id.",
        contractId: CONTRACT_ID,
        featureId: FEATURE_ID,
      },
      401
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: "INVALID_JSON",
        message: "Request body must be valid JSON.",
        contractId: CONTRACT_ID,
        featureId: FEATURE_ID,
      },
      400
    );
  }

  if (!isPlainObject(parsedBody)) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        errors: ["Request body must be a JSON object."],
        contractId: CONTRACT_ID,
        featureId: FEATURE_ID,
      },
      400
    );
  }

  const service = getHybridSearchService();
  const action = resolvePostAction(parsedBody);

  try {
    switch (action) {
      case "upsert": {
        const validation = validateUpsertIndexRequest(parsedBody);
        if (!validation.ok) {
          return jsonResponse(
            {
              error: "VALIDATION_ERROR",
              errors: validation.errors,
              contractId: CONTRACT_ID,
              featureId: FEATURE_ID,
            },
            400
          );
        }
        const checkpoint = service.upsertDocuments(auth, validation.value);
        return jsonResponse(
          {
            contractId: CONTRACT_ID,
            contractVersion: CONTRACT_VERSION,
            featureId: FEATURE_ID,
            checkpoint,
          },
          200
        );
      }
      case "search": {
        const validation = validateHybridSearchRequest(parsedBody);
        if (!validation.ok) {
          return jsonResponse(
            {
              error: "VALIDATION_ERROR",
              errors: validation.errors,
              contractId: CONTRACT_ID,
              featureId: FEATURE_ID,
            },
            400
          );
        }
        const result = await service.search(auth, validation.value);
        return jsonResponse(result, 200);
      }
      default: {
        return jsonResponse(
          {
            error: "UNSUPPORTED_ACTION",
            message: "Supported actions are 'search' and 'upsert'.",
            contractId: CONTRACT_ID,
            featureId: FEATURE_ID,
          },
          400
        );
      }
    }
  } catch (err: unknown) {
    return handleDomainError(err);
  }
}
