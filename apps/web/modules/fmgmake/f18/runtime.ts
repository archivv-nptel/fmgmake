import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch4HandlerDeps, createBatch4ProductionDeps } from "./auth-resolver";
import { type Batch4PrismaClient } from "./prisma-repositories";

let cachedRuntime: Batch4HandlerDeps | null = null;

export function getBatch4ProductionDeps(): Batch4HandlerDeps {
  if (!cachedRuntime) {
    cachedRuntime = createBatch4ProductionDeps({
      db: prisma as unknown as Batch4PrismaClient,
      authDb: prisma,
      loadSession: getSession,
      masterSecret: env.ENCRYPTION_KEY,
    });
  }
  return cachedRuntime;
}
