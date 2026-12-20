export interface FatigueWindowRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly respondentKey: string;
  readonly optedOut: boolean;
  readonly coldStartApplied: boolean;
  readonly cooldownHours: number;
  readonly optimalSendHourUtc: number;
  readonly fatigueScore: number;
  readonly eligibleToSend: boolean;
  readonly decisionReason: string;
  readonly auditDigestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MobileSdkReleaseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly releaseKey: string;
  readonly platform: string;
  readonly sdkVersion: string;
  readonly bundleSizeKb: number;
  readonly crashFreeRate: number;
  readonly offlineQueueEnabled: boolean;
  readonly budgetPassed: boolean;
  readonly releaseSignatureHmac: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UnifiedXmSyncRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly syncKey: string;
  readonly pillar: string;
  readonly eventType: string;
  readonly targetsJson: unknown;
  readonly syncMode: string;
  readonly hipaaEnforced: boolean;
  readonly rebacVerified: boolean;
  readonly spineSignatureHmac: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface OpenWeightModelRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly profileKey: string;
  readonly tier: string;
  readonly modelId: string;
  readonly weightLicense: string;
  readonly licenseAudited: boolean;
  readonly estCostPer100kUsd: number;
  readonly manifestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AutonomousNlRunRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly runKey: string;
  readonly nlBrief: string;
  readonly toolsJson: unknown;
  readonly status: string;
  readonly hitlApproved: boolean;
  readonly guardrailsJson: unknown;
  readonly executionHmac: string;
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

export interface Batch16PrismaClientLike {
  readonly fmgMakeFatigueWindowF76: PrismaModelDelegate<FatigueWindowRecord>;
  readonly fmgMakeMobileSdkReleaseF77: PrismaModelDelegate<MobileSdkReleaseRecord>;
  readonly fmgMakeUnifiedXmSyncF78: PrismaModelDelegate<UnifiedXmSyncRecord>;
  readonly fmgMakeOpenWeightModelF79: PrismaModelDelegate<OpenWeightModelRecord>;
  readonly fmgMakeAutonomousNlRunF80: PrismaModelDelegate<AutonomousNlRunRecord>;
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

export interface Batch16Repositories {
  readonly fatigueWindow: TenantRepository<FatigueWindowRecord>;
  readonly mobileSdkRelease: TenantRepository<MobileSdkReleaseRecord>;
  readonly unifiedXmSync: TenantRepository<UnifiedXmSyncRecord>;
  readonly openWeightModel: TenantRepository<OpenWeightModelRecord>;
  readonly autonomousNlRun: TenantRepository<AutonomousNlRunRecord>;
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
      }
      return delegate.findFirst({ where: { tenantId, id } });
    },
    deleteByTenantAndId: async (tenantId, id) => {
      const res = await delegate.deleteMany({ where: { tenantId, id } });
      return res.count > 0;
    },
  };
}

export function createBatch16PrismaRepositories(prismaClient: Batch16PrismaClientLike): Batch16Repositories {
  return {
    fatigueWindow: buildTenantRepo(
      prismaClient.fmgMakeFatigueWindowF76,
      "tenantId_respondentKey",
      "respondentKey"
    ),
    mobileSdkRelease: buildTenantRepo(
      prismaClient.fmgMakeMobileSdkReleaseF77,
      "tenantId_releaseKey",
      "releaseKey"
    ),
    unifiedXmSync: buildTenantRepo(prismaClient.fmgMakeUnifiedXmSyncF78, "tenantId_syncKey", "syncKey"),
    openWeightModel: buildTenantRepo(
      prismaClient.fmgMakeOpenWeightModelF79,
      "tenantId_profileKey",
      "profileKey"
    ),
    autonomousNlRun: buildTenantRepo(prismaClient.fmgMakeAutonomousNlRunF80, "tenantId_runKey", "runKey"),
  };
}
