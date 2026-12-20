import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch2HandlerDeps, createBatch2ProductionDeps } from "./auth-resolver";
import { type Batch2PrismaClient } from "./prisma-repositories";

let cachedRuntime: Batch2HandlerDeps | null = null;

export function getBatch2ProductionDeps(): Batch2HandlerDeps {
  if (!cachedRuntime) {
    cachedRuntime = createBatch2ProductionDeps({
      db: prisma as unknown as Batch2PrismaClient,
      authDb: prisma,
      loadSession: getSession,
      masterSecret: env.ENCRYPTION_KEY,
    });
  }
  return cachedRuntime;
}
