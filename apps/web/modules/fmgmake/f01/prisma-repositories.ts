import type { FmgMakeRebacTupleModel, Prisma } from "@formbricks/database/prisma";
import { type RebacRepository, type RebacTupleRecord } from "./f01-rebac";
import { RebacRelationSchema } from "./schemas";

const decode = (row: FmgMakeRebacTupleModel): RebacTupleRecord => ({
  ...row,
  relation: RebacRelationSchema.parse(row.relation),
});
function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit < 1) return 25;
  return Math.min(100, Math.floor(limit));
}

function paginateRows<T>(
  rows: readonly T[],
  limit: number,
  getKey: (row: T) => string
): { items: readonly T[]; nextCursor: string | null } {
  if (rows.length <= limit) {
    return { items: rows, nextCursor: null };
  }
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: last ? getKey(last) : null };
}

export class PrismaRebacRepository implements RebacRepository {
  constructor(private readonly db: Pick<Prisma.TransactionClient, "fmgMakeRebacTuple">) {}

  async upsertTuple(record: RebacTupleRecord): Promise<RebacTupleRecord> {
    return decode(
      await this.db.fmgMakeRebacTuple.upsert({
        where: {
          tenantId_objectType_objectId_relation_subjectType_subjectId: {
            tenantId: record.tenantId,
            objectType: record.objectType,
            objectId: record.objectId,
            relation: record.relation,
            subjectType: record.subjectType,
            subjectId: record.subjectId,
          },
        },
        update: { zedToken: record.zedToken },
        create: {
          tenantId: record.tenantId,
          objectType: record.objectType,
          objectId: record.objectId,
          relation: record.relation,
          subjectType: record.subjectType,
          subjectId: record.subjectId,
          zedToken: record.zedToken,
        },
      })
    );
  }

  async findTuples(
    tenantId: string,
    objectType: string,
    objectId: string,
    subjectType: string,
    subjectId: string
  ): Promise<readonly RebacTupleRecord[]> {
    return (
      await this.db.fmgMakeRebacTuple.findMany({
        where: { tenantId, objectType, objectId, subjectType, subjectId },
        take: 4,
      })
    ).map(decode);
  }

  async listTuplesByTenant(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly RebacTupleRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeRebacTuple.findMany({
      where: opts?.cursor ? { tenantId, id: { gt: opts.cursor } } : { tenantId },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(
      rows.map(decode),
      limit,
      (r) => r.id ?? `${r.objectType}:${r.objectId}:${r.subjectId}`
    );
  }

  async findTupleById(tenantId: string, id: string): Promise<RebacTupleRecord | null> {
    const row = await this.db.fmgMakeRebacTuple.findFirst({ where: { tenantId, id } });
    return row && decode(row);
  }

  async updateTupleRelation(
    tenantId: string,
    id: string,
    relation: RebacTupleRecord["relation"],
    zedToken: string
  ): Promise<RebacTupleRecord | null> {
    const res = await this.db.fmgMakeRebacTuple.updateMany({
      where: { tenantId, id },
      data: { relation, zedToken },
    });
    if (res.count === 0) return null;
    const row = await this.db.fmgMakeRebacTuple.findFirst({ where: { tenantId, id } });
    return row && decode(row);
  }

  async deleteTuple(
    tenantId: string,
    objectType: string,
    objectId: string,
    relation: string,
    subjectType: string,
    subjectId: string
  ): Promise<boolean> {
    const res = await this.db.fmgMakeRebacTuple.deleteMany({
      where: { tenantId, objectType, objectId, relation, subjectType, subjectId },
    });
    return res.count > 0;
  }

  async deleteTupleById(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeRebacTuple.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }
}
