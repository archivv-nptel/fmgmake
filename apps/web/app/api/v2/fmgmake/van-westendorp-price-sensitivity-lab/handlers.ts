import {
  VanWestendorpCrossTenantError,
  VanWestendorpNotFoundError,
  VanWestendorpValidationError,
  createVanWestendorpService,
} from "../../../../../../../core/van-westendorp";
import type {
  CreateStudyInput,
  VanWestendorpResponseInput,
  VanWestendorpService,
} from "../../../../../../../core/van-westendorp";

const defaultService = createVanWestendorpService();

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractTenantId(request: Request): string | null {
  const headerValue = request.headers.get("x-tenant-id");
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof VanWestendorpValidationError) {
    return jsonResponse({ error: error.message }, 400);
  }
  if (error instanceof VanWestendorpCrossTenantError) {
    return jsonResponse({ error: error.message }, 403);
  }
  if (error instanceof VanWestendorpNotFoundError) {
    return jsonResponse({ error: error.message }, 404);
  }
  return jsonResponse({ error: "Internal server error." }, 500);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCreateInput(body: Record<string, unknown>): CreateStudyInput {
  if (typeof body.name !== "string" || body.name.trim().length === 0) {
    throw new VanWestendorpValidationError('Field "name" must be a non-empty string.');
  }

  const productName = typeof body.productName === "string" ? body.productName : undefined;
  const currency = typeof body.currency === "string" ? body.currency : undefined;
  const description = typeof body.description === "string" ? body.description : undefined;

  return {
    name: body.name,
    productName,
    currency,
    description,
  };
}

function parseResponseInput(raw: unknown): VanWestendorpResponseInput {
  if (!isRecord(raw)) {
    throw new VanWestendorpValidationError(
      'Field "response" must be an object with tooCheap, cheap, expensive, and tooExpensive.'
    );
  }

  const { tooCheap, cheap, expensive, tooExpensive } = raw;
  if (
    typeof tooCheap !== "number" ||
    typeof cheap !== "number" ||
    typeof expensive !== "number" ||
    typeof tooExpensive !== "number"
  ) {
    throw new VanWestendorpValidationError(
      "Fields tooCheap, cheap, expensive, and tooExpensive must all be numbers."
    );
  }

  return {
    respondentId: typeof raw.respondentId === "string" ? raw.respondentId : undefined,
    tooCheap,
    cheap,
    expensive,
    tooExpensive,
    submittedAt: typeof raw.submittedAt === "string" ? raw.submittedAt : undefined,
  };
}

export async function handleGetRequest(
  request: Request,
  service: VanWestendorpService = defaultService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing required x-tenant-id header." }, 401);
  }

  try {
    const url = new URL(request.url);
    const studyId = url.searchParams.get("studyId");
    const view = url.searchParams.get("view");

    if (!studyId) {
      const studies = service.listStudies(tenantId);
      return jsonResponse({ studies }, 200);
    }

    const study = service.getStudy(tenantId, studyId);
    if (view === "analysis") {
      const analysis = service.analyzeStudy(tenantId, studyId);
      return jsonResponse({ study, analysis }, 200);
    }

    return jsonResponse({ study }, 200);
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePostRequest(
  request: Request,
  service: VanWestendorpService = defaultService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse({ error: "Missing required x-tenant-id header." }, 401);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body." }, 400);
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse({ error: "Request body must be a JSON object." }, 400);
  }

  const action = parsedBody.action;
  if (typeof action !== "string") {
    return jsonResponse({ error: 'Field "action" is required (create | submit | analyze).' }, 400);
  }

  try {
    switch (action) {
      case "create": {
        const input = parseCreateInput(parsedBody);
        const study = service.createStudy(tenantId, input);
        return jsonResponse({ study }, 201);
      }
      case "submit": {
        const studyId = parsedBody.studyId;
        if (typeof studyId !== "string" || studyId.trim().length === 0) {
          throw new VanWestendorpValidationError('Field "studyId" is required for submit action.');
        }
        const responseInput = parseResponseInput(parsedBody.response);
        const result = service.submitResponse(tenantId, studyId, responseInput);
        const study = service.getStudy(tenantId, studyId);
        return jsonResponse({ result, study }, 200);
      }
      case "analyze": {
        const studyId = parsedBody.studyId;
        if (typeof studyId !== "string" || studyId.trim().length === 0) {
          throw new VanWestendorpValidationError('Field "studyId" is required for analyze action.');
        }
        const analysis = service.analyzeStudy(tenantId, studyId);
        return jsonResponse({ analysis }, 200);
      }
      default: {
        return jsonResponse(
          {
            error: `Unsupported action "${action}". Expected create, submit, or analyze.`,
          },
          400
        );
      }
    }
  } catch (error) {
    return mapErrorToResponse(error);
  }
}
