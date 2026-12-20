import { type TelemetrySloRecord, type TelemetrySloRepository } from "./f11-telemetry";
import { type McpToolInvocationRecord, type McpToolInvocationRepository } from "./f12-mcp-server";
import { type CloudEventOutboxRecord, type CloudEventOutboxRepository } from "./f13-cloudevents-bridge";
import {
  type SearchDocumentRecord,
  type SearchHybridRepository,
  type SearchSyncCheckpointRecord,
} from "./f14-hybrid-search";
import { type CiQualitySnapshotRecord, type CiQualitySnapshotRepository } from "./f15-ci-suite";

export interface Batch3PrismaClient {
  readonly fmgMakeTelemetrySloWindowF11: {
    upsert(args: {
      where: { tenantId_traceId: { tenantId: string; traceId: string } };
      create: Omit<TelemetrySloRecord, "id" | "createdAt">;
      update: Partial<Omit<TelemetrySloRecord, "id" | "tenantId" | "traceId" | "createdAt">>;
    }): Promise<TelemetrySloRecord>;
    findMany(args: {
      where: { tenantId: string; serviceName?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<TelemetrySloRecord[]>;
    deleteMany(args: { where: { tenantId: string; traceId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeMcpToolInvocationF12: {
    create(args: {
      data: Omit<McpToolInvocationRecord, "id" | "createdAt" | "updatedAt">;
    }): Promise<McpToolInvocationRecord>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<McpToolInvocationRecord | null>;
    findMany(args: {
      where: { tenantId: string; status?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<McpToolInvocationRecord[]>;
    update(args: {
      where: { id: string };
      data: Partial<Omit<McpToolInvocationRecord, "id" | "tenantId" | "createdAt">>;
    }): Promise<McpToolInvocationRecord>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeCloudEventsOutboxF13: {
    findUnique(args: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }): Promise<CloudEventOutboxRecord | null>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<CloudEventOutboxRecord | null>;
    create(args: {
      data: Omit<CloudEventOutboxRecord, "id" | "createdAt" | "updatedAt">;
    }): Promise<CloudEventOutboxRecord>;
    findMany(args: {
      where: { tenantId: string; status?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<CloudEventOutboxRecord[]>;
    update(args: {
      where: { id: string };
      data: Partial<Omit<CloudEventOutboxRecord, "id" | "tenantId" | "idempotencyKey" | "createdAt">>;
    }): Promise<CloudEventOutboxRecord>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeSearchSyncCheckpointF14: {
    upsert(args: {
      where: { tenantId_indexName: { tenantId: string; indexName: string } };
      create: Omit<SearchSyncCheckpointRecord, "id" | "updatedAt">;
      update: Partial<Omit<SearchSyncCheckpointRecord, "id" | "tenantId" | "indexName">>;
    }): Promise<SearchSyncCheckpointRecord>;
    findUnique(args: {
      where: { tenantId_indexName: { tenantId: string; indexName: string } };
    }): Promise<SearchSyncCheckpointRecord | null>;
    findMany(args: { where: { tenantId: string } }): Promise<SearchSyncCheckpointRecord[]>;
  };
  readonly fmgMakeSearchDocumentF14: {
    upsert(args: {
      where: {
        tenantId_indexName_externalDocId: {
          tenantId: string;
          indexName: string;
          externalDocId: string;
        };
      };
      create: Omit<SearchDocumentRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<Omit<SearchDocumentRecord, "id" | "tenantId" | "indexName" | "externalDocId">>;
    }): Promise<SearchDocumentRecord>;
    findMany(args: { where: { tenantId: string; indexName: string } }): Promise<SearchDocumentRecord[]>;
    deleteMany(args: {
      where: { tenantId: string; indexName: string; externalDocId: string };
    }): Promise<{ count: number }>;
  };
  readonly fmgMakeCiQualitySnapshotF15: {
    create(args: {
      data: Omit<CiQualitySnapshotRecord, "id" | "createdAt">;
    }): Promise<CiQualitySnapshotRecord>;
    findMany(args: {
      where: { tenantId: string; pipelineRef?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<CiQualitySnapshotRecord[]>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
}

export class PrismaTelemetrySloRepository implements TelemetrySloRepository {
  constructor(private readonly db: Batch3PrismaClient) {}

  async upsert(data: Omit<TelemetrySloRecord, "id" | "createdAt">): Promise<TelemetrySloRecord> {
    return this.db.fmgMakeTelemetrySloWindowF11.upsert({
      where: { tenantId_traceId: { tenantId: data.tenantId, traceId: data.traceId } },
      create: data,
      update: {
        serviceName: data.serviceName,
        latencyMs: data.latencyMs,
        isError: data.isError,
        costUsdMicros: data.costUsdMicros,
        sampled: data.sampled,
        samplingReason: data.samplingReason,
        digestHmac: data.digestHmac,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async list(tenantId: string, serviceName?: string, limit = 50): Promise<TelemetrySloRecord[]> {
    return this.db.fmgMakeTelemetrySloWindowF11.findMany({
      where: serviceName ? { tenantId, serviceName } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async deleteByTraceId(tenantId: string, traceId: string): Promise<boolean> {
    const result = await this.db.fmgMakeTelemetrySloWindowF11.deleteMany({
      where: { tenantId, traceId },
    });
    return result.count > 0;
  }
}

export class PrismaMcpToolInvocationRepository implements McpToolInvocationRepository {
  constructor(private readonly db: Batch3PrismaClient) {}

  async create(
    data: Omit<McpToolInvocationRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<McpToolInvocationRecord> {
    return this.db.fmgMakeMcpToolInvocationF12.create({ data });
  }

  async findById(tenantId: string, id: string): Promise<McpToolInvocationRecord | null> {
    return this.db.fmgMakeMcpToolInvocationF12.findFirst({ where: { id, tenantId } });
  }

  async list(tenantId: string, status?: string, limit = 50): Promise<McpToolInvocationRecord[]> {
    return this.db.fmgMakeMcpToolInvocationF12.findMany({
      where: status ? { tenantId, status } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async updateStatus(
    tenantId: string,
    id: string,
    patch: { status: string; approvedBy?: string | null; outputPayloadJson?: string | null }
  ): Promise<McpToolInvocationRecord | null> {
    const existing = await this.findById(tenantId, id);
    if (!existing) {
      return null;
    }
    return this.db.fmgMakeMcpToolInvocationF12.update({
      where: { id: existing.id },
      data: patch,
    });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeMcpToolInvocationF12.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaCloudEventOutboxRepository implements CloudEventOutboxRepository {
  constructor(private readonly db: Batch3PrismaClient) {}

  async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<CloudEventOutboxRecord | null> {
    return this.db.fmgMakeCloudEventsOutboxF13.findUnique({
      where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    });
  }

  async findById(tenantId: string, id: string): Promise<CloudEventOutboxRecord | null> {
    return this.db.fmgMakeCloudEventsOutboxF13.findFirst({ where: { id, tenantId } });
  }

  async create(
    data: Omit<CloudEventOutboxRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<CloudEventOutboxRecord> {
    return this.db.fmgMakeCloudEventsOutboxF13.create({ data });
  }

  async list(tenantId: string, status?: string, limit = 50): Promise<CloudEventOutboxRecord[]> {
    return this.db.fmgMakeCloudEventsOutboxF13.findMany({
      where: status ? { tenantId, status } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async updateTransition(
    tenantId: string,
    id: string,
    patch: { status: string; attempts: number; nextAttemptAt: Date; lastError: string | null }
  ): Promise<CloudEventOutboxRecord | null> {
    const existing = await this.findById(tenantId, id);
    if (!existing) {
      return null;
    }
    return this.db.fmgMakeCloudEventsOutboxF13.update({
      where: { id: existing.id },
      data: patch,
    });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeCloudEventsOutboxF13.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaSearchHybridRepository implements SearchHybridRepository {
  constructor(private readonly db: Batch3PrismaClient) {}

  async upsertDocument(
    data: Omit<SearchDocumentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<SearchDocumentRecord> {
    return this.db.fmgMakeSearchDocumentF14.upsert({
      where: {
        tenantId_indexName_externalDocId: {
          tenantId: data.tenantId,
          indexName: data.indexName,
          externalDocId: data.externalDocId,
        },
      },
      create: data,
      update: {
        title: data.title,
        content: data.content,
        embeddingJson: data.embeddingJson,
        metadataJson: data.metadataJson,
      },
    });
  }

  async listDocuments(tenantId: string, indexName: string): Promise<SearchDocumentRecord[]> {
    return this.db.fmgMakeSearchDocumentF14.findMany({ where: { tenantId, indexName } });
  }

  async deleteDocument(tenantId: string, indexName: string, externalDocId: string): Promise<boolean> {
    const result = await this.db.fmgMakeSearchDocumentF14.deleteMany({
      where: { tenantId, indexName, externalDocId },
    });
    return result.count > 0;
  }

  async upsertCheckpoint(
    data: Omit<SearchSyncCheckpointRecord, "id" | "updatedAt">
  ): Promise<SearchSyncCheckpointRecord> {
    return this.db.fmgMakeSearchSyncCheckpointF14.upsert({
      where: { tenantId_indexName: { tenantId: data.tenantId, indexName: data.indexName } },
      create: data,
      update: {
        cursorToken: data.cursorToken,
        docsIndexed: data.docsIndexed,
        vectorDim: data.vectorDim,
        rrfK: data.rrfK,
        status: data.status,
      },
    });
  }

  async listCheckpoints(tenantId: string): Promise<SearchSyncCheckpointRecord[]> {
    return this.db.fmgMakeSearchSyncCheckpointF14.findMany({ where: { tenantId } });
  }
}

export class PrismaCiQualitySnapshotRepository implements CiQualitySnapshotRepository {
  constructor(private readonly db: Batch3PrismaClient) {}

  async create(data: Omit<CiQualitySnapshotRecord, "id" | "createdAt">): Promise<CiQualitySnapshotRecord> {
    return this.db.fmgMakeCiQualitySnapshotF15.create({ data });
  }

  async list(tenantId: string, pipelineRef?: string, limit = 50): Promise<CiQualitySnapshotRecord[]> {
    return this.db.fmgMakeCiQualitySnapshotF15.findMany({
      where: pipelineRef ? { tenantId, pipelineRef } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeCiQualitySnapshotF15.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}
