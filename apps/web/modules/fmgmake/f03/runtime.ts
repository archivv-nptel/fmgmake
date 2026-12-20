import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch1HandlerDeps } from "./api-handlers";
import { createBatch1ProductionDeps } from "./auth-resolver";
import { type Batch1PrismaClient } from "./prisma-repositories";

let cachedRuntime: Batch1HandlerDeps | null = null;

export function getBatch1ProductionDeps(): Batch1HandlerDeps {
  if (!cachedRuntime) {
    cachedRuntime = createBatch1ProductionDeps({
      db: prisma as unknown as Batch1PrismaClient,
      authDb: prisma,
      loadSession: getSession,
      signingSecret: env.ENCRYPTION_KEY,
    });
  }
  return cachedRuntime;
}
