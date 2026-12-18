import {
  PaymentServiceError,
  assertNoPciData,
  createConditionalPaymentService,
} from "../../../../../../../core/conditional-payment";
import type {
  CheckoutSessionStatus,
  ConditionalPaymentService,
  ConfigurePaymentBlockInput,
  FormAnswers,
  InitiateCheckoutInput,
  PricingAddonRule,
  UpdateSessionStatusInput,
} from "../../../../../../../core/conditional-payment";

export const defaultConditionalPaymentService = createConditionalPaymentService();

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(code: string, message: string, status: number): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function extractTenantId(request: Request): string | undefined {
  const raw = request.headers.get("x-tenant-id");
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidStatus(value: string): value is CheckoutSessionStatus {
  return value === "pending" || value === "completed" || value === "abandoned";
}

function handleError(error: unknown): Response {
  if (error instanceof PaymentServiceError) {
    return errorResponse(error.code, error.message, error.statusCode);
  }
  return errorResponse("INTERNAL_ERROR", "Unexpected payment service error.", 500);
}

function parseConfigureInput(payload: Record<string, unknown>): ConfigurePaymentBlockInput {
  const blockId = typeof payload.blockId === "string" ? payload.blockId : "";
  const formId = typeof payload.formId === "string" ? payload.formId : "";
  const currency = typeof payload.currency === "string" ? payload.currency : "";
  const baseAmountCents = typeof payload.baseAmountCents === "number" ? payload.baseAmountCents : Number.NaN;
  const depositPercentage =
    typeof payload.depositPercentage === "number" ? payload.depositPercentage : Number.NaN;
  const addons = Array.isArray(payload.addons) ? (payload.addons as readonly PricingAddonRule[]) : undefined;
  const checkoutBaseUrl = typeof payload.checkoutBaseUrl === "string" ? payload.checkoutBaseUrl : undefined;
  const resumeBaseUrl = typeof payload.resumeBaseUrl === "string" ? payload.resumeBaseUrl : undefined;

  return {
    blockId,
    formId,
    currency,
    baseAmountCents,
    depositPercentage,
    addons,
    checkoutBaseUrl,
    resumeBaseUrl,
  };
}

function parseCheckoutInput(payload: Record<string, unknown>): InitiateCheckoutInput {
  const blockId = typeof payload.blockId === "string" ? payload.blockId : "";
  const submissionId = typeof payload.submissionId === "string" ? payload.submissionId : "";
  const answers = isRecord(payload.answers) ? (payload.answers as FormAnswers) : {};
  const customerEmail = typeof payload.customerEmail === "string" ? payload.customerEmail : undefined;
  const metadata = isRecord(payload.metadata) ? payload.metadata : undefined;

  return {
    blockId,
    submissionId,
    answers,
    customerEmail,
    metadata,
  };
}

function parseUpdateStatusInput(payload: Record<string, unknown>): UpdateSessionStatusInput {
  const checkoutSessionId = typeof payload.checkoutSessionId === "string" ? payload.checkoutSessionId : "";
  const rawStatus = payload.status;
  if (rawStatus !== "completed" && rawStatus !== "abandoned") {
    throw new PaymentServiceError(
      "VALIDATION_ERROR",
      400,
      'status must be either "completed" or "abandoned".'
    );
  }
  const reason = typeof payload.reason === "string" ? payload.reason : undefined;

  return {
    checkoutSessionId,
    status: rawStatus,
    reason,
  };
}

export function handleGet(
  request: Request,
  service: ConditionalPaymentService = defaultConditionalPaymentService
): Response {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return errorResponse("UNAUTHORIZED", "Missing x-tenant-id header.", 401);
  }

  try {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId") ?? url.searchParams.get("checkoutSessionId");

    if (sessionId) {
      const session = service.getSession(tenantId, sessionId);
      return jsonResponse({ session }, 200);
    }

    const blockId = url.searchParams.get("blockId") ?? undefined;
    const rawStatus = url.searchParams.get("status");
    let status: CheckoutSessionStatus | undefined;

    if (rawStatus !== null) {
      if (!isValidStatus(rawStatus)) {
        return errorResponse("VALIDATION_ERROR", `Invalid status filter "${rawStatus}".`, 400);
      }
      status = rawStatus;
    }

    const sessions = service.listSessions(tenantId, { blockId, status });
    return jsonResponse({ sessions }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: ConditionalPaymentService = defaultConditionalPaymentService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return errorResponse("UNAUTHORIZED", "Missing x-tenant-id header.", 401);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return errorResponse("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
  }

  if (!isRecord(parsedBody)) {
    return errorResponse("VALIDATION_ERROR", "Request body must be a JSON object.", 400);
  }

  try {
    assertNoPciData(parsedBody);

    const action = typeof parsedBody.action === "string" ? parsedBody.action : "";
    switch (action) {
      case "configure": {
        const block = service.configurePaymentBlock(tenantId, parseConfigureInput(parsedBody));
        return jsonResponse({ block }, 201);
      }
      case "checkout": {
        const session = service.initiateCheckout(tenantId, parseCheckoutInput(parsedBody));
        return jsonResponse({ session }, 201);
      }
      case "update_status": {
        const session = service.updateSessionStatus(tenantId, parseUpdateStatusInput(parsedBody));
        return jsonResponse({ session }, 200);
      }
      default: {
        return errorResponse(
          "VALIDATION_ERROR",
          `Unsupported action "${action}". Expected "configure", "checkout", or "update_status".`,
          400
        );
      }
    }
  } catch (error) {
    return handleError(error);
  }
}
