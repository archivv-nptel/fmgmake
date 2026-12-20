import {
  type ExtractedCredentials,
  type FmgMakeRole,
  type PrincipalResolver,
  type VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { ProductionAmpPollService } from "./f06-amp-polls";
import { ProductionConsentService } from "./f07-consent-forms";
import { ProductionWebhookService } from "./f08-webhooks";
import { ProductionRebacIsolationService } from "./f09-rebac-isolation";
import { ProductionAiRouterService } from "./f10-ai-router";
import {
  type Batch2PrismaClient,
  PrismaAiRouterRepository,
  PrismaAmpPollRepository,
  PrismaConsentRepository,
  PrismaReliabilityOutboxRepository,
  PrismaWebhookRepository,
} from "./prisma-repositories";

export interface Batch2HandlerDeps {
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (orgId: string) => PrincipalResolver;
  readonly services: {
    readonly ampPolls: ProductionAmpPollService;
    readonly consentForms: ProductionConsentService;
    readonly webhooks: ProductionWebhookService;
    readonly rebacIsolation: ProductionRebacIsolationService;
    readonly aiRouter: ProductionAiRouterService;
  };
}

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

export function createBatch2PrincipalResolver(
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
      return {
        actorId: `apikey:${record.id}`,
        tenantId: record.organizationId,
        roles: mapApiKeyPermissionsToRoles(record.apiKeyWorkspaces.map((w) => w.permission)),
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

export function createBatch2ProductionDeps(params: {
  db: Batch2PrismaClient;
  authDb: AuthLookupPrisma;
  loadSession: SessionLoader;
  masterSecret: string;
}): Batch2HandlerDeps {
  return {
    resolvePrincipal: createBatch2PrincipalResolver(params.authDb, params.loadSession),
    resolvePrincipalForOrg: (orgId: string) =>
      createBatch2PrincipalResolver(params.authDb, params.loadSession, orgId),
    services: {
      ampPolls: new ProductionAmpPollService(new PrismaAmpPollRepository(params.db), params.masterSecret),
      consentForms: new ProductionConsentService(new PrismaConsentRepository(params.db), params.masterSecret),
      webhooks: new ProductionWebhookService(new PrismaWebhookRepository(params.db), params.masterSecret),
      rebacIsolation: new ProductionRebacIsolationService(new PrismaReliabilityOutboxRepository(params.db)),
      aiRouter: new ProductionAiRouterService(new PrismaAiRouterRepository(params.db)),
    },
  };
}
