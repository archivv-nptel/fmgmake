export const CRDT_OWNERSHIP_METADATA = {
  featureId: "R22-F22",
  moduleDir: "collab/crdt",
  ownershipId: "OWN-06",
  contract: "contracts.collab.yjs.ws.v1",
  adapterPattern: "THIN-ADAPTER",
  owner: "R11",
  tableName: "fmgmake_collab_crdt_snapshots_f22",
  cloudEventType: "com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1",
  slaTargetP95Ms: 40,
  slaTargetConcurrentEditors: 25,
} as const;

export type CrdtOwnershipMetadata = typeof CRDT_OWNERSHIP_METADATA;

export type StateVector = Record<string, number>;

export type CrdtValue = string | number | boolean | null;

export interface CrdtOperation {
  readonly opId: string;
  readonly clientId: string;
  readonly clock: number;
  readonly path: string;
  readonly value: CrdtValue;
  readonly timestampMs: number;
  readonly deleted?: boolean;
}

export interface CrdtSnapshotRecord {
  readonly snapshotId: string;
  readonly tableName: "fmgmake_collab_crdt_snapshots_f22";
  readonly tenantId: string;
  readonly documentId: string;
  readonly version: number;
  readonly stateVector: StateVector;
  readonly operations: readonly CrdtOperation[];
  readonly materializedState: Record<string, CrdtValue>;
  readonly digest: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CursorPosition {
  readonly x: number;
  readonly y: number;
  readonly nodeId?: string;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
}

export type PresenceStatus = "active" | "idle" | "away";

export interface PresenceRecord {
  readonly tenantId: string;
  readonly documentId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly color: string;
  readonly cursor: CursorPosition;
  readonly status: PresenceStatus;
  readonly connectedAt: string;
  readonly lastHeartbeatAt: string;
}

export type RebacRole = "owner" | "editor" | "viewer";

export type RebacAction = "read" | "write" | "presence" | "admin";

export interface RebacActor {
  readonly userId: string;
  readonly tenantId: string;
}

export interface RebacGrant {
  readonly tenantId: string;
  readonly documentId: string;
  readonly userId: string;
  readonly role: RebacRole;
}

export type DeliveryMode = "ws-relay" | "degraded-offline-queue";

export interface OfflineQueuedDelta {
  readonly queueId: string;
  readonly tenantId: string;
  readonly documentId: string;
  readonly operations: readonly CrdtOperation[];
  readonly stateVector: StateVector;
  readonly digest: string;
  readonly queuedAt: string;
}

export type CrdtCloudEventAction =
  | "delta_synced"
  | "delta_queued_offline"
  | "offline_queue_flushed"
  | "presence_updated"
  | "presence_removed";

export interface CrdtCloudEventData {
  readonly tenantId: string;
  readonly documentId: string;
  readonly action: CrdtCloudEventAction;
  readonly version: number;
  readonly digest: string;
  readonly editorCount: number;
  readonly degraded: boolean;
  readonly propagationMs: number;
  readonly ownershipId: "OWN-06";
  readonly contract: "contracts.collab.yjs.ws.v1";
}

export interface CrdtCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1";
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: CrdtCloudEventData;
}

export interface SlaSample {
  readonly propagationMs: number;
  readonly editorCount: number;
  readonly recordedAt: string;
}

export interface SlaSummary {
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly maxConcurrentEditors: number;
  readonly targetP95Ms: number;
  readonly targetConcurrentEditors: number;
  readonly withinSla: boolean;
}

export interface WsRelayPacket {
  readonly contract: "contracts.collab.yjs.ws.v1";
  readonly tenantId: string;
  readonly documentId: string;
  readonly stateVector: StateVector;
  readonly operations: readonly CrdtOperation[];
  readonly digest: string;
  readonly sentAt: string;
}

export interface WsRelayAdapter {
  isHealthy(): boolean;
  setHealthy(healthy: boolean): void;
  sendDelta(packet: WsRelayPacket): void;
  broadcastPresence(presence: PresenceRecord): void;
  getSentPackets(): readonly WsRelayPacket[];
}

export interface ApplyDeltaInput {
  readonly actor: RebacActor;
  readonly documentId: string;
  readonly operations: readonly CrdtOperation[];
  readonly remoteStateVector?: StateVector;
  readonly propagationMs?: number;
}

export interface ApplyDeltaResult {
  readonly snapshot: CrdtSnapshotRecord;
  readonly appliedCount: number;
  readonly deltaForPeer: readonly CrdtOperation[];
  readonly deliveryMode: DeliveryMode;
  readonly degraded: boolean;
  readonly offlineQueueDepth: number;
  readonly propagationMs: number;
  readonly cloudEvent: CrdtCloudEvent;
}

export interface ComputeDeltaInput {
  readonly actor: RebacActor;
  readonly documentId: string;
  readonly remoteStateVector: StateVector;
}

export interface ComputeDeltaResult {
  readonly documentId: string;
  readonly tenantId: string;
  readonly version: number;
  readonly stateVector: StateVector;
  readonly missingOperations: readonly CrdtOperation[];
  readonly digest: string;
}

export interface UpdatePresenceInput {
  readonly actor: RebacActor;
  readonly documentId: string;
  readonly clientId: string;
  readonly displayName: string;
  readonly color: string;
  readonly cursor: CursorPosition;
  readonly status?: PresenceStatus;
}

export interface UpdatePresenceResult {
  readonly presence: PresenceRecord;
  readonly activeEditors: readonly PresenceRecord[];
  readonly editorCount: number;
  readonly degraded: boolean;
  readonly cloudEvent: CrdtCloudEvent;
}

export interface RemovePresenceInput {
  readonly actor: RebacActor;
  readonly documentId: string;
  readonly clientId: string;
}

export interface RemovePresenceResult {
  readonly removed: boolean;
  readonly activeEditors: readonly PresenceRecord[];
  readonly editorCount: number;
  readonly cloudEvent: CrdtCloudEvent;
}

export interface FlushOfflineQueueResult {
  readonly documentId: string;
  readonly tenantId: string;
  readonly flushedCount: number;
  readonly remainingCount: number;
  readonly relayHealthy: boolean;
  readonly cloudEvent?: CrdtCloudEvent;
}

export class CrdtAuthorizationError extends Error {
  readonly statusCode = 403;
  readonly code = "REBAC_FORBIDDEN";

  constructor(message: string) {
    super(message);
    this.name = "CrdtAuthorizationError";
  }
}

export class CrdtValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "CRDT_VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "CrdtValidationError";
  }
}
