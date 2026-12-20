import { type PerfBenchmarkRecord, type PerfBenchmarkRepository } from "./f21-edge-perf";
import { type CrdtSnapshotRecord, type CrdtSnapshotRepository } from "./f22-crdt-collab";
import { type ReportScheduleRecord, type ReportScheduleRepository } from "./f23-bi-dashboards";
import { type DocumentExportJobRecord, type DocumentExportJobRepository } from "./f24-pdf-export";
import { type ExperimentAssignmentRecord, type ExperimentAssignmentRepository } from "./f25-feature-flags";

export interface Batch5PrismaClient {
  readonly fmgMakePerfBenchmarkRunF21: {
    create(args: { data: Omit<PerfBenchmarkRecord, "id" | "createdAt"> }): Promise<PerfBenchmarkRecord>;
    findMany(args: {
      where: { tenantId: string; cacheKey?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<PerfBenchmarkRecord[]>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeCollabCrdtSnapshotF22: {
    findUnique(args: {
      where: { tenantId_documentId: { tenantId: string; documentId: string } };
    }): Promise<CrdtSnapshotRecord | null>;
    upsert(args: {
      where: { tenantId_documentId: { tenantId: string; documentId: string } };
      create: Omit<CrdtSnapshotRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<Omit<CrdtSnapshotRecord, "id" | "tenantId" | "documentId" | "createdAt">>;
    }): Promise<CrdtSnapshotRecord>;
    findMany(args: {
      where: { tenantId: string };
      orderBy: { updatedAt: "desc" };
      take: number;
    }): Promise<CrdtSnapshotRecord[]>;
    deleteMany(args: { where: { tenantId: string; documentId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeReportScheduleF23: {
    create(args: {
      data: Omit<ReportScheduleRecord, "id" | "createdAt" | "updatedAt">;
    }): Promise<ReportScheduleRecord>;
    findFirst(args: { where: { id: string; tenantId: string } }): Promise<ReportScheduleRecord | null>;
    findMany(args: {
      where: { tenantId: string; dashboardId?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<ReportScheduleRecord[]>;
    update(args: {
      where: { id: string };
      data: Partial<Omit<ReportScheduleRecord, "id" | "tenantId" | "createdAt">>;
    }): Promise<ReportScheduleRecord>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeDocumentExportJobF24: {
    create(args: {
      data: Omit<DocumentExportJobRecord, "id" | "createdAt" | "updatedAt">;
    }): Promise<DocumentExportJobRecord>;
    findMany(args: {
      where: { tenantId: string; templateId?: string };
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<DocumentExportJobRecord[]>;
    deleteMany(args: { where: { id: string; tenantId: string } }): Promise<{ count: number }>;
  };
  readonly fmgMakeExperimentAssignmentF25: {
    upsert(args: {
      where: {
        tenantId_flagKey_subjectId: { tenantId: string; flagKey: string; subjectId: string };
      };
      create: Omit<ExperimentAssignmentRecord, "id" | "createdAt" | "updatedAt">;
      update: Partial<
        Omit<ExperimentAssignmentRecord, "id" | "tenantId" | "flagKey" | "subjectId" | "createdAt">
      >;
    }): Promise<ExperimentAssignmentRecord>;
    findMany(args: {
      where: { tenantId: string; flagKey?: string };
      orderBy: { updatedAt: "desc" };
      take: number;
    }): Promise<ExperimentAssignmentRecord[]>;
    deleteMany(args: {
      where: { tenantId: string; flagKey: string; subjectId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaPerfBenchmarkRepository implements PerfBenchmarkRepository {
  constructor(private readonly db: Batch5PrismaClient) {}

  async create(data: Omit<PerfBenchmarkRecord, "id" | "createdAt">): Promise<PerfBenchmarkRecord> {
    return this.db.fmgMakePerfBenchmarkRunF21.create({ data });
  }

  async list(tenantId: string, cacheKey?: string, limit = 50): Promise<PerfBenchmarkRecord[]> {
    return this.db.fmgMakePerfBenchmarkRunF21.findMany({
      where: cacheKey ? { tenantId, cacheKey } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakePerfBenchmarkRunF21.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaCrdtSnapshotRepository implements CrdtSnapshotRepository {
  constructor(private readonly db: Batch5PrismaClient) {}

  async findByDocument(tenantId: string, documentId: string): Promise<CrdtSnapshotRecord | null> {
    return this.db.fmgMakeCollabCrdtSnapshotF22.findUnique({
      where: { tenantId_documentId: { tenantId, documentId } },
    });
  }

  async upsert(
    data: Omit<CrdtSnapshotRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<CrdtSnapshotRecord> {
    return this.db.fmgMakeCollabCrdtSnapshotF22.upsert({
      where: { tenantId_documentId: { tenantId: data.tenantId, documentId: data.documentId } },
      create: data,
      update: {
        version: data.version,
        stateVectorHash: data.stateVectorHash,
        deltaPayloadJson: data.deltaPayloadJson,
        activeEditors: data.activeEditors,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async list(tenantId: string, limit = 50): Promise<CrdtSnapshotRecord[]> {
    return this.db.fmgMakeCollabCrdtSnapshotF22.findMany({
      where: { tenantId },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async deleteByDocument(tenantId: string, documentId: string): Promise<boolean> {
    const result = await this.db.fmgMakeCollabCrdtSnapshotF22.deleteMany({
      where: { tenantId, documentId },
    });
    return result.count > 0;
  }
}

export class PrismaReportScheduleRepository implements ReportScheduleRepository {
  constructor(private readonly db: Batch5PrismaClient) {}

  async create(
    data: Omit<ReportScheduleRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<ReportScheduleRecord> {
    return this.db.fmgMakeReportScheduleF23.create({ data });
  }

  async findById(tenantId: string, id: string): Promise<ReportScheduleRecord | null> {
    return this.db.fmgMakeReportScheduleF23.findFirst({ where: { id, tenantId } });
  }

  async list(tenantId: string, dashboardId?: string, limit = 50): Promise<ReportScheduleRecord[]> {
    return this.db.fmgMakeReportScheduleF23.findMany({
      where: dashboardId ? { tenantId, dashboardId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async updateStatus(tenantId: string, id: string, status: string): Promise<ReportScheduleRecord | null> {
    const existing = await this.findById(tenantId, id);
    if (!existing) {
      return null;
    }
    return this.db.fmgMakeReportScheduleF23.update({ where: { id: existing.id }, data: { status } });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeReportScheduleF23.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaDocumentExportJobRepository implements DocumentExportJobRepository {
  constructor(private readonly db: Batch5PrismaClient) {}

  async create(
    data: Omit<DocumentExportJobRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<DocumentExportJobRecord> {
    return this.db.fmgMakeDocumentExportJobF24.create({ data });
  }

  async list(tenantId: string, templateId?: string, limit = 50): Promise<DocumentExportJobRecord[]> {
    return this.db.fmgMakeDocumentExportJobF24.findMany({
      where: templateId ? { tenantId, templateId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.fmgMakeDocumentExportJobF24.deleteMany({ where: { id, tenantId } });
    return result.count > 0;
  }
}

export class PrismaExperimentAssignmentRepository implements ExperimentAssignmentRepository {
  constructor(private readonly db: Batch5PrismaClient) {}

  async upsert(
    data: Omit<ExperimentAssignmentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<ExperimentAssignmentRecord> {
    return this.db.fmgMakeExperimentAssignmentF25.upsert({
      where: {
        tenantId_flagKey_subjectId: {
          tenantId: data.tenantId,
          flagKey: data.flagKey,
          subjectId: data.subjectId,
        },
      },
      create: data,
      update: {
        bucket: data.bucket,
        rolloutPct: data.rolloutPct,
        variant: data.variant,
        overrideRule: data.overrideRule,
        cloudEventId: data.cloudEventId,
      },
    });
  }

  async list(tenantId: string, flagKey?: string, limit = 50): Promise<ExperimentAssignmentRecord[]> {
    return this.db.fmgMakeExperimentAssignmentF25.findMany({
      where: flagKey ? { tenantId, flagKey } : { tenantId },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async deleteByKey(tenantId: string, flagKey: string, subjectId: string): Promise<boolean> {
    const result = await this.db.fmgMakeExperimentAssignmentF25.deleteMany({
      where: { tenantId, flagKey, subjectId },
    });
    return result.count > 0;
  }
}
