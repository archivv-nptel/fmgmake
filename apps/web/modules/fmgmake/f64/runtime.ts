import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import {
  type Batch13AuthLookupDeps,
  createBatch13PrincipalResolver,
  createBatch13PrincipalResolverForOrg,
} from "./auth-resolver";
import type { Batch13HandlerDeps } from "./feature-handlers";
import { type Batch13PrismaClientLike, createBatch13PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch13HandlerDeps | null = null;

function createProductionAuthLookupDeps(): Batch13AuthLookupDeps {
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

export function getBatch13ProductionDeps(): Batch13HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps = createProductionAuthLookupDeps();
  const resolvePrincipal = createBatch13PrincipalResolver(authLookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch13PrincipalResolverForOrg(authLookupDeps, requestedOrgId);

  const repositories = createBatch13PrismaRepositories(prisma as unknown as Batch13PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
