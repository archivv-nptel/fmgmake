import {
  InMemoryCrdtRepository,
  InMemoryYjsWsRelayAdapter,
  computeDeterministicDigest,
  computeMissingOperations,
  computeSnapshotDigest,
  materializeState,
  mergeOperations,
} from "./repository";
import {
  type ApplyDeltaInput,
  type ApplyDeltaResult,
  CRDT_OWNERSHIP_METADATA,
  type ComputeDeltaInput,
  type ComputeDeltaResult,
  CrdtAuthorizationError,
  type CrdtCloudEvent,
  type CrdtCloudEventAction,
  type CrdtOperation,
  type CrdtOwnershipMetadata,
  type CrdtSnapshotRecord,
  CrdtValidationError,
  type DeliveryMode,
  type FlushOfflineQueueResult,
  type PresenceRecord,
  type RebacAction,
  type RebacActor,
  type RebacGrant,
  type RebacRole,
  type RemovePresenceInput,
  type RemovePresenceResult,
  type SlaSummary,
  type UpdatePresenceInput,
  type UpdatePresenceResult,
  type WsRelayAdapter,
} from "./types";

const ROLE_PERMISSIONS: Readonly<Record<RebacRole, readonly RebacAction[]>> = {
  owner: ["read", "write", "presence", "admin"],
  editor: ["read", "write", "presence"],
  viewer: ["read", "presence"],
};

const DEFAULT_PRESENCE_TTL_MS = 30_000;
const DEFAULT_MAX_CONCURRENT_EDITORS = 64;

export interface CrdtCollabServiceOptions {
  readonly repository?: InMemoryCrdtRepository;
  readonly relay?: WsRelayAdapter;
  readonly presenceTtlMs?: number;
  readonly maxConcurrentEditors?: number;
  readonly now?: () => number;
}

function assertNonEmpty(value: string, fieldName: string): void {
  if (value.trim().length === 0) {
    throw new CrdtValidationError(`${fieldName} must be a non-empty string`);
  }
}

function validateOperation(op: CrdtOperation): void {
  assertNonEmpty(op.opId, "operation.opId");
  assertNonEmpty(op.clientId, "operation.clientId");
  assertNonEmpty(op.path, "operation.path");
  if (!Number.isInteger(op.clock) || op.clock < 1) {
    throw new CrdtValidationError("operation.clock must be a positive integer");
  }
  if (!Number.isFinite(op.timestampMs) || op.timestampMs < 0) {
    throw new CrdtValidationError("operation.timestampMs must be a non-negative number");
  }
}

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clamped = Math.max(0, Math.min(sortedValues.length - 1, index));
  return sortedValues[clamped] ?? 0;
}

export class CrdtCollabService {
  private readonly repository: InMemoryCrdtRepository;
  private readonly relay: WsRelayAdapter;
  private readonly presenceTtlMs: number;
  private readonly maxConcurrentEditors: number;
  private readonly now: () => number;
  private eventSequence = 0;

  constructor(options: CrdtCollabServiceOptions = {}) {
    this.repository = options.repository ?? new InMemoryCrdtRepository();
    this.relay = options.relay ?? new InMemoryYjsWsRelayAdapter();
    this.presenceTtlMs = options.presenceTtlMs ?? DEFAULT_PRESENCE_TTL_MS;
    this.maxConcurrentEditors = options.maxConcurrentEditors ?? DEFAULT_MAX_CONCURRENT_EDITORS;
    this.now = options.now ?? (() => Date.now());
  }

  getOwnershipMetadata(): CrdtOwnershipMetadata {
    return CRDT_OWNERSHIP_METADATA;
  }

  isRelayHealthy(): boolean {
    return this.relay.isHealthy();
  }

  setRelayHealth(healthy: boolean): void {
    this.relay.setHealthy(healthy);
  }

  grantAccess(grant: RebacGrant): void {
    assertNonEmpty(grant.tenantId, "grant.tenantId");
    assertNonEmpty(grant.documentId, "grant.documentId");
    assertNonEmpty(grant.userId, "grant.userId");
    this.repository.grantRole(grant.tenantId, grant.documentId, grant.userId, grant.role);
  }

  getSnapshot(actor: RebacActor, documentId: string): CrdtSnapshotRecord | undefined {
    this.authorize(actor, documentId, "read");
    return this.repository.getSnapshot(actor.tenantId, documentId);
  }

  applyDelta(input: ApplyDeltaInput): ApplyDeltaResult {
    const startedMs = this.now();
    this.authorize(input.actor, input.documentId, "write");
    this.validateOperations(input.operations);

    const existing = this.repository.getSnapshot(input.actor.tenantId, input.documentId);
    const { merged, appliedCount, stateVector } = mergeOperations(
      existing?.operations ?? [],
      input.operations
    );
    const nowIso = new Date(this.now()).toISOString();
    const digest = computeSnapshotDigest(input.actor.tenantId, input.documentId, stateVector, merged);
    const nextVersion = this.computeNextVersion(existing, appliedCount);
    const snapshot: CrdtSnapshotRecord = {
      snapshotId:
        existing?.snapshotId ??
        `snap_${computeDeterministicDigest(`${input.actor.tenantId}:${input.documentId}`).slice(0, 12)}`,
      tableName: CRDT_OWNERSHIP_METADATA.tableName,
      tenantId: input.actor.tenantId,
      documentId: input.documentId,
      version: nextVersion,
      stateVector,
      operations: merged,
      materializedState: materializeState(merged),
      digest,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.repository.saveSnapshot(snapshot);

    const deltaForPeer = computeMissingOperations(merged, input.remoteStateVector ?? {});
    const delivery = this.deliverOrQueueDelta(snapshot, input.operations, nowIso);
    const activeEditors = this.repository.listActivePresence(
      input.actor.tenantId,
      input.documentId,
      this.now(),
      this.presenceTtlMs
    );
    const propagationMs = this.resolvePropagationMs(input.propagationMs, startedMs);
    this.repository.recordSlaSample({
      propagationMs,
      editorCount: Math.max(activeEditors.length, 1),
      recordedAt: nowIso,
    });

    const eventAction: CrdtCloudEventAction = delivery.degraded ? "delta_queued_offline" : "delta_synced";
    const cloudEvent = this.emitCloudEvent({
      tenantId: input.actor.tenantId,
      documentId: input.documentId,
      action: eventAction,
      version: snapshot.version,
      digest: snapshot.digest,
      editorCount: activeEditors.length,
      degraded: delivery.degraded,
      propagationMs,
      timeIso: nowIso,
    });

    return {
      snapshot,
      appliedCount,
      deltaForPeer,
      deliveryMode: delivery.deliveryMode,
      degraded: delivery.degraded,
      offlineQueueDepth: delivery.offlineQueueDepth,
      propagationMs,
      cloudEvent,
    };
  }

  computeDelta(input: ComputeDeltaInput): ComputeDeltaResult {
    this.authorize(input.actor, input.documentId, "read");
    const snapshot = this.repository.getSnapshot(input.actor.tenantId, input.documentId);
    if (!snapshot) {
      const emptyDigest = computeSnapshotDigest(input.actor.tenantId, input.documentId, {}, []);
      return {
        documentId: input.documentId,
        tenantId: input.actor.tenantId,
        version: 0,
        stateVector: {},
        missingOperations: [],
        digest: emptyDigest,
      };
    }
    const missingOperations = computeMissingOperations(snapshot.operations, input.remoteStateVector);
    return {
      documentId: snapshot.documentId,
      tenantId: snapshot.tenantId,
      version: snapshot.version,
      stateVector: snapshot.stateVector,
      missingOperations,
      digest: snapshot.digest,
    };
  }

  updatePresence(input: UpdatePresenceInput): UpdatePresenceResult {
    this.authorize(input.actor, input.documentId, "presence");
    assertNonEmpty(input.clientId, "clientId");
    assertNonEmpty(input.displayName, "displayName");
    assertNonEmpty(input.color, "color");
    if (!Number.isFinite(input.cursor.x) || !Number.isFinite(input.cursor.y)) {
      throw new CrdtValidationError("cursor coordinates must be finite numbers");
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const currentActive = this.repository.listActivePresence(
      input.actor.tenantId,
      input.documentId,
      nowMs,
      this.presenceTtlMs
    );
    const existingEntry = currentActive.find((item) => item.clientId === input.clientId);
    if (!existingEntry && currentActive.length >= this.maxConcurrentEditors) {
      throw new CrdtValidationError(`Maximum concurrent editors (${this.maxConcurrentEditors}) reached`);
    }

    const presence: PresenceRecord = {
      tenantId: input.actor.tenantId,
      documentId: input.documentId,
      clientId: input.clientId,
      userId: input.actor.userId,
      displayName: input.displayName,
      color: input.color,
      cursor: input.cursor,
      status: input.status ?? "active",
      connectedAt: existingEntry?.connectedAt ?? nowIso,
      lastHeartbeatAt: nowIso,
    };
    this.repository.upsertPresence(presence);

    const degraded = !this.relay.isHealthy();
    if (!degraded) {
      this.relay.broadcastPresence(presence);
    }

    const activeEditors = this.repository.listActivePresence(
      input.actor.tenantId,
      input.documentId,
      nowMs,
      this.presenceTtlMs
    );
    const snapshot = this.repository.getSnapshot(input.actor.tenantId, input.documentId);
    const cloudEvent = this.emitCloudEvent({
      tenantId: input.actor.tenantId,
      documentId: input.documentId,
      action: "presence_updated",
      version: snapshot?.version ?? 0,
      digest: snapshot?.digest ?? "",
      editorCount: activeEditors.length,
      degraded,
      propagationMs: 0,
      timeIso: nowIso,
    });

    return {
      presence,
      activeEditors,
      editorCount: activeEditors.length,
      degraded,
      cloudEvent,
    };
  }

  removePresence(input: RemovePresenceInput): RemovePresenceResult {
    this.authorize(input.actor, input.documentId, "presence");
    assertNonEmpty(input.clientId, "clientId");
    const removed = this.repository.removePresence(input.actor.tenantId, input.documentId, input.clientId);
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const activeEditors = this.repository.listActivePresence(
      input.actor.tenantId,
      input.documentId,
      nowMs,
      this.presenceTtlMs
    );
    const snapshot = this.repository.getSnapshot(input.actor.tenantId, input.documentId);
    const cloudEvent = this.emitCloudEvent({
      tenantId: input.actor.tenantId,
      documentId: input.documentId,
      action: "presence_removed",
      version: snapshot?.version ?? 0,
      digest: snapshot?.digest ?? "",
      editorCount: activeEditors.length,
      degraded: !this.relay.isHealthy(),
      propagationMs: 0,
      timeIso: nowIso,
    });
    return {
      removed,
      activeEditors,
      editorCount: activeEditors.length,
      cloudEvent,
    };
  }

  listPresence(actor: RebacActor, documentId: string): readonly PresenceRecord[] {
    this.authorize(actor, documentId, "read");
    return this.repository.listActivePresence(actor.tenantId, documentId, this.now(), this.presenceTtlMs);
  }

  flushOfflineQueue(actor: RebacActor, documentId: string): FlushOfflineQueueResult {
    this.authorize(actor, documentId, "write");
    const queue = this.repository.getOfflineQueue(actor.tenantId, documentId);
    if (!this.relay.isHealthy()) {
      return {
        documentId,
        tenantId: actor.tenantId,
        flushedCount: 0,
        remainingCount: queue.length,
        relayHealthy: false,
      };
    }
    const nowIso = new Date(this.now()).toISOString();
    for (const item of queue) {
      this.relay.sendDelta({
        contract: CRDT_OWNERSHIP_METADATA.contract,
        tenantId: item.tenantId,
        documentId: item.documentId,
        stateVector: item.stateVector,
        operations: item.operations,
        digest: item.digest,
        sentAt: nowIso,
      });
    }
    this.repository.clearOfflineQueue(actor.tenantId, documentId);
    const snapshot = this.repository.getSnapshot(actor.tenantId, documentId);
    const activeEditors = this.repository.listActivePresence(
      actor.tenantId,
      documentId,
      this.now(),
      this.presenceTtlMs
    );
    const cloudEvent = this.emitCloudEvent({
      tenantId: actor.tenantId,
      documentId,
      action: "offline_queue_flushed",
      version: snapshot?.version ?? 0,
      digest: snapshot?.digest ?? "",
      editorCount: activeEditors.length,
      degraded: false,
      propagationMs: 0,
      timeIso: nowIso,
    });
    return {
      documentId,
      tenantId: actor.tenantId,
      flushedCount: queue.length,
      remainingCount: 0,
      relayHealthy: true,
      cloudEvent,
    };
  }

  getSlaSummary(): SlaSummary {
    const samples = this.repository.listSlaSamples();
    const sortedLatencies = samples.map((sample) => sample.propagationMs).toSorted((a, b) => a - b);
    const p50Ms = computePercentile(sortedLatencies, 50);
    const p95Ms = computePercentile(sortedLatencies, 95);
    const maxMs = sortedLatencies.length > 0 ? (sortedLatencies[sortedLatencies.length - 1] ?? 0) : 0;
    let maxConcurrentEditors = 0;
    for (const sample of samples) {
      if (sample.editorCount > maxConcurrentEditors) {
        maxConcurrentEditors = sample.editorCount;
      }
    }
    return {
      sampleCount: samples.length,
      p50Ms,
      p95Ms,
      maxMs,
      maxConcurrentEditors,
      targetP95Ms: CRDT_OWNERSHIP_METADATA.slaTargetP95Ms,
      targetConcurrentEditors: CRDT_OWNERSHIP_METADATA.slaTargetConcurrentEditors,
      withinSla: p95Ms < CRDT_OWNERSHIP_METADATA.slaTargetP95Ms,
    };
  }

  listCloudEvents(documentId?: string): readonly CrdtCloudEvent[] {
    return this.repository.listCloudEvents(documentId);
  }

  getRelayAdapter(): WsRelayAdapter {
    return this.relay;
  }

  private authorize(actor: RebacActor, documentId: string, action: RebacAction): void {
    assertNonEmpty(actor.tenantId, "actor.tenantId");
    assertNonEmpty(actor.userId, "actor.userId");
    assertNonEmpty(documentId, "documentId");
    const role = this.repository.getRole(actor.tenantId, documentId, actor.userId);
    if (!role) {
      throw new CrdtAuthorizationError(
        `[SES-1] ReBAC denied: user ${actor.userId} has no grant on ${actor.tenantId}/${documentId}`
      );
    }
    const allowed = ROLE_PERMISSIONS[role];
    if (!allowed.includes(action)) {
      throw new CrdtAuthorizationError(
        `[SES-1] ReBAC denied: role ${role} cannot perform ${action} on ${documentId}`
      );
    }
  }

  private validateOperations(operations: readonly CrdtOperation[]): void {
    if (operations.length === 0) {
      throw new CrdtValidationError("operations must contain at least one CRDT operation");
    }
    for (const op of operations) {
      validateOperation(op);
    }
  }

  private computeNextVersion(existing: CrdtSnapshotRecord | undefined, appliedCount: number): number {
    if (!existing) {
      return 1;
    }
    return appliedCount > 0 ? existing.version + 1 : existing.version;
  }

  private resolvePropagationMs(explicitMs: number | undefined, startedMs: number): number {
    if (explicitMs !== undefined) {
      if (!Number.isFinite(explicitMs) || explicitMs < 0) {
        throw new CrdtValidationError("propagationMs must be a non-negative finite number");
      }
      return explicitMs;
    }
    return Math.max(0, this.now() - startedMs);
  }

  private deliverOrQueueDelta(
    snapshot: CrdtSnapshotRecord,
    incomingOps: readonly CrdtOperation[],
    nowIso: string
  ): {
    readonly deliveryMode: DeliveryMode;
    readonly degraded: boolean;
    readonly offlineQueueDepth: number;
  } {
    if (this.relay.isHealthy()) {
      this.relay.sendDelta({
        contract: CRDT_OWNERSHIP_METADATA.contract,
        tenantId: snapshot.tenantId,
        documentId: snapshot.documentId,
        stateVector: snapshot.stateVector,
        operations: incomingOps,
        digest: snapshot.digest,
        sentAt: nowIso,
      });
      return {
        deliveryMode: "ws-relay",
        degraded: false,
        offlineQueueDepth: this.repository.getOfflineQueue(snapshot.tenantId, snapshot.documentId).length,
      };
    }

    const queueDepth = this.repository.enqueueOfflineDelta({
      queueId: `off_${computeDeterministicDigest(`${snapshot.tenantId}:${snapshot.documentId}:${nowIso}:${snapshot.digest}`).slice(0, 12)}`,
      tenantId: snapshot.tenantId,
      documentId: snapshot.documentId,
      operations: incomingOps,
      stateVector: snapshot.stateVector,
      digest: snapshot.digest,
      queuedAt: nowIso,
    });
    return {
      deliveryMode: "degraded-offline-queue",
      degraded: true,
      offlineQueueDepth: queueDepth,
    };
  }

  private emitCloudEvent(params: {
    readonly tenantId: string;
    readonly documentId: string;
    readonly action: CrdtCloudEventAction;
    readonly version: number;
    readonly digest: string;
    readonly editorCount: number;
    readonly degraded: boolean;
    readonly propagationMs: number;
    readonly timeIso: string;
  }): CrdtCloudEvent {
    this.eventSequence += 1;
    const idSeed = `${params.tenantId}:${params.documentId}:${params.action}:${this.eventSequence}:${params.digest}`;
    const event: CrdtCloudEvent = {
      specversion: "1.0",
      id: `evt_${computeDeterministicDigest(idSeed).slice(0, 16)}`,
      source: "/collab/crdt/r11",
      type: CRDT_OWNERSHIP_METADATA.cloudEventType,
      subject: `${params.tenantId}/${params.documentId}`,
      time: params.timeIso,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        documentId: params.documentId,
        action: params.action,
        version: params.version,
        digest: params.digest,
        editorCount: params.editorCount,
        degraded: params.degraded,
        propagationMs: params.propagationMs,
        ownershipId: CRDT_OWNERSHIP_METADATA.ownershipId,
        contract: CRDT_OWNERSHIP_METADATA.contract,
      },
    };
    this.repository.recordCloudEvent(event);
    return event;
  }
}

export function createCrdtCollabService(options: CrdtCollabServiceOptions = {}): CrdtCollabService {
  return new CrdtCollabService(options);
}
