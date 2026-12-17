import { beforeEach, describe, expect, test } from "vitest";
import { resetCrdtService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence";

function postJson(body: Record<string, unknown>): Promise<Response> {
  return POST(
    new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

function getQuery(query: string): Promise<Response> {
  return GET(new Request(`${BASE_URL}?${query}`, { method: "GET" }));
}

describe("API /api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence", () => {
  beforeEach(() => {
    resetCrdtService();
  });

  test("GET returns OWN-06 ownership metadata, relay status, and SLA summary", async () => {
    const response = await getQuery("view=status");
    expect(response.status).toBe(200);
    const data: unknown = await response.json();
    expect(data).toMatchObject({
      status: "ok",
      relayHealthy: true,
      ownership: {
        featureId: "R22-F22",
        ownershipId: "OWN-06",
        contract: "contracts.collab.yjs.ws.v1",
        tableName: "fmgmake_collab_crdt_snapshots_f22",
      },
    });
  });

  test("POST grant_access and apply_delta syncs CRDT state and GET snapshot returns persisted record", async () => {
    const grantRes = await postJson({
      action: "grant_access",
      tenantId: "tenant-1",
      documentId: "doc-1",
      userId: "user-1",
      role: "editor",
    });
    expect(grantRes.status).toBe(201);

    const deltaRes = await postJson({
      action: "apply_delta",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-1",
      operations: [
        {
          opId: "op-1",
          clientId: "client-1",
          clock: 1,
          path: "canvas.title",
          value: "Architecture Board",
          timestampMs: 1_700_000_000_100,
        },
      ],
      propagationMs: 14,
    });
    expect(deltaRes.status).toBe(200);

    const snapRes = await getQuery("view=snapshot&tenantId=tenant-1&userId=user-1&documentId=doc-1");
    expect(snapRes.status).toBe(200);
    const snapJson: unknown = await snapRes.json();
    expect(snapJson).toMatchObject({
      found: true,
      snapshot: {
        tableName: "fmgmake_collab_crdt_snapshots_f22",
        version: 1,
        materializedState: { "canvas.title": "Architecture Board" },
      },
    });
  });

  test("POST compute_delta returns missing operations for lagging peer state vector", async () => {
    await postJson({
      action: "grant_access",
      tenantId: "tenant-1",
      documentId: "doc-delta",
      userId: "user-1",
      role: "editor",
    });
    await postJson({
      action: "apply_delta",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-delta",
      operations: [
        {
          opId: "op-1",
          clientId: "client-a",
          clock: 1,
          path: "nodes.1",
          value: "first",
          timestampMs: 1_700_000_000_100,
        },
        {
          opId: "op-2",
          clientId: "client-a",
          clock: 2,
          path: "nodes.2",
          value: "second",
          timestampMs: 1_700_000_000_200,
        },
      ],
    });

    const computeRes = await postJson({
      action: "compute_delta",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-delta",
      remoteStateVector: { "client-a": 1 },
    });
    expect(computeRes.status).toBe(200);
    const payload: unknown = await computeRes.json();
    expect(payload).toMatchObject({
      documentId: "doc-delta",
      version: 1,
      missingOperations: [{ opId: "op-2", clock: 2 }],
    });
  });

  test("POST update_presence tracks multiplayer cursors and GET presence lists active editors", async () => {
    await postJson({
      action: "grant_access",
      tenantId: "tenant-1",
      documentId: "doc-presence",
      userId: "user-1",
      role: "editor",
    });
    const updateRes = await postJson({
      action: "update_presence",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-presence",
      clientId: "client-1",
      displayName: "Ada",
      color: "#6366f1",
      cursor: { x: 240, y: 180, nodeId: "n-1" },
    });
    expect(updateRes.status).toBe(200);

    const listRes = await getQuery("view=presence&tenantId=tenant-1&userId=user-1&documentId=doc-presence");
    expect(listRes.status).toBe(200);
    const listJson: unknown = await listRes.json();
    expect(listJson).toMatchObject({
      editorCount: 1,
      activeEditors: [{ clientId: "client-1", displayName: "Ada" }],
    });
  });

  test("POST returns 403 when actor lacks ReBAC authorization for tenant/document", async () => {
    const res = await postJson({
      action: "apply_delta",
      actor: { tenantId: "tenant-unauth", userId: "user-x" },
      documentId: "doc-secret",
      operations: [
        {
          opId: "op-x",
          clientId: "client-x",
          clock: 1,
          path: "secret",
          value: "denied",
          timestampMs: 1_700_000_000_100,
        },
      ],
    });
    expect(res.status).toBe(403);
    const data: unknown = await res.json();
    expect(data).toMatchObject({ code: "REBAC_FORBIDDEN" });
  });

  test("POST handles degraded offline queue fallback when WS relay is unhealthy and flushes on recovery", async () => {
    await postJson({
      action: "grant_access",
      tenantId: "tenant-1",
      documentId: "doc-offline",
      userId: "user-1",
      role: "editor",
    });
    const downRes = await postJson({ action: "set_relay_health", healthy: false });
    expect(downRes.status).toBe(200);

    const queuedRes = await postJson({
      action: "apply_delta",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-offline",
      operations: [
        {
          opId: "op-q1",
          clientId: "client-1",
          clock: 1,
          path: "offline.edit",
          value: true,
          timestampMs: 1_700_000_000_100,
        },
      ],
      propagationMs: 18,
    });
    expect(queuedRes.status).toBe(202);
    const queuedJson: unknown = await queuedRes.json();
    expect(queuedJson).toMatchObject({
      degraded: true,
      deliveryMode: "degraded-offline-queue",
      offlineQueueDepth: 1,
    });

    await postJson({ action: "set_relay_health", healthy: true });
    const flushRes = await postJson({
      action: "flush_offline_queue",
      actor: { tenantId: "tenant-1", userId: "user-1" },
      documentId: "doc-offline",
    });
    expect(flushRes.status).toBe(200);
    const flushJson: unknown = await flushRes.json();
    expect(flushJson).toMatchObject({
      flushedCount: 1,
      remainingCount: 0,
      relayHealthy: true,
    });

    const eventsRes = await getQuery("view=events&documentId=doc-offline");
    expect(eventsRes.status).toBe(200);
    const eventsJson: unknown = await eventsRes.json();
    expect(eventsJson).toMatchObject({ count: 2 });
  });
});
