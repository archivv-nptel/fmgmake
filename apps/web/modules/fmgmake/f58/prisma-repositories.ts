export interface CustomDomainHubRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly hostname: string;
  readonly brandName: string;
  readonly hidePlatformBranding: boolean;
  readonly cookieName: string;
  readonly dnsVerified: boolean;
  readonly txtVerificationToken: string;
  readonly verificationGuide: string;
  readonly tlsStatus: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AnomalySpikeRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly metricKey: string;
  readonly sampleCount: number;
  readonly baselineMean: number;
  readonly baselineStdDev: number;
  readonly currentScore: number;
  readonly zScore: number;
  readonly zThreshold: number;
  readonly lowVolumeSuppressed: boolean;
  readonly alertTriggered: boolean;
  readonly severity: string;
  readonly r38RootCauseBrief: string;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface VocIngestRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly sourceChannel: string;
  readonly externalId: string;
  readonly normalizedScore100: number;
  readonly canonicalBody: string;
  readonly authorHandle: string;
  readonly schemaDriftAdapted: boolean;
  readonly sourceAttribution: string;
  readonly dedupeDigestSha256: string;
  readonly r38R24EnvelopeJson: unknown;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MatrixDragBlockRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly blockKey: string;
  readonly blockType: string;
  readonly viewportWidth: number;
  readonly renderMode: string;
  readonly wcagLevel: string;
  readonly ariaKeyboardReady: boolean;
  readonly rankingsJson: unknown;
  readonly aggregateJson: unknown;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PaymentDepositHandoffRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly submissionKey: string;
  readonly currency: string;
  readonly amountCents: number;
  readonly depositPercent: number;
  readonly chargeCents: number;
  readonly paymentStatus: string;
  readonly r20SessionId: string;
  readonly handoffSignatureHmac: string;
  readonly partialSaveUrl: string | null;
  readonly pciScopeZero: boolean;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface PrismaModelDelegate<TRecord> {
  create: (args: { data: Record<string, unknown> }) => Promise<TRecord>;
  upsert?: (args: {
    where: Record<string, unknown>;
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }) => Promise<TRecord>;
  findMany: (args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
  }) => Promise<TRecord[]>;
  findFirst: (args: { where: Record<string, unknown> }) => Promise<TRecord | null>;
  deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
}

export interface Batch12PrismaClientLike {
  readonly fmgMakeCustomDomainHubF56: PrismaModelDelegate<CustomDomainHubRecord>;
  readonly fmgMakeAnomalySpikeF57: PrismaModelDelegate<AnomalySpikeRecord>;
  readonly fmgMakeVocIngestRecordF58: PrismaModelDelegate<VocIngestRecord>;
  readonly fmgMakeMatrixDragBlockF59: PrismaModelDelegate<MatrixDragBlockRecord>;
  readonly fmgMakePaymentDepositHandoffF60: PrismaModelDelegate<PaymentDepositHandoffRecord>;
}

export interface Batch12Repositories {
  readonly customDomainHub: {
    upsert: (
      tenantId: string,
      hostname: string,
      data: Omit<CustomDomainHubRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<CustomDomainHubRecord>;
    listByTenant: (tenantId: string) => Promise<CustomDomainHubRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<CustomDomainHubRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly anomalySpike: {
    create: (data: Omit<AnomalySpikeRecord, "id" | "createdAt" | "updatedAt">) => Promise<AnomalySpikeRecord>;
    listByTenant: (tenantId: string) => Promise<AnomalySpikeRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<AnomalySpikeRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly vocIngest: {
    upsert: (
      tenantId: string,
      sourceChannel: string,
      externalId: string,
      data: Omit<VocIngestRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<VocIngestRecord>;
    listByTenant: (tenantId: string) => Promise<VocIngestRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<VocIngestRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly matrixDragBlock: {
    upsert: (
      tenantId: string,
      blockKey: string,
      data: Omit<MatrixDragBlockRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<MatrixDragBlockRecord>;
    listByTenant: (tenantId: string) => Promise<MatrixDragBlockRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<MatrixDragBlockRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly paymentDeposit: {
    upsert: (
      tenantId: string,
      submissionKey: string,
      data: Omit<PaymentDepositHandoffRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<PaymentDepositHandoffRecord>;
    listByTenant: (tenantId: string) => Promise<PaymentDepositHandoffRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<PaymentDepositHandoffRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
}

export function createBatch12PrismaRepositories(prismaClient: Batch12PrismaClientLike): Batch12Repositories {
  return {
    customDomainHub: {
      upsert: async (tenantId, hostname, data) => {
        if (prismaClient.fmgMakeCustomDomainHubF56.upsert) {
          return prismaClient.fmgMakeCustomDomainHubF56.upsert({
            where: { tenantId_hostname: { tenantId, hostname } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeCustomDomainHubF56.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeCustomDomainHubF56.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeCustomDomainHubF56.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeCustomDomainHubF56.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    anomalySpike: {
      create: (data) => prismaClient.fmgMakeAnomalySpikeF57.create({ data: { ...data } }),
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeAnomalySpikeF57.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeAnomalySpikeF57.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeAnomalySpikeF57.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    vocIngest: {
      upsert: async (tenantId, sourceChannel, externalId, data) => {
        if (prismaClient.fmgMakeVocIngestRecordF58.upsert) {
          return prismaClient.fmgMakeVocIngestRecordF58.upsert({
            where: { tenantId_sourceChannel_externalId: { tenantId, sourceChannel, externalId } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeVocIngestRecordF58.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeVocIngestRecordF58.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeVocIngestRecordF58.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeVocIngestRecordF58.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    matrixDragBlock: {
      upsert: async (tenantId, blockKey, data) => {
        if (prismaClient.fmgMakeMatrixDragBlockF59.upsert) {
          return prismaClient.fmgMakeMatrixDragBlockF59.upsert({
            where: { tenantId_blockKey: { tenantId, blockKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeMatrixDragBlockF59.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeMatrixDragBlockF59.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeMatrixDragBlockF59.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeMatrixDragBlockF59.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    paymentDeposit: {
      upsert: async (tenantId, submissionKey, data) => {
        if (prismaClient.fmgMakePaymentDepositHandoffF60.upsert) {
          return prismaClient.fmgMakePaymentDepositHandoffF60.upsert({
            where: { tenantId_submissionKey: { tenantId, submissionKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakePaymentDepositHandoffF60.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakePaymentDepositHandoffF60.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakePaymentDepositHandoffF60.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakePaymentDepositHandoffF60.deleteMany({
          where: { tenantId, id },
        });
        return res.count > 0;
      },
    },
  };
}
