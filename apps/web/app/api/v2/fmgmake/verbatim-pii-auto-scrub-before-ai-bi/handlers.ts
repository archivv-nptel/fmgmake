import {
  ALL_PII_TYPES,
  COMPLIANCE_FRAMEWORKS,
  NER_PII_TYPES,
  PiiScrubError,
  verbatimPiiScrubService,
} from "../../../../../../../core/verbatim-pii-scrub";
import type {
  ActorRole,
  ComplianceFramework,
  NerEntitySpan,
  NerPiiType,
  PiiEntityType,
  VerbatimPiiScrubService,
} from "../../../../../../../core/verbatim-pii-scrub";

const ACTOR_ROLES = ["ADMIN", "COMPLIANCE_OFFICER", "ANALYST", "VIEWER"] as const;

function jsonResponse(payload: unknown, status: number): Response {
  return Response.json(payload, { status });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isComplianceFramework(value: string): value is ComplianceFramework {
  return (COMPLIANCE_FRAMEWORKS as readonly string[]).includes(value);
}

function isPiiEntityType(value: string): value is PiiEntityType {
  return (ALL_PII_TYPES as readonly string[]).includes(value);
}

function isNerPiiType(value: string): value is NerPiiType {
  return (NER_PII_TYPES as readonly string[]).includes(value);
}

function isActorRole(value: string): value is ActorRole {
  return (ACTOR_ROLES as readonly string[]).includes(value);
}

function requireTenantId(request: Request): string | Response {
  const headerTenant = request.headers.get("x-tenant-id")?.trim();
  if (!headerTenant) {
    return jsonResponse(
      {
        error: "UNAUTHORIZED",
        message: "Missing required x-tenant-id header.",
      },
      401
    );
  }
  return headerTenant;
}

function handleServiceError(error: unknown): Response {
  if (error instanceof PiiScrubError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "Unexpected error while processing verbatim PII scrub request.",
    },
    500
  );
}

function parseNerSpans(raw: unknown): NerEntitySpan[] | null {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    return null;
  }

  const parsed: NerEntitySpan[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      return null;
    }
    const start = item["start"];
    const end = item["end"];
    const type = item["type"];
    const confidence = item["confidence"];
    const source = item["source"];

    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      typeof type !== "string" ||
      !isNerPiiType(type)
    ) {
      return null;
    }

    if (confidence !== undefined && typeof confidence !== "number") {
      return null;
    }

    if (source !== undefined && typeof source !== "string") {
      return null;
    }

    parsed.push({
      start,
      end,
      type,
      confidence,
      source,
    });
  }

  return parsed;
}

function parseEnabledTypes(raw: unknown): PiiEntityType[] | undefined | null {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    return null;
  }

  const parsed: PiiEntityType[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !isPiiEntityType(item)) {
      return null;
    }
    parsed.push(item);
  }
  return parsed;
}

export function createRouteHandlers(service: VerbatimPiiScrubService) {
  async function handleGet(request: Request): Promise<Response> {
    const tenantOrResponse = requireTenantId(request);
    if (tenantOrResponse instanceof Response) {
      return tenantOrResponse;
    }
    const tenantId = tenantOrResponse;

    const url = new URL(request.url);
    const queryTenant = url.searchParams.get("tenantId")?.trim();
    if (queryTenant && queryTenant !== tenantId) {
      return jsonResponse(
        {
          error: "FORBIDDEN_CROSS_TENANT",
          message: "Query tenantId does not match x-tenant-id header.",
        },
        403
      );
    }

    const auditId = url.searchParams.get("auditId")?.trim();
    if (auditId) {
      try {
        const auditRecord = service.getAuditRecord(tenantId, auditId);
        return jsonResponse({ auditRecord }, 200);
      } catch (error) {
        return handleServiceError(error);
      }
    }

    const frameworkParam = url.searchParams.get("framework")?.trim();
    let framework: ComplianceFramework | undefined;
    if (frameworkParam) {
      if (!isComplianceFramework(frameworkParam)) {
        return jsonResponse(
          {
            error: "INVALID_INPUT",
            message: `Unsupported compliance framework '${frameworkParam}'.`,
          },
          400
        );
      }
      framework = frameworkParam;
    }

    const limitParam = url.searchParams.get("limit")?.trim();
    let limit: number | undefined;
    if (limitParam) {
      const parsedLimit = Number.parseInt(limitParam, 10);
      if (Number.isNaN(parsedLimit) || parsedLimit <= 0) {
        return jsonResponse(
          {
            error: "INVALID_INPUT",
            message: "limit must be a positive integer.",
          },
          400
        );
      }
      limit = parsedLimit;
    }

    const auditRecords = service.listAuditRecords(tenantId, {
      framework,
      limit,
    });

    return jsonResponse(
      {
        tenantId,
        count: auditRecords.length,
        auditRecords,
      },
      200
    );
  }

  function handleScrubAction(tenantId: string, rawBody: Record<string, unknown>): Response {
    const verbatim = rawBody["verbatim"];
    if (typeof verbatim !== "string") {
      return jsonResponse({ error: "INVALID_INPUT", message: "verbatim must be a string." }, 400);
    }
    const sourceId = rawBody["sourceId"];
    if (sourceId !== undefined && typeof sourceId !== "string") {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "sourceId must be a string when provided." },
        400
      );
    }
    const minNerConfidence = rawBody["minNerConfidence"];
    if (minNerConfidence !== undefined && typeof minNerConfidence !== "number") {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "minNerConfidence must be a number when provided." },
        400
      );
    }
    const nerSpans = parseNerSpans(rawBody["nerSpans"]);
    if (nerSpans === null) {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "nerSpans must be an array of valid NER entity spans." },
        400
      );
    }
    const enabledTypes = parseEnabledTypes(rawBody["enabledTypes"]);
    if (enabledTypes === null) {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "enabledTypes must be an array of valid PII types." },
        400
      );
    }
    try {
      return jsonResponse(
        service.scrubVerbatim({ tenantId, verbatim, sourceId, nerSpans, minNerConfidence, enabledTypes }),
        200
      );
    } catch (error) {
      return handleServiceError(error);
    }
  }

  function handleDetokenizeAction(tenantId: string, rawBody: Record<string, unknown>): Response {
    const scrubbedText = rawBody["scrubbedText"];
    const actorId = rawBody["actorId"];
    const actorRole = rawBody["actorRole"];
    const reason = rawBody["reason"];
    const auditId = rawBody["auditId"];
    const tokenFilter = rawBody["tokenFilter"];

    if (
      typeof scrubbedText !== "string" ||
      typeof actorId !== "string" ||
      typeof actorRole !== "string" ||
      !isActorRole(actorRole) ||
      typeof reason !== "string"
    ) {
      return jsonResponse(
        {
          error: "INVALID_INPUT",
          message: "detokenize requires scrubbedText, actorId, valid actorRole, and reason.",
        },
        400
      );
    }
    if (auditId !== undefined && typeof auditId !== "string") {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "auditId must be a string when provided." },
        400
      );
    }
    let parsedTokenFilter: string[] | undefined;
    if (tokenFilter !== undefined) {
      if (!Array.isArray(tokenFilter) || tokenFilter.some((item) => typeof item !== "string")) {
        return jsonResponse(
          { error: "INVALID_INPUT", message: "tokenFilter must be an array of token strings." },
          400
        );
      }
      parsedTokenFilter = tokenFilter;
    }
    try {
      return jsonResponse(
        service.detokenizeVerbatim({
          tenantId,
          scrubbedText,
          actorId,
          actorRole,
          reason,
          auditId,
          tokenFilter: parsedTokenFilter,
        }),
        200
      );
    } catch (error) {
      return handleServiceError(error);
    }
  }

  async function handlePost(request: Request): Promise<Response> {
    const tenantOrResponse = requireTenantId(request);
    if (tenantOrResponse instanceof Response) {
      return tenantOrResponse;
    }
    const tenantId = tenantOrResponse;

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "INVALID_JSON", message: "Request body must be valid JSON." }, 400);
    }
    if (!isRecord(rawBody)) {
      return jsonResponse({ error: "INVALID_INPUT", message: "Request body must be a JSON object." }, 400);
    }
    const bodyTenant = rawBody["tenantId"];
    if (typeof bodyTenant === "string" && bodyTenant.trim() && bodyTenant.trim() !== tenantId) {
      return jsonResponse(
        { error: "FORBIDDEN_CROSS_TENANT", message: "Body tenantId does not match x-tenant-id header." },
        403
      );
    }
    const action = rawBody["action"] ?? "scrub";
    if (typeof action !== "string") {
      return jsonResponse(
        { error: "INVALID_INPUT", message: "action must be a string ('scrub' or 'detokenize')." },
        400
      );
    }
    switch (action) {
      case "scrub":
        return handleScrubAction(tenantId, rawBody);
      case "detokenize":
        return handleDetokenizeAction(tenantId, rawBody);
      default:
        return jsonResponse(
          {
            error: "INVALID_ACTION",
            message: `Unsupported action '${action}'. Expected 'scrub' or 'detokenize'.`,
          },
          400
        );
    }
  }

  return {
    handleGet,
    handlePost,
  };
}

const defaultHandlers = createRouteHandlers(verbatimPiiScrubService);

export const handleGet = defaultHandlers.handleGet;
export const handlePost = defaultHandlers.handlePost;
