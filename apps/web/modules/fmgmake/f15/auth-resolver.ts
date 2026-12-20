import {
  type ExtractedCredentials,
  type FmgMakeRole,
  type PrincipalResolver,
  type VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { ProductionTelemetryService } from "./f11-telemetry";
import { ProductionMcpServerService } from "./f12-mcp-server";
import { ProductionCloudEventsBridgeService } from "./f13-cloudevents-bridge";
import { ProductionHybridSearchService } from "./f14-hybrid-search";
import { ProductionCiSuiteService } from "./f15-ci-suite";
import {
  type Batch3PrismaClient,
  PrismaCiQualitySnapshotRepository,
  PrismaCloudEventOutboxRepository,
  PrismaMcpToolInvocationRepository,
  PrismaSearchHybridRepository,
  PrismaTelemetrySloRepository,
} from "./prisma-repositories";

export interface Batch3Services {
  readonly telemetry: ProductionTelemetryService;
  readonly mcpServer: ProductionMcpServerService;
  readonly cloudEvents: ProductionCloudEventsBridgeService;
  readonly hybridSearch: ProductionHybridSearchService;
  readonly ciSuite: ProductionCiSuiteService;
}

export interface Batch3HandlerDeps {
  readonly services: Batch3Services;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (orgId: string) => PrincipalResolver;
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
  if (normalized === "editor" || normalized === "billing") {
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
      const where = requestedOrgId ? { userId, organizationId: requestedOrgId } : { userId };
      const membership = await authDb.membership.findFirst({
        where,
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

export function createBatch3ProductionDeps(options: {
  readonly db: Batch3PrismaClient;
  readonly authDb: AuthLookupPrisma;
  readonly loadSession: SessionLoader;
  readonly masterSecret: string;
}): Batch3HandlerDeps {
  const services: Batch3Services = {
    telemetry: new ProductionTelemetryService(
      new PrismaTelemetrySloRepository(options.db),
      options.masterSecret
    ),
    mcpServer: new ProductionMcpServerService(
      new PrismaMcpToolInvocationRepository(options.db),
      options.masterSecret
    ),
    cloudEvents: new ProductionCloudEventsBridgeService(
      new PrismaCloudEventOutboxRepository(options.db),
      options.masterSecret
    ),
    hybridSearch: new ProductionHybridSearchService(new PrismaSearchHybridRepository(options.db)),
    ciSuite: new ProductionCiSuiteService(new PrismaCiQualitySnapshotRepository(options.db)),
  };

  return {
    services,
    resolvePrincipal: createFormbricksPrincipalResolver(options.authDb, options.loadSession),
    resolvePrincipalForOrg: (orgId: string) =>
      createFormbricksPrincipalResolver(options.authDb, options.loadSession, orgId),
  };
}
