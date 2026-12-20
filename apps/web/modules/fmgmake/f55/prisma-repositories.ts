export interface VanWestendorpRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly studyKey: string;
  readonly currency: string;
  readonly sampleSize: number;
  readonly opp: number;
  readonly idp: number;
  readonly pmc: number;
  readonly pme: number;
  readonly optimalBandMin: number;
  readonly optimalBandMax: number;
  readonly r38Summary: string;
  readonly responsesJson: unknown;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PmfCohortRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly cohortKey: string;
  readonly productArea: string;
  readonly sampleSize: number;
  readonly veryDisappointed: number;
  readonly somewhatDisappointed: number;
  readonly notDisappointed: number;
  readonly noLongerUse: number;
  readonly pmfPercent: number;
  readonly meetsBenchmark: boolean;
  readonly samplingSeedHash: string;
  readonly r38SegmentInsight: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ProgressiveProfileRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly answeredQuestionIds: unknown;
  readonly traitsJson: unknown;
  readonly nextQuestionId: string | null;
  readonly profileFillPercent: number;
  readonly consentGranted: boolean;
  readonly consentVersion: string;
  readonly consentPurpose: string;
  readonly r26SyncDigest: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ChurnSaveOfferRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly subscriptionId: string;
  readonly cancelReason: string;
  readonly offerCode: string;
  readonly offerEligible: boolean;
  readonly abuseGuardTriggered: boolean;
  readonly accepted: boolean;
  readonly r20ActionStatus: string;
  readonly auditSealHmac: string;
  readonly r38ReasonSummary: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PiiScrubRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly responseKey: string;
  readonly scrubbedText: string;
  readonly redactionCount: number;
  readonly redactedTypesJson: unknown;
  readonly encryptedVaultCipher: string;
  readonly encryptedVaultIv: string;
  readonly scrubDigestSha256: string;
  readonly reversibleEnabled: boolean;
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

export interface Batch11PrismaClientLike {
  readonly fmgMakeVanWestendorpLabF51: PrismaModelDelegate<VanWestendorpRecord>;
  readonly fmgMakePmfCohortF52: PrismaModelDelegate<PmfCohortRecord>;
  readonly fmgMakeProgressiveProfileF53: PrismaModelDelegate<ProgressiveProfileRecord>;
  readonly fmgMakeChurnSaveOfferF54: PrismaModelDelegate<ChurnSaveOfferRecord>;
  readonly fmgMakePiiScrubRecordF55: PrismaModelDelegate<PiiScrubRecord>;
}

export interface Batch11Repositories {
  readonly vanWestendorp: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<VanWestendorpRecord | null>;
    upsert: (
      tenantId: string,
      studyKey: string,
      data: Omit<VanWestendorpRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<VanWestendorpRecord>;
    listByTenant: (tenantId: string) => Promise<VanWestendorpRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly pmfCohort: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<PmfCohortRecord | null>;
    upsert: (
      tenantId: string,
      cohortKey: string,
      data: Omit<PmfCohortRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<PmfCohortRecord>;
    listByTenant: (tenantId: string) => Promise<PmfCohortRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly progressiveProfile: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<ProgressiveProfileRecord | null>;
    findByTenantAndUser: (tenantId: string, userId: string) => Promise<ProgressiveProfileRecord | null>;
    upsert: (
      tenantId: string,
      userId: string,
      data: Omit<ProgressiveProfileRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ProgressiveProfileRecord>;
    listByTenant: (tenantId: string) => Promise<ProgressiveProfileRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly churnSaveOffer: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<ChurnSaveOfferRecord | null>;
    findRecentEligibleBySubscription: (
      tenantId: string,
      subscriptionId: string,
      since: Date
    ) => Promise<ChurnSaveOfferRecord | null>;
    create: (
      data: Omit<ChurnSaveOfferRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ChurnSaveOfferRecord>;
    listByTenant: (tenantId: string) => Promise<ChurnSaveOfferRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly piiScrub: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<PiiScrubRecord | null>;
    findByTenantAndKey: (tenantId: string, responseKey: string) => Promise<PiiScrubRecord | null>;
    upsert: (
      tenantId: string,
      responseKey: string,
      data: Omit<PiiScrubRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<PiiScrubRecord>;
    listByTenant: (tenantId: string) => Promise<PiiScrubRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
}

export function createBatch11PrismaRepositories(prismaClient: Batch11PrismaClientLike): Batch11Repositories {
  return {
    vanWestendorp: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeVanWestendorpLabF51.findFirst({ where: { tenantId, id } }),
      upsert: async (tenantId, studyKey, data) => {
        if (prismaClient.fmgMakeVanWestendorpLabF51.upsert) {
          return prismaClient.fmgMakeVanWestendorpLabF51.upsert({
            where: { tenantId_studyKey: { tenantId, studyKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeVanWestendorpLabF51.create({
          data: { ...data },
        });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeVanWestendorpLabF51.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeVanWestendorpLabF51.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    pmfCohort: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakePmfCohortF52.findFirst({ where: { tenantId, id } }),
      upsert: async (tenantId, cohortKey, data) => {
        if (prismaClient.fmgMakePmfCohortF52.upsert) {
          return prismaClient.fmgMakePmfCohortF52.upsert({
            where: { tenantId_cohortKey: { tenantId, cohortKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakePmfCohortF52.create({
          data: { ...data },
        });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakePmfCohortF52.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakePmfCohortF52.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    progressiveProfile: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeProgressiveProfileF53.findFirst({ where: { tenantId, id } }),
      findByTenantAndUser: (tenantId, userId) =>
        prismaClient.fmgMakeProgressiveProfileF53.findFirst({ where: { tenantId, userId } }),
      upsert: async (tenantId, userId, data) => {
        if (prismaClient.fmgMakeProgressiveProfileF53.upsert) {
          return prismaClient.fmgMakeProgressiveProfileF53.upsert({
            where: { tenantId_userId: { tenantId, userId } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeProgressiveProfileF53.create({
          data: { ...data },
        });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeProgressiveProfileF53.findMany({
          where: { tenantId },
          orderBy: { updatedAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeProgressiveProfileF53.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    churnSaveOffer: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeChurnSaveOfferF54.findFirst({ where: { tenantId, id } }),
      findRecentEligibleBySubscription: (tenantId, subscriptionId, since) =>
        prismaClient.fmgMakeChurnSaveOfferF54.findFirst({
          where: {
            tenantId,
            subscriptionId,
            offerEligible: true,
            createdAt: { gte: since },
          },
        }),
      create: (data) =>
        prismaClient.fmgMakeChurnSaveOfferF54.create({
          data: { ...data },
        }),
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeChurnSaveOfferF54.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeChurnSaveOfferF54.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    piiScrub: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakePiiScrubRecordF55.findFirst({ where: { tenantId, id } }),
      findByTenantAndKey: (tenantId, responseKey) =>
        prismaClient.fmgMakePiiScrubRecordF55.findFirst({ where: { tenantId, responseKey } }),
      upsert: async (tenantId, responseKey, data) => {
        if (prismaClient.fmgMakePiiScrubRecordF55.upsert) {
          return prismaClient.fmgMakePiiScrubRecordF55.upsert({
            where: { tenantId_responseKey: { tenantId, responseKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakePiiScrubRecordF55.create({
          data: { ...data },
        });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakePiiScrubRecordF55.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakePiiScrubRecordF55.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
  };
}
