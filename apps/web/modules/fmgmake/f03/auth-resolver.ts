import {
  type ExtractedCredentials,
  type FmgMakeRole,
  type PrincipalResolver,
  type VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { type Batch1HandlerDeps } from "./api-handlers";
import { ProductionRebacService } from "./f01-rebac";
import { ProductionMicroSurveyService } from "./f02-micro-surveys";
import { ProductionProbingService, generateAdaptiveProbe } from "./f03-probing";
import { ProductionSentimentService } from "./f04-sentiment";
import { ProductionBranchingService } from "./f05-branching";
import {
  type Batch1PrismaClient,
  PrismaBranchingRepository,
  PrismaMicroSurveyRepository,
  PrismaProbingRepository,
  PrismaRebacRepository,
  PrismaSentimentRepository,
} from "./prisma-repositories";

export interface AuthLookupPrisma {
  readonly apiKey: {
    findUnique(args: {
      where: { lookupHash: string };
      select: {
        id: true;
        organizationId: true;
        organizationAccess: true;
        apiKeyWorkspaces: { select: { permission: true } };
      };
    }): Promise<{
      id: string;
      organizationId: string;
      organizationAccess: unknown;
      apiKeyWorkspaces: Array<{ permission: string }>;
    } | null>;
  };
  readonly membership: {
    findFirst(args: {
      where: { userId: string; organizationId?: string };
      select: { organizationId: true; role: true };
    }): Promise<{ organizationId: string; role: string } | null>;
  };
}

export type SessionLoader = () => Promise<{ user?: { id?: string | null } | null } | null>;

export { sha256Hex };

function mapApiKeyPermissionsToRoles(permissions: readonly string[]): FmgMakeRole[] {
  const roles = new Set<FmgMakeRole>();
  for (const perm of permissions) {
    if (perm === "manage") {
      roles.add("admin");
      roles.add("editor");
      roles.add("viewer");
    } else if (perm === "write") {
      roles.add("editor");
      roles.add("viewer");
    } else if (perm === "read") {
      roles.add("viewer");
    }
  }
  return [...roles];
}

function mapMembershipRole(role: string): FmgMakeRole[] {
  if (role === "owner") return ["owner", "admin", "editor", "viewer"];
  if (role === "manager") return ["admin", "editor", "viewer"];
  if (role === "member") return ["editor", "viewer"];
  return ["viewer"];
}

/**
 * Multi-org scoped Formbricks principal resolver:
 * 1) Validates API keys / Bearer tokens via SHA-256 lookupHash in prisma.apiKey.
 * 2) Validates browser sessions via Formbricks getSession() + prisma.membership,
 *    optionally scoping to a requested organizationId when supplied.
 * Strictly fail-closed (returns null -> 401) on any unknown or spoofed credential.
 */
export function createFormbricksPrincipalResolver(
  authDb: AuthLookupPrisma,
  loadSession: SessionLoader,
  requestedOrgId?: string
): PrincipalResolver {
  return async (credentials: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const rawKey = credentials.apiKey ?? credentials.bearerToken;
    if (rawKey) {
      const lookupHash = await sha256Hex(rawKey);
      const record = await authDb.apiKey.findUnique({
        where: { lookupHash },
        select: {
          id: true,
          organizationId: true,
          organizationAccess: true,
          apiKeyWorkspaces: { select: { permission: true } },
        },
      });
      if (!record) return null;
      const perms = record.apiKeyWorkspaces.map((w) => w.permission);
      return {
        actorId: `apikey:${record.id}`,
        tenantId: record.organizationId,
        roles: mapApiKeyPermissionsToRoles(perms),
        authMethod: "api_key",
      };
    }

    if (credentials.sessionCookie) {
      const session = await loadSession();
      const userId = session?.user?.id;
      if (!userId) return null;
      const where = requestedOrgId ? { userId, organizationId: requestedOrgId } : { userId };
      const membership = await authDb.membership.findFirst({
        where,
        select: { organizationId: true, role: true },
      });
      if (!membership) return null;
      return {
        actorId: userId,
        tenantId: membership.organizationId,
        roles: mapMembershipRole(membership.role),
        authMethod: "session",
      };
    }

    return null;
  };
}

export function createBatch1ProductionDeps(params: {
  db: Batch1PrismaClient;
  authDb: AuthLookupPrisma;
  loadSession: SessionLoader;
  signingSecret: string;
}): Batch1HandlerDeps {
  return {
    resolvePrincipal: createFormbricksPrincipalResolver(params.authDb, params.loadSession),
    resolvePrincipalForOrg: (orgId: string) =>
      createFormbricksPrincipalResolver(params.authDb, params.loadSession, orgId),
    services: {
      rebac: new ProductionRebacService(new PrismaRebacRepository(params.db), params.signingSecret),
      microSurveys: new ProductionMicroSurveyService(new PrismaMicroSurveyRepository(params.db)),
      probing: new ProductionProbingService(new PrismaProbingRepository(params.db), generateAdaptiveProbe),
      sentiment: new ProductionSentimentService(new PrismaSentimentRepository(params.db)),
      branching: new ProductionBranchingService(
        new PrismaBranchingRepository(params.db),
        params.signingSecret
      ),
    },
  };
}
