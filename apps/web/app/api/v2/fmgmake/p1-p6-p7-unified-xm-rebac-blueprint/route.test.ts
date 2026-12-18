import { describe, expect, test } from "vitest";
import { createUnifiedXmRebacBlueprintService } from "../../../../../../../core/unified-xm-rebac-blueprint";
import { handleGet, handlePost } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/p1-p6-p7-unified-xm-rebac-blueprint";

function postRequest(body: unknown): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("p1-p6-p7-unified-xm-rebac-blueprint API route", () => {
  test("GET requires tenantId and returns L1 summary and outbox status for a valid tenant", async () => {
    const missing = await GET(new Request(BASE_URL));
    expect(missing.status).toBe(400);

    const service = createUnifiedXmRebacBlueprintService();
    const valid = await handleGet(new Request(`${BASE_URL}?tenantId=tenant-get-1`), service);
    expect(valid.status).toBe(200);

    const json = (await valid.json()) as {
      ok: boolean;
      status: {
        tenantId: string;
        outboxDepth: number;
        l1Summary: { deliveredCount: number; servingFromL1Cache: boolean };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.status.tenantId).toBe("tenant-get-1");
    expect(json.status.outboxDepth).toBe(0);
    expect(json.status.l1Summary.deliveredCount).toBe(0);
    expect(json.status.l1Summary.servingFromL1Cache).toBe(false);
  });

  test("POST register_rebac_grant and emit_xm_event emit CloudEvents v1.0 across partner repos", async () => {
    const service = createUnifiedXmRebacBlueprintService();

    const grantRes = await handlePost(
      postRequest({
        action: "register_rebac_grant",
        tenantId: "tenant-api-1",
        actorId: "revops-bot",
        relation: "emit",
        resourceType: "account_signal",
      }),
      service
    );
    expect(grantRes.status).toBe(200);

    const emitRes = await handlePost(
      postRequest({
        action: "emit_xm_event",
        tenantId: "tenant-api-1",
        actorId: "revops-bot",
        relation: "emit",
        resourceType: "account_signal",
        eventType: "r22.p1.account.expanded",
        platform: "P1",
        payload: { accountId: "acct-77", arrDelta: 15000 },
        occurredAt: "2026-12-18T14:00:00.000Z",
      }),
      service
    );
    expect(emitRes.status).toBe(200);

    const payload = (await emitRes.json()) as {
      ok: boolean;
      result: {
        status: string;
        outcomes: Array<{
          partner: string;
          envelope?: { specversion: string; type: string };
        }>;
      };
    };
    expect(payload.ok).toBe(true);
    expect(payload.result.status).toBe("delivered");
    expect(payload.result.outcomes.map((item) => item.partner)).toEqual(["R07", "R16"]);
    expect(payload.result.outcomes[0]?.envelope?.specversion).toBe("1.0");
  });

  test("POST emit_xm_event returns 403 when ReBAC grant is missing or HIPAA blocks PHI", async () => {
    const service = createUnifiedXmRebacBlueprintService();

    const deniedRes = await handlePost(
      postRequest({
        action: "emit_xm_event",
        tenantId: "tenant-sec",
        actorId: "unknown-actor",
        relation: "emit",
        resourceType: "clinical_event",
        eventType: "r22.p7.chart.updated",
        platform: "P7",
        payload: { chartId: "c-1" },
      }),
      service
    );
    expect(deniedRes.status).toBe(403);

    await handlePost(
      postRequest({
        action: "register_rebac_grant",
        tenantId: "tenant-sec",
        actorId: "doc-bot",
        relation: "clinical_emit",
        resourceType: "clinical_event",
        hipaaAuthorized: true,
      }),
      service
    );

    const blockedRes = await handlePost(
      postRequest({
        action: "emit_xm_event",
        tenantId: "tenant-sec",
        actorId: "doc-bot",
        relation: "clinical_emit",
        resourceType: "clinical_event",
        eventType: "r22.p7.chart.updated",
        platform: "P7",
        targetPartners: ["R16"],
        hipaaMode: "block",
        payload: { chartId: "c-1", patientName: "Ravi Kumar" },
      }),
      service
    );
    expect(blockedRes.status).toBe(403);
  });

  test("handles partner-down outbox queueing and drain_outbox recovery through GET and POST", async () => {
    const service = createUnifiedXmRebacBlueprintService();

    await handlePost(
      postRequest({
        action: "register_rebac_grant",
        tenantId: "tenant-resilience",
        actorId: "exp-worker",
        relation: "emit",
        resourceType: "ab_test",
      }),
      service
    );

    const healthDown = await handlePost(
      postRequest({
        action: "set_partner_health",
        tenantId: "tenant-resilience",
        partner: "R26",
        status: "degraded",
        reason: "high_latency",
      }),
      service
    );
    expect(healthDown.status).toBe(200);

    const emitQueued = await handlePost(
      postRequest({
        action: "emit_xm_event",
        tenantId: "tenant-resilience",
        actorId: "exp-worker",
        relation: "emit",
        resourceType: "ab_test",
        eventType: "r22.p6.metric.recorded",
        platform: "P6",
        targetPartners: ["R26"],
        payload: { metric: "conversion", value: 0.42 },
      }),
      service
    );
    expect(emitQueued.status).toBe(200);

    const statusDuringOutage = await handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-resilience&partner=R26`),
      service
    );
    const outageJson = (await statusDuringOutage.json()) as {
      status: {
        outboxDepth: number;
        l1Summary: { servingFromL1Cache: boolean };
      };
    };
    expect(outageJson.status.outboxDepth).toBe(1);
    expect(outageJson.status.l1Summary.servingFromL1Cache).toBe(true);

    await handlePost(
      postRequest({
        action: "set_partner_health",
        tenantId: "tenant-resilience",
        partner: "R26",
        status: "healthy",
      }),
      service
    );

    const drainRes = await handlePost(
      postRequest({
        action: "drain_outbox",
        tenantId: "tenant-resilience",
        partner: "R26",
      }),
      service
    );
    expect(drainRes.status).toBe(200);
    const drainJson = (await drainRes.json()) as {
      result: { drainedCount: number; remainingCount: number };
    };
    expect(drainJson.result.drainedCount).toBe(1);
    expect(drainJson.result.remainingCount).toBe(0);
  });

  test("rejects malformed JSON and unsupported actions with 400", async () => {
    const badJson = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(badJson.status).toBe(400);

    const unknownAction = await POST(postRequest({ action: "unknown_op", tenantId: "tenant-x" }));
    expect(unknownAction.status).toBe(400);
  });

  test("route exports GET and POST work end-to-end with strict tenant isolation", async () => {
    const tenantIso = "tenant-route-iso-a";
    const otherTenant = "tenant-route-iso-b";

    const grantRes = await POST(
      postRequest({
        action: "register_rebac_grant",
        tenantId: tenantIso,
        actorId: "iso-actor",
        relation: "emit",
        resourceType: "xm_item",
      })
    );
    expect(grantRes.status).toBe(200);

    const emitOther = await POST(
      postRequest({
        action: "emit_xm_event",
        tenantId: otherTenant,
        actorId: "iso-actor",
        relation: "emit",
        resourceType: "xm_item",
        eventType: "r22.p1.item.created",
        platform: "P1",
        payload: { itemId: "i-1" },
      })
    );
    expect(emitOther.status).toBe(403);

    const getOther = await GET(new Request(`${BASE_URL}?tenantId=${otherTenant}`));
    expect(getOther.status).toBe(200);
    const otherJson = (await getOther.json()) as {
      status: { rebacGrantCount: number; outboxDepth: number };
    };
    expect(otherJson.status.rebacGrantCount).toBe(0);
    expect(otherJson.status.outboxDepth).toBe(0);
  });
});
