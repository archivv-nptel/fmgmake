export interface F36RegionalShardRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly homeRegion: string;
  readonly replicaRegionsJson: readonly string[];
  readonly geoDnsPolicy: string;
  readonly edgeLatencyP95Ms: number;
  readonly topologyDigestHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F37FederationLinkRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly partnerOrgId: string;
  readonly datasetSlug: string;
  readonly negotiatedCapsJson: readonly string[];
  readonly handshakeLatencyMs: number;
  readonly contractSignatureHex: string;
  readonly eventSummary: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F38StandaloneWebRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly workspaceSlug: string;
  readonly enabledRoutesJson: readonly string[];
  readonly onboardingCompletedPct: number;
  readonly commandPaletteCount: number;
  readonly standaloneModeOnly: boolean;
  readonly configDigestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F39DesktopVaultSyncRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly kioskDeviceId: string;
  readonly osPlatform: string;
  readonly kioskAutoResetSec: number;
  readonly vaultCipherB64: string;
  readonly deltaCursorSeq: number;
  readonly conflictCount: number;
  readonly vaultChecksumHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F40PlatformIntegrationRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly targetPlatform: string;
  readonly sdkContractVersion: string;
  readonly verifiedOidcSub: string;
  readonly verifiedOidcIssuer: string;
  readonly integratedReposJson: readonly string[];
  readonly standalonePreserved: boolean;
  readonly claimDigestHex: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F36RegionalShardRepository {
  create(data: Omit<F36RegionalShardRecord, "id" | "createdAt">): Promise<F36RegionalShardRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F36RegionalShardRecord[]>;
}

export interface F37FederationLinkRepository {
  create(data: Omit<F37FederationLinkRecord, "id" | "createdAt">): Promise<F37FederationLinkRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F37FederationLinkRecord[]>;
}

export interface F38StandaloneWebRepository {
  create(data: Omit<F38StandaloneWebRecord, "id" | "createdAt">): Promise<F38StandaloneWebRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F38StandaloneWebRecord[]>;
}

export interface F39DesktopVaultSyncRepository {
  create(data: Omit<F39DesktopVaultSyncRecord, "id" | "createdAt">): Promise<F39DesktopVaultSyncRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F39DesktopVaultSyncRecord[]>;
  findLatestByDevice(tenantId: string, kioskDeviceId: string): Promise<F39DesktopVaultSyncRecord | null>;
}

export interface F40PlatformIntegrationRepository {
  create(data: Omit<F40PlatformIntegrationRecord, "id" | "createdAt">): Promise<F40PlatformIntegrationRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F40PlatformIntegrationRecord[]>;
}

export interface Batch8PrismaClientLike {
  readonly fmgMakeRegionalShardDirectoryF36: {
    create(args: { data: Omit<F36RegionalShardRecord, "id" | "createdAt"> }): Promise<F36RegionalShardRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F36RegionalShardRecord[]>;
  };
  readonly fmgMakeEcosystemFederationLinkF37: {
    create(args: {
      data: Omit<F37FederationLinkRecord, "id" | "createdAt">;
    }): Promise<F37FederationLinkRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F37FederationLinkRecord[]>;
  };
  readonly fmgMakeStandaloneWebWorkspaceF38: {
    create(args: { data: Omit<F38StandaloneWebRecord, "id" | "createdAt"> }): Promise<F38StandaloneWebRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F38StandaloneWebRecord[]>;
  };
  readonly fmgMakeDesktopVaultSyncF39: {
    create(args: {
      data: Omit<F39DesktopVaultSyncRecord, "id" | "createdAt">;
    }): Promise<F39DesktopVaultSyncRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F39DesktopVaultSyncRecord[]>;
    findFirst(args: {
      where: { tenantId: string; kioskDeviceId: string };
      orderBy: { createdAt: "desc" };
    }): Promise<F39DesktopVaultSyncRecord | null>;
  };
  readonly fmgMakePlatformIntegrationClaimF40: {
    create(args: {
      data: Omit<F40PlatformIntegrationRecord, "id" | "createdAt">;
    }): Promise<F40PlatformIntegrationRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F40PlatformIntegrationRecord[]>;
  };
}

export class PrismaF36RegionalShardRepository implements F36RegionalShardRepository {
  public constructor(private readonly db: Batch8PrismaClientLike) {}

  public create(data: Omit<F36RegionalShardRecord, "id" | "createdAt">): Promise<F36RegionalShardRecord> {
    return this.db.fmgMakeRegionalShardDirectoryF36.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F36RegionalShardRecord[]> {
    return this.db.fmgMakeRegionalShardDirectoryF36.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF37FederationLinkRepository implements F37FederationLinkRepository {
  public constructor(private readonly db: Batch8PrismaClientLike) {}

  public create(data: Omit<F37FederationLinkRecord, "id" | "createdAt">): Promise<F37FederationLinkRecord> {
    return this.db.fmgMakeEcosystemFederationLinkF37.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F37FederationLinkRecord[]> {
    return this.db.fmgMakeEcosystemFederationLinkF37.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF38StandaloneWebRepository implements F38StandaloneWebRepository {
  public constructor(private readonly db: Batch8PrismaClientLike) {}

  public create(data: Omit<F38StandaloneWebRecord, "id" | "createdAt">): Promise<F38StandaloneWebRecord> {
    return this.db.fmgMakeStandaloneWebWorkspaceF38.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F38StandaloneWebRecord[]> {
    return this.db.fmgMakeStandaloneWebWorkspaceF38.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export class PrismaF39DesktopVaultSyncRepository implements F39DesktopVaultSyncRepository {
  public constructor(private readonly db: Batch8PrismaClientLike) {}

  public create(
    data: Omit<F39DesktopVaultSyncRecord, "id" | "createdAt">
  ): Promise<F39DesktopVaultSyncRecord> {
    return this.db.fmgMakeDesktopVaultSyncF39.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F39DesktopVaultSyncRecord[]> {
    return this.db.fmgMakeDesktopVaultSyncF39.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findLatestByDevice(
    tenantId: string,
    kioskDeviceId: string
  ): Promise<F39DesktopVaultSyncRecord | null> {
    return this.db.fmgMakeDesktopVaultSyncF39.findFirst({
      where: { tenantId, kioskDeviceId },
      orderBy: { createdAt: "desc" },
    });
  }
}

export class PrismaF40PlatformIntegrationRepository implements F40PlatformIntegrationRepository {
  public constructor(private readonly db: Batch8PrismaClientLike) {}

  public create(
    data: Omit<F40PlatformIntegrationRecord, "id" | "createdAt">
  ): Promise<F40PlatformIntegrationRecord> {
    return this.db.fmgMakePlatformIntegrationClaimF40.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F40PlatformIntegrationRecord[]> {
    return this.db.fmgMakePlatformIntegrationClaimF40.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

export interface Batch8Repositories {
  readonly f36: F36RegionalShardRepository;
  readonly f37: F37FederationLinkRepository;
  readonly f38: F38StandaloneWebRepository;
  readonly f39: F39DesktopVaultSyncRepository;
  readonly f40: F40PlatformIntegrationRepository;
}

export function createBatch8PrismaRepositories(db: Batch8PrismaClientLike): Batch8Repositories {
  return {
    f36: new PrismaF36RegionalShardRepository(db),
    f37: new PrismaF37FederationLinkRepository(db),
    f38: new PrismaF38StandaloneWebRepository(db),
    f39: new PrismaF39DesktopVaultSyncRepository(db),
    f40: new PrismaF40PlatformIntegrationRepository(db),
  };
}
