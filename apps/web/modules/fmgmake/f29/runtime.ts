import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch6AuthLookupDeps, createBatch6PrincipalResolver } from "./auth-resolver";
import type { Batch6HandlerDeps } from "./feature-handlers";
import { type Batch6PrismaClientLike, createBatch6PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch6HandlerDeps | null = null;

export function getBatch6ProductionDeps(): Batch6HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps: Batch6AuthLookupDeps = {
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

  const resolvePrincipal = createBatch6PrincipalResolver(authLookupDeps);
  const repositories = createBatch6PrismaRepositories(prisma as unknown as Batch6PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch6PrincipalResolver(authLookupDeps, requestedOrgId),
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
