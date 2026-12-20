import { type AmpPollRepository, type AmpPollVoteRecord } from "./f06-amp-polls";
import { type ConsentRecord, type ConsentRepository } from "./f07-consent-forms";
import {
  type StoredWebhookEndpoint,
  type WebhookDeliveryRecord,
  type WebhookRepository,
} from "./f08-webhooks";
import { type OutboxEventRecord, type ReliabilityOutboxRepository } from "./f09-rebac-isolation";
import {
  type AiRouterRepository,
  type AiRoutingTraceRecord,
  type AiTokenBudgetRecord,
} from "./f10-ai-router";

function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit < 1) return 25;
  return Math.min(100, Math.floor(limit));
}

function paginateRows<T>(
  rows: readonly T[],
  limit: number,
  getKey: (row: T) => string
): { items: readonly T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: last ? getKey(last) : null };
}

export interface Batch2PrismaClient {
  readonly fmgMakeAmpPollVote: {
    findUnique(args: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }): Promise<AmpPollVoteRecord | null>;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<AmpPollVoteRecord | null>;
    create(args: { data: AmpPollVoteRecord }): Promise<AmpPollVoteRecord>;
    findMany(args: {
      where: { tenantId: string; pollId?: string; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<AmpPollVoteRecord[]>;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: { optionId: string; auditChecksum: string };
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeConsentRecord: {
    findUnique(args: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }): Promise<ConsentRecord | null>;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<ConsentRecord | null>;
    create(args: { data: ConsentRecord }): Promise<ConsentRecord>;
    findMany(args: {
      where: { tenantId: string; subjectToken?: string; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<ConsentRecord[]>;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: { status: string; auditChecksum: string };
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeWebhookEndpoint: {
    upsert(args: {
      where: { id: string };
      update: {
        targetUrl: string;
        eventTypesJson: unknown;
        secretCipher: string;
        secretIvHex: string;
        secretKeyId: string;
        active: boolean;
      };
      create: {
        id: string;
        tenantId: string;
        targetUrl: string;
        eventTypesJson: unknown;
        secretCipher: string;
        secretIvHex: string;
        secretKeyId: string;
        active: boolean;
      };
    }): Promise<{
      id: string;
      tenantId: string;
      targetUrl: string;
      eventTypesJson: unknown;
      secretCipher: string;
      secretIvHex: string;
      secretKeyId: string;
      active: boolean;
    }>;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<{
      id: string;
      tenantId: string;
      targetUrl: string;
      eventTypesJson: unknown;
      secretCipher: string;
      secretIvHex: string;
      secretKeyId: string;
      active: boolean;
    } | null>;
    findMany(args: {
      where: { tenantId: string; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<
      Array<{
        id: string;
        tenantId: string;
        targetUrl: string;
        eventTypesJson: unknown;
        secretCipher: string;
        secretIvHex: string;
        secretKeyId: string;
        active: boolean;
      }>
    >;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: Partial<{ targetUrl: string; eventTypesJson: unknown; active: boolean }>;
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeWebhookDelivery: {
    create(args: {
      data: {
        id: string;
        tenantId: string;
        endpointId: string;
        eventType: string;
        status: string;
        signatureHeader: string;
      };
    }): Promise<{
      id: string;
      tenantId: string;
      endpointId: string;
      eventType: string;
      status: string;
      signatureHeader: string;
      createdAt: Date;
    }>;
    findMany(args: {
      where: { tenantId: string; endpointId?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<
      Array<{
        id: string;
        tenantId: string;
        endpointId: string;
        eventType: string;
        status: string;
        signatureHeader: string;
        createdAt: Date;
      }>
    >;
  };
  readonly fmgMakeReliabilityOutbox: {
    findUnique(args: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }): Promise<{
      id: string;
      tenantId: string;
      eventType: string;
      payloadJson: unknown;
      idempotencyKey: string;
      status: string;
      attempts: number;
    } | null>;
    findFirst(args: { where: { tenantId: string; id: string } }): Promise<{
      id: string;
      tenantId: string;
      eventType: string;
      payloadJson: unknown;
      idempotencyKey: string;
      status: string;
      attempts: number;
    } | null>;
    create(args: {
      data: {
        id: string;
        tenantId: string;
        eventType: string;
        payloadJson: unknown;
        idempotencyKey: string;
        status: string;
        attempts: number;
      };
    }): Promise<{
      id: string;
      tenantId: string;
      eventType: string;
      payloadJson: unknown;
      idempotencyKey: string;
      status: string;
      attempts: number;
    }>;
    findMany(args: {
      where: { tenantId: string; status?: string; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<
      Array<{
        id: string;
        tenantId: string;
        eventType: string;
        payloadJson: unknown;
        idempotencyKey: string;
        status: string;
        attempts: number;
      }>
    >;
    updateMany(args: {
      where: { tenantId: string; id: string };
      data: { status: string; attempts?: number };
    }): Promise<{ count: number }>;
    deleteMany(args: { where: { tenantId: string; id: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeAiTokenBudget: {
    findUnique(args: { where: { tenantId: string } }): Promise<AiTokenBudgetRecord | null>;
    upsert(args: {
      where: { tenantId: string };
      update: { tokensUsed?: { increment: number }; monthlyLimit?: number };
      create: { tenantId: string; monthlyLimit: number; tokensUsed: number };
    }): Promise<AiTokenBudgetRecord>;
  };
  readonly fmgMakeAiRoutingTrace: {
    create(args: { data: AiRoutingTraceRecord }): Promise<AiRoutingTraceRecord>;
    findFirst(args: {
      where: { tenantId: string; id: string; deletedAt: null };
    }): Promise<AiRoutingTraceRecord | null>;
    updateMany(args: {
      where: { tenantId: string; id: string; deletedAt: null };
      data: { deletedAt: Date };
    }): Promise<{ count: number }>;
    findMany(args: {
      where: { tenantId: string; deletedAt: null; id?: { gt: string } };
      orderBy?: { id: "asc" };
      take?: number;
    }): Promise<AiRoutingTraceRecord[]>;
  };
}

export class PrismaAmpPollRepository implements AmpPollRepository {
  constructor(private readonly db: Batch2PrismaClient) {}

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<AmpPollVoteRecord | null> {
    return this.db.fmgMakeAmpPollVote.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
  }

  async findById(tenantId: string, id: string): Promise<AmpPollVoteRecord | null> {
    return this.db.fmgMakeAmpPollVote.findFirst({ where: { tenantId, id } });
  }

  async createVote(record: AmpPollVoteRecord): Promise<AmpPollVoteRecord> {
    return this.db.fmgMakeAmpPollVote.create({ data: record });
  }

  async listVotesByPoll(tenantId: string, pollId: string): Promise<readonly AmpPollVoteRecord[]> {
    return this.db.fmgMakeAmpPollVote.findMany({ where: { tenantId, pollId } });
  }

  async listVotesPaginated(
    tenantId: string,
    opts?: { pollId?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly AmpPollVoteRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeAmpPollVote.findMany({
      where: {
        tenantId,
        ...(opts?.pollId ? { pollId: opts.pollId } : {}),
        ...(opts?.cursor ? { id: { gt: opts.cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows, limit, (r) => r.id);
  }

  async updateVoteOption(
    tenantId: string,
    id: string,
    optionId: string,
    auditChecksum: string
  ): Promise<AmpPollVoteRecord | null> {
    const res = await this.db.fmgMakeAmpPollVote.updateMany({
      where: { tenantId, id },
      data: { optionId, auditChecksum },
    });
    if (res.count === 0) return null;
    return this.findById(tenantId, id);
  }

  async deleteVote(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeAmpPollVote.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }
}

export class PrismaConsentRepository implements ConsentRepository {
  constructor(private readonly db: Batch2PrismaClient) {}

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<ConsentRecord | null> {
    return this.db.fmgMakeConsentRecord.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
  }

  async findById(tenantId: string, id: string): Promise<ConsentRecord | null> {
    return this.db.fmgMakeConsentRecord.findFirst({ where: { tenantId, id } });
  }

  async saveConsent(record: ConsentRecord): Promise<ConsentRecord> {
    return this.db.fmgMakeConsentRecord.create({ data: record });
  }

  async listBySubjectToken(tenantId: string, subjectToken: string): Promise<readonly ConsentRecord[]> {
    return this.db.fmgMakeConsentRecord.findMany({ where: { tenantId, subjectToken } });
  }

  async listByTenantPaginated(
    tenantId: string,
    opts?: { subjectToken?: string; limit?: number; cursor?: string }
  ): Promise<{ items: readonly ConsentRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeConsentRecord.findMany({
      where: {
        tenantId,
        ...(opts?.subjectToken ? { subjectToken: opts.subjectToken } : {}),
        ...(opts?.cursor ? { id: { gt: opts.cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows, limit, (r) => r.id);
  }

  async updateStatus(
    tenantId: string,
    id: string,
    status: "granted" | "revoked",
    auditChecksum: string
  ): Promise<ConsentRecord | null> {
    const res = await this.db.fmgMakeConsentRecord.updateMany({
      where: { tenantId, id },
      data: { status, auditChecksum },
    });
    if (res.count === 0) return null;
    return this.findById(tenantId, id);
  }

  async deleteConsent(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeConsentRecord.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }
}

function mapWebhookRow(row: {
  id: string;
  tenantId: string;
  targetUrl: string;
  eventTypesJson: unknown;
  secretCipher: string;
  secretIvHex: string;
  secretKeyId: string;
  active: boolean;
}): StoredWebhookEndpoint {
  return {
    id: row.id,
    tenantId: row.tenantId,
    targetUrl: row.targetUrl,
    eventTypes: Array.isArray(row.eventTypesJson) ? (row.eventTypesJson as string[]) : [],
    secretCipher: row.secretCipher,
    secretIvHex: row.secretIvHex,
    secretKeyId: row.secretKeyId,
    active: row.active,
  };
}

export class PrismaWebhookRepository implements WebhookRepository {
  constructor(private readonly db: Batch2PrismaClient) {}

  async saveEndpoint(record: StoredWebhookEndpoint): Promise<StoredWebhookEndpoint> {
    const saved = await this.db.fmgMakeWebhookEndpoint.upsert({
      where: { id: record.id },
      update: {
        targetUrl: record.targetUrl,
        eventTypesJson: record.eventTypes,
        secretCipher: record.secretCipher,
        secretIvHex: record.secretIvHex,
        secretKeyId: record.secretKeyId,
        active: record.active,
      },
      create: {
        id: record.id,
        tenantId: record.tenantId,
        targetUrl: record.targetUrl,
        eventTypesJson: record.eventTypes,
        secretCipher: record.secretCipher,
        secretIvHex: record.secretIvHex,
        secretKeyId: record.secretKeyId,
        active: record.active,
      },
    });
    return mapWebhookRow(saved);
  }

  async getEndpoint(tenantId: string, id: string): Promise<StoredWebhookEndpoint | null> {
    const row = await this.db.fmgMakeWebhookEndpoint.findFirst({ where: { tenantId, id } });
    return row ? mapWebhookRow(row) : null;
  }

  async listEndpoints(tenantId: string): Promise<readonly StoredWebhookEndpoint[]> {
    const rows = await this.db.fmgMakeWebhookEndpoint.findMany({ where: { tenantId } });
    return rows.map(mapWebhookRow);
  }

  async listEndpointsPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly StoredWebhookEndpoint[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeWebhookEndpoint.findMany({
      where: opts?.cursor ? { tenantId, id: { gt: opts.cursor } } : { tenantId },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows.map(mapWebhookRow), limit, (r) => r.id);
  }

  async updateEndpoint(
    tenantId: string,
    id: string,
    patch: Partial<Pick<StoredWebhookEndpoint, "targetUrl" | "eventTypes" | "active">>
  ): Promise<StoredWebhookEndpoint | null> {
    const data: Partial<{ targetUrl: string; eventTypesJson: unknown; active: boolean }> = {};
    if (patch.targetUrl !== undefined) data.targetUrl = patch.targetUrl;
    if (patch.eventTypes !== undefined) data.eventTypesJson = patch.eventTypes;
    if (patch.active !== undefined) data.active = patch.active;
    const res = await this.db.fmgMakeWebhookEndpoint.updateMany({ where: { tenantId, id }, data });
    if (res.count === 0) return null;
    return this.getEndpoint(tenantId, id);
  }

  async deleteEndpoint(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeWebhookEndpoint.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }

  async recordDelivery(record: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord> {
    const saved = await this.db.fmgMakeWebhookDelivery.create({
      data: {
        id: record.id,
        tenantId: record.tenantId,
        endpointId: record.endpointId,
        eventType: record.eventType,
        status: record.status,
        signatureHeader: record.signatureHeader,
      },
    });
    return {
      id: saved.id,
      tenantId: saved.tenantId,
      endpointId: saved.endpointId,
      eventType: saved.eventType,
      status: saved.status as WebhookDeliveryRecord["status"],
      signatureHeader: saved.signatureHeader,
      createdAtIso: saved.createdAt.toISOString(),
    };
  }

  async listDeliveries(tenantId: string, endpointId?: string): Promise<readonly WebhookDeliveryRecord[]> {
    const rows = await this.db.fmgMakeWebhookDelivery.findMany({
      where: endpointId ? { tenantId, endpointId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      endpointId: row.endpointId,
      eventType: row.eventType,
      status: row.status as WebhookDeliveryRecord["status"],
      signatureHeader: row.signatureHeader,
      createdAtIso: row.createdAt.toISOString(),
    }));
  }
}

function mapOutboxRow(row: {
  id: string;
  tenantId: string;
  eventType: string;
  payloadJson: unknown;
  idempotencyKey: string;
  status: string;
  attempts: number;
}): OutboxEventRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    eventType: row.eventType,
    payload:
      row.payloadJson && typeof row.payloadJson === "object" && !Array.isArray(row.payloadJson)
        ? (row.payloadJson as Record<string, unknown>)
        : {},
    idempotencyKey: row.idempotencyKey,
    status: row.status as OutboxEventRecord["status"],
    attempts: row.attempts,
  };
}

export class PrismaReliabilityOutboxRepository implements ReliabilityOutboxRepository {
  constructor(private readonly db: Batch2PrismaClient) {}

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<OutboxEventRecord | null> {
    const row = await this.db.fmgMakeReliabilityOutbox.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
    return row ? mapOutboxRow(row) : null;
  }

  async findById(tenantId: string, id: string): Promise<OutboxEventRecord | null> {
    const row = await this.db.fmgMakeReliabilityOutbox.findFirst({ where: { tenantId, id } });
    return row ? mapOutboxRow(row) : null;
  }

  async enqueue(record: OutboxEventRecord): Promise<OutboxEventRecord> {
    const saved = await this.db.fmgMakeReliabilityOutbox.create({
      data: {
        id: record.id,
        tenantId: record.tenantId,
        eventType: record.eventType,
        payloadJson: record.payload,
        idempotencyKey: record.idempotencyKey,
        status: record.status,
        attempts: record.attempts,
      },
    });
    return mapOutboxRow(saved);
  }

  async listPending(tenantId: string): Promise<readonly OutboxEventRecord[]> {
    const rows = await this.db.fmgMakeReliabilityOutbox.findMany({
      where: { tenantId, status: "pending" },
    });
    return rows.map(mapOutboxRow);
  }

  async listEventsPaginated(
    tenantId: string,
    opts?: { status?: OutboxEventRecord["status"]; limit?: number; cursor?: string }
  ): Promise<{ items: readonly OutboxEventRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeReliabilityOutbox.findMany({
      where: {
        tenantId,
        ...(opts?.status ? { status: opts.status } : {}),
        ...(opts?.cursor ? { id: { gt: opts.cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows.map(mapOutboxRow), limit, (r) => r.id);
  }

  async markStatus(
    tenantId: string,
    id: string,
    status: OutboxEventRecord["status"],
    attempts: number
  ): Promise<void> {
    await this.db.fmgMakeReliabilityOutbox.updateMany({
      where: { tenantId, id },
      data: { status, attempts },
    });
  }

  async deleteEvent(tenantId: string, id: string): Promise<boolean> {
    const res = await this.db.fmgMakeReliabilityOutbox.deleteMany({ where: { tenantId, id } });
    return res.count > 0;
  }
}

export class PrismaAiRouterRepository implements AiRouterRepository {
  constructor(private readonly db: Batch2PrismaClient) {}

  async getBudget(tenantId: string): Promise<AiTokenBudgetRecord | null> {
    return this.db.fmgMakeAiTokenBudget.findUnique({ where: { tenantId } });
  }

  async incrementBudgetUsage(tenantId: string, deltaTokens: number): Promise<AiTokenBudgetRecord> {
    return this.db.fmgMakeAiTokenBudget.upsert({
      where: { tenantId },
      update: { tokensUsed: { increment: deltaTokens } },
      create: { tenantId, monthlyLimit: 100_000, tokensUsed: deltaTokens },
    });
  }

  async updateBudgetLimit(tenantId: string, monthlyLimit: number): Promise<AiTokenBudgetRecord> {
    return this.db.fmgMakeAiTokenBudget.upsert({
      where: { tenantId },
      update: { monthlyLimit },
      create: { tenantId, monthlyLimit, tokensUsed: 0 },
    });
  }

  async createTrace(record: AiRoutingTraceRecord): Promise<AiRoutingTraceRecord> {
    return this.db.fmgMakeAiRoutingTrace.create({ data: record });
  }

  async findTraceById(tenantId: string, id: string): Promise<AiRoutingTraceRecord | null> {
    return this.db.fmgMakeAiRoutingTrace.findFirst({ where: { tenantId, id, deletedAt: null } });
  }

  async softDeleteTrace(tenantId: string, traceId: string, deletedAt: Date): Promise<boolean> {
    const res = await this.db.fmgMakeAiRoutingTrace.updateMany({
      where: { tenantId, id: traceId, deletedAt: null },
      data: { deletedAt },
    });
    return res.count > 0;
  }

  async listActiveTraces(tenantId: string): Promise<readonly AiRoutingTraceRecord[]> {
    return this.db.fmgMakeAiRoutingTrace.findMany({ where: { tenantId, deletedAt: null } });
  }

  async listActiveTracesPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly AiRoutingTraceRecord[]; nextCursor: string | null }> {
    const limit = clampLimit(opts?.limit);
    const rows = await this.db.fmgMakeAiRoutingTrace.findMany({
      where: opts?.cursor
        ? { tenantId, deletedAt: null, id: { gt: opts.cursor } }
        : { tenantId, deletedAt: null },
      orderBy: { id: "asc" },
      take: limit + 1,
    });
    return paginateRows(rows, limit, (r) => r.id);
  }
}
