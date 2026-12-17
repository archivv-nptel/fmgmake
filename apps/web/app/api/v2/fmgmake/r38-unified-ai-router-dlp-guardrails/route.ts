/**
 * R22-F10: R38 Unified AI Router & DLP Guardrails — Next.js App Router API Route
 * Part of #7 (R22-F10)
 *
 * Route: /api/v2/fmgmake/r38-unified-ai-router-dlp-guardrails
 * Supports:
 * - POST (JSON, SSE, NDJSON streaming)
 * - GET (?mode=health via checkAuthzedHealth, ?mode=traces tenant-isolated)
 */
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkAuthzedHealth } from "@/lib/authzed";
import {
  R22_F10_CLOUDEVENT_TYPE,
  R22_F10_CONTRACT_ID,
  R22_F10_ENTITY_NAME,
  R22_F10_FEATURE_ID,
  R22_F10_OWNER,
  R22_F10_OWNERSHIP_MODE,
  R22_F10_REUSE_ID,
  R22_F10_SLA_OVERHEAD_P99_MS,
  RouterDomainError,
  StreamModeSchema,
  type TStreamMode,
} from "../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_schema";
import {
  type TRouterExecutionResponse,
  getDefaultR38RouterService,
} from "../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_service";

const BodyStreamHintSchema = z.object({
  streamMode: StreamModeSchema.optional(),
});

const resolveStreamMode = (request: NextRequest, rawBody: unknown): TStreamMode => {
  const queryStream = request.nextUrl.searchParams.get("stream")?.toLowerCase();
  const parsedQuery = StreamModeSchema.safeParse(queryStream);
  if (parsedQuery.success) {
    return parsedQuery.data;
  }

  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/event-stream")) {
    return "sse";
  }
  if (accept.includes("application/x-ndjson") || accept.includes("application/ndjson")) {
    return "ndjson";
  }

  const bodyHint = BodyStreamHintSchema.safeParse(rawBody);
  if (bodyHint.success && bodyHint.data.streamMode) {
    return bodyHint.data.streamMode;
  }
  return "json";
};

const createSseResponse = (result: TRouterExecutionResponse): Response => {
  const encoder = new TextEncoder();
  const frames = [
    `event: routing_decision\ndata: ${JSON.stringify({
      selectedModel: result.selectedModel,
      routingProfile: result.routingProfile,
      executionMode: result.executionMode,
      paretoFrontier: result.paretoFrontier,
      routerOverheadMs: result.routerOverheadMs,
    })}\n\n`,
    `event: dlp_report\ndata: ${JSON.stringify(result.dlpReport)}\n\n`,
    `event: cloudevent\ndata: ${JSON.stringify(result.cloudEvent)}\n\n`,
    `event: trace\ndata: ${JSON.stringify(result.trace)}\n\n`,
    `event: done\ndata: ${JSON.stringify({
      idempotencyKey: result.idempotencyKey,
      idempotentReplay: result.idempotentReplay,
      auditChecksum: result.trace.audit_checksum,
    })}\n\n`,
  ];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Content-Type-Options": "nosniff",
      "X-Idempotent-Replay": String(result.idempotentReplay),
      "X-Router-Overhead-Ms": String(result.routerOverheadMs),
      "X-Audit-Checksum": result.trace.audit_checksum,
    },
  });
};

const createNdjsonResponse = (result: TRouterExecutionResponse): Response => {
  const encoder = new TextEncoder();
  const lines = [
    JSON.stringify({
      type: "routing_decision",
      selectedModel: result.selectedModel,
      routingProfile: result.routingProfile,
      executionMode: result.executionMode,
      paretoFrontier: result.paretoFrontier,
      routerOverheadMs: result.routerOverheadMs,
    }),
    JSON.stringify({ type: "dlp_report", dlpReport: result.dlpReport }),
    JSON.stringify({ type: "cloudevent", cloudEvent: result.cloudEvent }),
    JSON.stringify({
      type: "trace",
      trace: result.trace,
      idempotentReplay: result.idempotentReplay,
    }),
  ];

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Content-Type-Options": "nosniff",
      "X-Idempotent-Replay": String(result.idempotentReplay),
      "X-Router-Overhead-Ms": String(result.routerOverheadMs),
      "X-Audit-Checksum": result.trace.audit_checksum,
    },
  });
};

const handleRouteError = (error: unknown): NextResponse => {
  if (error instanceof RouterDomainError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      },
      { status: error.httpStatus }
    );
  }
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ROUTER_ERROR",
        message: "Unexpected internal error in R38 Unified AI Router",
      },
    },
    { status: 500 }
  );
};

export const GET = async (request: NextRequest): Promise<NextResponse> => {
  const mode = (request.nextUrl.searchParams.get("mode") ?? "health").toLowerCase();

  if (mode === "health") {
    const authzedCheck = await checkAuthzedHealth();
    return NextResponse.json(
      {
        status: authzedCheck.status === "unhealthy" ? "degraded" : "ok",
        featureId: R22_F10_FEATURE_ID,
        contractId: R22_F10_CONTRACT_ID,
        owner: R22_F10_OWNER,
        ownershipMode: R22_F10_OWNERSHIP_MODE,
        reuseId: R22_F10_REUSE_ID,
        entity: R22_F10_ENTITY_NAME,
        cloudEventType: R22_F10_CLOUDEVENT_TYPE,
        slaOverheadP99Ms: R22_F10_SLA_OVERHEAD_P99_MS,
        authzed: {
          status: authzedCheck.status,
          enabled: authzedCheck.status !== "disabled",
        },
      },
      { status: 200 }
    );
  }

  if (mode === "traces") {
    try {
      const headerTenantId = request.headers.get("x-tenant-id");
      const queryTenantId = request.nextUrl.searchParams.get("tenantId");
      const rawLimit = request.nextUrl.searchParams.get("limit");
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
      const validLimit = parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined;

      const result = getDefaultR38RouterService().listTenantTraces(headerTenantId, queryTenantId, validLimit);
      return NextResponse.json(result, { status: 200 });
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return NextResponse.json(
    {
      error: {
        code: "INVALID_MODE",
        message: `Unsupported GET mode '${mode}'. Expected 'health' or 'traces'.`,
      },
    },
    { status: 400 }
  );
};

export const POST = async (request: NextRequest): Promise<Response> => {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON",
        },
      },
      { status: 400 }
    );
  }

  try {
    const result = await getDefaultR38RouterService().executeRouting(
      {
        tenantId: request.headers.get("x-tenant-id"),
        idempotencyKey: request.headers.get("idempotency-key"),
        openMlsCiphersuite: request.headers.get("x-openmls-ciphersuite"),
      },
      rawBody
    );

    const streamMode = resolveStreamMode(request, rawBody);
    if (streamMode === "sse") {
      return createSseResponse(result);
    }
    if (streamMode === "ndjson") {
      return createNdjsonResponse(result);
    }

    return NextResponse.json(result, {
      status: 200,
      headers: {
        "X-Idempotent-Replay": String(result.idempotentReplay),
        "X-Router-Overhead-Ms": String(result.routerOverheadMs),
        "X-Audit-Checksum": result.trace.audit_checksum,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
};
