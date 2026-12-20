import { type ApiKeyGrantRecord, type ApiKeyGrantRepository } from "./f16-sdk-grants";
import { type StoragePartitionRecord, type StoragePartitionRepository } from "./f17-storage-partition";
import { type SecurityAuditLedgerRecord, type SecurityAuditLedgerRepository } from "./f18-e2ee-vault";
import { type OnboardingProgressRecord, type OnboardingProgressRepository } from "./f19-onboarding";
import { type BillingEntitlementRecord, type BillingEntitlementRepository } from "./f20-billing-metering";

export interface Batch4PrismaClient {
  readonly fmgMakeApiKeyGrantF16: {
    create(args: {
      data: Omit<ApiKeyGrantRecord, "id" | "createdAt" | "updatedAt">;
    }): Promise<ApiKeyGrantRecord>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<ApiKeyGrantRecord | null>;
    findMany(args: {
      where: { tenantId: string; revoked?: boolean };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<ApiKeyGrantRecord[]>;
    update(args: {
      where: { id: string };
      data: Partial<Omit<ApiKeyGrantRecord, "id" | "tenantId" | "createdAt">>;
    }): Promise<ApiKeyGrantRecord>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeStoragePartitionCatalogF17: {
    upsert(args: {
      where: {
        tenantId_tableName_partitionKey: { tenantId: string; tableName: string; partitionKey: string };
      };
      create: Omit<StoragePartitionRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<
        Omit<StoragePartitionRecord, "id" | "tenantId" | "tableName" | "partitionKey" | "createdAt">
      >;
    }): Promise<StoragePartitionRecord>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<StoragePartitionRecord | null>;
    findMany(args: {
      where: { tenantId: string; status?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<StoragePartitionRecord[]>;
    update(args: {
      where: { id: string };
      data: Partial<Omit<StoragePartitionRecord, "id" | "tenantId" | "createdAt">>;
    }): Promise<StoragePartitionRecord>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeSecurityAuditLedgerF18: {
    create(args: {
      data: Omit<SecurityAuditLedgerRecord, "id" | "createdAt">;
    }): Promise<SecurityAuditLedgerRecord>;
    findMany(args: {
      where: { tenantId: string; vaultItemKey?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<SecurityAuditLedgerRecord[]>;
  };
  readonly fmgMakeOnboardingProgressF19: {
    findUnique(args: {
      where: { tenantId_userId: { tenantId: string; userId: string } };
    }): Promise<OnboardingProgressRecord | null>;
    upsert(args: {
      where: { tenantId_userId: { tenantId: string; userId: string } };
      create: Omit<OnboardingProgressRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<Omit<OnboardingProgressRecord, "id" | "tenantId" | "userId" | "createdAt">>;
    }): Promise<OnboardingProgressRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { updatedAt: "desc" };
      take: number;
    }): Promise<OnboardingProgressRecord[]>;
    deleteMany(args: { where: { tenantId: string; userId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeBillingEntitlementF20: {
    findUnique(args: {
      where: { tenantId_billingWindow: { tenantId: string; billingWindow: string } };
    }): Promise<BillingEntitlementRecord | null>;
    upsert(args: {
      where: { tenantId_billingWindow: { tenantId: string; billingWindow: string } };
      create: Omit<BillingEntitlementRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<Omit<BillingEntitlementRecord, "id" | "tenantId" | "billingWindow" | "createdAt">>;
    }): Promise<BillingEntitlementRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { updatedAt: "desc" };
      take: number;
    }): Promise<BillingEntitlementRecord[]>;
  };
}

export class PrismaApiKeyGrantRepository implements ApiKeyGrantRepository {
  constructor(private readonly db: Batch4PrismaClient) {}

  async create(data: Omit<ApiKeyGrantRecord, "id" | "createdAt" | "updatedAt">): Promise<ApiKeyGrantRecord> {
    return this.db.fmgMakeApiKeyGrantF16.create({ data });
  }

  async findById(tenantId: string, id: string): Promise<ApiKeyGrantRecord | null> {
    return this.db.fmgMakeApiKeyGrantF16.findFirst({ where: { id, tenantId } });
  }

  async list(tenantId: string, revoked?: boolean, limit = 50): Promise<ApiKeyGrantRecord[]> {
    return this.db.fmgMakeApiKeyGrantF16.findMany({
      where: revoked === undefined ? { tenantId } : { tenantId, revoked },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async revoke(tenantId: string, id: string): Promise<ApiKeyGrantRecord | null> {
    const existing = await this.findById(tenantId, id);
    if (!existing) {
      return null;
    }
    return this.db.fmgMakeApiKeyGrantF16.update({ where: { id: existing.id }, data: { revoked: true } });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeApiKeyGrantF16.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaStoragePartitionRepository implements StoragePartitionRepository {
  constructor(private readonly db: Batch4PrismaClient) {}

  async upsert(
    data: Omit<StoragePartitionRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<StoragePartitionRecord> {
    return this.db.fmgMakeStoragePartitionCatalogF17.upsert({
      where: {
        tenantId_tableName_partitionKey: {
          tenantId: data.tenantId,
          tableName: data.tableName,
          partitionKey: data.partitionKey,
        },
      },
      create: data,
      update: {
        hashBucket: data.hashBucket,
        rangeWindow: data.rangeWindow,
        objectStoreUri: data.objectStoreUri,
        backupChecksum: data.backupChecksum,
        estimatedRows: data.estimatedRows,
        status: data.status,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async findById(tenantId: string, id: string): Promise<StoragePartitionRecord | null> {
    return this.db.fmgMakeStoragePartitionCatalogF17.findFirst({ where: { id, tenantId } });
  }

  async list(tenantId: string, status?: string, limit = 50): Promise<StoragePartitionRecord[]> {
    return this.db.fmgMakeStoragePartitionCatalogF17.findMany({
      where: status ? { tenantId, status } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async updateStatus(tenantId: string, id: string, status: string): Promise<StoragePartitionRecord | null> {
    const existing = await this.findById(tenantId, id);
    if (!existing) {
      return null;
    }
    return this.db.fmgMakeStoragePartitionCatalogF17.update({ where: { id: existing.id }, data: { status } });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeStoragePartitionCatalogF17.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaSecurityAuditLedgerRepository implements SecurityAuditLedgerRepository {
  constructor(private readonly db: Batch4PrismaClient) {}

  async append(
    data: Omit<SecurityAuditLedgerRecord, "id" | "createdAt">
  ): Promise<SecurityAuditLedgerRecord> {
    return this.db.fmgMakeSecurityAuditLedgerF18.create({ data });
  }

  async list(tenantId: string, vaultItemKey?: string, limit = 50): Promise<SecurityAuditLedgerRecord[]> {
    return this.db.fmgMakeSecurityAuditLedgerF18.findMany({
      where: vaultItemKey ? { tenantId, vaultItemKey } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaOnboardingProgressRepository implements OnboardingProgressRepository {
  constructor(private readonly db: Batch4PrismaClient) {}

  async findByUser(tenantId: string, userId: string): Promise<OnboardingProgressRecord | null> {
    return this.db.fmgMakeOnboardingProgressF19.findUnique({
      where: { tenantId_userId: { tenantId, userId } },
    });
  }

  async upsert(
    data: Omit<OnboardingProgressRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<OnboardingProgressRecord> {
    return this.db.fmgMakeOnboardingProgressF19.upsert({
      where: { tenantId_userId: { tenantId: data.tenantId, userId: data.userId } },
      create: data,
      update: {
        currentStep: data.currentStep,
        selectedTemplateId: data.selectedTemplateId,
        importSource: data.importSource,
        importedItemsCount: data.importedItemsCount,
        normalizedJson: data.normalizedJson,
        completed: data.completed,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async list(tenantId: string, limit = 50): Promise<OnboardingProgressRecord[]> {
    return this.db.fmgMakeOnboardingProgressF19.findMany({
      where: { tenantId },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async deleteByUser(tenantId: string, userId: string): Promise<boolean> {
    const result = await this.db.fmgMakeOnboardingProgressF19.deleteMany({ where: { tenantId, userId } });
    return result.count > 0;
  }
}

export class PrismaBillingEntitlementRepository implements BillingEntitlementRepository {
  constructor(private readonly db: Batch4PrismaClient) {}

  async findByWindow(tenantId: string, billingWindow: string): Promise<BillingEntitlementRecord | null> {
    return this.db.fmgMakeBillingEntitlementF20.findUnique({
      where: { tenantId_billingWindow: { tenantId, billingWindow } },
    });
  }

  async upsert(
    data: Omit<BillingEntitlementRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<BillingEntitlementRecord> {
    return this.db.fmgMakeBillingEntitlementF20.upsert({
      where: { tenantId_billingWindow: { tenantId: data.tenantId, billingWindow: data.billingWindow } },
      create: data,
      update: {
        planTier: data.planTier,
        monthlyQuota: data.monthlyQuota,
        usedUnits: data.usedUnits,
        overageUnits: data.overageUnits,
        stripeCustomerId: data.stripeCustomerId,
        entitlementHmac: data.entitlementHmac,
        status: data.status,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async list(tenantId: string, limit = 50): Promise<BillingEntitlementRecord[]> {
    return this.db.fmgMakeBillingEntitlementF20.findMany({
      where: { tenantId },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }
}
