import { NextResponse } from "next/server";
import {
  InMemoryCloudeventsOutboxStore,
  InMemoryR03WorkflowBusTransport,
} from "../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_adapter";
import {
  BridgeActionRequestSchema,
  OutboxStatusSchema,
  R22_F13_CONTRACT_ID,
  R22_F13_FEATURE_ID,
} from "../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_schema";
import {
  BridgeDomainError,
  R03CloudEventsWorkflowBridgeService,
  type RebacActorContext,
} from "../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_service";

export interface DefaultBridgeBundle {
  service: R03CloudEventsWorkflowBridgeService;
  store: InMemoryCloudeventsOutboxStore;
  transport: InMemoryR03WorkflowBusTransport;
}

export function createDefaultBridgeBundle(): DefaultBridgeBundle {
  const store = new InMemoryCloudeventsOutboxStore();
  const transport = new InMemoryR03WorkflowBusTransport();
  const service = new R03CloudEventsWorkflowBridgeService({ store, transport });
  return { service, store, transport };
}

let activeBundle: DefaultBridgeBundle = createDefaultBridgeBundle();
let activeServiceOverride: R03CloudEventsWorkflowBridgeService | null = null;

export function getBridgeService(): R03CloudEventsWorkflowBridgeService {
  return activeServiceOverride ?? activeBundle.service;
}

export function getDefaultBridgeBundle(): DefaultBridgeBundle {
  return activeBundle;
}

export function setBridgeServiceForTest(service: R03CloudEventsWorkflowBridgeService | null): void {
  activeServiceOverride = service;
}

export function resetBridgeServiceForTest(): DefaultBridgeBundle {
  activeServiceOverride = null;
  activeBundle = createDefaultBridgeBundle();
  return activeBundle;
}

export function extractActorContext(request: Request): RebacActorContext | null {
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  if (!actorId || !tenantId) {
    return null;
  }

  const rawRoles = request.headers.get("x-actor-roles")?.trim() ?? "operator";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter((role) => role.length > 0);

  return {
    actorId,
    tenantId,
    roles: roles.length > 0 ? roles : ["operator"],
  };
}

function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof BridgeDomainError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details ?? null,
        },
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
      },
      { status: error.statusCode }
    );
  }

  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_BRIDGE_ERROR",
        message: error instanceof Error ? error.message : "Unexpected bridge error",
      },
      featureId: R22_F13_FEATURE_ID,
      contractId: R22_F13_CONTRACT_ID,
    },
    { status: 500 }
  );
}

export async function handleGet(request: Request): Promise<NextResponse> {
  const actor = extractActorContext(request);
  if (!actor) {
    return NextResponse.json(
      {
        error: {
          code: "AUTHENTICATION_REQUIRED",
          message: "Headers x-actor-id and x-tenant-id are required",
        },
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
      },
      { status: 401 }
    );
  }

  try {
    const url = new URL(request.url);
    const outboxId = url.searchParams.get("outboxId")?.trim();
    const requestedTenantId = url.searchParams.get("tenantId")?.trim() || actor.tenantId;
    const rawStatus = url.searchParams.get("status")?.trim();

    const service = getBridgeService();

    if (outboxId) {
      const result = await service.getOutboxRecord(actor, outboxId);
      return NextResponse.json(
        {
          featureId: R22_F13_FEATURE_ID,
          contractId: R22_F13_CONTRACT_ID,
          ...result,
        },
        { status: 200 }
      );
    }

    let statusFilter: ReturnType<typeof OutboxStatusSchema.parse> | undefined;
    if (rawStatus) {
      const parsedStatus = OutboxStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        return NextResponse.json(
          {
            error: {
              code: "INVALID_STATUS_FILTER",
              message: "Invalid outbox status query parameter",
            },
            featureId: R22_F13_FEATURE_ID,
            contractId: R22_F13_CONTRACT_ID,
          },
          { status: 400 }
        );
      }
      statusFilter = parsedStatus.data;
    }

    const summary = await service.listTenantOutbox(actor, requestedTenantId, statusFilter);
    return NextResponse.json(summary, { status: 200 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function handlePost(request: Request): Promise<NextResponse> {
  const actor = extractActorContext(request);
  if (!actor) {
    return NextResponse.json(
      {
        error: {
          code: "AUTHENTICATION_REQUIRED",
          message: "Headers x-actor-id and x-tenant-id are required",
        },
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
      },
      { status: 401 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_JSON_BODY",
          message: "Request body must be valid JSON",
        },
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
      },
      { status: 400 }
    );
  }

  const normalizedBody =
    typeof rawBody === "object" && rawBody !== null && !("action" in rawBody)
      ? { action: "enqueue", ...(rawBody as Record<string, unknown>) }
      : rawBody;

  const parsed = BridgeActionRequestSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "OWN05_VALIDATION_FAILED",
          message: "Request payload failed OWN-05 CloudEvents contract validation",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
      },
      { status: 400 }
    );
  }

  try {
    const service = getBridgeService();
    const payload = parsed.data;

    if (payload.action === "enqueue") {
      const result = await service.enqueueEvent(actor, payload);
      return NextResponse.json(result, { status: result.deduplicated ? 200 : 201 });
    }

    if (payload.action === "dispatch_batch") {
      const result = await service.dispatchPendingBatch(actor, payload);
      return NextResponse.json(result, { status: 200 });
    }

    const result = await service.replayDeadLetter(actor, payload);
    return NextResponse.json(
      {
        featureId: R22_F13_FEATURE_ID,
        contractId: R22_F13_CONTRACT_ID,
        ...result,
      },
      { status: 200 }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
