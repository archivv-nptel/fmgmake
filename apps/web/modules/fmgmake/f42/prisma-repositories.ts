export interface F41DriverWeight {
  readonly factor: string;
  readonly weight: number;
  readonly correlation: number;
}

export interface F41NpsDriverRunRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly runId: string;
  readonly surveyId: string;
  readonly sampleSize: number;
  readonly rSquared: number;
  readonly smallSampleWarning: boolean;
  readonly driverWeightsJson: readonly F41DriverWeight[];
  readonly narrativeSummary: string;
  readonly digestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F42PartialSubmissionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly formId: string;
  readonly resumeTokenHashHex: string;
  readonly encryptedDraftB64: string;
  readonly encryptionAlg: string;
  readonly currentPage: number;
  readonly totalPages: number;
  readonly expiresAt: Date;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F43BehavioralTriggerRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly eventName: string;
  readonly sessionKey: string;
  readonly surveyId: string;
  readonly cooldownSeconds: number;
  readonly promptTriggered: boolean;
  readonly suppressionReason: string | null;
  readonly evalLatencyMs: number;
  readonly promptSummary: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F44FairVolumeLedgerRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly billingPeriod: string;
  readonly submittedResponses: number;
  readonly botFilteredResponses: number;
  readonly billableResponses: number;
  readonly mtuTaxCharged: number;
  readonly ledgerDigestHex: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F45ConversationalSessionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly respondentId: string;
  readonly formId: string;
  readonly slotKey: string;
  readonly turnCount: number;
  readonly parsedValue: string | null;
  readonly fsmState: string;
  readonly fallbackStructured: boolean;
  readonly sessionDigestHex: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface F41NpsDriverRunRepository {
  create(data: Omit<F41NpsDriverRunRecord, "id" | "createdAt">): Promise<F41NpsDriverRunRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F41NpsDriverRunRecord[]>;
  findByTenantAndRunId(tenantId: string, runId: string): Promise<F41NpsDriverRunRecord | null>;
  findById?(tenantId: string, id: string): Promise<F41NpsDriverRunRecord | null>;
}

export interface F42PartialSubmissionRepository {
  create(data: Omit<F42PartialSubmissionRecord, "id" | "createdAt">): Promise<F42PartialSubmissionRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F42PartialSubmissionRecord[]>;
  findByTokenHash(tenantId: string, resumeTokenHashHex: string): Promise<F42PartialSubmissionRecord | null>;
  findById?(tenantId: string, id: string): Promise<F42PartialSubmissionRecord | null>;
}

export interface F43BehavioralTriggerRepository {
  create(data: Omit<F43BehavioralTriggerRecord, "id" | "createdAt">): Promise<F43BehavioralTriggerRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F43BehavioralTriggerRecord[]>;
  findLatestTriggeredBySession(
    tenantId: string,
    sessionKey: string
  ): Promise<F43BehavioralTriggerRecord | null>;
  findById?(tenantId: string, id: string): Promise<F43BehavioralTriggerRecord | null>;
}

export interface F44FairVolumeLedgerRepository {
  create(data: Omit<F44FairVolumeLedgerRecord, "id" | "createdAt">): Promise<F44FairVolumeLedgerRecord>;
  listByTenant(tenantId: string, limit: number): Promise<readonly F44FairVolumeLedgerRecord[]>;
  findById?(tenantId: string, id: string): Promise<F44FairVolumeLedgerRecord | null>;
}

export interface F45ConversationalSessionRepository {
  create(
    data: Omit<F45ConversationalSessionRecord, "id" | "createdAt">
  ): Promise<F45ConversationalSessionRecord>;
  listByTenant(
    tenantId: string,
    limit: number,
    respondentId?: string
  ): Promise<readonly F45ConversationalSessionRecord[]>;
  countTurnsForSlot(tenantId: string, respondentId: string, formId: string, slotKey: string): Promise<number>;
  findById?(tenantId: string, id: string): Promise<F45ConversationalSessionRecord | null>;
}

export interface Batch9PrismaClientLike {
  readonly fmgMakeNpsDriverRunF41: {
    create(args: { data: Omit<F41NpsDriverRunRecord, "id" | "createdAt"> }): Promise<F41NpsDriverRunRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F41NpsDriverRunRecord[]>;
    findFirst(args: {
      where: { id?: string; tenantId: string; runId?: string };
    }): Promise<F41NpsDriverRunRecord | null>;
  };
  readonly fmgMakePartialSubmissionF42: {
    create(args: {
      data: Omit<F42PartialSubmissionRecord, "id" | "createdAt">;
    }): Promise<F42PartialSubmissionRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F42PartialSubmissionRecord[]>;
    findFirst(args: {
      where: { id?: string; tenantId: string; resumeTokenHashHex?: string };
      orderBy?: { createdAt: "desc" };
    }): Promise<F42PartialSubmissionRecord | null>;
  };
  readonly fmgMakeBehavioralEventTriggerF43: {
    create(args: {
      data: Omit<F43BehavioralTriggerRecord, "id" | "createdAt">;
    }): Promise<F43BehavioralTriggerRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F43BehavioralTriggerRecord[]>;
    findFirst(args: {
      where: { id?: string; tenantId: string; sessionKey?: string; promptTriggered?: boolean };
      orderBy?: { createdAt: "desc" };
    }): Promise<F43BehavioralTriggerRecord | null>;
  };
  readonly fmgMakeFairVolumeLedgerF44: {
    create(args: {
      data: Omit<F44FairVolumeLedgerRecord, "id" | "createdAt">;
    }): Promise<F44FairVolumeLedgerRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F44FairVolumeLedgerRecord[]>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<F44FairVolumeLedgerRecord | null>;
  };
  readonly fmgMakeConversationalSessionF45: {
    create(args: {
      data: Omit<F45ConversationalSessionRecord, "id" | "createdAt">;
    }): Promise<F45ConversationalSessionRecord>;
    findMany(args: {
      where: { tenantId: string; respondentId?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<F45ConversationalSessionRecord[]>;
    findFirst(args: {
      where: { id: string; tenantId: string };
    }): Promise<F45ConversationalSessionRecord | null>;
    count(args: {
      where: { tenantId: string; respondentId: string; formId: string; slotKey: string };
    }): Promise<number>;
  };
}

export class PrismaF41NpsDriverRunRepository implements F41NpsDriverRunRepository {
  public constructor(private readonly db: Batch9PrismaClientLike) {}

  public create(data: Omit<F41NpsDriverRunRecord, "id" | "createdAt">): Promise<F41NpsDriverRunRecord> {
    return this.db.fmgMakeNpsDriverRunF41.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F41NpsDriverRunRecord[]> {
    return this.db.fmgMakeNpsDriverRunF41.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findByTenantAndRunId(tenantId: string, runId: string): Promise<F41NpsDriverRunRecord | null> {
    return this.db.fmgMakeNpsDriverRunF41.findFirst({ where: { tenantId, runId } });
  }

  public findById(tenantId: string, id: string): Promise<F41NpsDriverRunRecord | null> {
    return this.db.fmgMakeNpsDriverRunF41.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF42PartialSubmissionRepository implements F42PartialSubmissionRepository {
  public constructor(private readonly db: Batch9PrismaClientLike) {}

  public create(
    data: Omit<F42PartialSubmissionRecord, "id" | "createdAt">
  ): Promise<F42PartialSubmissionRecord> {
    return this.db.fmgMakePartialSubmissionF42.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F42PartialSubmissionRecord[]> {
    return this.db.fmgMakePartialSubmissionF42.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findByTokenHash(
    tenantId: string,
    resumeTokenHashHex: string
  ): Promise<F42PartialSubmissionRecord | null> {
    return this.db.fmgMakePartialSubmissionF42.findFirst({
      where: { tenantId, resumeTokenHashHex },
      orderBy: { createdAt: "desc" },
    });
  }

  public findById(tenantId: string, id: string): Promise<F42PartialSubmissionRecord | null> {
    return this.db.fmgMakePartialSubmissionF42.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF43BehavioralTriggerRepository implements F43BehavioralTriggerRepository {
  public constructor(private readonly db: Batch9PrismaClientLike) {}

  public create(
    data: Omit<F43BehavioralTriggerRecord, "id" | "createdAt">
  ): Promise<F43BehavioralTriggerRecord> {
    return this.db.fmgMakeBehavioralEventTriggerF43.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F43BehavioralTriggerRecord[]> {
    return this.db.fmgMakeBehavioralEventTriggerF43.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findLatestTriggeredBySession(
    tenantId: string,
    sessionKey: string
  ): Promise<F43BehavioralTriggerRecord | null> {
    return this.db.fmgMakeBehavioralEventTriggerF43.findFirst({
      where: { tenantId, sessionKey, promptTriggered: true },
      orderBy: { createdAt: "desc" },
    });
  }

  public findById(tenantId: string, id: string): Promise<F43BehavioralTriggerRecord | null> {
    return this.db.fmgMakeBehavioralEventTriggerF43.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF44FairVolumeLedgerRepository implements F44FairVolumeLedgerRepository {
  public constructor(private readonly db: Batch9PrismaClientLike) {}

  public create(
    data: Omit<F44FairVolumeLedgerRecord, "id" | "createdAt">
  ): Promise<F44FairVolumeLedgerRecord> {
    return this.db.fmgMakeFairVolumeLedgerF44.create({ data });
  }

  public listByTenant(tenantId: string, limit: number): Promise<readonly F44FairVolumeLedgerRecord[]> {
    return this.db.fmgMakeFairVolumeLedgerF44.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public findById(tenantId: string, id: string): Promise<F44FairVolumeLedgerRecord | null> {
    return this.db.fmgMakeFairVolumeLedgerF44.findFirst({ where: { id, tenantId } });
  }
}

export class PrismaF45ConversationalSessionRepository implements F45ConversationalSessionRepository {
  public constructor(private readonly db: Batch9PrismaClientLike) {}

  public create(
    data: Omit<F45ConversationalSessionRecord, "id" | "createdAt">
  ): Promise<F45ConversationalSessionRecord> {
    return this.db.fmgMakeConversationalSessionF45.create({ data });
  }

  public listByTenant(
    tenantId: string,
    limit: number,
    respondentId?: string
  ): Promise<readonly F45ConversationalSessionRecord[]> {
    return this.db.fmgMakeConversationalSessionF45.findMany({
      where: respondentId ? { tenantId, respondentId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  public countTurnsForSlot(
    tenantId: string,
    respondentId: string,
    formId: string,
    slotKey: string
  ): Promise<number> {
    return this.db.fmgMakeConversationalSessionF45.count({
      where: { tenantId, respondentId, formId, slotKey },
    });
  }

  public findById(tenantId: string, id: string): Promise<F45ConversationalSessionRecord | null> {
    return this.db.fmgMakeConversationalSessionF45.findFirst({ where: { id, tenantId } });
  }
}

export interface Batch9Repositories {
  readonly f41: F41NpsDriverRunRepository;
  readonly f42: F42PartialSubmissionRepository;
  readonly f43: F43BehavioralTriggerRepository;
  readonly f44: F44FairVolumeLedgerRepository;
  readonly f45: F45ConversationalSessionRepository;
}

export function createBatch9PrismaRepositories(db: Batch9PrismaClientLike): Batch9Repositories {
  return {
    f41: new PrismaF41NpsDriverRunRepository(db),
    f42: new PrismaF42PartialSubmissionRepository(db),
    f43: new PrismaF43BehavioralTriggerRepository(db),
    f44: new PrismaF44FairVolumeLedgerRepository(db),
    f45: new PrismaF45ConversationalSessionRepository(db),
  };
}
