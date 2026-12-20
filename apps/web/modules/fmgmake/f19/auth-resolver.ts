import {
  type ExtractedCredentials,
  type FmgMakeRole,
  type PrincipalResolver,
  type VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { ProductionSdkGrantsService } from "./f16-sdk-grants";
import { ProductionStoragePartitionService } from "./f17-storage-partition";
import { ProductionE2eeVaultService } from "./f18-e2ee-vault";
import { ProductionOnboardingService } from "./f19-onboarding";
import { ProductionBillingMeteringService } from "./f20-billing-metering";
import {
  type Batch4PrismaClient,
  PrismaApiKeyGrantRepository,
  PrismaBillingEntitlementRepository,
  PrismaOnboardingProgressRepository,
  PrismaSecurityAuditLedgerRepository,
  PrismaStoragePartitionRepository,
} from "./prisma-repositories";

export interface Batch4Services {
  readonly sdkGrants: ProductionSdkGrantsService;
  readonly storagePartition: ProductionStoragePartitionService;
  readonly e2eeVault: ProductionE2eeVaultService;
  readonly onboarding: ProductionOnboardingService;
  readonly billingMetering: ProductionBillingMeteringService;
}

export interface Batch4HandlerDeps {
  readonly services: Batch4Services;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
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

function mapOrganizationRole(rawRole: string): FmgMakeRole[] {
  const normalized = rawRole.toLowerCase();
  if (normalized === "owner") {
    return ["owner", "admin", "editor", "viewer"];
  }
  if (normalized === "manager" || normalized === "admin") {
    return ["admin", "editor", "viewer"];
  }
  if (normalized === "member" || normalized === "billing") {
    return ["editor", "viewer"];
  }
  return ["viewer"];
}

function mapApiKeyPermissions(
  organizationAccess: unknown,
  workspaces: Array<{ permission: string }>
): FmgMakeRole[] {
  const roles = new Set<FmgMakeRole>(["viewer"]);
  if (organizationAccess && typeof organizationAccess === "object") {
    const access = organizationAccess as Record<string, Record<string, boolean> | undefined>;
    if (access.accessControl?.write || access.accessControl?.read) {
      roles.add("admin");
      roles.add("editor");
    }
  }
  for (const ws of workspaces) {
    if (ws.permission === "manage") {
      roles.add("admin");
      roles.add("editor");
    } else if (ws.permission === "write") {
      roles.add("editor");
    }
  }
  return [...roles];
}

export function createFormbricksPrincipalResolver(
  authDb: AuthLookupPrisma,
  loadSession: SessionLoader,
  requestedOrgId?: string
): PrincipalResolver {
  return async (creds: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const rawKey = creds.apiKey ?? creds.bearerToken;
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
      if (!record) {
        return null;
      }
      if (requestedOrgId && record.organizationId !== requestedOrgId) {
        return null;
      }
      return {
        actorId: `apikey:${record.id}`,
        tenantId: record.organizationId,
        roles: mapApiKeyPermissions(record.organizationAccess, record.apiKeyWorkspaces),
        authMethod: creds.apiKey ? "api-key" : "bearer",
      };
    }

    if (creds.hasSessionCookie) {
      const session = await loadSession();
      const userId = session?.user?.id;
      if (!userId) {
        return null;
      }
      const membership = await authDb.membership.findFirst({
        where: requestedOrgId ? { userId, organizationId: requestedOrgId } : { userId },
        select: { organizationId: true, role: true },
      });
      if (!membership) {
        return null;
      }
      return {
        actorId: userId,
        tenantId: membership.organizationId,
        roles: mapOrganizationRole(membership.role),
        authMethod: "session",
      };
    }

    return null;
  };
}

export function createBatch4ProductionDeps(options: {
  readonly db: Batch4PrismaClient;
  readonly authDb: AuthLookupPrisma;
  readonly loadSession: SessionLoader;
  readonly masterSecret: string;
}): Batch4HandlerDeps {
  const services: Batch4Services = {
    sdkGrants: new ProductionSdkGrantsService(
      new PrismaApiKeyGrantRepository(options.db),
      options.masterSecret
    ),
    storagePartition: new ProductionStoragePartitionService(
      new PrismaStoragePartitionRepository(options.db),
      options.masterSecret
    ),
    e2eeVault: new ProductionE2eeVaultService(
      new PrismaSecurityAuditLedgerRepository(options.db),
      options.masterSecret
    ),
    onboarding: new ProductionOnboardingService(new PrismaOnboardingProgressRepository(options.db)),
    billingMetering: new ProductionBillingMeteringService(
      new PrismaBillingEntitlementRepository(options.db),
      options.masterSecret
    ),
  };

  return {
    services,
    resolvePrincipal: createFormbricksPrincipalResolver(options.authDb, options.loadSession),
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createFormbricksPrincipalResolver(options.authDb, options.loadSession, requestedOrgId),
  };
}
