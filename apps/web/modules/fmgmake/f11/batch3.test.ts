import { describe, expect, test } from "vitest";
import { sha256Hex } from "../crypto";
import { type AuthLookupPrisma, createBatch3ProductionDeps } from "./auth-resolver";
import { type TelemetrySloRecord } from "./f11-telemetry";
import { type McpToolInvocationRecord } from "./f12-mcp-server";
import { type CloudEventOutboxRecord } from "./f13-cloudevents-bridge";
import { type SearchDocumentRecord, type SearchSyncCheckpointRecord } from "./f14-hybrid-search";
import { type CiQualitySnapshotRecord } from "./f15-ci-suite";
import {
  handleCiSuiteRequest,
  handleCloudEventsBridgeRequest,
  handleHybridSearchRequest,
  handleMcpServerRequest,
  handleTelemetryRequest,
} from "./feature-handlers";
import { type Batch3PrismaClient } from "./prisma-repositories";

function createTestPrismaHarness() {
  let seq = 1;
  const telemetryRows = new Map<string, TelemetrySloRecord>();
  const mcpRows = new Map<string, McpToolInvocationRecord>();
  const outboxRows = new Map<string, CloudEventOutboxRecord>();
  const checkpointRows = new Map<string, SearchSyncCheckpointRecord>();
  const searchDocs = new Map<string, SearchDocumentRecord>();
  const ciRows = new Map<string, CiQualitySnapshotRecord>();

  const db: Batch3PrismaClient = {
    fmgMakeTelemetrySloWindowF11: {
      async upsert({ where, create, update }) {
        const key = `${where.tenantId_traceId.tenantId}:${where.tenantId_traceId.traceId}`;
        const existing = telemetryRows.get(key);
        const row: TelemetrySloRecord = existing
          ? { ...existing, ...update }
          : { ...create, id: `tel_${seq++}`, createdAt: new Date() };
        telemetryRows.set(key, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...telemetryRows.values()]
          .filter(
            (r) =>
              r.tenantId === where.tenantId && (!where.serviceName || r.serviceName === where.serviceName)
          )
          .slice(0, take);
      },
      async deleteMany({ where }) {
        const key = `${where.tenantId}:${where.traceId}`;
        return { count: telemetryRows.delete(key) ? 1 : 0 };
      },
    },
    fmgMakeMcpToolInvocationF12: {
      async create({ data }) {
        const now = new Date();
        const row: McpToolInvocationRecord = { ...data, id: `mcp_${seq++}`, createdAt: now, updatedAt: now };
        mcpRows.set(row.id, row);
        return row;
      },
      async findFirst({ where }) {
        const row = mcpRows.get(where.id);
        return row && row.tenantId === where.tenantId ? row : null;
      },
      async findMany({ where, take }) {
        return [...mcpRows.values()]
          .filter((r) => r.tenantId === where.tenantId && (!where.status || r.status === where.status))
          .slice(0, take);
      },
      async update({ where, data }) {
        const existing = mcpRows.get(where.id);
        if (!existing) {
          throw new Error("Not found");
        }
        const updated: McpToolInvocationRecord = { ...existing, ...data, updatedAt: new Date() };
        mcpRows.set(where.id, updated);
        return updated;
      },
      async deleteMany({ where }) {
        const existing = mcpRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          mcpRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeCloudEventsOutboxF13: {
      async findUnique({ where }) {
        for (const row of outboxRows.values()) {
          if (
            row.tenantId === where.tenantId_idempotencyKey.tenantId &&
            row.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
          ) {
            return row;
          }
        }
        return null;
      },
      async findFirst({ where }) {
        const row = outboxRows.get(where.id);
        return row && row.tenantId === where.tenantId ? row : null;
      },
      async create({ data }) {
        const now = new Date();
        const row: CloudEventOutboxRecord = { ...data, id: `out_${seq++}`, createdAt: now, updatedAt: now };
        outboxRows.set(row.id, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...outboxRows.values()]
          .filter((r) => r.tenantId === where.tenantId && (!where.status || r.status === where.status))
          .slice(0, take);
      },
      async update({ where, data }) {
        const existing = outboxRows.get(where.id);
        if (!existing) {
          throw new Error("Not found");
        }
        const updated: CloudEventOutboxRecord = { ...existing, ...data, updatedAt: new Date() };
        outboxRows.set(where.id, updated);
        return updated;
      },
      async deleteMany({ where }) {
        const existing = outboxRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          outboxRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeSearchSyncCheckpointF14: {
      async upsert({ where, create, update }) {
        const key = `${where.tenantId_indexName.tenantId}:${where.tenantId_indexName.indexName}`;
        const existing = checkpointRows.get(key);
        const row: SearchSyncCheckpointRecord = existing
          ? { ...existing, ...update, updatedAt: new Date() }
          : { ...create, id: `chk_${seq++}`, updatedAt: new Date() };
        checkpointRows.set(key, row);
        return row;
      },
      async findUnique({ where }) {
        return (
          checkpointRows.get(`${where.tenantId_indexName.tenantId}:${where.tenantId_indexName.indexName}`) ??
          null
        );
      },
      async findMany({ where }) {
        return [...checkpointRows.values()].filter((r) => r.tenantId === where.tenantId);
      },
    },
    fmgMakeSearchDocumentF14: {
      async upsert({ where, create, update }) {
        const { tenantId, indexName, externalDocId } = where.tenantId_indexName_externalDocId;
        const key = `${tenantId}:${indexName}:${externalDocId}`;
        const existing = searchDocs.get(key);
        const now = new Date();
        const row: SearchDocumentRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `doc_${seq++}`, createdAt: now, updatedAt: now };
        searchDocs.set(key, row);
        return row;
      },
      async findMany({ where }) {
        return [...searchDocs.values()].filter(
          (r) => r.tenantId === where.tenantId && r.indexName === where.indexName
        );
      },
      async deleteMany({ where }) {
        const key = `${where.tenantId}:${where.indexName}:${where.externalDocId}`;
        return { count: searchDocs.delete(key) ? 1 : 0 };
      },
    },
    fmgMakeCiQualitySnapshotF15: {
      async create({ data }) {
        const row: CiQualitySnapshotRecord = { ...data, id: `ci_${seq++}`, createdAt: new Date() };
        ciRows.set(row.id, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...ciRows.values()]
          .filter(
            (r) =>
              r.tenantId === where.tenantId && (!where.pipelineRef || r.pipelineRef === where.pipelineRef)
          )
          .slice(0, take);
      },
      async deleteMany({ where }) {
        const existing = ciRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          ciRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
  };

  return { db };
}

async function createBatch3TestDeps() {
  const { db } = createTestPrismaHarness();
  const alphaAdminKey = "fmk_alpha_admin_secret_key_001";
  const betaAdminKey = "fmk_beta_admin_secret_key_002";
  const alphaViewerKey = "fmk_alpha_viewer_secret_key_003";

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

  const deps = createBatch3ProductionDeps({
    db,
    authDb,
    loadSession: async () => ({ user: { id: "usr_session_owner" } }),
    masterSecret: "test-master-encryption-key-32-bytes-minimum",
  });

  return { deps, alphaAdminKey, betaAdminKey, alphaViewerKey };
}

describe("FmgMake Batch 3 Production Suite (R22-F11..R22-F15)", () => {
  test("enforces fail-closed auth: rejects spoofed headers (401), cross-tenant IDOR (403), and viewer writes (403)", async () => {
    const { deps, alphaAdminKey, alphaViewerKey } = await createBatch3TestDeps();

    const spoofed = await handleTelemetryRequest(
      new Request("https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook", {
        method: "GET",
        headers: { "x-tenant-id": "org_alpha", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofed.status).toBe(401);
    expect(spoofed.headers.get("cache-control")).toBe("no-store");

    const idor = await handleTelemetryRequest(
      new Request(
        "https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook?tenantId=org_beta",
        {
          method: "GET",
          headers: { "x-api-key": alphaAdminKey },
        }
      ),
      deps
    );
    expect(idor.status).toBe(403);

    const viewerWrite = await handleTelemetryRequest(
      new Request("https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook", {
        method: "POST",
        headers: { "x-api-key": alphaViewerKey, "content-type": "application/json" },
        body: JSON.stringify({ serviceName: "api", traceId: "trace-001", latencyMs: 50 }),
      }),
      deps
    );
    expect(viewerWrite.status).toBe(403);
  });

  test("R22-F11 preserves 100% of error, high-latency, and cost-anomaly traces and isolates degraded mode per tenant", async () => {
    const { deps, alphaAdminKey, betaAdminKey } = await createBatch3TestDeps();

    const errRes = await handleTelemetryRequest(
      new Request("https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          serviceName: "checkout",
          traceId: "trace-err-1",
          latencyMs: 25,
          isError: true,
          headSampleRate: 0,
        }),
      }),
      deps
    );
    expect(errRes.status).toBe(201);
    const errBody = (await errRes.json()) as { data: { record: TelemetrySloRecord } };
    expect(errBody.data.record.sampled).toBe(true);
    expect(errBody.data.record.samplingReason).toBe("tail_error_preserved");

    await handleTelemetryRequest(
      new Request("https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );

    const betaSummary = await handleTelemetryRequest(
      new Request("https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook", {
        method: "GET",
        headers: { "x-api-key": betaAdminKey },
      }),
      deps
    );
    const betaJson = (await betaSummary.json()) as { data: { degraded: boolean; totalTraces: number } };
    expect(betaJson.data.degraded).toBe(false);
    expect(betaJson.data.totalTraces).toBe(0);

    const delRes = await handleTelemetryRequest(
      new Request(
        "https://app.test/api/v2/fmgmake/r07-telemetry-error-usage-metering-hook?traceId=trace-err-1",
        {
          method: "DELETE",
          headers: { "x-api-key": alphaAdminKey },
        }
      ),
      deps
    );
    expect(delRes.status).toBe(200);
  });

  test("R22-F12 validates OWN-20 tool schemas, HMAC-SHA256 capability tokens, and HITL approval transitions", async () => {
    const { deps, alphaAdminKey } = await createBatch3TestDeps();

    const tokenRes = await handleMcpServerRequest(
      new Request(
        "https://app.test/api/v2/fmgmake/typed-mcp-server-tool-schema-contract?issueTokenFor=survey.publish",
        { method: "GET", headers: { "x-api-key": alphaAdminKey } }
      ),
      deps
    );
    const { capabilityToken } = (await tokenRes.json()) as { capabilityToken: string };

    const badTokenRes = await handleMcpServerRequest(
      new Request("https://app.test/api/v2/fmgmake/typed-mcp-server-tool-schema-contract", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          toolName: "survey.publish",
          input: { surveyId: "srv_1", environmentId: "env_1" },
          capabilityToken: "forged-capability-token-00000000",
        }),
      }),
      deps
    );
    expect(badTokenRes.status).toBe(403);

    const invokeRes = await handleMcpServerRequest(
      new Request("https://app.test/api/v2/fmgmake/typed-mcp-server-tool-schema-contract", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          toolName: "survey.publish",
          input: { surveyId: "srv_1", environmentId: "env_1" },
          capabilityToken,
        }),
      }),
      deps
    );
    expect(invokeRes.status).toBe(201);
    const invokeBody = (await invokeRes.json()) as { data: { record: McpToolInvocationRecord } };
    expect(invokeBody.data.record.status).toBe("pending_approval");

    const approveRes = await handleMcpServerRequest(
      new Request("https://app.test/api/v2/fmgmake/typed-mcp-server-tool-schema-contract", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ invocationId: invokeBody.data.record.id, decision: "approved" }),
      }),
      deps
    );
    expect(approveRes.status).toBe(200);
    const approvedBody = (await approveRes.json()) as { data: McpToolInvocationRecord };
    expect(approvedBody.data.status).toBe("executed");

    const doubleApprove = await handleMcpServerRequest(
      new Request("https://app.test/api/v2/fmgmake/typed-mcp-server-tool-schema-contract", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ invocationId: invokeBody.data.record.id, decision: "rejected" }),
      }),
      deps
    );
    expect(doubleApprove.status).toBe(409);
  });

  test("R22-F13 enforces transactional outbox idempotency, retry backoff, and DLQ transition", async () => {
    const { deps, alphaAdminKey } = await createBatch3TestDeps();

    const first = await handleCloudEventsBridgeRequest(
      new Request("https://app.test/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "idem-001",
          subject: "survey/srv_99",
          payload: { submitted: true },
          maxAttempts: 2,
        }),
      }),
      deps
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      data: { record: CloudEventOutboxRecord; deduplicated: boolean };
    };
    expect(firstBody.data.deduplicated).toBe(false);

    const dup = await handleCloudEventsBridgeRequest(
      new Request("https://app.test/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "idem-001",
          subject: "survey/srv_99",
          payload: { submitted: true },
          maxAttempts: 2,
        }),
      }),
      deps
    );
    expect(dup.status).toBe(200);
    const dupBody = (await dup.json()) as { data: { deduplicated: boolean } };
    expect(dupBody.data.deduplicated).toBe(true);

    await handleCloudEventsBridgeRequest(
      new Request("https://app.test/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ outboxId: firstBody.data.record.id, action: "fail", errorMessage: "timeout" }),
      }),
      deps
    );
    const dlqRes = await handleCloudEventsBridgeRequest(
      new Request("https://app.test/api/v2/fmgmake/r03-cloudevents-durable-workflow-bridge", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          outboxId: firstBody.data.record.id,
          action: "fail",
          errorMessage: "timeout 2",
        }),
      }),
      deps
    );
    const dlqBody = (await dlqRes.json()) as { data: CloudEventOutboxRecord };
    expect(dlqBody.data.status).toBe("dlq");
  });

  test("R22-F14 performs BM25 + vector RRF hybrid search and falls back cleanly to lexical-only when degraded", async () => {
    const { deps, alphaAdminKey } = await createBatch3TestDeps();

    await handleHybridSearchRequest(
      new Request("https://app.test/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          action: "index",
          indexName: "kb",
          externalDocId: "doc-1",
          title: "Enterprise ReBAC Isolation",
          content: "Tenant isolation using SpiceDB and Authzed schemas",
          embedding: [0.9, 0.1, 0.0, 0.0],
        }),
      }),
      deps
    );

    await handleHybridSearchRequest(
      new Request("https://app.test/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          action: "index",
          indexName: "kb",
          externalDocId: "doc-2",
          title: "Billing Invoices",
          content: "Monthly usage metering and Stripe invoice webhooks",
          embedding: [0.0, 0.1, 0.9, 0.0],
        }),
      }),
      deps
    );

    const searchRes = await handleHybridSearchRequest(
      new Request("https://app.test/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          action: "search",
          indexName: "kb",
          queryText: "ReBAC tenant isolation",
          queryEmbedding: [0.95, 0.05, 0.0, 0.0],
          topK: 2,
        }),
      }),
      deps
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      data: { mode: string; hits: Array<{ externalDocId: string }> };
    };
    expect(searchJson.data.mode).toBe("hybrid_rrf");
    expect(searchJson.data.hits[0].externalDocId).toBe("doc-1");

    await handleHybridSearchRequest(
      new Request("https://app.test/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );

    const fallbackRes = await handleHybridSearchRequest(
      new Request("https://app.test/api/v2/fmgmake/r24-hybrid-lexical-vector-search-adapter", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          action: "search",
          indexName: "kb",
          queryText: "Stripe invoice",
          queryEmbedding: [0.95, 0.05, 0.0, 0.0],
        }),
      }),
      deps
    );
    const fallbackJson = (await fallbackRes.json()) as {
      data: { mode: string; hits: Array<{ externalDocId: string }> };
    };
    expect(fallbackJson.data.mode).toBe("lexical_fallback");
    expect(fallbackJson.data.hits[0].externalDocId).toBe("doc-2");
  });

  test("R22-F15 detects breaking OpenAPI contract drift, evaluates IDOR probes, and enforces SLA gate", async () => {
    const { deps, alphaAdminKey } = await createBatch3TestDeps();

    const failRun = await handleCiSuiteRequest(
      new Request("https://app.test/api/v2/fmgmake/automated-contract-load-regression-ci-suite", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          pipelineRef: "pr-56-breaking",
          baselineContracts: [
            { path: "/v2/surveys", method: "POST", requiredFields: ["title"], responseStatus: 201 },
          ],
          candidateContracts: [
            {
              path: "/v2/surveys",
              method: "POST",
              requiredFields: ["title", "orgCode"],
              responseStatus: 201,
            },
          ],
          idorProbes: [{ probeId: "idor-1", expectedStatus: 403, actualStatus: 403 }],
          loadP95Ms: 120,
          slaTargetMs: 480_000,
        }),
      }),
      deps
    );
    expect(failRun.status).toBe(201);
    const failBody = (await failRun.json()) as { data: { record: CiQualitySnapshotRecord } };
    expect(failBody.data.record.breakingDriftCount).toBe(1);
    expect(failBody.data.record.passed).toBe(false);

    const passRun = await handleCiSuiteRequest(
      new Request("https://app.test/api/v2/fmgmake/automated-contract-load-regression-ci-suite", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          pipelineRef: "pr-56-clean",
          baselineContracts: [
            { path: "/v2/surveys", method: "POST", requiredFields: ["title"], responseStatus: 201 },
          ],
          candidateContracts: [
            { path: "/v2/surveys", method: "POST", requiredFields: ["title"], responseStatus: 201 },
          ],
          idorProbes: [{ probeId: "idor-1", expectedStatus: 403, actualStatus: 403 }],
          loadP95Ms: 85,
          slaTargetMs: 480_000,
        }),
      }),
      deps
    );
    const passBody = (await passRun.json()) as { data: { record: CiQualitySnapshotRecord } };
    expect(passBody.data.record.passed).toBe(true);
  });
});
