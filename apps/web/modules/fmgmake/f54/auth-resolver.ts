import type {
  ExtractedCredentials,
  FmgMakeRole,
  PrincipalResolver,
  VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";

export interface ApiKeyLookupResult {
  readonly id: string;
  readonly organizationId: string;
}

export interface SessionLookupResult {
  readonly userId: string;
  readonly organizationId: string;
  readonly role: string;
}

export interface Batch11AuthLookupDeps {
  readonly findApiKeyByHash: (hashedKey: string) => Promise<ApiKeyLookupResult | null>;
  readonly resolveSessionMembership: (requestedOrgId?: string) => Promise<SessionLookupResult | null>;
}

function mapMembershipRole(rawRole: string): readonly FmgMakeRole[] {
  const normalized = rawRole.toLowerCase();
  if (normalized === "owner") {
    return ["owner", "admin", "editor", "analyst", "viewer"];
  }
  if (normalized === "manager" || normalized === "admin") {
    return ["admin", "editor", "analyst", "viewer"];
  }
  if (normalized === "member" || normalized === "editor") {
    return ["editor", "analyst", "viewer"];
  }
  if (normalized === "billing" || normalized === "analyst") {
    return ["analyst", "viewer"];
  }
  return ["viewer"];
}

export function createBatch11PrincipalResolverForOrg(
  deps: Batch11AuthLookupDeps,
  requestedOrgId?: string
): PrincipalResolver {
  return async (credentials: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const rawKey = credentials.apiKey ?? credentials.bearerToken;
    if (rawKey) {
      const hashedKey = await sha256Hex(rawKey);
      const apiKey = await deps.findApiKeyByHash(hashedKey);
      if (apiKey) {
        if (requestedOrgId && apiKey.organizationId !== requestedOrgId) {
          return null;
        }
        return {
          actorId: `apikey:${apiKey.id}`,
          tenantId: apiKey.organizationId,
          roles: ["admin", "editor", "analyst", "viewer"],
          authMethod: "api_key",
        };
      }
    }

    if (credentials.sessionCookie) {
      const session = await deps.resolveSessionMembership(requestedOrgId);
      if (session) {
        if (requestedOrgId && session.organizationId !== requestedOrgId) {
          return null;
        }
        return {
          actorId: session.userId,
          tenantId: session.organizationId,
          roles: mapMembershipRole(session.role),
          authMethod: "session",
        };
      }
    }

    return null;
  };
}

export function createBatch11PrincipalResolver(deps: Batch11AuthLookupDeps): PrincipalResolver {
  return createBatch11PrincipalResolverForOrg(deps);
}
