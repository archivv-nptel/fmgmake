import {
  InMemoryApiKeyGrantStoreAdapter,
  InMemoryCloudEventPublisher,
  InMemoryFrozenContractRegistryAdapter,
} from "../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";
import {
  API_TIER,
  CLOUDEVENT_TYPE,
  CONTRACT_NAMESPACE,
  CONTRACT_TIER,
  FEATURE_ID,
  STORAGE_MODEL,
  parseActionRequest,
} from "../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import type { RebacActorContext } from "../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import {
  FrozenSdkService,
  FrozenSdkServiceError,
} from "../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_service";
import type { FrozenSdkServiceOptions } from "../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_service";

export interface FrozenSdkRouteRuntime {
  readonly service: FrozenSdkService;
  readonly registry: InMemoryFrozenContractRegistryAdapter;
  readonly grantStore: InMemoryApiKeyGrantStoreAdapter;
  readonly eventPublisher: InMemoryCloudEventPublisher;
}

export function createFrozenSdkRouteRuntime(
  overrides: Omit<FrozenSdkServiceOptions, "registry" | "grantStore" | "eventPublisher"> = {}
): FrozenSdkRouteRuntime {
  const registry = new InMemoryFrozenContractRegistryAdapter();
  const grantStore = new InMemoryApiKeyGrantStoreAdapter();
  const eventPublisher = new InMemoryCloudEventPublisher();
  const service = new FrozenSdkService({
    registry,
    grantStore,
    eventPublisher,
    ...overrides,
  });
  return { service, registry, grantStore, eventPublisher };
}

let activeService: FrozenSdkService = createFrozenSdkRouteRuntime().service;

export function getFrozenSdkService(): FrozenSdkService {
  return activeService;
}

export function setFrozenSdkServiceForTests(service: FrozenSdkService): void {
  activeService = service;
}

export function resetFrozenSdkServiceForTests(): void {
  activeService = createFrozenSdkRouteRuntime().service;
}

function jsonResponse(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-r22-feature": FEATURE_ID,
      "x-contract-namespace": CONTRACT_NAMESPACE,
      "x-api-tier": API_TIER,
      ...extraHeaders,
    },
  });
}

function extractActorContext(request: Request): RebacActorContext | null {
  const tenantId = request.headers.get("x-meridian-tenant-id")?.trim() ?? "";
  const principalId = request.headers.get("x-meridian-principal-id")?.trim() ?? "";
  if (tenantId.length === 0 || principalId.length === 0) {
    return null;
  }
  const rawRoles = request.headers.get("x-meridian-roles") ?? "viewer";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return {
    tenantId,
    principalId,
    roles: roles.length > 0 ? roles : ["viewer"],
  };
}

function handleServiceError(error: unknown): Response {
  if (error instanceof FrozenSdkServiceError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        featureId: FEATURE_ID,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "Unexpected failure while processing frozen contract SDK request.",
      featureId: FEATURE_ID,
    },
    500
  );
}

export async function handleGet(request: Request): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message:
          "Missing required ReBAC authentication headers (x-meridian-tenant-id, x-meridian-principal-id).",
        featureId: FEATURE_ID,
      },
      401
    );
  }

  const url = new URL(request.url);
  const targetTenantId = url.searchParams.get("tenantId")?.trim() || actor.tenantId;

  try {
    const overview = await activeService.getRegistryOverview(actor, targetTenantId);
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        cloudEventType: CLOUDEVENT_TYPE,
        storageModel: STORAGE_MODEL,
        ...overview,
      },
      200,
      {
        "x-degraded-mode": String(overview.degradedMode),
        "x-gateway-sla-within": String(overview.telemetry.withinSla),
      }
    );
  } catch (error: unknown) {
    return handleServiceError(error);
  }
}

export async function handlePost(request: Request): Promise<Response> {
  const actor = extractActorContext(request);
  if (!actor) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message:
          "Missing required ReBAC authentication headers (x-meridian-tenant-id, x-meridian-principal-id).",
        featureId: FEATURE_ID,
      },
      401
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: "INVALID_JSON",
        message: "Request body must be valid JSON.",
        featureId: FEATURE_ID,
      },
      400
    );
  }

  const parsed = parseActionRequest(rawBody);
  if (!parsed.ok) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: parsed.error,
        featureId: FEATURE_ID,
      },
      400
    );
  }

  const payload = parsed.value;
  try {
    switch (payload.action) {
      case "verify_contract": {
        const result = await activeService.verifyContract(actor, payload);
        return jsonResponse(result, 200, {
          "x-degraded-mode": String(result.degradedMode),
          "x-gateway-sla-within": String(result.telemetry.withinSla),
        });
      }
      case "generate_sdk_descriptor": {
        const result = await activeService.generateSdkDescriptor(actor, payload);
        return jsonResponse(result, 200, {
          "x-degraded-mode": String(result.degradedMode),
          "x-gateway-sla-within": String(result.telemetry.withinSla),
        });
      }
      case "issue_api_key_grant": {
        const result = await activeService.issueApiKeyGrant(actor, payload);
        return jsonResponse(result, 201, {
          "x-gateway-sla-within": String(result.telemetry.withinSla),
        });
      }
      case "revoke_api_key_grant": {
        const result = await activeService.revokeApiKeyGrant(actor, payload);
        return jsonResponse(result, 200, {
          "x-gateway-sla-within": String(result.telemetry.withinSla),
        });
      }
      case "validate_gateway_key": {
        const result = await activeService.validateGatewayKey(actor, payload);
        return jsonResponse(result, 200, {
          "x-gateway-sla-within": String(result.telemetry.withinSla),
        });
      }
      default: {
        const unreachable: never = payload;
        return jsonResponse(
          {
            error: "UNSUPPORTED_ACTION",
            message: `Unsupported action: ${String(unreachable)}`,
            featureId: FEATURE_ID,
          },
          400
        );
      }
    }
  } catch (error: unknown) {
    return handleServiceError(error);
  }
}
