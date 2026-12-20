import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import {
  type Batch11AuthLookupDeps,
  createBatch11PrincipalResolver,
  createBatch11PrincipalResolverForOrg,
} from "./auth-resolver";
import type { Batch11HandlerDeps } from "./feature-handlers";
import { type Batch11PrismaClientLike, createBatch11PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch11HandlerDeps | null = null;

function createProductionAuthLookupDeps(): Batch11AuthLookupDeps {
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

export function getBatch11ProductionDeps(): Batch11HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps = createProductionAuthLookupDeps();
  const resolvePrincipal = createBatch11PrincipalResolver(authLookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch11PrincipalResolverForOrg(authLookupDeps, requestedOrgId);

  const repositories = createBatch11PrismaRepositories(prisma as unknown as Batch11PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
