export interface F26CommsDeliveryRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly direction: string;
  readonly senderDomain: string;
  readonly recipientEmail: string;
  readonly subject: string;
  readonly dkimSignatureHex: string;
  readonly mtaStsPolicyMode: string;
  readonly replyCorrelationId: string;
  readonly encryptedPayloadB64: string;
  readonly enqueueLatencyMs: number;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F27EnterpriseScimRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol: string;
  readonly scimGroupId: string;
  readonly rebacObjectRef: string;
  readonly rebacRelation: string;
  readonly subjectExternalId: string;
  readonly assertionDigestHex: string;
  readonly auditPrevHashHex: string;
  readonly auditEntryHashHex: string;
  readonly propagationMs: number;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F28GraphEntityNeighbor {
  readonly targetEntityKey: string;
  readonly relation: string;
  readonly weight: number;
}

export interface F28GraphSyncEntityRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly sourceDocumentId: string;
  readonly entityKey: string;
  readonly entityType: string;
  readonly neighborsJson: readonly F28GraphEntityNeighbor[];
  readonly hopDepth: number;
  readonly retrievalMode: string;
  readonly queryLatencyMs: number;
  readonly contextDigestHex: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F29AudioMediaSessionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly mode: string;
  readonly languageCode: string;
  readonly voiceProfile: string;
  readonly codec: string;
  readonly vadEndpointMs: number;
  readonly ttfaLatencyMs: number;
  readonly chunkCount: number;
  readonly commandIntent: string | null;
  readonly streamChecksumHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F30OcrBoundingBox {
  readonly page: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly confidence: number;
}

export interface F30OcrExtractionJobRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly attachmentName: string;
  readonly mimeType: string;
  readonly payloadBytes: number;
  readonly pageCount: number;
  readonly ocrEngineTier: string;
  readonly confidenceScore: number;
  readonly boxesJson: readonly F30OcrBoundingBox[];
  readonly markdownTable: string;
  readonly perPageLatencyMs: number;
  readonly contentHashHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F26CommsDeliveryRepository {
  create(data: Omit<F26CommsDeliveryRecord, "id" | "createdAt">): Promise<F26CommsDeliveryRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F26CommsDeliveryRecord[]>;
  findByCorrelationId(tenantId: string, correlationId: string): Promise<F26CommsDeliveryRecord | null>;
}

export interface F27EnterpriseScimRepository {
  create(data: Omit<F27EnterpriseScimRecord, "id" | "createdAt">): Promise<F27EnterpriseScimRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F27EnterpriseScimRecord[]>;
  findLatestByTenant(tenantId: string): Promise<F27EnterpriseScimRecord | null>;
}

export interface F28GraphSyncEntityRepository {
  create(data: Omit<F28GraphSyncEntityRecord, "id" | "createdAt">): Promise<F28GraphSyncEntityRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F28GraphSyncEntityRecord[]>;
}

export interface F29AudioMediaSessionRepository {
  create(data: Omit<F29AudioMediaSessionRecord, "id" | "createdAt">): Promise<F29AudioMediaSessionRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F29AudioMediaSessionRecord[]>;
}

export interface F30OcrExtractionJobRepository {
  create(data: Omit<F30OcrExtractionJobRecord, "id" | "createdAt">): Promise<F30OcrExtractionJobRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F30OcrExtractionJobRecord[]>;
}

export interface Batch6PrismaClientLike {
  readonly fmgMakeCommsDeliveryLogF26: {
    create(args: { data: Omit<F26CommsDeliveryRecord, "id" | "createdAt"> }): Promise<F26CommsDeliveryRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F26CommsDeliveryRecord[]>;
    findFirst(args: {
      where: { tenantId: string; replyCorrelationId: string };
      orderBy: { createdAt: "desc" };
    }): Promise<F26CommsDeliveryRecord | null>;
  };
  readonly fmgMakeEnterpriseScimSyncF27: {
    create(args: {
      data: Omit<F27EnterpriseScimRecord, "id" | "createdAt">;
    }): Promise<F27EnterpriseScimRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F27EnterpriseScimRecord[]>;
    findFirst(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
    }): Promise<F27EnterpriseScimRecord | null>;
  };
  readonly fmgMakeGraphSyncEntityF28: {
    create(args: {
      data: Omit<F28GraphSyncEntityRecord, "id" | "createdAt">;
    }): Promise<F28GraphSyncEntityRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F28GraphSyncEntityRecord[]>;
  };
  readonly fmgMakeAudioMediaSessionF29: {
    create(args: {
      data: Omit<F29AudioMediaSessionRecord, "id" | "createdAt">;
    }): Promise<F29AudioMediaSessionRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F29AudioMediaSessionRecord[]>;
  };
  readonly fmgMakeOcrExtractionJobF30: {
    create(args: {
      data: Omit<F30OcrExtractionJobRecord, "id" | "createdAt">;
    }): Promise<F30OcrExtractionJobRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F30OcrExtractionJobRecord[]>;
  };
}

export class PrismaF26CommsDeliveryRepository implements F26CommsDeliveryRepository {
  public constructor(private readonly db: Batch6PrismaClientLike) {}

  public create(data: Omit<F26CommsDeliveryRecord, "id" | "createdAt">): Promise<F26CommsDeliveryRecord> {
    return this.db.fmgMakeCommsDeliveryLogF26.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F26CommsDeliveryRecord[]> {
    return this.db.fmgMakeCommsDeliveryLogF26.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findByCorrelationId(
    tenantId: string,
    correlationId: string
  ): Promise<F26CommsDeliveryRecord | null> {
    return this.db.fmgMakeCommsDeliveryLogF26.findFirst({
      where: { tenantId, replyCorrelationId: correlationId },
      orderBy: { createdAt: "desc" },
    });
  }
}

export class PrismaF27EnterpriseScimRepository implements F27EnterpriseScimRepository {
  public constructor(private readonly db: Batch6PrismaClientLike) {}

  public create(data: Omit<F27EnterpriseScimRecord, "id" | "createdAt">): Promise<F27EnterpriseScimRecord> {
    return this.db.fmgMakeEnterpriseScimSyncF27.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F27EnterpriseScimRecord[]> {
    return this.db.fmgMakeEnterpriseScimSyncF27.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findLatestByTenant(tenantId: string): Promise<F27EnterpriseScimRecord | null> {
    return this.db.fmgMakeEnterpriseScimSyncF27.findFirst({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
    });
  }
}

export class PrismaF28GraphSyncEntityRepository implements F28GraphSyncEntityRepository {
  public constructor(private readonly db: Batch6PrismaClientLike) {}

  public create(data: Omit<F28GraphSyncEntityRecord, "id" | "createdAt">): Promise<F28GraphSyncEntityRecord> {
    return this.db.fmgMakeGraphSyncEntityF28.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F28GraphSyncEntityRecord[]> {
    return this.db.fmgMakeGraphSyncEntityF28.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF29AudioMediaSessionRepository implements F29AudioMediaSessionRepository {
  public constructor(private readonly db: Batch6PrismaClientLike) {}

  public create(
    data: Omit<F29AudioMediaSessionRecord, "id" | "createdAt">
  ): Promise<F29AudioMediaSessionRecord> {
    return this.db.fmgMakeAudioMediaSessionF29.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F29AudioMediaSessionRecord[]> {
    return this.db.fmgMakeAudioMediaSessionF29.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF30OcrExtractionJobRepository implements F30OcrExtractionJobRepository {
  public constructor(private readonly db: Batch6PrismaClientLike) {}

  public create(
    data: Omit<F30OcrExtractionJobRecord, "id" | "createdAt">
  ): Promise<F30OcrExtractionJobRecord> {
    return this.db.fmgMakeOcrExtractionJobF30.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F30OcrExtractionJobRecord[]> {
    return this.db.fmgMakeOcrExtractionJobF30.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export interface Batch6Repositories {
  readonly f26: F26CommsDeliveryRepository;
  readonly f27: F27EnterpriseScimRepository;
  readonly f28: F28GraphSyncEntityRepository;
  readonly f29: F29AudioMediaSessionRepository;
  readonly f30: F30OcrExtractionJobRepository;
}

export function createBatch6PrismaRepositories(db: Batch6PrismaClientLike): Batch6Repositories {
  return {
    f26: new PrismaF26CommsDeliveryRepository(db),
    f27: new PrismaF27EnterpriseScimRepository(db),
    f28: new PrismaF28GraphSyncEntityRepository(db),
    f29: new PrismaF29AudioMediaSessionRepository(db),
    f30: new PrismaF30OcrExtractionJobRepository(db),
  };
}
