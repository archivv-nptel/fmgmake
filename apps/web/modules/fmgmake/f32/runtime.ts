import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch7AuthLookupDeps, createBatch7PrincipalResolver } from "./auth-resolver";
import type { Batch7HandlerDeps } from "./feature-handlers";
import { type Batch7PrismaClientLike, createBatch7PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch7HandlerDeps | null = null;

export function getBatch7ProductionDeps(): Batch7HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const authLookupDeps: Batch7AuthLookupDeps = {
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

  const resolvePrincipal = createBatch7PrincipalResolver(authLookupDeps);
  const repositories = createBatch7PrismaRepositories(prisma as unknown as Batch7PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch7PrincipalResolver(authLookupDeps, requestedOrgId),
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
