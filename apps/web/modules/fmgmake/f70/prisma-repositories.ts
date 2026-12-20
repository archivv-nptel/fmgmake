export interface PipingMathEvalRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly formulaKey: string;
  readonly expression: string;
  readonly pipedTemplate: string;
  readonly renderedText: string;
  readonly numericResult: number | null;
  readonly safeFallbackApplied: boolean;
  readonly guardReason: string | null;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MediaConsentClipRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly clipKey: string;
  readonly mediaType: string;
  readonly fileSizeBytes: number;
  readonly resolutionHeight: number | null;
  readonly compressionProfile: string;
  readonly compressedApplied: boolean;
  readonly consentGranted: boolean;
  readonly encryptedConsentCipher: string;
  readonly encryptedConsentIv: string;
  readonly transcriptStatus: string;
  readonly r24SearchableDigest: string;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface LegalFormLockRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly formKey: string;
  readonly versionNumber: number;
  readonly workflowState: string;
  readonly hotfixFastTrackUsed: boolean;
  readonly r38ComplianceLint: string;
  readonly immutableVersionSha256: string;
  readonly legalSignoffHmac: string;
  readonly schemaPayloadJson: unknown;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AgencySubOrgRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly subOrgSlug: string;
  readonly clientBrandName: string;
  readonly delegatedAdminEmail: string;
  readonly whiteLabelDomain: string;
  readonly rlsPolicyKey: string;
  readonly switchTokenHmac: string;
  readonly active: boolean;
  readonly degraded: boolean;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ResponseQuotaRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly quotaKey: string;
  readonly maxQuota: number;
  readonly currentCount: number;
  readonly waitlistCount: number;
  readonly quotaReached: boolean;
  readonly redirectUrl: string;
  readonly lastActionStatus: string;
  readonly digestSha256: string;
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

export interface Batch14PrismaClientLike {
  readonly fmgMakePipingMathEvalF66: PrismaModelDelegate<PipingMathEvalRecord>;
  readonly fmgMakeMediaConsentClipF67: PrismaModelDelegate<MediaConsentClipRecord>;
  readonly fmgMakeLegalFormLockF68: PrismaModelDelegate<LegalFormLockRecord>;
  readonly fmgMakeAgencySubOrgF69: PrismaModelDelegate<AgencySubOrgRecord>;
  readonly fmgMakeResponseQuotaF70: PrismaModelDelegate<ResponseQuotaRecord>;
}

export interface Batch14Repositories {
  readonly pipingMath: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<PipingMathEvalRecord | null>;
    upsert: (
      tenantId: string,
      formulaKey: string,
      data: Omit<PipingMathEvalRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<PipingMathEvalRecord>;
    listByTenant: (tenantId: string) => Promise<PipingMathEvalRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly mediaConsent: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<MediaConsentClipRecord | null>;
    upsert: (
      tenantId: string,
      clipKey: string,
      data: Omit<MediaConsentClipRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<MediaConsentClipRecord>;
    listByTenant: (tenantId: string) => Promise<MediaConsentClipRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly legalFormLock: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<LegalFormLockRecord | null>;
    findByTenantAndFormKey: (tenantId: string, formKey: string) => Promise<LegalFormLockRecord | null>;
    upsert: (
      tenantId: string,
      formKey: string,
      data: Omit<LegalFormLockRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<LegalFormLockRecord>;
    listByTenant: (tenantId: string) => Promise<LegalFormLockRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly agencySubOrg: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<AgencySubOrgRecord | null>;
    upsert: (
      tenantId: string,
      subOrgSlug: string,
      data: Omit<AgencySubOrgRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<AgencySubOrgRecord>;
    listByTenant: (tenantId: string) => Promise<AgencySubOrgRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
  readonly responseQuota: {
    findByTenantAndId: (tenantId: string, id: string) => Promise<ResponseQuotaRecord | null>;
    findByTenantAndKey: (tenantId: string, quotaKey: string) => Promise<ResponseQuotaRecord | null>;
    upsert: (
      tenantId: string,
      quotaKey: string,
      data: Omit<ResponseQuotaRecord, "id" | "createdAt" | "updatedAt">
    ) => Promise<ResponseQuotaRecord>;
    listByTenant: (tenantId: string) => Promise<ResponseQuotaRecord[]>;
    deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  };
}

export function createBatch14PrismaRepositories(prismaClient: Batch14PrismaClientLike): Batch14Repositories {
  return {
    pipingMath: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakePipingMathEvalF66.findFirst({ where: { tenantId, id } }),
      upsert: async (tenantId, formulaKey, data) => {
        if (prismaClient.fmgMakePipingMathEvalF66.upsert) {
          return prismaClient.fmgMakePipingMathEvalF66.upsert({
            where: { tenantId_formulaKey: { tenantId, formulaKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakePipingMathEvalF66.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakePipingMathEvalF66.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakePipingMathEvalF66.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    mediaConsent: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeMediaConsentClipF67.findFirst({ where: { tenantId, id } }),
      upsert: async (tenantId, clipKey, data) => {
        if (prismaClient.fmgMakeMediaConsentClipF67.upsert) {
          return prismaClient.fmgMakeMediaConsentClipF67.upsert({
            where: { tenantId_clipKey: { tenantId, clipKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeMediaConsentClipF67.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeMediaConsentClipF67.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeMediaConsentClipF67.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    legalFormLock: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeLegalFormLockF68.findFirst({ where: { tenantId, id } }),
      findByTenantAndFormKey: (tenantId, formKey) =>
        prismaClient.fmgMakeLegalFormLockF68.findFirst({ where: { tenantId, formKey } }),
      upsert: async (tenantId, formKey, data) => {
        if (prismaClient.fmgMakeLegalFormLockF68.upsert) {
          return prismaClient.fmgMakeLegalFormLockF68.upsert({
            where: { tenantId_formKey: { tenantId, formKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeLegalFormLockF68.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeLegalFormLockF68.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeLegalFormLockF68.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    agencySubOrg: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeAgencySubOrgF69.findFirst({ where: { tenantId, id } }),
      upsert: async (tenantId, subOrgSlug, data) => {
        if (prismaClient.fmgMakeAgencySubOrgF69.upsert) {
          return prismaClient.fmgMakeAgencySubOrgF69.upsert({
            where: { tenantId_subOrgSlug: { tenantId, subOrgSlug } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeAgencySubOrgF69.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeAgencySubOrgF69.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" } }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeAgencySubOrgF69.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
    responseQuota: {
      findByTenantAndId: (tenantId, id) =>
        prismaClient.fmgMakeResponseQuotaF70.findFirst({ where: { tenantId, id } }),
      findByTenantAndKey: (tenantId, quotaKey) =>
        prismaClient.fmgMakeResponseQuotaF70.findFirst({ where: { tenantId, quotaKey } }),
      upsert: async (tenantId, quotaKey, data) => {
        if (prismaClient.fmgMakeResponseQuotaF70.upsert) {
          return prismaClient.fmgMakeResponseQuotaF70.upsert({
            where: { tenantId_quotaKey: { tenantId, quotaKey } },
            create: { ...data },
            update: { ...data },
          });
        }
        return prismaClient.fmgMakeResponseQuotaF70.create({ data: { ...data } });
      },
      listByTenant: (tenantId) =>
        prismaClient.fmgMakeResponseQuotaF70.findMany({
          where: { tenantId },
          orderBy: { createdAt: "desc" },
        }),
      deleteByTenantAndId: async (tenantId, id) => {
        const res = await prismaClient.fmgMakeResponseQuotaF70.deleteMany({ where: { tenantId, id } });
        return res.count > 0;
      },
    },
  };
}
