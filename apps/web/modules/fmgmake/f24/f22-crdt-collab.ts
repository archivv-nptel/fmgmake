import { sha256Hex } from "../crypto";
import { type CrdtDeltaSyncInput } from "./schemas";

export const F22_CLOUDEVENT_TYPE = "com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1";

export interface CrdtSnapshotRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly documentId: string;
  readonly version: number;
  readonly stateVectorHash: string;
  readonly deltaPayloadJson: string;
  readonly activeEditors: number;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CrdtSnapshotRepository {
  findByDocument(tenantId: string, documentId: string): Promise<CrdtSnapshotRecord | null>;
  upsert(data: Omit<CrdtSnapshotRecord, "id" | "createdAt" | "updatedAt">): Promise<CrdtSnapshotRecord>;
  list(tenantId: string, limit?: number): Promise<CrdtSnapshotRecord[]>;
  deleteByDocument(tenantId: string, documentId: string): Promise<boolean>;
}

export class CrdtConflictError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionCrdtCollabService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: CrdtSnapshotRepository) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async syncDelta(
    tenantId: string,
    input: CrdtDeltaSyncInput
  ): Promise<{ record: CrdtSnapshotRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const degraded = this.isDegraded(tenantId);
    if (degraded) {
      throw new CrdtConflictError(
        503,
        "COLLAB_DEGRADED_READONLY",
        "Multiplayer CRDT delta writes are paused while tenant collab service is degraded"
      );
    }

    const existing = await this.repo.findByDocument(tenantId, input.documentId);
    const currentVersion = existing?.version ?? 0;

    if (input.expectedVersion !== undefined && input.expectedVersion !== currentVersion) {
      throw new CrdtConflictError(
        409,
        "CRDT_VERSION_CONFLICT",
        `Expected version ${input.expectedVersion} does not match current version ${currentVersion}`
      );
    }

    const mergedDelta = existing
      ? { ...(JSON.parse(existing.deltaPayloadJson) as Record<string, unknown>), ...input.delta }
      : input.delta;
    const deltaPayloadJson = JSON.stringify(mergedDelta);
    const nextVersion = currentVersion + 1;
    const stateVectorHash = await sha256Hex(
      `${tenantId}:${input.documentId}:v${nextVersion}:${deltaPayloadJson}`
    );
    const cloudEventId = `ce-f22-${stateVectorHash.slice(0, 16)}`;

    const record = await this.repo.upsert({
      tenantId,
      documentId: input.documentId,
      version: nextVersion,
      stateVectorHash,
      deltaPayloadJson,
      activeEditors: input.activeEditors,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r11-crdt-collab",
      type: F22_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.documentId}`,
      time: record.updatedAt.toISOString(),
      data: {
        tenantId,
        documentId: record.documentId,
        version: record.version,
        stateVectorHash: record.stateVectorHash,
        activeEditors: record.activeEditors,
      },
    };

    return { record, cloudEvent, degraded };
  }

  async listSnapshots(tenantId: string): Promise<{ degraded: boolean; records: CrdtSnapshotRecord[] }> {
    const records = await this.repo.list(tenantId, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getDocumentById(tenantId: string, id: string): Promise<CrdtSnapshotRecord | null> {
    const byDoc = await this.repo.findByDocument(tenantId, id);
    if (byDoc && byDoc.tenantId === tenantId) {
      return byDoc;
    }
    const records = await this.repo.list(tenantId, 100);
    return (
      records.find(
        (record) => record.tenantId === tenantId && (record.id === id || record.documentId === id)
      ) ?? null
    );
  }

  async deleteSnapshot(tenantId: string, documentId: string): Promise<boolean> {
    return this.repo.deleteByDocument(tenantId, documentId);
  }
}
