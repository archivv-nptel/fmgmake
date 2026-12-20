import {
  type ExtractedCredentials,
  type FmgMakeRole,
  type PrincipalResolver,
  type VerifiedPrincipal,
} from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { ProductionEdgePerfService } from "./f21-edge-perf";
import { ProductionCrdtCollabService } from "./f22-crdt-collab";
import { ProductionBiDashboardsService } from "./f23-bi-dashboards";
import { ProductionPdfExportService } from "./f24-pdf-export";
import { ProductionFeatureFlagsService } from "./f25-feature-flags";
import {
  type Batch5PrismaClient,
  PrismaCrdtSnapshotRepository,
  PrismaDocumentExportJobRepository,
  PrismaExperimentAssignmentRepository,
  PrismaPerfBenchmarkRepository,
  PrismaReportScheduleRepository,
} from "./prisma-repositories";

export interface Batch5Services {
  readonly edgePerf: ProductionEdgePerfService;
  readonly crdtCollab: ProductionCrdtCollabService;
  readonly biDashboards: ProductionBiDashboardsService;
  readonly pdfExport: ProductionPdfExportService;
  readonly featureFlags: ProductionFeatureFlagsService;
}

export interface Batch5HandlerDeps {
  readonly services: Batch5Services;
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

export function createBatch5ProductionDeps(options: {
  readonly db: Batch5PrismaClient;
  readonly authDb: AuthLookupPrisma;
  readonly loadSession: SessionLoader;
  readonly masterSecret: string;
}): Batch5HandlerDeps {
  const services: Batch5Services = {
    edgePerf: new ProductionEdgePerfService(new PrismaPerfBenchmarkRepository(options.db)),
    crdtCollab: new ProductionCrdtCollabService(new PrismaCrdtSnapshotRepository(options.db)),
    biDashboards: new ProductionBiDashboardsService(
      new PrismaReportScheduleRepository(options.db),
      options.masterSecret
    ),
    pdfExport: new ProductionPdfExportService(new PrismaDocumentExportJobRepository(options.db)),
    featureFlags: new ProductionFeatureFlagsService(
      new PrismaExperimentAssignmentRepository(options.db),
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
