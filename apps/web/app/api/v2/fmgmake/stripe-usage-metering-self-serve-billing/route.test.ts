import { beforeEach, describe, expect, test } from "vitest";
import {
  BILLING_ENTITLEMENTS_TABLE,
  METERING_CLOUDEVENT_TYPE,
} from "../../../../../../../billing/metering/index";
import { resetMeteringService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/stripe-usage-metering-self-serve-billing";

function buildPostRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("/api/v2/fmgmake/stripe-usage-metering-self-serve-billing route", () => {
  beforeEach(() => {
    resetMeteringService();
  });

  test("POST upserts entitlement and GET returns tenant summary", async () => {
    const postRes = await POST(
      buildPostRequest({
        action: "upsert_entitlement",
        organizationId: "org_route_1",
        planTier: "pro",
        metricKey: "api_calls",
        hardLimit: 1000,
        softLimitRatio: 0.8,
        stripeCustomerId: "cus_route_1",
      })
    );

    expect(postRes.status).toBe(200);
    const postJson = (await postRes.json()) as {
      entitlement: { table: string; organizationId: string; hardLimit: number };
    };
    expect(postJson.entitlement.table).toBe(BILLING_ENTITLEMENTS_TABLE);
    expect(postJson.entitlement.hardLimit).toBe(1000);

    const getRes = await GET(new Request(`${BASE_URL}?organizationId=org_route_1`));
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      organizationId: string;
      cloudEventType: string;
      entitlements: unknown[];
    };
    expect(getJson.organizationId).toBe("org_route_1");
    expect(getJson.cloudEventType).toBe(METERING_CLOUDEVENT_TYPE);
    expect(getJson.entitlements).toHaveLength(1);
  });

  test("POST ingests usage event (201) and deduplicates repeated idempotencyKey (200)", async () => {
    await POST(
      buildPostRequest({
        action: "upsert_entitlement",
        organizationId: "org_route_2",
        planTier: "starter",
        metricKey: "jobs",
        hardLimit: 50,
      })
    );

    const firstRes = await POST(
      buildPostRequest({
        action: "ingest_usage",
        organizationId: "org_route_2",
        idempotencyKey: "req_123",
        metricKey: "jobs",
        quantity: 12.5,
        timestampIso: "2026-12-17T12:00:00.000Z",
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as {
      deduplicated: boolean;
      rollup: { totalQuantity: number };
    };
    expect(firstJson.deduplicated).toBe(false);
    expect(firstJson.rollup.totalQuantity).toBe(12.5);

    const secondRes = await POST(
      buildPostRequest({
        action: "ingest_usage",
        organizationId: "org_route_2",
        idempotencyKey: "req_123",
        metricKey: "jobs",
        quantity: 12.5,
        timestampIso: "2026-12-17T12:00:00.000Z",
      })
    );
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as {
      deduplicated: boolean;
      rollup: { totalQuantity: number };
    };
    expect(secondJson.deduplicated).toBe(true);
    expect(secondJson.rollup.totalQuantity).toBe(12.5);
  });

  test("GET with action=evaluate checks quota with cached SLA", async () => {
    await POST(
      buildPostRequest({
        action: "upsert_entitlement",
        organizationId: "org_eval",
        planTier: "free",
        metricKey: "exports",
        hardLimit: 10,
      })
    );
    await POST(
      buildPostRequest({
        action: "ingest_usage",
        organizationId: "org_eval",
        idempotencyKey: "exp_1",
        metricKey: "exports",
        quantity: 8,
        timestampIso: "2026-12-17T12:00:00.000Z",
      })
    );

    const evalRes = await GET(
      new Request(
        `${BASE_URL}?organizationId=org_eval&action=evaluate&metricKey=exports&periodKey=2026-12&requestedQuantity=3`
      )
    );
    expect(evalRes.status).toBe(200);
    const evalJson = (await evalRes.json()) as {
      evaluation: {
        allowed: boolean;
        thresholdState: string;
        cacheHit: boolean;
        evaluationDurationMs: number;
      };
    };
    expect(evalJson.evaluation.allowed).toBe(false);
    expect(evalJson.evaluation.thresholdState).toBe("hard_limit_exceeded");
    expect(evalJson.evaluation.cacheHit).toBe(true);
    expect(evalJson.evaluation.evaluationDurationMs).toBeLessThan(10);
  });

  test("POST flush_stripe_rollups returns Stripe payloads and GET events lists CloudEvents", async () => {
    await POST(
      buildPostRequest({
        action: "upsert_entitlement",
        organizationId: "org_flush",
        planTier: "enterprise",
        metricKey: "tokens",
        hardLimit: 5000,
        stripeCustomerId: "cus_flush_7",
      })
    );
    await POST(
      buildPostRequest({
        action: "ingest_usage",
        organizationId: "org_flush",
        idempotencyKey: "tok_1",
        metricKey: "tokens",
        quantity: 250,
        timestampIso: "2026-12-17T15:00:00.000Z",
      })
    );

    const flushRes = await POST(
      buildPostRequest({
        action: "flush_stripe_rollups",
        organizationId: "org_flush",
        periodKey: "2026-12",
      })
    );
    expect(flushRes.status).toBe(200);
    const flushJson = (await flushRes.json()) as {
      payloads: Array<{ stripeCustomerId: string; value: number }>;
    };
    expect(flushJson.payloads).toHaveLength(1);
    expect(flushJson.payloads[0]?.stripeCustomerId).toBe("cus_flush_7");
    expect(flushJson.payloads[0]?.value).toBe(250);

    const eventsRes = await GET(new Request(`${BASE_URL}?organizationId=org_flush&action=events`));
    expect(eventsRes.status).toBe(200);
    const eventsJson = (await eventsRes.json()) as { events: unknown[] };
    expect(eventsJson.events).toHaveLength(3);
  });

  test("enforces tenant isolation and rejects malformed or unauthorized requests", async () => {
    const missingOrgRes = await GET(new Request(BASE_URL));
    expect(missingOrgRes.status).toBe(400);

    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid",
      })
    );
    expect(badJsonRes.status).toBe(400);

    const missingEntRes = await GET(
      new Request(`${BASE_URL}?organizationId=org_other&action=evaluate&metricKey=nonexistent`)
    );
    expect(missingEntRes.status).toBe(404);
  });
});
