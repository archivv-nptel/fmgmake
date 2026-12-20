import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch8AuthLookupDeps, createBatch8PrincipalResolver } from "./auth-resolver";
import type { Batch8HandlerDeps } from "./feature-handlers";
import { type Batch8PrismaClientLike, createBatch8PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch8HandlerDeps | null = null;

export function getBatch8ProductionDeps(): Batch8HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps: Batch8AuthLookupDeps = {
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

  const resolvePrincipal = createBatch8PrincipalResolver(authLookupDeps);
  const repositories = createBatch8PrismaRepositories(prisma as unknown as Batch8PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch8PrincipalResolver(authLookupDeps, requestedOrgId),
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
