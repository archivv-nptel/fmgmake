import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { createBatch14PrincipalResolverForOrg } from "./auth-resolver";
import type { Batch14HandlerDeps } from "./feature-handlers";
import { type Batch14PrismaClientLike, createBatch14PrismaRepositories } from "./prisma-repositories";

let cachedDeps: Batch14HandlerDeps | null = null;

export function getBatch14ProductionDeps(): Batch14HandlerDeps {
  if (cachedDeps) {
    return cachedDeps;
  }

  const lookupDeps = {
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

  const resolvePrincipal = createBatch14PrincipalResolverForOrg(lookupDeps);
  const resolvePrincipalForOrg = (requestedOrgId?: string) =>
    createBatch14PrincipalResolverForOrg(lookupDeps, requestedOrgId);

  const repositories = createBatch14PrismaRepositories(prisma as unknown as Batch14PrismaClientLike);

  cachedDeps = {
    resolvePrincipal,
    resolvePrincipalForOrg,
    repositories,
    signingSecret: env.ENCRYPTION_KEY,
    encryptionSecret: env.ENCRYPTION_KEY,
  };

  return cachedDeps;
}
