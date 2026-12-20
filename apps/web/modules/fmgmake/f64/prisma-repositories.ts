export interface ReviewNudgeRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly campaignKey: string;
  readonly targetPlatform: string;
  readonly deepLinkUrl: string;
  readonly promptCopy: string;
  readonly ftcNonGatedCompliant: boolean;
  readonly neutralWordingPassed: boolean;
  readonly trackingSigHmac: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface LongitudinalDiffRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly patientKey: string;
  readonly instrument: string;
  readonly baselineScore: number;
  readonly day30Score: number | null;
  readonly day90Score: number | null;
  readonly day30Delta: number | null;
  readonly day90Delta: number | null;
  readonly dropoutDetected: boolean;
  readonly r25ReminderScheduled: boolean;
  readonly encryptedNotesCipher: string;
  readonly encryptedNotesIv: string;
  readonly hipaaBaaEnforced: boolean;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ExperimentStratifiedRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly experimentKey: string;
  readonly samplingMode: string;
  readonly targetQuotaPerArm: number;
  readonly armCountsJson: unknown;
  readonly maxSkewPercent: number;
  readonly withinSkewBudget: boolean;
  readonly allocationHash: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ClosedLoopSlaRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly respondentId: string;
  readonly r21TicketId: string;
  readonly assigneeId: string;
  readonly ticketStatus: string;
  readonly slaHours: number;
  readonly resurveyAllowed: boolean;
  readonly loopSpamBlocked: boolean;
  readonly r38DraftReply: string;
  readonly auditDigestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface SurveyGitopsSpecRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly surveySlug: string;
  readonly schemaVersion: string;
  readonly migrationVersion: string | null;
  readonly breakingChangeDetected: boolean;
  readonly diffSummaryJson: unknown;
  readonly canonicalSchemaJson: unknown;
  readonly gitAuditSha256: string;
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

export interface Batch13PrismaClientLike {
  readonly fmgMakeReviewNudgeF61: PrismaModelDelegate<ReviewNudgeRecord>;
  readonly fmgMakeLongitudinalDiffF62: PrismaModelDelegate<LongitudinalDiffRecord>;
  readonly fmgMakeExperimentStratifiedF63: PrismaModelDelegate<ExperimentStratifiedRecord>;
  readonly fmgMakeClosedLoopSlaF64: PrismaModelDelegate<ClosedLoopSlaRecord>;
  readonly fmgMakeSurveyGitopsSpecF65: PrismaModelDelegate<SurveyGitopsSpecRecord>;
}

export interface Batch13Repositories {
  readonly reviewNudge: {
    upsert: (
      tenantId: string,
      campaignKey: string,
      data: Omit<ReviewNudgeRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ReviewNudgeRecord>;
    listByTenant: (tenantId: string) => Promise<ReviewNudgeRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<ReviewNudgeRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly longitudinalDiff: {
    upsert: (
      tenantId: string,
      patientKey: string,
      instrument: string,
      data: Omit<LongitudinalDiffRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<LongitudinalDiffRecord>;
    listByTenant: (tenantId: string) => Promise<LongitudinalDiffRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<LongitudinalDiffRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly experimentStratified: {
    upsert: (
      tenantId: string,
      experimentKey: string,
      data: Omit<ExperimentStratifiedRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ExperimentStratifiedRecord>;
    listByTenant: (tenantId: string) => Promise<ExperimentStratifiedRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<ExperimentStratifiedRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly closedLoopSla: {
    findRecentResurveyByRespondent: (
      tenantId: string,
      respondentId: string,
      since: Date
    ) => Promise<ClosedLoopSlaRecord | null>;
    create: (
      data: Omit<ClosedLoopSlaRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ClosedLoopSlaRecord>;
    listByTenant: (tenantId: string) => Promise<ClosedLoopSlaRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<ClosedLoopSlaRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly surveyGitops: {
    upsert: (
      tenantId: string,
      surveySlug: string,
      schemaVersion: string,
      data: Omit<SurveyGitopsSpecRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<SurveyGitopsSpecRecord>;
    listByTenant: (tenantId: string) => Promise<SurveyGitopsSpecRecord[]>;
    findByTenantAndId: (tenantId: string, id: string) => Promise<SurveyGitopsSpecRecord | null>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
}

export function createBatch13PrismaRepositories(prismaClient: Batch13PrismaClientLike): Batch13Repositories {
  return {
    reviewNudge: {
      upsert: async (tenantId, campaignKey, data) => {
        if (prismaClient.fmgMakeReviewNudgeF61.upsert) {
          return prismaClient.fmgMakeReviewNudgeF61.upsert({
            where: { tenantId_campaignKey: { tenantId, campaignKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeReviewNudgeF61.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeReviewNudgeF61.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" } }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeReviewNudgeF61.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeReviewNudgeF61.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    longitudinalDiff: {
      upsert: async (tenantId, patientKey, instrument, data) => {
        if (prismaClient.fmgMakeLongitudinalDiffF62.upsert) {
          return prismaClient.fmgMakeLongitudinalDiffF62.upsert({
            where: { tenantId_patientKey_instrument: { tenantId, patientKey, instrument } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeLongitudinalDiffF62.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeLongitudinalDiffF62.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeLongitudinalDiffF62.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeLongitudinalDiffF62.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    experimentStratified: {
      upsert: async (tenantId, experimentKey, data) => {
        if (prismaClient.fmgMakeExperimentStratifiedF63.upsert) {
          return prismaClient.fmgMakeExperimentStratifiedF63.upsert({
            where: { tenantId_experimentKey: { tenantId, experimentKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeExperimentStratifiedF63.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeExperimentStratifiedF63.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeExperimentStratifiedF63.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeExperimentStratifiedF63.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    closedLoopSla: {
      findRecentResurveyByRespondent: (tenantId, respondentId, since) =>
        prismaClient.fmgMakeClosedLoopSlaF64.findFirst({
          where: {
            tenantId,
            respondentId,
            resurveyAllowed: true,
            createdAt: { gte: since },
          },
        }),
      create: (data) => prismaClient.fmgMakeClosedLoopSlaF64.create({ data: { ...data } }),
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeClosedLoopSlaF64.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeClosedLoopSlaF64.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeClosedLoopSlaF64.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    surveyGitops: {
      upsert: async (tenantId, surveySlug, schemaVersion, data) => {
        if (prismaClient.fmgMakeSurveyGitopsSpecF65.upsert) {
          return prismaClient.fmgMakeSurveyGitopsSpecF65.upsert({
            where: { tenantId_surveySlug_schemaVersion: { tenantId, surveySlug, schemaVersion } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeSurveyGitopsSpecF65.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeSurveyGitopsSpecF65.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeSurveyGitopsSpecF65.findFirst({ where: { tenantId, id } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeSurveyGitopsSpecF65.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
  };
}
