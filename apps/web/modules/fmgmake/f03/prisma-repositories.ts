import { type RebacRepository, type RebacTupleRecord } from "./f01-rebac";
import { type MicroSurveyRecord, type MicroSurveyRepository } from "./f02-micro-surveys";
import { type ProbingRepository, type ProbingSessionRecord, type ProbingTurn } from "./f03-probing";
import {
  type SentimentClusterRecord,
  type SentimentRepository,
  type SentimentResponseRecord,
} from "./f04-sentiment";
import { type BranchDagRecord, type BranchDagRepository, type BranchEdge } from "./f05-branching";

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

/**
 * Minimal structural Prisma client contract for Batch 1 tables.
 * Matches generated PrismaClient models in packages/database/schema/fmgmake_batch1.prisma.
 */
export interface Batch1PrismaClient {
  readonly fmgMakeRebacTuple: {
    upsert(args: {
      where: {
        tenantId_objectType_objectId_relation_subjectType_subjectId: {
          tenantId: string;
          objectType: string;
          objectId: string;
          relation: string;
          subjectType: string;
          subjectId: string;
        };
      };
      update: { zedToken: string };
      create: Omit<RebacTupleRecord, "id">;
    }): Promise<RebacTupleRecord>;
    findMany(args: {
      where: { tenantId: string; objectType?: string; objectId?: string; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<RebacTupleRecord[]>;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<RebacTupleRecord | null>;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: { relation: string; zedToken: string };
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: {
        tenantId: string;
        id?: string;
        objectType?: string;
        objectId?: string;
        relation?: string;
        subjectType?: string;
        subjectId?: string;
      };
    }): Promise<{ count: number }>;
  };
  readonly fmgMakeMicroSurvey: {
    findMany(args: {
      where: { tenantId: string; active?: boolean; id?: { gt: string } };
      orderBy: { createdAt?: "asc"; id?: "asc" };
      take?: number;
    }): Promise<
      Array<{
        id: string;
        tenantId: string;
        name: string;
        routePattern: string;
        triggerType: string;
        cooldownSec: number;
        sampleRate: number;
        active: boolean;
      }>
    >;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<{
      id: string;
      tenantId: string;
      name: string;
      routePattern: string;
      triggerType: string;
      cooldownSec: number;
      sampleRate: number;
      active: boolean;
    } | null>;
    create(args: {
      data: {
        id?: string;
        tenantId: string;
        name: string;
        routePattern: string;
        triggerType: string;
        cooldownSec: number;
        sampleRate: number;
        active: boolean;
      };
    }): Promise<{
      id: string;
      tenantId: string;
      name: string;
      routePattern: string;
      triggerType: string;
      cooldownSec: number;
      sampleRate: number;
      active: boolean;
    }>;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: Partial<{
        name: string;
        routePattern: string;
        triggerType: string;
        cooldownSec: number;
        sampleRate: number;
        active: boolean;
      }>;
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeMicroSurveyExposure: {
    findUnique(args: {
      where: { tenantId_surveyId_userId: { tenantId: string; surveyId: string; userId: string } };
    }): Promise<{ lastShownAt: Date } | null>;
    upsert(args: {
      where: { tenantId_surveyId_userId: { tenantId: string; surveyId: string; userId: string } };
      update: { lastShownAt: Date };
      create: { tenantId: string; surveyId: string; userId: string; lastShownAt: Date };
    }): Promise<unknown>;
  };
  readonly fmgMakeProbingSession: {
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<{
      id: string;
      tenantId: string;
      surveyId: string;
      respondentId: string;
      version: number;
      status: string;
      turnsJson: unknown;
    } | null>;
    findMany(args: {
      where: { tenantId: string; id?: { gt: string } };
      orderBy: { id: "asc" };
      take: number;
    }): Promise<
      Array<{
        id: string;
        tenantId: string;
        surveyId: string;
        respondentId: string;
        version: number;
        status: string;
        turnsJson: unknown;
      }>
    >;
    upsert(args: {
      where: { id: string };
      update: { version: number; status: string; turnsJson: unknown };
      create: {
        id: string;
        tenantId: string;
        surveyId: string;
        respondentId: string;
        version: number;
        status: string;
        turnsJson: unknown;
      };
    }): Promise<{
      id: string;
      tenantId: string;
      surveyId: string;
      respondentId: string;
      version: number;
      status: string;
      turnsJson: unknown;
    }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeSentimentResponse: {
    create(args: {
      data: { id: string; tenantId: string; themeKey: string; score: number; responseText?: string };
    }): Promise<unknown>;
    findMany(args: { where: { tenantId: string } }): Promise<SentimentResponseRecord[]>;
    updateMany(args: {
      where: { tenantId: string; themeKey: string };
      data: { themeKey: string };
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; themeKey: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeSentimentCluster: {
    upsert(args: {
      where: { tenantId_themeKey: { tenantId: string; themeKey: string } };
      update: { polarity: string; responseCount: number; avgScore: number };
      create: SentimentClusterRecord;
    }): Promise<SentimentClusterRecord>;
    findUnique(args: {
      where: { tenantId_themeKey: { tenantId: string; themeKey: string } };
    }): Promise<SentimentClusterRecord | null>;
    deleteMany(args: { where: { tenantId: string; themeKey: string } }): Promise<{ count: number }>;
    findMany(args: {
      where: { tenantId: string; themeKey?: { gt: string } };
      orderBy?: { themeKey: "asc" };
      take?: number;
    }): Promise<SentimentClusterRecord[]>;
  };
  readonly fmgMakeBranchingDag: {
    upsert(args: {
      where: { tenantId_dagId: { tenantId: string; dagId: string } };
      update: { nodesJson: unknown; edgesJson: unknown; policyHash: string };
      create: {
        tenantId: string;
        dagId: string;
        nodesJson: unknown;
        edgesJson: unknown;
        policyHash: string;
      };
    }): Promise<{ tenantId: string; dagId: string; nodesJson: unknown; edgesJson: unknown }>;
    findUnique(args: {
      where: { tenantId_dagId: { tenantId: string; dagId: string } };
    }): Promise<{ tenantId: string; dagId: string; nodesJson: unknown; edgesJson: unknown } | null>;
    findMany(args: {
      where: { tenantId: string; dagId?: { gt: string } };
      orderBy: { dagId: "asc" };
      take: number;
    }): Promise<Array<{ tenantId: string; dagId: string; nodesJson: unknown; edgesJson: unknown }>>;
    deleteMany(args: { where: { tenantId: string; dagId: string } }): Promise<{ count: number }>;
  };
}

export class PrismaRebacRepository implements RebacRepository {
  constructor(private readonly db: Batch1PrismaClient) {}

  async upsertTuple(record: RebacTupleRecord): Promise<RebacTupleRecord> {
    return this.db.fmgMakeRebacTuple.upsert({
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
    });
  }

  async findTuples(
    tenantId: string,
    objectType: string,
    objectId: string
  ): Promise<readonly RebacTupleRecord[]> {
    return this.db.fmgMakeRebacTuple.findMany({ where: { tenantId, objectType, objectId } });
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
    return paginateRows(rows, limit, (r) => r.id ?? `${r.objectType}:${r.objectId}:${r.subjectId}`);
  }

  async findTupleById(tenantId: string, id: string): Promise<RebacTupleRecord | null> {
    return this.db.fmgMakeRebacTuple.findFirst({ where: { tenantId, id } });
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
    return this.db.fmgMakeRebacTuple.findFirst({ where: { tenantId, id } });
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

function mapMicroSurveyRow(row: {
  id: string;
  tenantId: string;
  name: string;
  routePattern: string;
  triggerType: string;
  cooldownSec: number;
  sampleRate: number;
  active: boolean;
}): MicroSurveyRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    routePattern: row.routePattern,
    triggerType: row.triggerType as MicroSurveyRecord["triggerType"],
    cooldownSec: row.cooldownSec,
    sampleRate: row.sampleRate,
    active: row.active,
  };
}

export class PrismaMicroSurveyRepository implements MicroSurveyRepository {
  constructor(private readonly db: Batch1PrismaClient) {}

  async listActiveByTenant(tenantId: string): Promise<readonly MicroSurveyRecord[]> {
    const rows = await this.db.fmgMakeMicroSurvey.findMany({
      where: { tenantId, active: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map(mapMicroSurveyRow);
  }

  async listByTenant(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly MicroSurveyRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeMicroSurvey.findMany({
      where: opts?.cursor ? { tenantId, id: { gt: opts.cursor } } : { tenantId },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows.map(mapMicroSurveyRow), limit, (r) => r.id);
  }

  async findById(tenantId: string, id: string): Promise<MicroSurveyRecord | null> {
    const row = await this.db.fmgMakeMicroSurvey.findFirst({ where: { tenantId, id } });
    return row ? mapMicroSurveyRow(row) : null;
  }

  async createSurvey(input: Omit<MicroSurveyRecord, "id"> & { id?: string }): Promise<MicroSurveyRecord> {
    const created = await this.db.fmgMakeMicroSurvey.create({ data: input });
    return mapMicroSurveyRow(created);
  }

  async updateSurvey(
    tenantId: string,
    id: string,
    patch: Partial<
      Pick<
        MicroSurveyRecord,
        "name" | "routePattern" | "triggerType" | "cooldownSec" | "sampleRate" | "active"
      >
    >
  ): Promise<MicroSurveyRecord | null> {
    const res = await this.db.fmgMakeMicroSurvey.updateMany({ where: { tenantId, id }, data: patch });
    if (res.count === 0) return null;
    return this.findById(tenantId, id);
  }

  async deleteSurvey(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeMicroSurvey.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }

  async getLastShownMs(tenantId: string, surveyId: string, userId: string): Promise<number | null> {
    const row = await this.db.fmgMakeMicroSurveyExposure.findUnique({
      where: { tenantId_surveyId_userId: { tenantId, surveyId, userId } },
    });
    return row ? row.lastShownAt.getTime() : null;
  }

  async recordShownMs(tenantId: string, surveyId: string, userId: string, nowMs: number): Promise<void> {
    const lastShownAt = new Date(nowMs);
    await this.db.fmgMakeMicroSurveyExposure.upsert({
      where: { tenantId_surveyId_userId: { tenantId, surveyId, userId } },
      update: { lastShownAt },
      create: { tenantId, surveyId, userId, lastShownAt },
    });
  }
}

function mapProbingRow(row: {
  id: string;
  tenantId: string;
  surveyId: string;
  respondentId: string;
  version: number;
  status: string;
  turnsJson: unknown;
}): ProbingSessionRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    surveyId: row.surveyId,
    respondentId: row.respondentId,
    version: row.version,
    status: row.status as ProbingSessionRecord["status"],
    turns: Array.isArray(row.turnsJson) ? (row.turnsJson as ProbingTurn[]) : [],
  };
}

export class PrismaProbingRepository implements ProbingRepository {
  constructor(private readonly db: Batch1PrismaClient) {}

  async getSession(tenantId: string, sessionId: string): Promise<ProbingSessionRecord | null> {
    const row = await this.db.fmgMakeProbingSession.findFirst({
      where: { tenantId, id: sessionId },
    });
    return row ? mapProbingRow(row) : null;
  }

  async listSessions(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly ProbingSessionRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeProbingSession.findMany({
      where: opts?.cursor ? { tenantId, id: { gt: opts.cursor } } : { tenantId },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows.map(mapProbingRow), limit, (r) => r.id);
  }

  async saveSession(record: ProbingSessionRecord): Promise<ProbingSessionRecord> {
    const saved = await this.db.fmgMakeProbingSession.upsert({
      where: { id: record.id },
      update: { version: record.version, status: record.status, turnsJson: record.turns },
      create: {
        id: record.id,
        tenantId: record.tenantId,
        surveyId: record.surveyId,
        respondentId: record.respondentId,
        version: record.version,
        status: record.status,
        turnsJson: record.turns,
      },
    });
    return mapProbingRow(saved);
  }

  async deleteSession(tenantId: string, sessionId: string): Promise<boolean> {
    const res = await this.db.fmgMakeProbingSession.deleteMany({ where: { tenantId, id: sessionId } });
    return res.count > 0;
  }
}

export class PrismaSentimentRepository implements SentimentRepository {
  constructor(private readonly db: Batch1PrismaClient) {}

  async addResponse(record: SentimentResponseRecord): Promise<void> {
    await this.db.fmgMakeSentimentResponse.create({
      data: {
        id: record.id,
        tenantId: record.tenantId,
        themeKey: record.themeKey,
        score: record.score,
        responseText: record.responseText,
      },
    });
  }

  async listResponsesByTenant(tenantId: string): Promise<readonly SentimentResponseRecord[]> {
    return this.db.fmgMakeSentimentResponse.findMany({ where: { tenantId } });
  }

  async deleteResponsesByTheme(tenantId: string, themeKey: string): Promise<number> {
    const res = await this.db.fmgMakeSentimentResponse.deleteMany({ where: { tenantId, themeKey } });
    return res.count;
  }

  async renameTheme(tenantId: string, fromThemeKey: string, toThemeKey: string): Promise<number> {
    const res = await this.db.fmgMakeSentimentResponse.updateMany({
      where: { tenantId, themeKey: fromThemeKey },
      data: { themeKey: toThemeKey },
    });
    return res.count;
  }

  async upsertCluster(cluster: SentimentClusterRecord): Promise<SentimentClusterRecord> {
    return this.db.fmgMakeSentimentCluster.upsert({
      where: { tenantId_themeKey: { tenantId: cluster.tenantId, themeKey: cluster.themeKey } },
      update: {
        polarity: cluster.polarity,
        responseCount: cluster.responseCount,
        avgScore: cluster.avgScore,
      },
      create: cluster,
    });
  }

  async getCluster(tenantId: string, themeKey: string): Promise<SentimentClusterRecord | null> {
    return this.db.fmgMakeSentimentCluster.findUnique({
      where: { tenantId_themeKey: { tenantId, themeKey } },
    });
  }

  async deleteCluster(tenantId: string, themeKey: string): Promise<boolean> {
    const res = await this.db.fmgMakeSentimentCluster.deleteMany({ where: { tenantId, themeKey } });
    return res.count > 0;
  }

  async listClusters(tenantId: string): Promise<readonly SentimentClusterRecord[]> {
    return this.db.fmgMakeSentimentCluster.findMany({ where: { tenantId } });
  }

  async listClustersPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly SentimentClusterRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeSentimentCluster.findMany({
      where: opts?.cursor ? { tenantId, themeKey: { gt: opts.cursor } } : { tenantId },
      orderBy: { themeKey: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows, limit, (r) => r.themeKey);
  }
}

function mapDagRow(row: {
  tenantId: string;
  dagId: string;
  nodesJson: unknown;
  edgesJson: unknown;
}): BranchDagRecord {
  return {
    tenantId: row.tenantId,
    dagId: row.dagId,
    nodes: Array.isArray(row.nodesJson) ? (row.nodesJson as string[]) : [],
    edges: Array.isArray(row.edgesJson) ? (row.edgesJson as BranchEdge[]) : [],
  };
}

export class PrismaBranchingRepository implements BranchDagRepository {
  constructor(private readonly db: Batch1PrismaClient) {}

  async saveDag(record: BranchDagRecord): Promise<BranchDagRecord> {
    const policyHash = `${record.nodes.length}:${record.edges.length}`;
    const saved = await this.db.fmgMakeBranchingDag.upsert({
      where: { tenantId_dagId: { tenantId: record.tenantId, dagId: record.dagId } },
      update: { nodesJson: record.nodes, edgesJson: record.edges, policyHash },
      create: {
        tenantId: record.tenantId,
        dagId: record.dagId,
        nodesJson: record.nodes,
        edgesJson: record.edges,
        policyHash,
      },
    });
    return mapDagRow(saved);
  }

  async getDag(tenantId: string, dagId: string): Promise<BranchDagRecord | null> {
    const row = await this.db.fmgMakeBranchingDag.findUnique({
      where: { tenantId_dagId: { tenantId, dagId } },
    });
    return row ? mapDagRow(row) : null;
  }

  async listDags(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly BranchDagRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeBranchingDag.findMany({
      where: opts?.cursor ? { tenantId, dagId: { gt: opts.cursor } } : { tenantId },
      orderBy: { dagId: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows.map(mapDagRow), limit, (r) => r.dagId);
  }

  async deleteDag(tenantId: string, dagId: string): Promise<boolean> {
    const res = await this.db.fmgMakeBranchingDag.deleteMany({ where: { tenantId, dagId } });
    return res.count > 0;
  }
}
