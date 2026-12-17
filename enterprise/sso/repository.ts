import {
  type AuditLogEntry,
  type EnterpriseSsoCloudEvent,
  GENESIS_AUDIT_HASH,
  type IdpHealthStatus,
  type RebacTupleRecord,
  type ScimSyncBatchRecord,
  type SlaPropagationSample,
  type StoredIdpConfig,
} from "./types";

const HASH_SEEDS: readonly number[] = [
  0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
];

const HASH_PRIMES: readonly number[] = [
  0x01000193, 0x0100019b, 0x010001b1, 0x010001c7, 0x010001d3, 0x010001e5, 0x010001f3, 0x01000201,
];

function mixLane(seed: number, prime: number, input: string, salt: number): number {
  let state = (seed ^ (input.length * prime) ^ salt) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    state = Math.imul(state ^ (code + i * 31 + salt), prime) >>> 0;
    state = ((state << 13) | (state >>> 19)) >>> 0;
  }
  state = Math.imul(state ^ (state >>> 16), 0x85ebca6b) >>> 0;
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35) >>> 0;
  return (state ^ (state >>> 16)) >>> 0;
}

export function computeDeterministicHash(input: string): string {
  const parts: string[] = [];
  for (let lane = 0; lane < HASH_SEEDS.length; lane += 1) {
    const seed = HASH_SEEDS[lane] ?? 0x811c9dc5;
    const prime = HASH_PRIMES[lane] ?? 0x01000193;
    const value = mixLane(seed, prime, input, (lane + 1) * 0x9e37);
    parts.push(value.toString(16).padStart(8, "0"));
  }
  return parts.join("");
}

export function computeAuditEntryHash(entry: Omit<AuditLogEntry, "entryHash">): string {
  const canonical = [
    String(entry.sequence),
    entry.tenantId,
    entry.timestamp,
    entry.actorId,
    entry.action,
    entry.resourceId,
    entry.outcome,
    entry.details,
    entry.previousHash,
  ].join("|");
  return computeDeterministicHash(canonical);
}

export interface EnterpriseSsoRepository {
  saveIdpConfig(record: StoredIdpConfig): void;
  getIdpConfig(tenantId: string, idpId: string): StoredIdpConfig | undefined;
  listIdpConfigs(tenantId?: string): readonly StoredIdpConfig[];
  updateIdpHealth(
    tenantId: string,
    idpId: string,
    status: IdpHealthStatus,
    reason: string,
    updatedAt: string
  ): StoredIdpConfig | undefined;
  listTuples(tenantId: string): readonly RebacTupleRecord[];
  replaceIdpTuplesAtomically(
    tenantId: string,
    idpId: string,
    nextTuples: readonly RebacTupleRecord[],
    batchRecord: ScimSyncBatchRecord
  ): { readonly previousCount: number; readonly activeCount: number };
  recordBatch(batchRecord: ScimSyncBatchRecord): void;
  listBatches(tenantId?: string): readonly ScimSyncBatchRecord[];
  appendAuditEntry(entry: Omit<AuditLogEntry, "sequence" | "previousHash" | "entryHash">): AuditLogEntry;
  listAuditEntries(tenantId: string): readonly AuditLogEntry[];
  saveCloudEvent(event: EnterpriseSsoCloudEvent): void;
  listCloudEvents(tenantId?: string): readonly EnterpriseSsoCloudEvent[];
  recordSlaSample(sample: SlaPropagationSample): void;
  listSlaSamples(tenantId?: string): readonly SlaPropagationSample[];
}

function makeIdpKey(tenantId: string, idpId: string): string {
  return `${tenantId}::${idpId}`;
}

export class InMemoryEnterpriseSsoRepository implements EnterpriseSsoRepository {
  private readonly idpConfigs = new Map<string, StoredIdpConfig>();
  private readonly tenantTuples = new Map<string, RebacTupleRecord[]>();
  private readonly syncBatches: ScimSyncBatchRecord[] = [];
  private readonly auditLogs = new Map<string, AuditLogEntry[]>();
  private readonly cloudEvents: EnterpriseSsoCloudEvent[] = [];
  private readonly slaSamples: SlaPropagationSample[] = [];

  saveIdpConfig(record: StoredIdpConfig): void {
    const key = makeIdpKey(record.config.tenantId, record.config.idpId);
    this.idpConfigs.set(key, record);
  }

  getIdpConfig(tenantId: string, idpId: string): StoredIdpConfig | undefined {
    return this.idpConfigs.get(makeIdpKey(tenantId, idpId));
  }

  listIdpConfigs(tenantId?: string): readonly StoredIdpConfig[] {
    const items = Array.from(this.idpConfigs.values());
    const filtered = tenantId ? items.filter((item) => item.config.tenantId === tenantId) : items;
    return filtered.toSorted((a, b) => a.config.idpId.localeCompare(b.config.idpId));
  }

  updateIdpHealth(
    tenantId: string,
    idpId: string,
    status: IdpHealthStatus,
    reason: string,
    updatedAt: string
  ): StoredIdpConfig | undefined {
    const existing = this.getIdpConfig(tenantId, idpId);
    if (!existing) {
      return undefined;
    }
    const updated: StoredIdpConfig = {
      config: existing.config,
      healthStatus: status,
      healthReason: reason,
      registeredAt: existing.registeredAt,
      updatedAt,
    };
    this.saveIdpConfig(updated);
    return updated;
  }

  listTuples(tenantId: string): readonly RebacTupleRecord[] {
    const list = this.tenantTuples.get(tenantId) ?? [];
    return list.toSorted((a, b) => a.tupleId.localeCompare(b.tupleId));
  }

  replaceIdpTuplesAtomically(
    tenantId: string,
    idpId: string,
    nextTuples: readonly RebacTupleRecord[],
    batchRecord: ScimSyncBatchRecord
  ): { readonly previousCount: number; readonly activeCount: number } {
    const current = this.tenantTuples.get(tenantId) ?? [];
    const preserved = current.filter((tuple) => tuple.idpId !== idpId);
    const previousIdpCount = current.length - preserved.length;
    const merged = [...preserved, ...nextTuples];
    this.tenantTuples.set(tenantId, merged);
    this.syncBatches.push(batchRecord);
    return {
      previousCount: previousIdpCount,
      activeCount: merged.length,
    };
  }

  recordBatch(batchRecord: ScimSyncBatchRecord): void {
    this.syncBatches.push(batchRecord);
  }

  listBatches(tenantId?: string): readonly ScimSyncBatchRecord[] {
    const filtered = tenantId
      ? this.syncBatches.filter((batch) => batch.tenantId === tenantId)
      : [...this.syncBatches];
    return filtered.toSorted((a, b) => a.syncedAt.localeCompare(b.syncedAt));
  }

  appendAuditEntry(entry: Omit<AuditLogEntry, "sequence" | "previousHash" | "entryHash">): AuditLogEntry {
    const chain = this.auditLogs.get(entry.tenantId) ?? [];
    const previous = chain[chain.length - 1];
    const sequence = previous ? previous.sequence + 1 : 1;
    const previousHash = previous ? previous.entryHash : GENESIS_AUDIT_HASH;
    const unsignedEntry: Omit<AuditLogEntry, "entryHash"> = {
      sequence,
      tenantId: entry.tenantId,
      timestamp: entry.timestamp,
      actorId: entry.actorId,
      action: entry.action,
      resourceId: entry.resourceId,
      outcome: entry.outcome,
      details: entry.details,
      previousHash,
    };
    const fullEntry: AuditLogEntry = {
      ...unsignedEntry,
      entryHash: computeAuditEntryHash(unsignedEntry),
    };
    chain.push(fullEntry);
    this.auditLogs.set(entry.tenantId, chain);
    return fullEntry;
  }

  listAuditEntries(tenantId: string): readonly AuditLogEntry[] {
    const chain = this.auditLogs.get(tenantId) ?? [];
    return chain.toSorted((a, b) => a.sequence - b.sequence);
  }

  tamperAuditEntryForTesting(tenantId: string, sequence: number, mutatedDetails: string): boolean {
    const chain = this.auditLogs.get(tenantId);
    if (!chain) {
      return false;
    }
    const index = chain.findIndex((item) => item.sequence === sequence);
    if (index < 0) {
      return false;
    }
    const target = chain[index];
    if (!target) {
      return false;
    }
    chain[index] = {
      ...target,
      details: mutatedDetails,
    };
    return true;
  }

  saveCloudEvent(event: EnterpriseSsoCloudEvent): void {
    this.cloudEvents.push(event);
  }

  listCloudEvents(tenantId?: string): readonly EnterpriseSsoCloudEvent[] {
    if (!tenantId) {
      return [...this.cloudEvents];
    }
    return this.cloudEvents.filter((event) => event.data["tenantId"] === tenantId);
  }

  recordSlaSample(sample: SlaPropagationSample): void {
    this.slaSamples.push(sample);
  }

  listSlaSamples(tenantId?: string): readonly SlaPropagationSample[] {
    if (!tenantId) {
      return [...this.slaSamples];
    }
    return this.slaSamples.filter((sample) => sample.tenantId === tenantId);
  }
}
