import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import {
  type Batch9AuthLookupDeps,
  createBatch9PrincipalResolver,
  createBatch9PrincipalResolverForOrg,
} from "./auth-resolver";
import type { Batch9HandlerDeps } from "./feature-handlers";
import { type Batch9PrismaClientLike, createBatch9PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch9HandlerDeps | null = null;

function createProductionAuthLookupDeps(): Batch9AuthLookupDeps {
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

export function getBatch9ProductionDeps(): Batch9HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps = createProductionAuthLookupDeps();
  const resolvePrincipal = createBatch9PrincipalResolver(authLookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch9PrincipalResolverForOrg(authLookupDeps, requestedOrgId);

  const repositories = createBatch9PrismaRepositories(prisma as unknown as Batch9PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
