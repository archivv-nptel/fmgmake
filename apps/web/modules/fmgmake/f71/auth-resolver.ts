import { getServerSession } from "next-auth";
import { prisma } from "@formbricks/database";
import type {
  ExtractedCredentials,
  FmgMakeRole,
  PrincipalResolver,
  VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { authOptions } from "../../auth/lib/authOptions";
import { sha256Hex } from "../crypto";

function mapOrganizationRole(role: string): readonly FmgMakeRole[] {
  const normalized = role.toLowerCase();
  if (normalized === "owner") return ["owner", "admin", "editor", "analyst", "viewer"];
  if (normalized === "manager" || normalized === "admin") return ["admin", "editor", "analyst", "viewer"];
  if (normalized === "member") return ["editor", "analyst", "viewer"];
  return ["viewer"];
}

async function resolveApiKeyPrincipal(rawKey: string): Promise<VerifiedPrincipal | null> {
  const hashedKey = await sha256Hex(rawKey);
  const keyRecord = await prisma.apiKey.findFirst({
    where: { hashedKey },
    select: {
      id: true,
      organizationId: true,
      apiKeyEnvironments: {
        select: { permission: true },
      },
    },
  });

  if (!keyRecord) return null;

  const permissions = new Set(keyRecord.apiKeyEnvironments.map((entry) => entry.permission));
  const roles: FmgMakeRole[] = ["viewer", "analyst"];
  if (permissions.has("manage") || permissions.has("write")) {
    roles.push("editor", "admin");
  }

  return {
    actorId: `apikey:${keyRecord.id}`,
    tenantId: keyRecord.organizationId,
    roles,
    authMethod: "api_key",
  };
}

async function resolveSessionPrincipal(requestedOrganizationId?: string): Promise<VerifiedPrincipal | null> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return null;

  const membership = await prisma.membership.findFirst({
    where: requestedOrganizationId ? { userId, organizationId: requestedOrganizationId } : { userId },
    select: { organizationId: true, role: true },
  });
  if (!membership) return null;

  return {
    actorId: userId,
    tenantId: membership.organizationId,
    roles: mapOrganizationRole(String(membership.role)),
    authMethod: "session",
  };
}

export function createBatch15PrincipalResolver(requestedOrganizationId?: string): PrincipalResolver {
  return async (credentials: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const rawApiKey = credentials.apiKey ?? credentials.bearerToken;
    if (rawApiKey) {
      return resolveApiKeyPrincipal(rawApiKey);
    }
    if (credentials.sessionCookie) {
      return resolveSessionPrincipal(requestedOrganizationId);
    }
    return null;
  };
}

export const resolveBatch15Principal: PrincipalResolver = createBatch15PrincipalResolver();
