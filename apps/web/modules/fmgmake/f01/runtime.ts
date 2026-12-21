import "server-only";
import { createHash } from "node:crypto";
import type { z } from "zod";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { env } from "@/lib/env";
import { ProductionRebacService } from "./f01-rebac";
import { PrismaRebacRepository } from "./prisma-repositories";
import type { RebacPatchSchema, RebacWriteSchema } from "./schemas";

type TupleMutation =
  | { action: "create"; data: z.infer<typeof RebacWriteSchema> }
  | { action: "patch"; data: z.infer<typeof RebacPatchSchema> }
  | { action: "delete"; data: { id: string } | z.infer<typeof RebacWriteSchema> };

const serviceFor = (db: Pick<Prisma.TransactionClient, "fmgMakeRebacTuple">) => {
  if (!env.ENCRYPTION_KEY) throw new Error("Tuple signing requires an encryption key");
  return new ProductionRebacService(new PrismaRebacRepository(db), env.ENCRYPTION_KEY);
};
export const tupleReader = () => serviceFor(prisma);

async function mutate(tenantId: string, change: TupleMutation, service: ProductionRebacService) {
  switch (change.action) {
    case "create":
      return { tuple: await service.writeTuple({ ...change.data, tenantId }) };
    case "patch": {
      const tuple = await service.updateTupleRelation(tenantId, change.data.id, change.data.relation);
      return tuple ? { tenantId, tuple } : null;
    }
    case "delete":
      if ("id" in change.data)
        return {
          tenantId,
          id: change.data.id,
          revoked: await service.deleteTupleById(tenantId, change.data.id),
        };
      return { tenantId, revoked: await service.revokeTuple({ ...change.data, tenantId }) };
  }
}

// v2 local tuples are isolated from platform access. Serialize writes for an organization,
// including the receipt, so concurrent workers never commit the same request twice.
export async function commitTuple(tenantId: string, key: string | null, change: TupleMutation) {
  const digest = createHash("sha256").update(JSON.stringify(change)).digest("hex");
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM "Organization" WHERE id = ${tenantId} FOR UPDATE`;
    if (!rows.length) return { status: 404, body: { code: "NOT_FOUND" }, replayed: false };
    const status = change.action === "create" ? 201 : 200;
    if (key) {
      const cutoff = new Date(Date.now() - 86_400_000);
      await tx.rebacReplay.deleteMany({ where: { tenantId, createdAt: { lt: cutoff } }, limit: 100 });
      // The cleanup batch may be full before it reaches this key.
      await tx.rebacReplay.deleteMany({ where: { tenantId, key, createdAt: { lt: cutoff } } });
      const prior = await tx.rebacReplay.findUnique({ where: { tenantId_key: { tenantId, key } } });
      if (prior)
        return prior.digest === digest
          ? { status, body: prior.result, replayed: true }
          : { status: 409, body: { code: "IDEMPOTENCY_CONFLICT" }, replayed: false };
    }
    const body = await mutate(tenantId, change, serviceFor(tx));
    if (!body) return { status: 404, body: { code: "NOT_FOUND" }, replayed: false };
    if (key) {
      const result: Prisma.InputJsonValue = JSON.parse(JSON.stringify(body));
      await tx.rebacReplay.create({ data: { tenantId, key, digest, result } });
      return { status, body: result, replayed: false };
    }
    return { status, body, replayed: false };
  });
}
