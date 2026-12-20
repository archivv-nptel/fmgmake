export interface TranslationQaRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly surveyLocaleKey: string;
  readonly sourceLocale: string;
  readonly targetLocale: string;
  readonly semanticParityScore: number;
  readonly parityPassed: boolean;
  readonly likertScaleDriftDetected: boolean;
  readonly glossaryTermsJson: unknown;
  readonly localePinnedSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TrustBoardRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly boardSlug: string;
  readonly title: string;
  readonly publishedItemsJson: unknown;
  readonly piiRedactionCount: number;
  readonly manualApprovalPassed: boolean;
  readonly zeroPiiVerified: boolean;
  readonly boardDigestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface QrSpikeBufferRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly eventKey: string;
  readonly batchSize: number;
  readonly queueLagMs: number;
  readonly ingestMode: string;
  readonly droppedCount: number;
  readonly retryScheduleMsJson: unknown;
  readonly asyncReceiptHmac: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AirGapBundleRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly bundleKey: string;
  readonly helmChartVersion: string;
  readonly localR38Endpoint: string;
  readonly zeroExternalEgress: boolean;
  readonly offlineLicenseValid: boolean;
  readonly licenseSignatureHmac: string;
  readonly manifestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DsarErasureRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly requestKey: string;
  readonly regulation: string;
  readonly respondentHashSha256: string;
  readonly purgedTablesJson: unknown;
  readonly purgedRecordCount: number;
  readonly kAnonStatsPreserved: boolean;
  readonly erasureCertHmac: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PaginationOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface PaginatedResult<TRecord> {
  readonly items: readonly TRecord[];
  readonly nextCursor: string | null;
}

interface PrismaModelDelegate<TRecord> {
  create: (args: { data: Record<string, unknown> }) => Promise<TRecord>;
  upsert?: (args: {
    where: Record<string, unknown>;
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }) => Promise<TRecord>;
  updateMany?: (args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }) => Promise<{ count: number }>;
  findMany: (args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
    skip?: number;
    cursor?: { id: string };
  }) => Promise<TRecord[]>;
  findFirst: (args: { where: Record<string, unknown> }) => Promise<TRecord | null>;
  deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
}

export interface Batch15PrismaClientLike {
  readonly fmgMakeTranslationQaF71: PrismaModelDelegate<TranslationQaRecord>;
  readonly fmgMakeTrustBoardF72: PrismaModelDelegate<TrustBoardRecord>;
  readonly fmgMakeQrSpikeBufferF73: PrismaModelDelegate<QrSpikeBufferRecord>;
  readonly fmgMakeAirGapBundleF74: PrismaModelDelegate<AirGapBundleRecord>;
  readonly fmgMakeDsarErasureF75: PrismaModelDelegate<DsarErasureRecord>;
}

export interface TenantRepository<TRecord extends { readonly id: string }> {
  readonly upsert: (
    tenantId: string,
    uniqueKey: string,
    data: Omit<TRecord, "id" | "createdAt" | "updatedAt">
  ) => Promise<TRecord>;
  readonly listByTenant: (
    tenantId: string,
    pagination?: PaginationOptions
  ) => Promise<PaginatedResult<TRecord>>;
  readonly findByTenantAndId: (tenantId: string, id: string) => Promise<TRecord | null>;
  readonly updateByTenantAndId: (
    tenantId: string,
    id: string,
    data: Partial<Omit<TRecord, "id" | "tenantId" | "createdAt" | "updatedAt">>
  ) => Promise<TRecord | null>;
  readonly deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
}

export interface Batch15Repositories {
  readonly translationQa: TenantRepository<TranslationQaRecord>;
  readonly trustBoard: TenantRepository<TrustBoardRecord>;
  readonly qrSpikeBuffer: TenantRepository<QrSpikeBufferRecord>;
  readonly airGapBundle: TenantRepository<AirGapBundleRecord>;
  readonly dsarErasure: TenantRepository<DsarErasureRecord>;
}

function buildTenantRepo<TRecord extends { readonly id: string }>(
  delegate: PrismaModelDelegate<TRecord>,
  compoundKeyName: string,
  uniqueFieldName: string
): TenantRepository<TRecord> {
  return {
    upsert: async (tenantId, uniqueKey, data) => {
      if (delegate.upsert) {
        return delegate.upsert({
          where: { [compoundKeyName]: { tenantId, [uniqueFieldName]: uniqueKey } },
          create: { ...data },
          update: { ...data },
        });
      }
      return delegate.create({ data: { ...data } });
    },
    listByTenant: async (tenantId, pagination) => {
      const limit = Math.min(100, Math.max(1, pagination?.limit ?? 25));
      const rows = await delegate.findMany({
        where: { tenantId },
        orderBy: { createdAt: "desc" },
        take: limit + 1,
        ...(pagination?.cursor ? { cursor: { id: pagination.cursor }, skip: 1 } : {}),
      });
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      return {
        items,
        nextCursor: hasMore ? items[items.length - 1].id : null,
      };
    },
    findByTenantAndId: (tenantId, id) => delegate.findFirst({ where: { tenantId, id } }),
    updateByTenantAndId: async (tenantId, id, data) => {
      if (delegate.updateMany) {
        const res = await delegate.updateMany({ where: { tenantId, id }, data: { ...data } });
        if (res.count === 0) return null;
        return delegate.findFirst({ where: { tenantId, id } });
      }
      return delegate.findFirst({ where: { tenantId, id } });
    },
    deleteByTenantAndId: async (tenantId, id) => {
      const res = await delegate.deleteMany({ where: { tenantId, id } });
      return res.count > 0;
    },
  };
}

export function createBatch15PrismaRepositories(prismaClient: Batch15PrismaClientLike): Batch15Repositories {
  return {
    translationQa: buildTenantRepo(
      prismaClient.fmgMakeTranslationQaF71,
      "tenantId_surveyLocaleKey",
      "surveyLocaleKey"
    ),
    trustBoard: buildTenantRepo(prismaClient.fmgMakeTrustBoardF72, "tenantId_boardSlug", "boardSlug"),
    qrSpikeBuffer: buildTenantRepo(prismaClient.fmgMakeQrSpikeBufferF73, "tenantId_eventKey", "eventKey"),
    airGapBundle: buildTenantRepo(prismaClient.fmgMakeAirGapBundleF74, "tenantId_bundleKey", "bundleKey"),
    dsarErasure: buildTenantRepo(prismaClient.fmgMakeDsarErasureF75, "tenantId_requestKey", "requestKey"),
  };
}
