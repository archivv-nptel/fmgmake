export type FmgMakeRole = "viewer" | "analyst" | "editor" | "admin" | "owner";

export interface VerifiedPrincipal {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly FmgMakeRole[];
  readonly authMethod: "api_key" | "session";
}

export interface ExtractedCredentials {
  readonly bearerToken?: string;
  readonly apiKey?: string;
  readonly sessionCookie?: string;
}

export type PrincipalResolver = (credentials: ExtractedCredentials) => Promise<VerifiedPrincipal | null>;

export interface AuthGuardOptions {
  readonly requiredRoles?: readonly FmgMakeRole[];
  readonly requestedTenantId?: string;
  readonly resolvePrincipal: PrincipalResolver;
}

export type AuthGuardFailure = {
  readonly ok: false;
  readonly status: 401 | 403;
  readonly code: "UNAUTHENTICATED" | "TENANT_MISMATCH" | "TENANT_HEADER_MISMATCH" | "FORBIDDEN_ROLE";
  readonly error: string;
};

export type AuthGuardResult = { readonly ok: true; readonly principal: VerifiedPrincipal } | AuthGuardFailure;

const SESSION_COOKIE_NAMES = ["__Secure-next-auth.session-token", "next-auth.session-token"] as const;

function parseSessionCookie(cookieHeader: string | null): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";");
  for (const rawPart of parts) {
    const idx = rawPart.indexOf("=");
    if (idx <= 0) continue;
    const name = rawPart.slice(0, idx).trim();
    const value = rawPart.slice(idx + 1).trim();
    if (value.length > 0 && (name === SESSION_COOKIE_NAMES[0] || name === SESSION_COOKIE_NAMES[1])) {
      return value;
    }
  }
  return undefined;
}

function extractCredentials(request: Request): ExtractedCredentials | null {
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim() || undefined
    : undefined;
  const apiKey = request.headers.get("x-api-key")?.trim() || undefined;
  const sessionCookie = parseSessionCookie(request.headers.get("cookie"));

  if (!bearerToken && !apiKey && !sessionCookie) {
    return null;
  }

  return { bearerToken, apiKey, sessionCookie };
}

/**
 * Returns true if the request carries only spoofable identity headers
 * (x-tenant-id / x-actor-id / x-actor-roles / x-actor-permissions) without real credentials.
 */
export function rejectSpoofedIdentityOnly(request: Request): boolean {
  if (extractCredentials(request) !== null) return false;
  return Boolean(
    request.headers.get("x-tenant-id") ||
    request.headers.get("x-actor-id") ||
    request.headers.get("x-actor-roles") ||
    request.headers.get("x-actor-permissions")
  );
}

/**
 * Fail-closed server-side authentication, tenant-isolation, and RBAC guard
 * for FmgMake v2 API routes. Never trusts raw x-tenant-id, x-actor-id,
 * x-actor-roles, or x-actor-permissions headers.
 */
export async function authenticateFmgMakeRequest(
  request: Request,
  options: AuthGuardOptions
): Promise<AuthGuardResult> {
  const credentials = extractCredentials(request);
  if (!credentials) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHENTICATED",
      error: "Valid API key, Bearer token, or session credential is required.",
    };
  }

  const principal = await options.resolvePrincipal(credentials);
  if (!principal || !principal.actorId.trim() || !principal.tenantId.trim()) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHENTICATED",
      error: "Provided credentials could not be verified.",
    };
  }

  if (options.requestedTenantId && options.requestedTenantId !== principal.tenantId) {
    return {
      ok: false,
      status: 403,
      code: "TENANT_MISMATCH",
      error: "Requested tenant does not match authenticated principal.",
    };
  }

  const claimedTenantHeader = request.headers.get("x-tenant-id")?.trim();
  if (claimedTenantHeader && claimedTenantHeader !== principal.tenantId) {
    return {
      ok: false,
      status: 403,
      code: "TENANT_HEADER_MISMATCH",
      error: "x-tenant-id header does not match authenticated principal.",
    };
  }

  if (options.requiredRoles && options.requiredRoles.length > 0) {
    const hasRequiredRole =
      principal.roles.length > 0 && principal.roles.some((role) => options.requiredRoles?.includes(role));
    if (!hasRequiredRole) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_ROLE",
        error: "Authenticated principal lacks required role for this operation.",
      };
    }
  }

  return { ok: true, principal };
}

export function buildAuthErrorResponse(result: AuthGuardFailure): Response {
  return new Response(JSON.stringify({ code: result.code, error: result.error }), {
    status: result.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
