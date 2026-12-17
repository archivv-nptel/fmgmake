import { NextRequest } from "next/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SandboxedIsolateWebhookAdapter } from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_adapter";
import {
  F08_CLOUDEVENT_TYPE,
  F08_CONTRACT_VERSION,
  F08_ENTITY_NAME,
  F08_FALLBACK_BUDGET_MS,
  F08_ISOLATE_COLD_START_BUDGET_MS,
  F08_QUOTA_ENFORCEMENT_BUDGET_MS,
} from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_schema";
import { WebhookR03TriggerAutomationService } from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_service";
import {
  resetWebhookR03AutomationServiceForTests,
  setWebhookR03AutomationServiceForTests,
} from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  checkAuthzedHealth: vi.fn(async () => ({
    status: "healthy",
  })),
}));

const BASE_URL = "https://app.fmgmake.example/api/v2/fmgmake/webhook-r03-trigger-automation";

function buildValidPayload(triggerCount = 1) {
  const triggers = Array.from({ length: triggerCount }, (_, i) => ({
    triggerId: `trig_${i + 1}`,
    pluginId: `plugin_r03_${i + 1}`,
    abiVersion: i % 2 === 0 ? "2.0.0" : "1.0.0",
    runtimeKind: i % 2 === 0 ? "v8-isolate" : "wasm-abi",
    requestedCapabilities: ["net:webhook:https", "r03:trigger:emit", "crypto:hmac_sha256"],
    r03EventName: "r03.trigger.dispatched",
    webhookUrl: "https://hooks.meridian.example/r03",
    payload: { index: i + 1, active: true },
  }));
  return {
    schemaVersion: F08_CONTRACT_VERSION,
    automationId: "auto_r22_f08",
    triggers,
  };
}

describe("R22-F08 API route security, streaming (JSON/SSE/NDJSON), fallback, and SLA verification", () => {
  afterEach(() => {
    resetWebhookR03AutomationServiceForTests();
  });

  test("GET ?mode=health returns OWN-19 metadata, R22-E002 reuse, and SES-1 cache headers", async () => {
    const res = await GET(new NextRequest(`${BASE_URL}?mode=health`, { method: "GET" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=10");

    const data = await res.json();
    expect(data.featureId).toBe("R22-F08");
    expect(data.contractVersion).toBe("2.0.0");
    expect(data.entityName).toBe(F08_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F08_CLOUDEVENT_TYPE);
    expect(data.own19.reuseEntity).toBe("R22-E002");
    expect(data.slaBudgets.isolateColdStartMs).toBe(F08_ISOLATE_COLD_START_BUDGET_MS);
  });

  test("enforces 401 auth, 403 IDOR, 400 Idempotency-Key/JSON/schema, 403 OpenMLS downgrade, 403 capability denial, and 409 conflict", async () => {
    const adapter = new SandboxedIsolateWebhookAdapter({
      transportClient: {
        async emitWebhook() {
          return;
        },
        async checkRebacPermission(p) {
          return p.automationId !== "auto_denied";
        },
      },
    });
    setWebhookR03AutomationServiceForTests(new WebhookR03TriggerAutomationService({ adapter }));

    const badMode = await GET(new NextRequest(`${BASE_URL}?mode=unknown`, { method: "GET" }));
    expect(badMode.status).toBe(400);

    const unauthQueue = await GET(new NextRequest(`${BASE_URL}?mode=queue`, { method: "GET" }));
    expect(unauthQueue.status).toBe(401);

    const noAuth = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "idem_401" },
        body: JSON.stringify(buildValidPayload()),
      })
    );
    expect(noAuth.status).toBe(401);

    const idor = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "x-resource-tenant-id": "tenant_b",
          "idempotency-key": "idem_403",
        },
        body: JSON.stringify(buildValidPayload()),
      })
    );
    expect(idor.status).toBe(403);

    const missingIdem = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": "tenant_a" },
        body: JSON.stringify(buildValidPayload()),
      })
    );
    expect(missingIdem.status).toBe(400);

    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_bad_json",
          "x-correlation-id": "corr_f08_custom",
        },
        body: "{invalid",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_a",
          "idempotency-key": "idem_bad_schema",
        },
        body: JSON.stringify({ ...buildValidPayload(), schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(400);

    const mlsDowngrade = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_mls_403",
        },
        body: JSON.stringify({
          ...buildValidPayload(),
          openMls: {
            groupId: "grp_f08",
            epoch: 1,
            ciphersuite: "MLS_WEAK_LEGACY",
            keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
          },
        }),
      })
    );
    expect(mlsDowngrade.status).toBe(403);

    const capDenied = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_cap_403",
        },
        body: JSON.stringify({
          ...buildValidPayload(),
          triggers: [
            {
              triggerId: "trig_cap",
              pluginId: "plugin_escape",
              requestedCapabilities: ["proc:spawn"],
              r03EventName: "r03.escape",
              webhookUrl: "https://hooks.meridian.example/escape",
              payload: { ok: false },
            },
          ],
        }),
      })
    );
    expect(capDenied.status).toBe(403);

    const rebacDenied = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_rebac_403",
        },
        body: JSON.stringify({ ...buildValidPayload(), automationId: "auto_denied" }),
      })
    );
    expect(rebacDenied.status).toBe(403);

    const first = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_conflict_01",
        },
        body: JSON.stringify(buildValidPayload(1)),
      })
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/event-stream");

    const conflict = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/x-ndjson",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_conflict_01",
        },
        body: JSON.stringify({ ...buildValidPayload(1), signingKeyId: "mutated_key" }),
      })
    );
    expect(conflict.status).toBe(409);
  });

  test("supports JSON, SSE, and NDJSON streaming modes plus tenant-isolated GET ?mode=queue", async () => {
    const adapter = new SandboxedIsolateWebhookAdapter({
      transportClient: {
        async emitWebhook() {
          return;
        },
      },
    });
    setWebhookR03AutomationServiceForTests(new WebhookR03TriggerAutomationService({ adapter }));

    const sseRes = await POST(
      new NextRequest(`${BASE_URL}?stream=sse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream_f08",
          "idempotency-key": "idem_sse_f08",
        },
        body: JSON.stringify(buildValidPayload(2)),
      })
    );
    expect(sseRes.status).toBe(200);
    const sseBody = await sseRes.text();
    expect(sseBody).toContain("event: progress");
    expect(sseBody).toContain("event: cloudevent");
    expect(sseBody).toContain("event: completed");

    const ndjsonRes = await POST(
      new NextRequest(`${BASE_URL}?stream=ndjson`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream_f08",
          "idempotency-key": "idem_ndjson_f08",
        },
        body: JSON.stringify(buildValidPayload(2)),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    const lines = (await ndjsonRes.text()).trim().split("\n");
    expect(lines).toHaveLength(4);

    const queueRes = await GET(
      new NextRequest(`${BASE_URL}?mode=queue`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant_stream_f08" },
      })
    );
    expect(queueRes.status).toBe(200);
    const queueData = await queueRes.json();
    expect(queueData.stateRecords).toHaveLength(2);
    expect(queueData.fallbackQueue).toHaveLength(0);
  });

  test("meets SLA budgets: <500ms [SES-2] fallback, <20ms isolate cold-start, and <5ms quota enforcement", async () => {
    const start = performance.now();
    const res = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_sla_f08",
          "idempotency-key": "idem_sla_fallback",
        },
        body: JSON.stringify(buildValidPayload(20)),
      })
    );
    const elapsedMs = performance.now() - start;
    expect(res.status).toBe(200);
    expect(elapsedMs).toBeLessThan(F08_FALLBACK_BUDGET_MS);

    const data = await res.json();
    expect(data.degradedFallback).toBe(true);
    expect(data.stateRecord.status).toBe("DEGRADED_FALLBACK");
    expect(data.metrics.queuedFallbackCount).toBe(20);
    expect(data.metrics.maxColdStartMs).toBeLessThan(F08_ISOLATE_COLD_START_BUDGET_MS);
    expect(data.metrics.maxQuotaCheckMs).toBeLessThan(F08_QUOTA_ENFORCEMENT_BUDGET_MS);
  });
});
