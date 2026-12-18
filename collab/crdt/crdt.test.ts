import { describe, expect, test } from "vitest";
import {
  CRDT_OWNERSHIP_METADATA,
  CrdtAuthorizationError,
  type CrdtOperation,
  CrdtValidationError,
  type RebacActor,
  computeDeterministicDigest,
  createCrdtCollabService,
} from "./index";

const TENANT_A = "tenant-alpha";
const TENANT_B = "tenant-beta";
const DOC_ID = "doc-canvas-01";

const ALICE: RebacActor = { userId: "user-alice", tenantId: TENANT_A };
const BOB: RebacActor = { userId: "user-bob", tenantId: TENANT_A };
const VIEWER: RebacActor = { userId: "user-viewer", tenantId: TENANT_A };
const OUTSIDER: RebacActor = { userId: "user-mallory", tenantId: TENANT_B };

function makeOp(
  opId: string,
  clientId: string,
  clock: number,
  path: string,
  value: string | number | boolean | null,
  deleted?: boolean
): CrdtOperation {
  return {
    opId,
    clientId,
    clock,
    path,
    value,
    timestampMs: 1_700_000_000_000 + clock * 10,
    ...(deleted !== undefined ? { deleted } : {}),
  };
}

describe("R22-F22 CRDT multiplayer co-editing & presence", () => {
  test("exposes OWN-06 ownership metadata and fmgmake_collab_crdt_snapshots_f22 table model", () => {
    const service = createCrdtCollabService();
    const meta = service.getOwnershipMetadata();
    expect(meta.ownershipId).toBe("OWN-06");
    expect(meta.contract).toBe("contracts.collab.yjs.ws.v1");
    expect(meta.adapterPattern).toBe("THIN-ADAPTER");
    expect(meta.owner).toBe("R11");
    expect(meta.tableName).toBe("fmgmake_collab_crdt_snapshots_f22");
    expect(meta.cloudEventType).toBe("com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1");
    expect(meta.slaTargetP95Ms).toBe(40);
    expect(meta.slaTargetConcurrentEditors).toBe(25);
  });

  test("merges concurrent CRDT deltas deterministically regardless of arrival order", () => {
    const opsA: CrdtOperation[] = [
      makeOp("op-1", "client-a", 1, "nodes.n1.title", "Header A"),
      makeOp("op-2", "client-a", 2, "nodes.n2.x", 120),
    ];
    const opsB: CrdtOperation[] = [
      makeOp("op-3", "client-b", 1, "nodes.n1.title", "Header B"),
      makeOp("op-4", "client-b", 2, "nodes.n3.color", "#2563eb"),
    ];

    const service1 = createCrdtCollabService({ now: () => 1_700_000_001_000 });
    service1.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "owner" });
    service1.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: opsA });
    const res1 = service1.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: opsB });

    const service2 = createCrdtCollabService({ now: () => 1_700_000_001_000 });
    service2.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "owner" });
    service2.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: opsB });
    const res2 = service2.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: opsA });

    expect(res1.snapshot.tableName).toBe(CRDT_OWNERSHIP_METADATA.tableName);
    expect(res1.snapshot.stateVector).toEqual({ "client-a": 2, "client-b": 2 });
    expect(res1.snapshot.stateVector).toEqual(res2.snapshot.stateVector);
    expect(res1.snapshot.materializedState).toEqual(res2.snapshot.materializedState);
    expect(res1.snapshot.digest).toBe(res2.snapshot.digest);
    expect(res1.snapshot.operations).toHaveLength(4);
  });

  test("handles idempotent duplicate operations without inflating applied count or version", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    const op = makeOp("op-dup", "client-a", 1, "canvas.zoom", 1.5);
    const first = service.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: [op] });
    const second = service.applyDelta({ actor: ALICE, documentId: DOC_ID, operations: [op] });

    expect(first.appliedCount).toBe(1);
    expect(first.snapshot.version).toBe(1);
    expect(second.appliedCount).toBe(0);
    expect(second.snapshot.version).toBe(1);
    expect(second.snapshot.operations).toHaveLength(1);
  });

  test("computes conflict-free state-vector deltas for lagging peers", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: VIEWER.userId, role: "viewer" });

    service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [
        makeOp("op-1", "client-a", 1, "nodes.a", "v1"),
        makeOp("op-2", "client-a", 2, "nodes.a", "v2"),
        makeOp("op-3", "client-b", 1, "nodes.b", true),
      ],
    });

    const delta = service.computeDelta({
      actor: VIEWER,
      documentId: DOC_ID,
      remoteStateVector: { "client-a": 1 },
    });

    expect(delta.missingOperations).toHaveLength(2);
    expect(delta.missingOperations.map((op) => op.opId)).toEqual(["op-3", "op-2"]);
    expect(delta.stateVector).toEqual({ "client-a": 2, "client-b": 1 });
  });

  test("supports tombstones via deleted operations in materialized state", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [
        makeOp("op-1", "client-a", 1, "nodes.temp", "draft"),
        makeOp("op-2", "client-a", 2, "nodes.keep", "saved"),
      ],
    });
    const res = service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [makeOp("op-3", "client-a", 3, "nodes.temp", null, true)],
    });

    expect(res.snapshot.materializedState).toEqual({ "nodes.keep": "saved" });
  });

  test("tracks 30 concurrent multiplayer editors and cursor awareness states", () => {
    const service = createCrdtCollabService({ now: () => 1_700_000_005_000 });
    for (let i = 1; i <= 30; i += 1) {
      const userId = `editor-${i}`;
      service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId, role: "editor" });
      service.updatePresence({
        actor: { userId, tenantId: TENANT_A },
        documentId: DOC_ID,
        clientId: `client-${String(i).padStart(2, "0")}`,
        displayName: `Editor ${i}`,
        color: "#0ea5e9",
        cursor: { x: i * 10, y: i * 5, nodeId: `node-${i}` },
      });
    }

    const active = service.listPresence({ userId: "editor-1", tenantId: TENANT_A }, DOC_ID);
    expect(active).toHaveLength(30);
    expect(active[0]?.clientId).toBe("client-01");
    expect(active[29]?.clientId).toBe("client-30");
  });

  test("prunes stale editor presence records after heartbeat TTL expires", () => {
    let clockMs = 1_700_000_000_000;
    const service = createCrdtCollabService({
      presenceTtlMs: 10_000,
      now: () => clockMs,
    });
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: BOB.userId, role: "editor" });

    service.updatePresence({
      actor: ALICE,
      documentId: DOC_ID,
      clientId: "client-alice",
      displayName: "Alice",
      color: "#ef4444",
      cursor: { x: 10, y: 20 },
    });

    clockMs += 15_000;
    service.updatePresence({
      actor: BOB,
      documentId: DOC_ID,
      clientId: "client-bob",
      displayName: "Bob",
      color: "#22c55e",
      cursor: { x: 40, y: 50 },
    });

    const active = service.listPresence(BOB, DOC_ID);
    expect(active).toHaveLength(1);
    expect(active[0]?.clientId).toBe("client-bob");
  });

  test("enforces [SES-1] ReBAC tenant isolation and role permissions", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: VIEWER.userId, role: "viewer" });

    expect(() =>
      service.applyDelta({
        actor: VIEWER,
        documentId: DOC_ID,
        operations: [makeOp("op-v1", "client-v", 1, "title", "Blocked")],
      })
    ).toThrow(CrdtAuthorizationError);

    expect(() => service.getSnapshot(OUTSIDER, DOC_ID)).toThrow(CrdtAuthorizationError);
    expect(service.getSnapshot(VIEWER, DOC_ID)).toBeUndefined();
  });

  test("falls back to [SES-2] degraded offline queue when WS relay is unavailable and flushes on recovery", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    service.setRelayHealth(false);
    const offlineResult = service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [makeOp("op-off-1", "client-a", 1, "nodes.offline", "queued")],
    });

    expect(offlineResult.degraded).toBe(true);
    expect(offlineResult.deliveryMode).toBe("degraded-offline-queue");
    expect(offlineResult.offlineQueueDepth).toBe(1);
    expect(service.getRelayAdapter().getSentPackets()).toHaveLength(0);

    const blockedFlush = service.flushOfflineQueue(ALICE, DOC_ID);
    expect(blockedFlush.flushedCount).toBe(0);
    expect(blockedFlush.remainingCount).toBe(1);
    expect(blockedFlush.relayHealthy).toBe(false);

    service.setRelayHealth(true);
    const flushed = service.flushOfflineQueue(ALICE, DOC_ID);
    expect(flushed.flushedCount).toBe(1);
    expect(flushed.remainingCount).toBe(0);
    expect(flushed.relayHealthy).toBe(true);
    expect(service.getRelayAdapter().getSentPackets()).toHaveLength(1);
  });

  test("emits [SES-3] CloudEvents with com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1 type", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    const deltaRes = service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [makeOp("op-ce-1", "client-a", 1, "title", "Live")],
    });
    const presenceRes = service.updatePresence({
      actor: ALICE,
      documentId: DOC_ID,
      clientId: "client-a",
      displayName: "Alice",
      color: "#8b5cf6",
      cursor: { x: 100, y: 200 },
    });

    expect(deltaRes.cloudEvent.specversion).toBe("1.0");
    expect(deltaRes.cloudEvent.type).toBe("com.meridian.r22.r11_crdt_multiplayer_co_editing_presence.v1");
    expect(deltaRes.cloudEvent.data.action).toBe("delta_synced");
    expect(presenceRes.cloudEvent.data.action).toBe("presence_updated");
    expect(service.listCloudEvents(DOC_ID)).toHaveLength(2);
  });

  test("tracks SLA metrics verifying < 40ms P95 propagation across 25+ concurrent editors", () => {
    const service = createCrdtCollabService();
    for (let i = 1; i <= 25; i += 1) {
      const userId = `sla-user-${i}`;
      service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId, role: "editor" });
      service.updatePresence({
        actor: { userId, tenantId: TENANT_A },
        documentId: DOC_ID,
        clientId: `sla-client-${i}`,
        displayName: `User ${i}`,
        color: "#14b8a6",
        cursor: { x: i, y: i },
      });
    }

    const latencies = [8, 12, 14, 15, 16, 18, 19, 21, 22, 24, 25, 27, 28, 30, 31, 32, 33, 34, 35, 38];
    for (let i = 0; i < latencies.length; i += 1) {
      service.applyDelta({
        actor: { userId: "sla-user-1", tenantId: TENANT_A },
        documentId: DOC_ID,
        operations: [makeOp(`sla-op-${i + 1}`, "sla-client-1", i + 1, "counter", i + 1)],
        propagationMs: latencies[i],
      });
    }

    const sla = service.getSlaSummary();
    expect(sla.sampleCount).toBe(20);
    expect(sla.p95Ms).toBeLessThan(40);
    expect(sla.maxConcurrentEditors).toBeGreaterThanOrEqual(25);
    expect(sla.withinSla).toBe(true);
  });

  test("reports SLA breach when propagation P95 reaches or exceeds 40ms", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [makeOp("slow-1", "client-a", 1, "field", "a")],
      propagationMs: 45,
    });
    service.applyDelta({
      actor: ALICE,
      documentId: DOC_ID,
      operations: [makeOp("slow-2", "client-a", 2, "field", "b")],
      propagationMs: 52,
    });

    const sla = service.getSlaSummary();
    expect(sla.p95Ms).toBeGreaterThanOrEqual(40);
    expect(sla.withinSla).toBe(false);
  });

  test("rejects invalid CRDT operations with CrdtValidationError", () => {
    const service = createCrdtCollabService();
    service.grantAccess({ tenantId: TENANT_A, documentId: DOC_ID, userId: ALICE.userId, role: "editor" });

    expect(() =>
      service.applyDelta({
        actor: ALICE,
        documentId: DOC_ID,
        operations: [],
      })
    ).toThrow(CrdtValidationError);

    expect(() =>
      service.applyDelta({
        actor: ALICE,
        documentId: DOC_ID,
        operations: [makeOp("bad-clock", "client-a", 0, "title", "Invalid")],
      })
    ).toThrow(CrdtValidationError);
  });

  test("produces deterministic distinct digests without relying on crypto.createHash", () => {
    const digestA1 = computeDeterministicDigest("tenant-a:doc-1:v1");
    const digestA2 = computeDeterministicDigest("tenant-a:doc-1:v1");
    const digestB = computeDeterministicDigest("tenant-a:doc-1:v2");

    expect(digestA1).toHaveLength(32);
    expect(digestA1).toBe(digestA2);
    expect(digestA1).not.toBe(digestB);
  });
});
