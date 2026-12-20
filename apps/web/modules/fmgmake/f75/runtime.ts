import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { createBatch15PrincipalResolver } from "./auth-resolver";
import {
  type Batch15PrismaClientLike,
  type Batch15Repositories,
  createBatch15PrismaRepositories,
} from "./prisma-repositories";

export interface Batch15Runtime {
  readonly repositories: Batch15Repositories;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly signingKey: string;
}

let cachedRuntime: Batch15Runtime | null = null;

export function getBatch15Runtime(): Batch15Runtime {
  if (cachedRuntime) {
    return cachedRuntime;
  }

  const signingKey = env.ENCRYPTION_KEY;
  if (!signingKey || signingKey.trim().length < 16) {
    throw new Error("ENCRYPTION_KEY must be configured with at least 16 characters for Batch 15 runtime.");
  }

  cachedRuntime = {
    repositories: createBatch15PrismaRepositories(prisma as unknown as Batch15PrismaClientLike),
    resolvePrincipal: createBatch15PrincipalResolver(),
    resolvePrincipalForOrg: createBatch15PrincipalResolver,
    signingKey,
  };
  return cachedRuntime;
}
