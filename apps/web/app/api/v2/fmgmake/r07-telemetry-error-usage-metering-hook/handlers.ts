import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import {
  CONTRACT_ID,
  CONTRACT_VERSION,
} from "../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_schema";
import {
  R07TelemetryOtelService,
  TelemetryHookError,
  type TelemetryRequestContext,
} from "../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_service";

let singletonService: R07TelemetryOtelService | null = null;

export function getR07TelemetryHookService(): R07TelemetryOtelService {
  singletonService ??= new R07TelemetryOtelService();
  return singletonService;
}

export function setR07TelemetryHookService(service: R07TelemetryOtelService): void {
  singletonService = service;
}

export function resetR07TelemetryHookService(): void {
  if (singletonService) {
    singletonService.reset();
  }
  singletonService = null;
}

function buildContractHeaders(correlationId: string): Record<string, string> {
  return {
    "x-contract-id": CONTRACT_ID,
    "x-contract-version": CONTRACT_VERSION,
    "x-correlation-id": correlationId,
  };
}

function resolveRequestContext(request: Request): TelemetryRequestContext {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const correlationId = request.headers.get("x-correlation-id")?.trim() || `corr_${randomUUID()}`;
  const rawIdempotencyKey = request.headers.get("x-idempotency-key")?.trim();

  if (!tenantId) {
    throw new TelemetryHookError(
      401,
      "UNAUTHORIZED_MISSING_TENANT",
      "Missing required x-tenant-id authentication header"
    );
  }

  if (!actorId) {
    throw new TelemetryHookError(
      401,
      "UNAUTHORIZED_MISSING_ACTOR",
      "Missing required x-actor-id authentication header"
    );
  }

  return {
    tenantId,
    actorId,
    correlationId,
    idempotencyKey: rawIdempotencyKey || undefined,
  };
}

function mapErrorResponse(error: unknown, correlationId: string): Response {
  const headers = buildContractHeaders(correlationId);

  if (error instanceof TelemetryHookError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
        contractId: CONTRACT_ID,
        contractVersion: CONTRACT_VERSION,
        correlationId,
      },
      { status: error.statusCode, headers }
    );
  }

  return NextResponse.json(
    {
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: error instanceof Error ? error.message : "Telemetry hook unavailable",
      },
      contractId: CONTRACT_ID,
      contractVersion: CONTRACT_VERSION,
      correlationId,
    },
    { status: 503, headers }
  );
}

export interface R07TelemetryHookHandlers {
  handleGet: (request: Request) => Promise<Response>;
  handlePost: (request: Request) => Promise<Response>;
}

export function createR07TelemetryHookHandlers(
  service: R07TelemetryOtelService = getR07TelemetryHookService()
): R07TelemetryHookHandlers {
  const handleGet = async (request: Request): Promise<Response> => {
    const fallbackCorrelationId = request.headers.get("x-correlation-id")?.trim() || `corr_${randomUUID()}`;
    try {
      const context = resolveRequestContext(request);
      const url = new URL(request.url);
      const queryTenantId = url.searchParams.get("tenantId")?.trim() || context.tenantId;
      const rawWindowMinutes = url.searchParams.get("windowMinutes");
      const rawServiceName = url.searchParams.get("serviceName")?.trim() || undefined;
      const rawIncludeHealth = url.searchParams.get("includeHealth");

      if (rawIncludeHealth !== null && rawIncludeHealth !== "true" && rawIncludeHealth !== "false") {
        throw new TelemetryHookError(
          400,
          "BAD_REQUEST_INVALID_QUERY",
          "includeHealth query parameter must be 'true' or 'false'"
        );
      }

      const queryInput: Record<string, unknown> = {
        tenantId: queryTenantId,
      };
      if (rawWindowMinutes !== null) {
        queryInput.windowMinutes = rawWindowMinutes;
      }
      if (rawServiceName !== undefined) {
        queryInput.serviceName = rawServiceName;
      }
      if (rawIncludeHealth !== null) {
        queryInput.includeHealth = rawIncludeHealth === "true";
      }

      const responseBody = await service.getSloWindow(context, queryInput);
      return NextResponse.json(responseBody, {
        status: 200,
        headers: buildContractHeaders(context.correlationId),
      });
    } catch (error) {
      return mapErrorResponse(error, fallbackCorrelationId);
    }
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const fallbackCorrelationId = request.headers.get("x-correlation-id")?.trim() || `corr_${randomUUID()}`;
    try {
      const context = resolveRequestContext(request);

      let parsedBody: unknown;
      try {
        parsedBody = await request.json();
      } catch {
        throw new TelemetryHookError(400, "BAD_REQUEST_INVALID_JSON", "Request body must be valid JSON");
      }

      if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
        throw new TelemetryHookError(400, "BAD_REQUEST_INVALID_JSON", "Request body must be a JSON object");
      }

      const result = await service.ingest(context, parsedBody);
      let status = 201;
      if (result.idempotentReplay) {
        status = 200;
      } else if (result.fallbackBuffered) {
        status = 202;
      }

      return NextResponse.json(result, {
        status,
        headers: buildContractHeaders(context.correlationId),
      });
    } catch (error) {
      return mapErrorResponse(error, fallbackCorrelationId);
    }
  };

  return { handleGet, handlePost };
}
