export interface F46SignerEntry {
  readonly name: string;
  readonly email: string;
  readonly role: string;
  readonly order: number;
}

export interface F46EsignEnvelopeRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly formId: string;
  readonly submissionId: string;
  readonly signersJson: readonly F46SignerEntry[];
  readonly documentSha256Hex: string;
  readonly sealSignatureHex: string;
  readonly complianceProfile: string;
  readonly outboxStatus: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F47ExtractedField {
  readonly fieldKey: string;
  readonly value: string;
  readonly confidence: number;
}

export interface F47OcrPrefillJobRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly documentName: string;
  readonly mimeType: string;
  readonly payloadBytes: number;
  readonly ocrEngineAdapter: string;
  readonly extractedFieldsJson: readonly F47ExtractedField[];
  readonly needsVerifyFields: readonly string[];
  readonly ephemeralScanHash: string;
  readonly status: string;
  readonly degradedFallback: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F48B2bHealthRollupRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly accountDomain: string;
  readonly accountId: string;
  readonly matchedByFallback: boolean;
  readonly respondentCount: number;
  readonly weightedNpsScore: number;
  readonly healthBand: string;
  readonly r26SyncDigestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F49ExPulseRollupRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly teamUnitId: string;
  readonly effectiveUnitId: string;
  readonly respondentCount: number;
  readonly rolledUpToParent: boolean;
  readonly avgEngagementScore: number;
  readonly encryptedNotesB64: string;
  readonly anonymityDigestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F50UtilityScore {
  readonly feature: string;
  readonly utility: number;
  readonly rank: number;
}

export interface F50MaxDiffStudyRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly studyId: string;
  readonly taskCount: number;
  readonly utilityScoresJson: readonly F50UtilityScore[];
  readonly calcLatencyMs: number;
  readonly studyDigestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F46EsignEnvelopeRepository {
  create(data: Omit<F46EsignEnvelopeRecord, "id" | "createdAt">): Promise<F46EsignEnvelopeRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F46EsignEnvelopeRecord[]>;
  findById?(tenantId: string, id: string): Promise<F46EsignEnvelopeRecord | null>;
}

export interface F47OcrPrefillJobRepository {
  create(data: Omit<F47OcrPrefillJobRecord, "id" | "createdAt">): Promise<F47OcrPrefillJobRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F47OcrPrefillJobRecord[]>;
  findById?(tenantId: string, id: string): Promise<F47OcrPrefillJobRecord | null>;
}

export interface F48B2bHealthRollupRepository {
  create(data: Omit<F48B2bHealthRollupRecord, "id" | "createdAt">): Promise<F48B2bHealthRollupRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F48B2bHealthRollupRecord[]>;
  findById?(tenantId: string, id: string): Promise<F48B2bHealthRollupRecord | null>;
}

export interface F49ExPulseRollupRepository {
  create(data: Omit<F49ExPulseRollupRecord, "id" | "createdAt">): Promise<F49ExPulseRollupRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F49ExPulseRollupRecord[]>;
  findById?(tenantId: string, id: string): Promise<F49ExPulseRollupRecord | null>;
}

export interface F50MaxDiffStudyRepository {
  create(data: Omit<F50MaxDiffStudyRecord, "id" | "createdAt">): Promise<F50MaxDiffStudyRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F50MaxDiffStudyRecord[]>;
  findById?(tenantId: string, id: string): Promise<F50MaxDiffStudyRecord | null>;
}

export interface Batch10PrismaClientLike {
  readonly fmgMakeEsignEnvelopeF46: {
    create(args: { data: Omit<F46EsignEnvelopeRecord, "id" | "createdAt"> }): Promise<F46EsignEnvelopeRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F46EsignEnvelopeRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F46EsignEnvelopeRecord | null>;
  };
  readonly fmgMakeOcrPrefillJobF47: {
    create(args: { data: Omit<F47OcrPrefillJobRecord, "id" | "createdAt"> }): Promise<F47OcrPrefillJobRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F47OcrPrefillJobRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F47OcrPrefillJobRecord | null>;
  };
  readonly fmgMakeB2bHealthRollupF48: {
    create(args: {
      data: Omit<F48B2bHealthRollupRecord, "id" | "createdAt">;
    }): Promise<F48B2bHealthRollupRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F48B2bHealthRollupRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F48B2bHealthRollupRecord | null>;
  };
  readonly fmgMakeExPulseRollupF49: {
    create(args: { data: Omit<F49ExPulseRollupRecord, "id" | "createdAt"> }): Promise<F49ExPulseRollupRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F49ExPulseRollupRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F49ExPulseRollupRecord | null>;
  };
  readonly fmgMakeMaxDiffStudyF50: {
    create(args: { data: Omit<F50MaxDiffStudyRecord, "id" | "createdAt"> }): Promise<F50MaxDiffStudyRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F50MaxDiffStudyRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F50MaxDiffStudyRecord | null>;
  };
}

export class PrismaF46EsignEnvelopeRepository implements F46EsignEnvelopeRepository {
  public constructor(private readonly db: Batch10PrismaClientLike) {}

  public create(data: Omit<F46EsignEnvelopeRecord, "id" | "createdAt">): Promise<F46EsignEnvelopeRecord> {
    return this.db.fmgMakeEsignEnvelopeF46.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F46EsignEnvelopeRecord[]> {
    return this.db.fmgMakeEsignEnvelopeF46.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F46EsignEnvelopeRecord | null> {
    return this.db.fmgMakeEsignEnvelopeF46.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF47OcrPrefillJobRepository implements F47OcrPrefillJobRepository {
  public constructor(private readonly db: Batch10PrismaClientLike) {}

  public create(data: Omit<F47OcrPrefillJobRecord, "id" | "createdAt">): Promise<F47OcrPrefillJobRecord> {
    return this.db.fmgMakeOcrPrefillJobF47.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F47OcrPrefillJobRecord[]> {
    return this.db.fmgMakeOcrPrefillJobF47.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F47OcrPrefillJobRecord | null> {
    return this.db.fmgMakeOcrPrefillJobF47.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF48B2bHealthRollupRepository implements F48B2bHealthRollupRepository {
  public constructor(private readonly db: Batch10PrismaClientLike) {}

  public create(data: Omit<F48B2bHealthRollupRecord, "id" | "createdAt">): Promise<F48B2bHealthRollupRecord> {
    return this.db.fmgMakeB2bHealthRollupF48.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F48B2bHealthRollupRecord[]> {
    return this.db.fmgMakeB2bHealthRollupF48.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F48B2bHealthRollupRecord | null> {
    return this.db.fmgMakeB2bHealthRollupF48.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF49ExPulseRollupRepository implements F49ExPulseRollupRepository {
  public constructor(private readonly db: Batch10PrismaClientLike) {}

  public create(data: Omit<F49ExPulseRollupRecord, "id" | "createdAt">): Promise<F49ExPulseRollupRecord> {
    return this.db.fmgMakeExPulseRollupF49.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F49ExPulseRollupRecord[]> {
    return this.db.fmgMakeExPulseRollupF49.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F49ExPulseRollupRecord | null> {
    return this.db.fmgMakeExPulseRollupF49.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF50MaxDiffStudyRepository implements F50MaxDiffStudyRepository {
  public constructor(private readonly db: Batch10PrismaClientLike) {}

  public create(data: Omit<F50MaxDiffStudyRecord, "id" | "createdAt">): Promise<F50MaxDiffStudyRecord> {
    return this.db.fmgMakeMaxDiffStudyF50.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F50MaxDiffStudyRecord[]> {
    return this.db.fmgMakeMaxDiffStudyF50.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F50MaxDiffStudyRecord | null> {
    return this.db.fmgMakeMaxDiffStudyF50.findFirst({ where: { id, tenantId } });
  }
}

export interface Batch10Repositories {
  readonly f46: F46EsignEnvelopeRepository;
  readonly f47: F47OcrPrefillJobRepository;
  readonly f48: F48B2bHealthRollupRepository;
  readonly f49: F49ExPulseRollupRepository;
  readonly f50: F50MaxDiffStudyRepository;
}

export function createBatch10PrismaRepositories(db: Batch10PrismaClientLike): Batch10Repositories {
  return {
    f46: new PrismaF46EsignEnvelopeRepository(db),
    f47: new PrismaF47OcrPrefillJobRepository(db),
    f48: new PrismaF48B2bHealthRollupRepository(db),
    f49: new PrismaF49ExPulseRollupRepository(db),
    f50: new PrismaF50MaxDiffStudyRepository(db),
  };
}
