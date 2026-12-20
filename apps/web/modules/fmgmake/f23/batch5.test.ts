import { describe, expect, test } from "vitest";
import { sha256Hex } from "../crypto";
import { type AuthLookupPrisma, createBatch5ProductionDeps } from "./auth-resolver";
import { type PerfBenchmarkRecord } from "./f21-edge-perf";
import { type CrdtSnapshotRecord } from "./f22-crdt-collab";
import { type ReportScheduleRecord } from "./f23-bi-dashboards";
import { type DocumentExportJobRecord } from "./f24-pdf-export";
import { type ExperimentAssignmentRecord } from "./f25-feature-flags";
import {
  handleBiDashboardsRequest,
  handleCrdtCollabRequest,
  handleEdgePerfRequest,
  handleFeatureFlagsRequest,
  handlePdfExportRequest,
} from "./feature-handlers";
import { type Batch5PrismaClient } from "./prisma-repositories";

function createTestPrismaHarness() {
  let seq = 1;
  const perfRows = new Map<string, PerfBenchmarkRecord>();
  const crdtRows = new Map<string, CrdtSnapshotRecord>();
  const biRows = new Map<string, ReportScheduleRecord>();
  const pdfRows = new Map<string, DocumentExportJobRecord>();
  const flagRows = new Map<string, ExperimentAssignmentRecord>();

  const db: Batch5PrismaClient = {
    fmgMakePerfBenchmarkRunF21: {
      async create({ data }) {
        const row: PerfBenchmarkRecord = { ...data, id: `prf_${seq++}`, createdAt: new Date() };
        perfRows.set(row.id, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...perfRows.values()]
          .filter((r) => r.tenantId === where.tenantId && (!where.cacheKey || r.cacheKey === where.cacheKey))
          .slice(0, take);
      },
      async deleteMany({ where }) {
        const existing = perfRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          perfRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeCollabCrdtSnapshotF22: {
      async findUnique({ where }) {
        return (
          crdtRows.get(`${where.tenantId_documentId.tenantId}:${where.tenantId_documentId.documentId}`) ??
          null
        );
      },
      async upsert({ where, create, update }) {
        const key = `${where.tenantId_documentId.tenantId}:${where.tenantId_documentId.documentId}`;
        const existing = crdtRows.get(key);
        const now = new Date();
        const row: CrdtSnapshotRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `crd_${seq++}`, createdAt: now, updatedAt: now };
        crdtRows.set(key, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...crdtRows.values()].filter((r) => r.tenantId === where.tenantId).slice(0, take);
      },
      async deleteMany({ where }) {
        return { count: crdtRows.delete(`${where.tenantId}:${where.documentId}`) ? 1 : 0 };
      },
    },
    fmgMakeReportScheduleF23: {
      async create({ data }) {
        const now = new Date();
        const row: ReportScheduleRecord = { ...data, id: `sch_${seq++}`, createdAt: now, updatedAt: now };
        biRows.set(row.id, row);
        return row;
      },
      async findFirst({ where }) {
        const row = biRows.get(where.id);
        return row && row.tenantId === where.tenantId ? row : null;
      },
      async findMany({ where, take }) {
        return [...biRows.values()]
          .filter(
            (r) =>
              r.tenantId === where.tenantId && (!where.dashboardId || r.dashboardId === where.dashboardId)
          )
          .slice(0, take);
      },
      async update({ where, data }) {
        const existing = biRows.get(where.id);
        if (!existing) {
          throw new Error("Not found");
        }
        const updated: ReportScheduleRecord = { ...existing, ...data, updatedAt: new Date() };
        biRows.set(where.id, updated);
        return updated;
      },
      async deleteMany({ where }) {
        const existing = biRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          biRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeDocumentExportJobF24: {
      async create({ data }) {
        const now = new Date();
        const row: DocumentExportJobRecord = { ...data, id: `pdf_${seq++}`, createdAt: now, updatedAt: now };
        pdfRows.set(row.id, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...pdfRows.values()]
          .filter(
            (r) => r.tenantId === where.tenantId && (!where.templateId || r.templateId === where.templateId)
          )
          .slice(0, take);
      },
      async deleteMany({ where }) {
        const existing = pdfRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          pdfRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeExperimentAssignmentF25: {
      async upsert({ where, create, update }) {
        const { tenantId, flagKey, subjectId } = where.tenantId_flagKey_subjectId;
        const key = `${tenantId}:${flagKey}:${subjectId}`;
        const existing = flagRows.get(key);
        const now = new Date();
        const row: ExperimentAssignmentRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `flg_${seq++}`, createdAt: now, updatedAt: now };
        flagRows.set(key, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...flagRows.values()]
          .filter((r) => r.tenantId === where.tenantId && (!where.flagKey || r.flagKey === where.flagKey))
          .slice(0, take);
      },
      async deleteMany({ where }) {
        return {
          count: flagRows.delete(`${where.tenantId}:${where.flagKey}:${where.subjectId}`) ? 1 : 0,
        };
      },
    },
  };

  return { db };
}

async function createBatch5TestDeps() {
  const { db } = createTestPrismaHarness();
  const alphaAdminKey = "fmk_b5_alpha_admin_key_001";
  const betaAdminKey = "fmk_b5_beta_admin_key_002";
  const alphaViewerKey = "fmk_b5_alpha_viewer_key_003";

  const keysByHash = new Map([
    [
      await sha256Hex(alphaAdminKey),
      {
        id: "key_alpha_admin",
        organizationId: "org_alpha",
        organizationAccess: { accessControl: { read: true, write: true } },
        apiKeyWorkspaces: [{ permission: "manage" }],
      },
    ],
    [
      await sha256Hex(betaAdminKey),
      {
        id: "key_beta_admin",
        organizationId: "org_beta",
        organizationAccess: { accessControl: { read: true, write: true } },
        apiKeyWorkspaces: [{ permission: "manage" }],
      },
    ],
    [
      await sha256Hex(alphaViewerKey),
      {
        id: "key_alpha_viewer",
        organizationId: "org_alpha",
        organizationAccess: {},
        apiKeyWorkspaces: [{ permission: "read" }],
      },
    ],
  ]);

  const authDb: AuthLookupPrisma = {
    apiKey: {
      async findUnique({ where }) {
        return keysByHash.get(where.lookupHash) ?? null;
      },
    },
    membership: {
      async findFirst({ where }) {
        if (where.userId === "usr_session_owner") {
          return { organizationId: "org_alpha", role: "owner" };
        }
        return null;
      },
    },
  };

  const deps = createBatch5ProductionDeps({
    db,
    authDb,
    loadSession: async () => ({ user: { id: "usr_session_owner" } }),
    masterSecret: "batch5-test-master-secret-32-bytes-minimum",
  });

  return { deps, alphaAdminKey, betaAdminKey, alphaViewerKey };
}

describe("FmgMake Batch 5 Production Suite (R22-F21..R22-F25)", () => {
  test("enforces fail-closed auth: rejects spoofed headers (401), cross-tenant IDOR (403), and viewer writes (403)", async () => {
    const { deps, alphaAdminKey, alphaViewerKey } = await createBatch5TestDeps();

    const spoofed = await handleEdgePerfRequest(
      new Request("https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization", {
        method: "GET",
        headers: { "x-tenant-id": "org_alpha", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofed.status).toBe(401);
    expect(spoofed.headers.get("cache-control")).toBe("no-store");

    const idor = await handleEdgePerfRequest(
      new Request(
        "https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization?tenantId=org_beta",
        {
          method: "GET",
          headers: { "x-api-key": alphaAdminKey },
        }
      ),
      deps
    );
    expect(idor.status).toBe(403);

    const viewerWrite = await handleEdgePerfRequest(
      new Request("https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization", {
        method: "POST",
        headers: { "x-api-key": alphaViewerKey, "content-type": "application/json" },
        body: JSON.stringify({ cacheKey: "srv_1", baselineP95Ms: 200, optimizedP95Ms: 80 }),
      }),
      deps
    );
    expect(viewerWrite.status).toBe(403);
  });

  test("R22-F21 tracks 40%+ latency reduction SLA and isolates degraded cache bypass per tenant", async () => {
    const { deps, alphaAdminKey, betaAdminKey } = await createBatch5TestDeps();

    const res = await handleEdgePerfRequest(
      new Request("https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          cacheKey: "survey-list",
          baselineP95Ms: 250,
          optimizedP95Ms: 100,
          coalescedRequests: 12,
        }),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { record: PerfBenchmarkRecord; meetsSla: boolean } };
    expect(body.data.record.reductionPct).toBe(60);
    expect(body.data.meetsSla).toBe(true);

    await handleEdgePerfRequest(
      new Request("https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );

    const betaRes = await handleEdgePerfRequest(
      new Request("https://app.test/api/v2/fmgmake/edge-caching-streaming-latency-optimization", {
        method: "GET",
        headers: { "x-api-key": betaAdminKey },
      }),
      deps
    );
    const betaBody = (await betaRes.json()) as { data: { degraded: boolean } };
    expect(betaBody.data.degraded).toBe(false);
  });

  test("R22-F22 enforces CRDT optimistic version locking (409) and degraded read-only protection (503)", async () => {
    const { deps, alphaAdminKey } = await createBatch5TestDeps();

    const v1 = await handleCrdtCollabRequest(
      new Request("https://app.test/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ documentId: "doc_42", expectedVersion: 0, delta: { title: "v1" } }),
      }),
      deps
    );
    expect(v1.status).toBe(201);

    const conflict = await handleCrdtCollabRequest(
      new Request("https://app.test/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ documentId: "doc_42", expectedVersion: 0, delta: { title: "stale" } }),
      }),
      deps
    );
    expect(conflict.status).toBe(409);

    await handleCrdtCollabRequest(
      new Request("https://app.test/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );
    const locked = await handleCrdtCollabRequest(
      new Request("https://app.test/api/v2/fmgmake/r11-crdt-multiplayer-co-editing-presence", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ documentId: "doc_42", expectedVersion: 1, delta: { title: "v2" } }),
      }),
      deps
    );
    expect(locked.status).toBe(503);
  });

  test("R22-F23 mints HMAC-SHA256 signed BI embed tokens and pauses schedules cleanly", async () => {
    const { deps, alphaAdminKey } = await createBatch5TestDeps();

    const createRes = await handleBiDashboardsRequest(
      new Request("https://app.test/api/v2/fmgmake/r37-embedded-analytics-executive-dashboards", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ dashboardId: "exec-q4", scheduleName: "Monday Exec Pulse" }),
      }),
      deps
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { record: ReportScheduleRecord; embedToken: string };
    };
    expect(created.data.embedToken.split(".")).toHaveLength(3);

    const pauseRes = await handleBiDashboardsRequest(
      new Request("https://app.test/api/v2/fmgmake/r37-embedded-analytics-executive-dashboards", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ scheduleId: created.data.record.id, status: "paused" }),
      }),
      deps
    );
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as { data: ReportScheduleRecord };
    expect(paused.data.status).toBe("paused");
  });

  test("R22-F24 escapes HTML templates deterministically and queues fallback when degraded", async () => {
    const { deps, alphaAdminKey } = await createBatch5TestDeps();

    const res1 = await handlePdfExportRequest(
      new Request("https://app.test/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "exec-summary",
          title: "Q4 <Report>",
          brandColor: "#112233",
          data: { nps: 72 },
        }),
      }),
      deps
    );
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as {
      data: { record: DocumentExportJobRecord; htmlPreview: string };
    };
    expect(body1.data.htmlPreview).toContain("&lt;Report&gt;");
    expect(body1.data.record.status).toBe("completed");
    expect(body1.data.record.renderedDigest).toHaveLength(64);

    await handlePdfExportRequest(
      new Request("https://app.test/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );
    const res2 = await handlePdfExportRequest(
      new Request("https://app.test/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "exec-summary",
          title: "Q4 <Report>",
          brandColor: "#112233",
          data: { nps: 72 },
        }),
      }),
      deps
    );
    const body2 = (await res2.json()) as { data: { record: DocumentExportJobRecord } };
    expect(body2.data.record.renderedDigest).toBe(body1.data.record.renderedDigest);
    expect(body2.data.record.status).toBe("queued_fallback");
  });

  test("R22-F25 evaluates deterministic sticky buckets and forces safe-off when degraded", async () => {
    const { deps, alphaAdminKey } = await createBatch5TestDeps();

    const eval1 = await handleFeatureFlagsRequest(
      new Request("https://app.test/api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ flagKey: "new-builder", subjectId: "usr_42", rolloutPct: 100 }),
      }),
      deps
    );
    expect(eval1.status).toBe(201);
    const body1 = (await eval1.json()) as { data: { record: ExperimentAssignmentRecord } };
    expect(body1.data.record.variant).toBe("on");

    await handleFeatureFlagsRequest(
      new Request("https://app.test/api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );
    const safeOff = await handleFeatureFlagsRequest(
      new Request("https://app.test/api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ flagKey: "new-builder", subjectId: "usr_42", rolloutPct: 100 }),
      }),
      deps
    );
    const body2 = (await safeOff.json()) as { data: { record: ExperimentAssignmentRecord } };
    expect(body2.data.record.bucket).toBe(body1.data.record.bucket);
    expect(body2.data.record.variant).toBe("off");
    expect(body2.data.record.overrideRule).toBe(true);
  });
});
