import {
  type BrandFormRoute,
  CustomDomainHubError,
  type CustomDomainHubService,
  createCustomDomainHubService,
} from "../../../../../../../core/custom-domain-hub";

const defaultHubService = createCustomDomainHubService();

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function extractTenantId(request: Request): string | null {
  const headerValue = request.headers.get("x-tenant-id")?.trim();
  if (!headerValue) {
    return null;
  }
  return headerValue;
}

function handleError(error: unknown): Response {
  if (error instanceof CustomDomainHubError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error while processing custom-domain hub request.",
      },
    },
    500
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFormRoutes(value: unknown): BrandFormRoute[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new CustomDomainHubError("INVALID_INPUT", "formRoutes must be an array.", 400);
  }

  return value.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.slug !== "string" ||
      typeof item.formId !== "string" ||
      typeof item.title !== "string" ||
      typeof item.active !== "boolean"
    ) {
      throw new CustomDomainHubError(
        "INVALID_INPUT",
        "Each formRoute requires string slug, formId, title, and boolean active.",
        400
      );
    }
    return {
      slug: item.slug,
      formId: item.formId,
      title: item.title,
      active: item.active,
    };
  });
}

export async function handleGet(
  request: Request,
  service: CustomDomainHubService = defaultHubService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Missing required x-tenant-id header.",
        },
      },
      401
    );
  }

  try {
    const url = new URL(request.url);
    const hostParam = url.searchParams.get("host")?.trim();
    if (hostParam) {
      const route = service.resolveHost(hostParam, tenantId);
      return jsonResponse({ route }, 200);
    }

    const domains = service.listDomains(tenantId);
    return jsonResponse({ domains }, 200);
  } catch (error) {
    return handleError(error);
  }
}

function handleRegisterAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: CustomDomainHubService
): Response {
  if (
    typeof body.brandId !== "string" ||
    typeof body.hostname !== "string" ||
    !isRecord(body.theme) ||
    typeof body.theme.brandName !== "string" ||
    typeof body.theme.primaryColor !== "string" ||
    typeof body.theme.backgroundColor !== "string"
  ) {
    throw new CustomDomainHubError(
      "INVALID_INPUT",
      "register requires brandId, hostname, and theme (brandName, primaryColor, backgroundColor).",
      400
    );
  }
  const domain = service.registerDomain({
    tenantId,
    brandId: body.brandId,
    hostname: body.hostname,
    theme: {
      brandName: body.theme.brandName,
      primaryColor: body.theme.primaryColor,
      backgroundColor: body.theme.backgroundColor,
      logoUrl: typeof body.theme.logoUrl === "string" ? body.theme.logoUrl : undefined,
      faviconUrl: typeof body.theme.faviconUrl === "string" ? body.theme.faviconUrl : undefined,
    },
    formRoutes: parseFormRoutes(body.formRoutes),
  });
  return jsonResponse({ domain }, 201);
}

function handleVerifyDnsAction(
  tenantId: string,
  body: Record<string, unknown>,
  service: CustomDomainHubService
): Response {
  if (
    typeof body.domainId !== "string" ||
    !Array.isArray(body.observedTxtValues) ||
    !body.observedTxtValues.every((value) => typeof value === "string")
  ) {
    throw new CustomDomainHubError(
      "INVALID_INPUT",
      "verify_dns requires domainId and string[] observedTxtValues.",
      400
    );
  }
  const result = service.verifyDomainDns({
    tenantId,
    domainId: body.domainId,
    observedTxtValues: body.observedTxtValues,
    observedCnameTarget: typeof body.observedCnameTarget === "string" ? body.observedCnameTarget : undefined,
    tlsIssued: typeof body.tlsIssued === "boolean" ? body.tlsIssued : undefined,
  });
  return jsonResponse(
    { domain: result.record, verified: result.verified, verificationGuide: result.verificationGuide },
    200
  );
}

export async function handlePost(
  request: Request,
  service: CustomDomainHubService = defaultHubService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      { error: { code: "UNAUTHORIZED", message: "Missing required x-tenant-id header." } },
      401
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { error: { code: "INVALID_JSON", message: "Request body must be valid JSON." } },
      400
    );
  }
  if (!isRecord(body) || typeof body.action !== "string") {
    return jsonResponse(
      { error: { code: "INVALID_INPUT", message: 'Request body must include an "action" string.' } },
      400
    );
  }
  try {
    switch (body.action) {
      case "register":
        return handleRegisterAction(tenantId, body, service);
      case "verify_dns":
        return handleVerifyDnsAction(tenantId, body, service);
      case "resolve_host": {
        if (typeof body.host !== "string") {
          throw new CustomDomainHubError("INVALID_INPUT", "resolve_host requires a host string.", 400);
        }
        return jsonResponse({ route: service.resolveHost(body.host, tenantId) }, 200);
      }
      default:
        return jsonResponse(
          { error: { code: "INVALID_ACTION", message: `Unsupported action: ${body.action}` } },
          400
        );
    }
  } catch (error) {
    return handleError(error);
  }
}
