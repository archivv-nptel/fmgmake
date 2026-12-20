export interface F31ImageDigestEntry {
  readonly image: string;
  readonly sha256: string;
}

export interface F31DeploymentReleaseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly releaseVersion: string;
  readonly helmChartName: string;
  readonly targetCluster: string;
  readonly airGappedRegistry: string;
  readonly imageDigestsJson: readonly F31ImageDigestEntry[];
  readonly bundleSignatureHex: string;
  readonly reconciliationState: string;
  readonly bootEstimateSec: number;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F32InstalledExtensionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly hookPoint: string;
  readonly grantedCapabilities: readonly string[];
  readonly manifestSignatureHex: string;
  readonly sandboxColdStartMs: number;
  readonly executionReceiptHash: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F33I18nOverrideBundleRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly localeCode: string;
  readonly textDirection: string;
  readonly complianceRegime: string;
  readonly icuMessagesJson: Record<string, string>;
  readonly extractedKeyCount: number;
  readonly estimatedGzipBytes: number;
  readonly bundleHashHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F34MobileSyncCursorRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly syncCursorSeq: number;
  readonly appliedMutationsCount: number;
  readonly encryptedPushSubB64: string | null;
  readonly serviceWorkerVersion: string;
  readonly offlineQueueDepth: number;
  readonly cursorDigestHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F35AgentGraphStep {
  readonly step: number;
  readonly phase: "plan" | "execute" | "verify";
  readonly action: string;
  readonly outcome: string;
}

export interface F35AutonomousAgentRunRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly domainGoal: string;
  readonly maxSteps: number;
  readonly executedSteps: number;
  readonly stateGraphJson: readonly F35AgentGraphStep[];
  readonly terminationReason: string;
  readonly spinUpLatencyMs: number;
  readonly traceHashHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F31DeploymentReleaseRepository {
  create(data: Omit<F31DeploymentReleaseRecord, "id" | "createdAt">): Promise<F31DeploymentReleaseRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F31DeploymentReleaseRecord[]>;
}

export interface F32InstalledExtensionRepository {
  create(data: Omit<F32InstalledExtensionRecord, "id" | "createdAt">): Promise<F32InstalledExtensionRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F32InstalledExtensionRecord[]>;
}

export interface F33I18nOverrideBundleRepository {
  create(data: Omit<F33I18nOverrideBundleRecord, "id" | "createdAt">): Promise<F33I18nOverrideBundleRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F33I18nOverrideBundleRecord[]>;
}

export interface F34MobileSyncCursorRepository {
  create(data: Omit<F34MobileSyncCursorRecord, "id" | "createdAt">): Promise<F34MobileSyncCursorRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F34MobileSyncCursorRecord[]>;
  findLatestByDevice(tenantId: string, deviceId: string): Promise<F34MobileSyncCursorRecord | null>;
}

export interface F35AutonomousAgentRunRepository {
  create(data: Omit<F35AutonomousAgentRunRecord, "id" | "createdAt">): Promise<F35AutonomousAgentRunRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F35AutonomousAgentRunRecord[]>;
}

export interface Batch7PrismaClientLike {
  readonly fmgMakeDeploymentReleaseMetaF31: {
    create(args: {
      data: Omit<F31DeploymentReleaseRecord, "id" | "createdAt">;
    }): Promise<F31DeploymentReleaseRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F31DeploymentReleaseRecord[]>;
  };
  readonly fmgMakeInstalledExtensionF32: {
    create(args: {
      data: Omit<F32InstalledExtensionRecord, "id" | "createdAt">;
    }): Promise<F32InstalledExtensionRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F32InstalledExtensionRecord[]>;
  };
  readonly fmgMakeI18nOverrideBundleF33: {
    create(args: {
      data: Omit<F33I18nOverrideBundleRecord, "id" | "createdAt">;
    }): Promise<F33I18nOverrideBundleRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F33I18nOverrideBundleRecord[]>;
  };
  readonly fmgMakeMobileSyncCursorF34: {
    create(args: {
      data: Omit<F34MobileSyncCursorRecord, "id" | "createdAt">;
    }): Promise<F34MobileSyncCursorRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F34MobileSyncCursorRecord[]>;
    findFirst(args: {
      where: { tenantId: string; deviceId: string };
      orderBy: { createdAt: "desc" };
    }): Promise<F34MobileSyncCursorRecord | null>;
  };
  readonly fmgMakeAutonomousAgentRunF35: {
    create(args: {
      data: Omit<F35AutonomousAgentRunRecord, "id" | "createdAt">;
    }): Promise<F35AutonomousAgentRunRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F35AutonomousAgentRunRecord[]>;
  };
}

export class PrismaF31DeploymentReleaseRepository implements F31DeploymentReleaseRepository {
  public constructor(private readonly db: Batch7PrismaClientLike) {}

  public create(
    data: Omit<F31DeploymentReleaseRecord, "id" | "createdAt">
  ): Promise<F31DeploymentReleaseRecord> {
    return this.db.fmgMakeDeploymentReleaseMetaF31.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F31DeploymentReleaseRecord[]> {
    return this.db.fmgMakeDeploymentReleaseMetaF31.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF32InstalledExtensionRepository implements F32InstalledExtensionRepository {
  public constructor(private readonly db: Batch7PrismaClientLike) {}

  public create(
    data: Omit<F32InstalledExtensionRecord, "id" | "createdAt">
  ): Promise<F32InstalledExtensionRecord> {
    return this.db.fmgMakeInstalledExtensionF32.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F32InstalledExtensionRecord[]> {
    return this.db.fmgMakeInstalledExtensionF32.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF33I18nOverrideBundleRepository implements F33I18nOverrideBundleRepository {
  public constructor(private readonly db: Batch7PrismaClientLike) {}

  public create(
    data: Omit<F33I18nOverrideBundleRecord, "id" | "createdAt">
  ): Promise<F33I18nOverrideBundleRecord> {
    return this.db.fmgMakeI18nOverrideBundleF33.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F33I18nOverrideBundleRecord[]> {
    return this.db.fmgMakeI18nOverrideBundleF33.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF34MobileSyncCursorRepository implements F34MobileSyncCursorRepository {
  public constructor(private readonly db: Batch7PrismaClientLike) {}

  public create(
    data: Omit<F34MobileSyncCursorRecord, "id" | "createdAt">
  ): Promise<F34MobileSyncCursorRecord> {
    return this.db.fmgMakeMobileSyncCursorF34.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F34MobileSyncCursorRecord[]> {
    return this.db.fmgMakeMobileSyncCursorF34.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findLatestByDevice(tenantId: string, deviceId: string): Promise<F34MobileSyncCursorRecord | null> {
    return this.db.fmgMakeMobileSyncCursorF34.findFirst({
      where: { tenantId, deviceId },
      orderBy: { createdAt: "desc" },
    });
  }
}

export class PrismaF35AutonomousAgentRunRepository implements F35AutonomousAgentRunRepository {
  public constructor(private readonly db: Batch7PrismaClientLike) {}

  public create(
    data: Omit<F35AutonomousAgentRunRecord, "id" | "createdAt">
  ): Promise<F35AutonomousAgentRunRecord> {
    return this.db.fmgMakeAutonomousAgentRunF35.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F35AutonomousAgentRunRecord[]> {
    return this.db.fmgMakeAutonomousAgentRunF35.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export interface Batch7Repositories {
  readonly f31: F31DeploymentReleaseRepository;
  readonly f32: F32InstalledExtensionRepository;
  readonly f33: F33I18nOverrideBundleRepository;
  readonly f34: F34MobileSyncCursorRepository;
  readonly f35: F35AutonomousAgentRunRepository;
}

export function createBatch7PrismaRepositories(db: Batch7PrismaClientLike): Batch7Repositories {
  return {
    f31: new PrismaF31DeploymentReleaseRepository(db),
    f32: new PrismaF32InstalledExtensionRepository(db),
    f33: new PrismaF33I18nOverrideBundleRepository(db),
    f34: new PrismaF34MobileSyncCursorRepository(db),
    f35: new PrismaF35AutonomousAgentRunRepository(db),
  };
}
