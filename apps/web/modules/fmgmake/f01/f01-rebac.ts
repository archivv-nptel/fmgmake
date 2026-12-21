import { derivePurposeKeyHex, signHmacSha256, verifyHmacSha256 } from "../crypto";

export interface RebacTupleRecord {
  readonly id?: string;
  readonly tenantId: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly relation: "viewer" | "editor" | "admin" | "owner";
  readonly subjectType: string;
  readonly subjectId: string;
  readonly zedToken: string;
}

export interface RebacRepository {
  upsertTuple(record: RebacTupleRecord): Promise<RebacTupleRecord>;
  findTuples(
    tenantId: string,
    objectType: string,
    objectId: string,
    subjectType: string,
    subjectId: string
  ): Promise<readonly RebacTupleRecord[]>;
  listTuplesByTenant(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly RebacTupleRecord[]; nextCursor: string | null }>;
  findTupleById(tenantId: string, id: string): Promise<RebacTupleRecord | null>;
  updateTupleRelation(
    tenantId: string,
    id: string,
    relation: RebacTupleRecord["relation"],
    zedToken: string
  ): Promise<RebacTupleRecord | null>;
  deleteTuple(
    tenantId: string,
    objectType: string,
    objectId: string,
    relation: string,
    subjectType: string,
    subjectId: string
  ): Promise<boolean>;
  deleteTupleById(tenantId: string, id: string): Promise<boolean>;
}

const RELATION_RANK: Record<RebacTupleRecord["relation"], number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

/**
 * R22-F01 (PR #9 Production Upgrade):
 * Prisma-backed ReBAC service with HMAC-SHA256 tuple signatures for the v2 wire field zedToken,
 * purpose-derived signing keys, strict tenant-scoped isolation, and CRUD support.
 */
export class ProductionRebacService {
  constructor(
    private readonly repo: RebacRepository,
    private readonly signingSecret: string
  ) {}

  private buildPayload(input: Omit<RebacTupleRecord, "zedToken">): string {
    return JSON.stringify([
      input.tenantId,
      input.objectType,
      input.objectId,
      input.relation,
      input.subjectType,
      input.subjectId,
    ]);
  }

  private async deriveSigningKey(): Promise<string> {
    return derivePurposeKeyHex(this.signingSecret, "hmac-signing");
  }

  async writeTuple(input: Omit<RebacTupleRecord, "zedToken">): Promise<RebacTupleRecord> {
    const signingKey = await this.deriveSigningKey();
    const zedToken = await signHmacSha256(signingKey, this.buildPayload(input));
    return this.repo.upsertTuple({ ...input, zedToken });
  }

  async verifyZedToken(record: RebacTupleRecord): Promise<boolean> {
    const signingKey = await this.deriveSigningKey();
    return verifyHmacSha256(signingKey, this.buildPayload(record), record.zedToken);
  }

  async checkPermission(params: {
    tenantId: string;
    objectType: string;
    objectId: string;
    subjectType: string;
    subjectId: string;
    requiredRelation: RebacTupleRecord["relation"];
  }): Promise<boolean> {
    const tuples = await this.repo.findTuples(
      params.tenantId,
      params.objectType,
      params.objectId,
      params.subjectType,
      params.subjectId
    );
    const needed = RELATION_RANK[params.requiredRelation];
    for (const t of tuples) {
      if (
        t.tenantId === params.tenantId &&
        t.objectType === params.objectType &&
        t.objectId === params.objectId &&
        t.subjectType === params.subjectType &&
        t.subjectId === params.subjectId &&
        RELATION_RANK[t.relation] >= needed &&
        (await this.verifyZedToken(t))
      )
        return true;
    }
    return false;
  }

  async revokeTuple(params: Omit<RebacTupleRecord, "zedToken">): Promise<boolean> {
    return this.repo.deleteTuple(
      params.tenantId,
      params.objectType,
      params.objectId,
      params.relation,
      params.subjectType,
      params.subjectId
    );
  }

  async listTuples(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly RebacTupleRecord[]; nextCursor: string | null }> {
    return this.repo.listTuplesByTenant(tenantId, opts);
  }

  async getTupleById(tenantId: string, id: string): Promise<RebacTupleRecord | null> {
    return this.repo.findTupleById(tenantId, id);
  }

  async updateTupleRelation(
    tenantId: string,
    id: string,
    relation: RebacTupleRecord["relation"]
  ): Promise<RebacTupleRecord | null> {
    const existing = await this.repo.findTupleById(tenantId, id);
    if (
      !existing ||
      existing.tenantId !== tenantId ||
      existing.id !== id ||
      !(await this.verifyZedToken(existing))
    ) {
      return null;
    }
    const signingKey = await this.deriveSigningKey();
    const payload = this.buildPayload({ ...existing, relation });
    const zedToken = await signHmacSha256(signingKey, payload);
    return this.repo.updateTupleRelation(tenantId, id, relation, zedToken);
  }

  async deleteTupleById(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteTupleById(tenantId, id);
  }
}
