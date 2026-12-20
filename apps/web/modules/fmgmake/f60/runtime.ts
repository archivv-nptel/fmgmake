import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import {
  type Batch12AuthLookupDeps,
  createBatch12PrincipalResolver,
  createBatch12PrincipalResolverForOrg,
} from "./auth-resolver";
import type { Batch12HandlerDeps } from "./feature-handlers";
import { type Batch12PrismaClientLike, createBatch12PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch12HandlerDeps | null = null;

function createProductionAuthLookupDeps(): Batch12AuthLookupDeps {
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

export function getBatch12ProductionDeps(): Batch12HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps = createProductionAuthLookupDeps();
  const resolvePrincipal = createBatch12PrincipalResolver(authLookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch12PrincipalResolverForOrg(authLookupDeps, requestedOrgId);

  const repositories = createBatch12PrismaRepositories(prisma as unknown as Batch12PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
