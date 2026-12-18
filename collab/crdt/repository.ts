import type {
  CrdtCloudEvent,
  CrdtOperation,
  CrdtSnapshotRecord,
  CrdtValue,
  OfflineQueuedDelta,
  PresenceRecord,
  RebacRole,
  SlaSample,
  StateVector,
  WsRelayAdapter,
  WsRelayPacket,
} from "./types";

const FNV_PRIME = 0x01000193;
const FNV_SEEDS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35] as const;

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeDeterministicDigest(payload: string): string {
  const lane0 = fnv1a32(`0:${payload}`, FNV_SEEDS[0]);
  const lane1 = fnv1a32(`1:${payload}`, FNV_SEEDS[1]);
  const lane2 = fnv1a32(`2:${payload}`, FNV_SEEDS[2]);
  const lane3 = fnv1a32(`3:${payload}`, FNV_SEEDS[3]);
  return `${lane0}${lane1}${lane2}${lane3}`;
}

export function compareOperations(a: CrdtOperation, b: CrdtOperation): number {
  if (a.clock !== b.clock) {
    return a.clock - b.clock;
  }
  if (a.clientId !== b.clientId) {
    return a.clientId.localeCompare(b.clientId);
  }
  return a.opId.localeCompare(b.opId);
}

export function sortOperationsDeterministically(operations: readonly CrdtOperation[]): CrdtOperation[] {
  return operations.toSorted(compareOperations);
}

export function mergeStateVectors(a: StateVector, b: StateVector): StateVector {
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).toSorted();
  const merged: StateVector = {};
  for (const key of keys) {
    const aClock = a[key] ?? 0;
    const bClock = b[key] ?? 0;
    merged[key] = Math.max(aClock, bClock);
  }
  return merged;
}

export function deriveStateVector(operations: readonly CrdtOperation[]): StateVector {
  const clocks = new Map<string, number>();
  for (const op of operations) {
    const prev = clocks.get(op.clientId) ?? 0;
    if (op.clock > prev) {
      clocks.set(op.clientId, op.clock);
    }
  }
  const sortedClients = Array.from(clocks.keys()).toSorted();
  const vector: StateVector = {};
  for (const clientId of sortedClients) {
    vector[clientId] = clocks.get(clientId) ?? 0;
  }
  return vector;
}

export function mergeOperations(
  existing: readonly CrdtOperation[],
  incoming: readonly CrdtOperation[]
): {
  readonly merged: CrdtOperation[];
  readonly appliedCount: number;
  readonly stateVector: StateVector;
} {
  const opMap = new Map<string, CrdtOperation>();
  for (const op of existing) {
    opMap.set(`${op.clientId}:${op.clock}:${op.opId}`, op);
  }
  let appliedCount = 0;
  for (const op of incoming) {
    const key = `${op.clientId}:${op.clock}:${op.opId}`;
    if (!opMap.has(key)) {
      opMap.set(key, op);
      appliedCount += 1;
    }
  }
  const merged = sortOperationsDeterministically(Array.from(opMap.values()));
  const stateVector = deriveStateVector(merged);
  return { merged, appliedCount, stateVector };
}

export function materializeState(operations: readonly CrdtOperation[]): Record<string, CrdtValue> {
  const sorted = sortOperationsDeterministically(operations);
  const stateMap = new Map<string, CrdtValue>();
  for (const op of sorted) {
    if (op.deleted === true) {
      stateMap.delete(op.path);
    } else {
      stateMap.set(op.path, op.value);
    }
  }
  const orderedKeys = Array.from(stateMap.keys()).toSorted();
  const result: Record<string, CrdtValue> = {};
  for (const key of orderedKeys) {
    const val = stateMap.get(key);
    if (val !== undefined) {
      result[key] = val;
    }
  }
  return result;
}

export function computeMissingOperations(
  operations: readonly CrdtOperation[],
  remoteStateVector: StateVector
): CrdtOperation[] {
  const missing = operations.filter((op) => {
    const peerClock = remoteStateVector[op.clientId] ?? 0;
    return op.clock > peerClock;
  });
  return sortOperationsDeterministically(missing);
}

export function computeSnapshotDigest(
  tenantId: string,
  documentId: string,
  stateVector: StateVector,
  operations: readonly CrdtOperation[]
): string {
  const canonical = JSON.stringify({
    tenantId,
    documentId,
    stateVector,
    operations: sortOperationsDeterministically(operations),
  });
  return computeDeterministicDigest(canonical);
}

function docKey(tenantId: string, documentId: string): string {
  return `${tenantId}::${documentId}`;
}

function grantKey(tenantId: string, documentId: string, userId: string): string {
  return `${tenantId}::${documentId}::${userId}`;
}

export class InMemoryCrdtRepository {
  private readonly snapshots = new Map<string, CrdtSnapshotRecord>();
  private readonly presenceByDoc = new Map<string, Map<string, PresenceRecord>>();
  private readonly grants = new Map<string, RebacRole>();
  private readonly offlineQueues = new Map<string, OfflineQueuedDelta[]>();
  private readonly cloudEvents: CrdtCloudEvent[] = [];
  private readonly slaSamples: SlaSample[] = [];

  getSnapshot(tenantId: string, documentId: string): CrdtSnapshotRecord | undefined {
    return this.snapshots.get(docKey(tenantId, documentId));
  }

  saveSnapshot(record: CrdtSnapshotRecord): CrdtSnapshotRecord {
    this.snapshots.set(docKey(record.tenantId, record.documentId), record);
    return record;
  }

  listSnapshotsByTenant(tenantId: string): CrdtSnapshotRecord[] {
    const matching: CrdtSnapshotRecord[] = [];
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.tenantId === tenantId) {
        matching.push(snapshot);
      }
    }
    return matching.toSorted((a, b) => a.documentId.localeCompare(b.documentId));
  }

  grantRole(tenantId: string, documentId: string, userId: string, role: RebacRole): void {
    this.grants.set(grantKey(tenantId, documentId, userId), role);
  }

  getRole(tenantId: string, documentId: string, userId: string): RebacRole | undefined {
    return this.grants.get(grantKey(tenantId, documentId, userId));
  }

  upsertPresence(record: PresenceRecord): void {
    const key = docKey(record.tenantId, record.documentId);
    const docPresence = this.presenceByDoc.get(key) ?? new Map<string, PresenceRecord>();
    docPresence.set(record.clientId, record);
    this.presenceByDoc.set(key, docPresence);
  }

  removePresence(tenantId: string, documentId: string, clientId: string): boolean {
    const docPresence = this.presenceByDoc.get(docKey(tenantId, documentId));
    if (!docPresence) {
      return false;
    }
    return docPresence.delete(clientId);
  }

  listActivePresence(tenantId: string, documentId: string, nowMs: number, ttlMs: number): PresenceRecord[] {
    const docPresence = this.presenceByDoc.get(docKey(tenantId, documentId));
    if (!docPresence) {
      return [];
    }
    const active: PresenceRecord[] = [];
    for (const [clientId, entry] of docPresence.entries()) {
      const lastMs = Date.parse(entry.lastHeartbeatAt);
      if (Number.isNaN(lastMs) || nowMs - lastMs > ttlMs) {
        docPresence.delete(clientId);
      } else {
        active.push(entry);
      }
    }
    return active.toSorted((a, b) => a.clientId.localeCompare(b.clientId));
  }

  enqueueOfflineDelta(delta: OfflineQueuedDelta): number {
    const key = docKey(delta.tenantId, delta.documentId);
    const queue = this.offlineQueues.get(key) ?? [];
    queue.push(delta);
    this.offlineQueues.set(key, queue);
    return queue.length;
  }

  getOfflineQueue(tenantId: string, documentId: string): readonly OfflineQueuedDelta[] {
    return this.offlineQueues.get(docKey(tenantId, documentId)) ?? [];
  }

  clearOfflineQueue(tenantId: string, documentId: string): void {
    this.offlineQueues.delete(docKey(tenantId, documentId));
  }

  recordCloudEvent(event: CrdtCloudEvent): void {
    this.cloudEvents.push(event);
  }

  listCloudEvents(documentId?: string): readonly CrdtCloudEvent[] {
    if (!documentId) {
      return [...this.cloudEvents];
    }
    return this.cloudEvents.filter((event) => event.data.documentId === documentId);
  }

  recordSlaSample(sample: SlaSample): void {
    this.slaSamples.push(sample);
  }

  listSlaSamples(): readonly SlaSample[] {
    return [...this.slaSamples];
  }

  reset(): void {
    this.snapshots.clear();
    this.presenceByDoc.clear();
    this.grants.clear();
    this.offlineQueues.clear();
    this.cloudEvents.length = 0;
    this.slaSamples.length = 0;
  }
}

export class InMemoryYjsWsRelayAdapter implements WsRelayAdapter {
  private healthy = true;
  private readonly sentPackets: WsRelayPacket[] = [];
  private readonly broadcastedPresence: PresenceRecord[] = [];

  isHealthy(): boolean {
    return this.healthy;
  }

  setHealthy(healthy: boolean): void {
    this.healthy = healthy;
  }

  sendDelta(packet: WsRelayPacket): void {
    if (!this.healthy) {
      throw new Error("Yjs WebSocket relay unavailable");
    }
    this.sentPackets.push(packet);
  }

  broadcastPresence(presence: PresenceRecord): void {
    if (!this.healthy) {
      throw new Error("Yjs WebSocket relay unavailable");
    }
    this.broadcastedPresence.push(presence);
  }

  getSentPackets(): readonly WsRelayPacket[] {
    return [...this.sentPackets];
  }

  getBroadcastedPresence(): readonly PresenceRecord[] {
    return [...this.broadcastedPresence];
  }

  reset(): void {
    this.healthy = true;
    this.sentPackets.length = 0;
    this.broadcastedPresence.length = 0;
  }
}
