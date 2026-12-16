import { NextRequest } from "next/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { HipaaGdprConsentDeliveryAdapter } from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_adapter";
import {
  F07_CLOUDEVENT_TYPE,
  F07_CONTRACT_VERSION,
  F07_DISPATCH_LAG_BUDGET_MS,
  F07_ENTITY_NAME,
  F07_FALLBACK_BUDGET_MS,
} from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_schema";
import { HipaaGdprZeroPiiConsentFormsService } from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_service";
import { resetHipaaGdprConsentServiceForTests, setHipaaGdprConsentServiceForTests } from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  checkAuthzedHealth: vi.fn(async () => ({
    enabled: true,
    status: "healthy",
  })),
}));

const BASE_URL = "https://app.fmgmake.example/api/v2/fmgmake/hipaa-gdpr-zero-pii-consent-forms";

function buildValidPayload(triggerCount = 1) {
  const triggers = Array.from({ length: triggerCount }, (_, i) => ({
    triggerId: `trig_${i + 1}`,
    subjectPseudonym: `subj_pseudo_${i + 1}`,
    consentPurpose: "hipaa_research_consent",
    granted: true,
    jurisdiction: "US-MA",
    targetId: `target_${i % 4}`,
    webhookUrl: "https://vault.meridian.example/consent",
  }));
  return {
    schemaVersion: F07_CONTRACT_VERSION,
    formId: "consent_form_r22_f07",
    regime: "HIPAA_AND_GDPR",
    triggers,
  };
}

describe("R22-F07 API route security, streaming (JSON/SSE/NDJSON), fallback, and SLA benchmarks", () => {
  afterEach(() => {
    resetHipaaGdprConsentServiceForTests();
  });

  test("GET ?mode=health returns OWN-19 metadata and SES-1 cache headers", async () => {
    const req = new NextRequest(`${BASE_URL}?mode=health`, { method: "GET" });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=10");

    const data = await res.json();
    expect(data.featureId).toBe("R22-F07");
    expect(data.contractVersion).toBe("2.0.0");
    expect(data.entityName).toBe(F07_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F07_CLOUDEVENT_TYPE);
    expect(data.own19.owner).toBe("R22");
    expect(data.own19.frozenMilestone).toBe("Q1-27");
  });

  test("enforces 401 missing tenant, 403 IDOR cross-tenant, 400 missing Idempotency-Key, 403 OpenMLS downgrade, and 422 Zero-PII", async () => {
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

    const openMlsDowngrade = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_mls_downgrade",
        },
        body: JSON.stringify({
          ...buildValidPayload(),
          openMls: {
            groupId: "grp_01",
            epoch: 2,
            ciphersuite: "MLS_WEAK_EXPORT_40",
            keyPackageThumbprint: "abcdef0123456789abcdef0123456789",
          },
        }),
      })
    );
    expect(openMlsDowngrade.status).toBe(403);

    const piiViolation = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_a",
          "idempotency-key": "idem_pii_reject",
        },
        body: JSON.stringify({
          ...buildValidPayload(),
          triggers: [
            {
              triggerId: "trig_bad_pii",
              subjectPseudonym: "subj_01",
              consentPurpose: "send_to_patient@example.com",
              granted: true,
              jurisdiction: "US",
              targetId: "target_0",
            },
          ],
        }),
      })
    );
    expect(piiViolation.status).toBe(422);
  });

  test("handles invalid JSON, schema 400, idempotency conflict 409, ReBAC 403, Bearer auth, Accept negotiation, and invalid GET mode", async () => {
    const adapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient: {
        async deliverTrigger() {
          return;
        },
        async checkRebacPermission(p) {
          return p.formId !== "denied_form";
        },
      },
    });
    setHipaaGdprConsentServiceForTests(new HipaaGdprZeroPiiConsentFormsService({ adapter }));

    const badMode = await GET(new NextRequest(`${BASE_URL}?mode=invalid`, { method: "GET" }));
    expect(badMode.status).toBe(400);

    const unauthQueue = await GET(new NextRequest(`${BASE_URL}?mode=queue`, { method: "GET" }));
    expect(unauthQueue.status).toBe(401);

    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_bearer",
          "idempotency-key": "idem_bad_json",
          "x-correlation-id": "corr_custom_01",
        },
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_bearer",
          "idempotency-key": "idem_bad_schema",
        },
        body: JSON.stringify({ ...buildValidPayload(), schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(400);

    const rebacDenied = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer tenant:tenant_bearer",
          "idempotency-key": "idem_rebac_403",
        },
        body: JSON.stringify({ ...buildValidPayload(), formId: "denied_form" }),
      })
    );
    expect(rebacDenied.status).toBe(403);

    const acceptSse = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: "Bearer tenant:tenant_bearer",
          "idempotency-key": "idem_conflict_key",
        },
        body: JSON.stringify(buildValidPayload(1)),
      })
    );
    expect(acceptSse.status).toBe(200);
    expect(acceptSse.headers.get("content-type")).toContain("text/event-stream");

    const conflict = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/x-ndjson",
          authorization: "Bearer tenant:tenant_bearer",
          "idempotency-key": "idem_conflict_key",
        },
        body: JSON.stringify({ ...buildValidPayload(1), retentionDays: 45 }),
      })
    );
    expect(conflict.status).toBe(409);
  });

  test("supports JSON, SSE, and NDJSON streaming modes plus tenant-isolated GET ?mode=queue inspection", async () => {
    const adapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient: {
        async deliverTrigger() {
          return;
        },
      },
    });
    setHipaaGdprConsentServiceForTests(new HipaaGdprZeroPiiConsentFormsService({ adapter }));

    const sseRes = await POST(
      new NextRequest(`${BASE_URL}?stream=sse`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream",
          "idempotency-key": "idem_sse_01",
        },
        body: JSON.stringify(buildValidPayload(2)),
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: cloudevent");
    expect(sseText).toContain("event: completed");

    const ndjsonRes = await POST(
      new NextRequest(`${BASE_URL}?stream=ndjson`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_stream",
          "idempotency-key": "idem_ndjson_01",
        },
        body: JSON.stringify(buildValidPayload(2)),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = (await ndjsonRes.text()).trim().split("\n");
    expect(lines).toHaveLength(4);

    const queueRes = await GET(
      new NextRequest(`${BASE_URL}?mode=queue`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant_stream" },
      })
    );
    expect(queueRes.status).toBe(200);
    const queueJson = await queueRes.json();
    expect(queueJson.stateRecords).toHaveLength(2);
    expect(queueJson.durableFallbackQueue).toHaveLength(0);
  });

  test("meets SLA budgets: <500ms [SES-2] fallback, <1.5s dispatch lag, and >=10,000 triggers/min sustained", async () => {
    const fallbackStart = performance.now();
    const fallbackRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_fallback",
          "idempotency-key": "idem_fallback_sla",
        },
        body: JSON.stringify(buildValidPayload(10)),
      })
    );
    const fallbackElapsedMs = performance.now() - fallbackStart;
    expect(fallbackRes.status).toBe(200);
    expect(fallbackElapsedMs).toBeLessThan(F07_FALLBACK_BUDGET_MS);
    const fallbackData = await fallbackRes.json();
    expect(fallbackData.degradedFallback).toBe(true);
    expect(fallbackData.stateRecord.status).toBe("DEGRADED_FALLBACK");

    const fastAdapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient: {
        async deliverTrigger() {
          return;
        },
      },
    });
    setHipaaGdprConsentServiceForTests(new HipaaGdprZeroPiiConsentFormsService({ adapter: fastAdapter }));

    const batchSize = 300;
    const throughputStart = performance.now();
    const res = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_sla",
          "idempotency-key": "idem_throughput_sla",
        },
        body: JSON.stringify(buildValidPayload(batchSize)),
      })
    );
    const elapsedSec = Math.max(0.001, (performance.now() - throughputStart) / 1000);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.metrics.deliveredCount).toBe(batchSize);
    expect(data.metrics.maxDispatchLagMs).toBeLessThan(F07_DISPATCH_LAG_BUDGET_MS);
    expect(batchSize / elapsedSec).toBeGreaterThanOrEqual(167);
  });
});
