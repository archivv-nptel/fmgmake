import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { createBatch16PrincipalResolver } from "./auth-resolver";
import {
  type Batch16PrismaClientLike,
  type Batch16Repositories,
  createBatch16PrismaRepositories,
} from "./prisma-repositories";

export interface Batch16Runtime {
  readonly repositories: Batch16Repositories;
  readonly resolvePrincipal: PrincipalResolver;
  readonly resolvePrincipalForOrg?: (requestedOrgId?: string) => PrincipalResolver;
  readonly signingKey: string;
}

let cachedRuntime: Batch16Runtime | null = null;

export function getBatch16Runtime(): Batch16Runtime {
  if (cachedRuntime) return cachedRuntime;

  const signingKey = env.ENCRYPTION_KEY;
  if (!signingKey || signingKey.trim().length < 16) {
    throw new Error("ENCRYPTION_KEY must be configured with at least 16 characters for Batch 16 runtime.");
  }

  cachedRuntime = {
    repositories: createBatch16PrismaRepositories(prisma as unknown as Batch16PrismaClientLike),
    resolvePrincipal: createBatch16PrincipalResolver(),
    resolvePrincipalForOrg: createBatch16PrincipalResolver,
    signingKey,
  };
  return cachedRuntime;
}
