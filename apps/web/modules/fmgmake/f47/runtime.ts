import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import {
  type Batch10AuthLookupDeps,
  createBatch10PrincipalResolver,
  createBatch10PrincipalResolverForOrg,
} from "./auth-resolver";
import type { Batch10HandlerDeps } from "./feature-handlers";
import { type Batch10PrismaClientLike, createBatch10PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch10HandlerDeps | null = null;

function createProductionAuthLookupDeps(): Batch10AuthLookupDeps {
  return {
    findApiKeyByHash: async (hashedKey: string) => {
      const apiKey = await prisma.apiKey.findUnique({
        where: { hashedKey },
        select: { id: true, organizationId: true },
      });
      return apiKey ?? null;
    },
    resolveSessionMembership: async (requestedOrgId?: string) => {
      const session = await getSession();
      const userId = session?.user?.id;
      if (!userId) {
        return null;
      }
      const membership = await prisma.membership.findFirst({
        where: requestedOrgId ? { userId, organizationId: requestedOrgId } : { userId },
        select: { organizationId: true, role: true },
      });
      if (!membership) {
        return null;
      }
      return {
        userId,
        organizationId: membership.organizationId,
        role: membership.role,
      };
    },
  };
}

export function getBatch10ProductionDeps(): Batch10HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps = createProductionAuthLookupDeps();
  const resolvePrincipal = createBatch10PrincipalResolver(authLookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch10PrincipalResolverForOrg(authLookupDeps, requestedOrgId);

  const repositories = createBatch10PrismaRepositories(prisma as unknown as Batch10PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
