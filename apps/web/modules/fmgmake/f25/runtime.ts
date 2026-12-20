import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch5HandlerDeps, createBatch5ProductionDeps } from "./auth-resolver";
import { type Batch5PrismaClient } from "./prisma-repositories";

let cachedRuntime: Batch5HandlerDeps | null = null;

export function getBatch5ProductionDeps(): Batch5HandlerDeps {
  if (!cachedRuntime) {
    cachedRuntime = createBatch5ProductionDeps({
      db: prisma as unknown as Batch5PrismaClient,
      authDb: prisma,
      loadSession: getSession,
      masterSecret: env.ENCRYPTION_KEY,
    });
  }
  return cachedRuntime;
}
