import {
  InMemoryCiRunnerBackendAdapter,
  InMemoryCiSnapshotStoreAdapter,
  InMemoryCloudEventPublisherAdapter,
  StrictRebacAuthorizerAdapter,
} from "../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_adapter";
import {
  R22_F15_CONTRACT_VERSION,
  R22_F15_FEATURE_ID,
  R22_F15_STORAGE_MODEL,
  type RebacAction,
  type RebacPrincipal,
  isRebacAction,
  validateCiSuiteRunRequest,
} from "../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_schema";
import {
  AutomatedContractLoadRegressionCiSuiteService,
  RebacForbiddenError,
} from "../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_service";

export interface CiSuiteRuntimeContainer {
  readonly runner: InMemoryCiRunnerBackendAdapter;
  readonly store: InMemoryCiSnapshotStoreAdapter;
  readonly eventPublisher: InMemoryCloudEventPublisherAdapter;
  readonly authorizer: StrictRebacAuthorizerAdapter;
  readonly service: AutomatedContractLoadRegressionCiSuiteService;
}

export function createCiSuiteRuntimeContainer(): CiSuiteRuntimeContainer {
  const runner = new InMemoryCiRunnerBackendAdapter();
  const store = new InMemoryCiSnapshotStoreAdapter();
  const eventPublisher = new InMemoryCloudEventPublisherAdapter();
  const authorizer = new StrictRebacAuthorizerAdapter();
  const service = new AutomatedContractLoadRegressionCiSuiteService({
    runner,
    store,
    eventPublisher,
    authorizer,
  });

  return {
    runner,
    store,
    eventPublisher,
    authorizer,
    service,
  };
}

let activeService: AutomatedContractLoadRegressionCiSuiteService = createCiSuiteRuntimeContainer().service;

export function setCiSuiteServiceForTesting(service: AutomatedContractLoadRegressionCiSuiteService): void {
  activeService = service;
}

export function resetCiSuiteServiceForTesting(): CiSuiteRuntimeContainer {
  const container = createCiSuiteRuntimeContainer();
  activeService = container.service;
  return container;
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": R22_F15_FEATURE_ID,
      "x-contract-version": R22_F15_CONTRACT_VERSION,
    },
  });
}

function parseCsvHeader(rawHeader: string | null): readonly string[] {
  if (rawHeader === null || rawHeader.trim().length === 0) {
    return [];
  }
  return rawHeader
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function extractPrincipalFromRequest(request: Request): RebacPrincipal | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (actorId.length === 0 || tenantId.length === 0) {
    return null;
  }

  const roles = parseCsvHeader(request.headers.get("x-actor-roles"));
  const rawPermissions = parseCsvHeader(request.headers.get("x-actor-permissions"));
  const permissions: RebacAction[] = [];
  for (const candidate of rawPermissions) {
    if (isRebacAction(candidate)) {
      permissions.push(candidate);
    }
  }

  return {
    actorId,
    tenantId,
    roles,
    permissions,
  };
}

export async function handleGetCiSuite(request: Request): Promise<Response> {
  const principal = extractPrincipalFromRequest(request);
  if (principal === null) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message: "Missing required x-actor-id or x-tenant-id headers",
        featureId: R22_F15_FEATURE_ID,
      },
      401
    );
  }

  const url = new URL(request.url);
  const targetTenantId = url.searchParams.get("tenantId")?.trim() || principal.tenantId;
  const snapshotId = url.searchParams.get("snapshotId")?.trim() || "";
  const rawLimit = url.searchParams.get("limit");

  let parsedLimit: number | undefined;
  if (rawLimit !== null && rawLimit.trim().length > 0) {
    const numericLimit = Number(rawLimit);
    if (!Number.isInteger(numericLimit) || numericLimit < 1) {
      return jsonResponse(
        {
          error: "INVALID_QUERY_PARAM",
          message: "limit must be a positive integer",
          featureId: R22_F15_FEATURE_ID,
        },
        400
      );
    }
    parsedLimit = numericLimit;
  }

  try {
    if (snapshotId.length > 0) {
      const snapshot = await activeService.getSnapshot(principal, targetTenantId, snapshotId);
      if (snapshot === null) {
        return jsonResponse(
          {
            error: "NOT_FOUND",
            message: `Snapshot "${snapshotId}" not found`,
            featureId: R22_F15_FEATURE_ID,
          },
          404
        );
      }
      return jsonResponse(
        {
          featureId: R22_F15_FEATURE_ID,
          contractVersion: R22_F15_CONTRACT_VERSION,
          storageModel: R22_F15_STORAGE_MODEL,
          snapshot,
        },
        200
      );
    }

    const snapshots = await activeService.listSnapshots(principal, targetTenantId, parsedLimit);
    return jsonResponse(
      {
        featureId: R22_F15_FEATURE_ID,
        contractVersion: R22_F15_CONTRACT_VERSION,
        storageModel: R22_F15_STORAGE_MODEL,
        snapshots,
      },
      200
    );
  } catch (error: unknown) {
    if (error instanceof RebacForbiddenError) {
      return jsonResponse(
        {
          error: "FORBIDDEN_IDOR",
          message: error.message,
          featureId: R22_F15_FEATURE_ID,
        },
        403
      );
    }
    return jsonResponse(
      {
        error: "INTERNAL_ERROR",
        message: "Failed to retrieve CI quality snapshots",
        featureId: R22_F15_FEATURE_ID,
      },
      500
    );
  }
}

export async function handlePostCiSuite(request: Request): Promise<Response> {
  const principal = extractPrincipalFromRequest(request);
  if (principal === null) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message: "Missing required x-actor-id or x-tenant-id headers",
        featureId: R22_F15_FEATURE_ID,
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
        message: "Request body must be valid JSON",
        featureId: R22_F15_FEATURE_ID,
      },
      400
    );
  }

  const validation = validateCiSuiteRunRequest(rawBody);
  if (!validation.ok) {
    return jsonResponse(
      {
        error: "VALIDATION_FAILED",
        errors: validation.errors,
        featureId: R22_F15_FEATURE_ID,
      },
      400
    );
  }

  try {
    const outcome = await activeService.executeSuite(principal, validation.value);
    const httpStatus = outcome.snapshot.degraded ? 200 : 201;
    return jsonResponse(
      {
        featureId: R22_F15_FEATURE_ID,
        contractVersion: R22_F15_CONTRACT_VERSION,
        storageModel: R22_F15_STORAGE_MODEL,
        snapshot: outcome.snapshot,
        cloudEvent: outcome.event,
      },
      httpStatus
    );
  } catch (error: unknown) {
    if (error instanceof RebacForbiddenError) {
      return jsonResponse(
        {
          error: "FORBIDDEN_IDOR",
          message: error.message,
          featureId: R22_F15_FEATURE_ID,
        },
        403
      );
    }
    return jsonResponse(
      {
        error: "INTERNAL_ERROR",
        message: "Failed to execute CI suite",
        featureId: R22_F15_FEATURE_ID,
      },
      500
    );
  }
}
