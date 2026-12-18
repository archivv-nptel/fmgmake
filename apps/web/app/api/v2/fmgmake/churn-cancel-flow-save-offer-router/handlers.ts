import {
  ChurnCancelRouterError,
  ChurnCancelRouterService,
  SAVE_OFFER_STATUSES,
  type SaveOfferStatus,
  isCancelReason,
} from "../../../../../../../core/churn-cancel-router";

let routerService = new ChurnCancelRouterService();

export function getChurnCancelRouter(): ChurnCancelRouterService {
  return routerService;
}

export function resetChurnCancelRouterForTests(nowProvider?: () => Date): void {
  routerService = new ChurnCancelRouterService(nowProvider);
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractTenantId(request: Request): string | undefined {
  const raw = request.headers.get("x-tenant-id");
  if (raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new ChurnCancelRouterError("INVALID_INPUT", `${key} must be a string`, 400);
  }
  return value;
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ChurnCancelRouterError("INVALID_INPUT", `${key} is required`, 400);
  }
  return value.trim();
}

function readOptionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ChurnCancelRouterError("INVALID_INPUT", `${key} must be a finite number`, 400);
  }
  return value;
}

function isSaveOfferStatus(value: string): value is SaveOfferStatus {
  return (SAVE_OFFER_STATUSES as readonly string[]).includes(value);
}

function errorResponse(error: unknown): Response {
  if (error instanceof ChurnCancelRouterError) {
    return jsonResponse(
      {
        ok: false,
        code: error.code,
        error: error.message,
      },
      error.httpStatus
    );
  }
  return jsonResponse(
    {
      ok: false,
      code: "INTERNAL_ERROR",
      error: "Unexpected error processing churn-cancel request",
    },
    500
  );
}

export async function handleGet(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (tenantId === undefined) {
    return jsonResponse(
      {
        ok: false,
        code: "UNAUTHORIZED",
        error: "Missing x-tenant-id header",
      },
      401
    );
  }

  try {
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId")?.trim();
    if (requestedTenantId !== undefined && requestedTenantId.length > 0 && requestedTenantId !== tenantId) {
      return jsonResponse(
        {
          ok: false,
          code: "FORBIDDEN_CROSS_TENANT",
          error: "Cross-tenant access is forbidden",
        },
        403
      );
    }

    const offerId = url.searchParams.get("offerId")?.trim();
    if (offerId !== undefined && offerId.length > 0) {
      const entry = routerService.getLedgerEntry(tenantId, offerId);
      return jsonResponse({ ok: true, entry }, 200);
    }

    const view = url.searchParams.get("view")?.trim();
    if (view === "metrics") {
      const metrics = routerService.getConversionMetrics(tenantId);
      return jsonResponse({ ok: true, metrics }, 200);
    }

    const accountIdParam = url.searchParams.get("accountId")?.trim();
    const statusParam = url.searchParams.get("status")?.trim();
    let statusFilter: SaveOfferStatus | undefined;
    if (statusParam !== undefined && statusParam.length > 0) {
      if (!isSaveOfferStatus(statusParam)) {
        return jsonResponse(
          {
            ok: false,
            code: "INVALID_INPUT",
            error: `Invalid status filter: ${statusParam}`,
          },
          400
        );
      }
      statusFilter = statusParam;
    }

    const entries = routerService.listLedger(tenantId, {
      ...(accountIdParam !== undefined && accountIdParam.length > 0 ? { accountId: accountIdParam } : {}),
      ...(statusFilter !== undefined ? { status: statusFilter } : {}),
    });
    const metrics = routerService.getConversionMetrics(tenantId);

    return jsonResponse({ ok: true, entries, metrics }, 200);
  } catch (error) {
    return errorResponse(error);
  }
}

function handleRouteOfferAction(tenantId: string, rawBody: Record<string, unknown>): Response {
  const accountId = readRequiredString(rawBody, "accountId");
  const subscriptionId = readRequiredString(rawBody, "subscriptionId");
  const cancelReason = rawBody.cancelReason;
  if (!isCancelReason(cancelReason)) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", error: "cancelReason must be a valid exit survey reason" },
      400
    );
  }
  const r38ReasonTag = readOptionalString(rawBody, "r38ReasonTag");
  const verbatimFeedback = readOptionalString(rawBody, "verbatimFeedback");
  const currentMonthlyMrrCents = readOptionalNumber(rawBody, "currentMonthlyMrrCents");
  const occurredAt = readOptionalString(rawBody, "occurredAt");

  const result = routerService.routeSaveOffer({
    tenantId,
    accountId,
    subscriptionId,
    cancelReason,
    ...(r38ReasonTag !== undefined ? { r38ReasonTag } : {}),
    ...(verbatimFeedback !== undefined ? { verbatimFeedback } : {}),
    ...(currentMonthlyMrrCents !== undefined ? { currentMonthlyMrrCents } : {}),
    ...(occurredAt !== undefined ? { occurredAt } : {}),
  });
  return jsonResponse({ ok: true, entry: result.entry, event: result.event }, 201);
}

function handleDecisionAction(
  tenantId: string,
  rawBody: Record<string, unknown>,
  decision: "accept" | "decline"
): Response {
  const offerId = readRequiredString(rawBody, "offerId");
  const decisionActor = readOptionalString(rawBody, "decisionActor");
  const decisionNote = readOptionalString(rawBody, "decisionNote");
  const decidedAt = readOptionalString(rawBody, "decidedAt");
  const payload = {
    tenantId,
    offerId,
    ...(decisionActor !== undefined ? { decisionActor } : {}),
    ...(decisionNote !== undefined ? { decisionNote } : {}),
    ...(decidedAt !== undefined ? { decidedAt } : {}),
  };
  const result =
    decision === "accept" ? routerService.acceptOffer(payload) : routerService.declineOffer(payload);
  return jsonResponse({ ok: true, entry: result.entry, event: result.event }, 200);
}

export async function handlePost(request: Request): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (tenantId === undefined) {
    return jsonResponse({ ok: false, code: "UNAUTHORIZED", error: "Missing x-tenant-id header" }, 401);
  }
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ ok: false, code: "INVALID_INPUT", error: "Request body must be valid JSON" }, 400);
  }
  if (!isRecord(rawBody)) {
    return jsonResponse(
      { ok: false, code: "INVALID_INPUT", error: "Request body must be a JSON object" },
      400
    );
  }
  try {
    const bodyTenantId = readOptionalString(rawBody, "tenantId")?.trim();
    if (bodyTenantId !== undefined && bodyTenantId.length > 0 && bodyTenantId !== tenantId) {
      return jsonResponse(
        { ok: false, code: "FORBIDDEN_CROSS_TENANT", error: "Cross-tenant access is forbidden" },
        403
      );
    }
    const action = readOptionalString(rawBody, "action") ?? "route_offer";
    switch (action) {
      case "route_offer":
        return handleRouteOfferAction(tenantId, rawBody);
      case "accept_offer":
        return handleDecisionAction(tenantId, rawBody, "accept");
      case "decline_offer":
        return handleDecisionAction(tenantId, rawBody, "decline");
      default:
        return jsonResponse(
          { ok: false, code: "INVALID_INPUT", error: `Unsupported action: ${action}` },
          400
        );
    }
  } catch (error) {
    return errorResponse(error);
  }
}
