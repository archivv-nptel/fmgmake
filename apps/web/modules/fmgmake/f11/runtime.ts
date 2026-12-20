import { prisma } from "@formbricks/database";
import { env } from "../../../lib/env";
import { getSession } from "../../auth/lib/session";
import { type Batch3HandlerDeps, createBatch3ProductionDeps } from "./auth-resolver";
import { type Batch3PrismaClient } from "./prisma-repositories";

let cachedRuntime: Batch3HandlerDeps | null = null;

export function getBatch3ProductionDeps(): Batch3HandlerDeps {
  if (!cachedRuntime) {
    cachedRuntime = createBatch3ProductionDeps({
      db: prisma as unknown as Batch3PrismaClient,
      authDb: prisma,
      loadSession: getSession,
      masterSecret: env.ENCRYPTION_KEY,
    });
  }
  return cachedRuntime;
}
