import "server-only";
import { prisma } from "@formbricks/database";
import {
  type LocalGraph,
  StandaloneLocalRbacEvaluator,
} from "../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";

// Bound both reconstruction time and row size. The local evaluator is request scoped.
const MAX_TUPLES = 4096;
const revisionToken = (revision: number) => `local_${revision}`;

export const localGraph: LocalGraph = {
  async check(tenantId, check) {
    const row = await prisma.rebacGraph.findUnique({ where: { tenantId } });
    const evaluator = new StandaloneLocalRbacEvaluator();
    evaluator.restore(tenantId, row?.tuples ?? []);
    const zedToken = revisionToken(row?.revision ?? 0);
    if (check.zedToken && check.zedToken !== zedToken) {
      // Historical revisions cannot safely authorize against the current local graph.
      return { allowed: false, zedToken };
    }
    return { allowed: evaluator.checkPermission(tenantId, check), zedToken };
  },
  async write(tenantId, updates) {
    return prisma.$transaction(async (tx) => {
      await tx.rebacGraph.createMany({ data: [{ tenantId, tuples: [] }], skipDuplicates: true });
      const [previous] = await tx.$queryRaw<
        Array<{ tuples: string[] }>
      >`SELECT tuples FROM "RebacGraph" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
      const evaluator = new StandaloneLocalRbacEvaluator();
      evaluator.restore(tenantId, previous.tuples);
      const writtenCount = evaluator.applyMutations(tenantId, updates);
      const tuples = [...evaluator.listTuples(tenantId)];
      if (tuples.length > MAX_TUPLES) throw new Error("Standalone graph capacity exceeded");
      const { revision } = await tx.rebacGraph.update({
        where: { tenantId },
        data: { tuples, revision: { increment: 1 } },
        select: { revision: true },
      });
      return { writtenCount, zedToken: revisionToken(revision) };
    });
  },
};
