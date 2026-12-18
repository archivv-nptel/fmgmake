import { describe, expect, test } from "vitest";
import { z } from "zod";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/zero-mtu-fair-volume-metering-core";

const postResponseSchema = z.object({
  decision: z.object({
    accepted: z.boolean(),
    billable: z.boolean(),
    entry: z.object({
      status: z.enum(["metered", "shielded"]),
      billableUnits: z.union([z.literal(0), z.literal(1)]),
      shieldReasons: z.array(z.string()),
      chainHash: z.string().regex(/^[0-9a-f]{16}$/),
    }),
  }),
});

const getResponseSchema = z.object({
  summary: z.object({
    exportVersion: z.literal("r20.v1"),
    tenantId: z.string(),
    billingPeriod: z.string(),
    billableResponses: z.number(),
    shieldedBotFloodCount: z.number(),
    monthlyActiveUsersObserved: z.number(),
    mtuOverageCents: z.literal(0),
    totalOverageCents: z.number(),
  }),
  chain: z.object({
    valid: z.boolean(),
    checkedEntries: z.number(),
    brokenAtSequence: z.number().nullable(),
  }),
  entries: z.array(z.object({ entryId: z.string() })),
});

const deleteResponseSchema = z.object({
  tenantId: z.string(),
  billingPeriod: z.string().nullable(),
  removedCount: z.number(),
});

function actorHeaders(tenantId: string, roles = "owner"): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-actor-id": `user-${tenantId}`,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F44 Zero-MTU Fair-Volume Metering Core Route", () => {
  test("POST records a valid response and GET returns R20 export with mtuOverageCents 0", async () => {
    const tenantId = "route-tenant-valid";
    const postReq = new Request(BASE_URL, {
      method: "POST",
      headers: actorHeaders(tenantId),
      body: JSON.stringify({
        tenantId,
        responseId: "resp-r1",
        formId: "form-r1",
        billingPeriod: "2026-12",
        monthlyActiveUsersObserved: 750_000,
        signals: {
          botScore: 0.08,
          honeypotTripped: false,
          idempotencyKey: "route-idem-1",
        },
      }),
    });

    const postRes = await POST(postReq);
    expect(postRes.status).toBe(201);
    const postBody = postResponseSchema.parse(await postRes.json());
    expect(postBody.decision.accepted).toBe(true);
    expect(postBody.decision.billable).toBe(true);

    const getRes = await GET(
      new Request(`${BASE_URL}?tenantId=${tenantId}&billingPeriod=2026-12`, {
        method: "GET",
        headers: actorHeaders(tenantId),
      })
    );
    expect(getRes.status).toBe(200);
    const getBody = getResponseSchema.parse(await getRes.json());
    expect(getBody.summary.billableResponses).toBe(1);
    expect(getBody.summary.monthlyActiveUsersObserved).toBe(750_000);
    expect(getBody.summary.mtuOverageCents).toBe(0);
    expect(getBody.chain.valid).toBe(true);
  });

  test("POST shields bot-flood submissions so billableResponses remains zero", async () => {
    const tenantId = "route-tenant-bot";
    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders(tenantId),
        body: JSON.stringify({
          tenantId,
          responseId: "resp-bot",
          formId: "form-bot",
          billingPeriod: "2026-12",
          monthlyActiveUsersObserved: 90_000,
          signals: {
            botScore: 0.95,
            honeypotTripped: true,
            idempotencyKey: "route-bot-1",
          },
        }),
      })
    );

    expect(postRes.status).toBe(201);
    const postBody = postResponseSchema.parse(await postRes.json());
    expect(postBody.decision.billable).toBe(false);
    expect(postBody.decision.entry.status).toBe("shielded");
    expect(postBody.decision.entry.shieldReasons).toContain("high_bot_score");
    expect(postBody.decision.entry.shieldReasons).toContain("honeypot_tripped");

    const getRes = await GET(
      new Request(`${BASE_URL}?tenantId=${tenantId}&billingPeriod=2026-12`, {
        method: "GET",
        headers: actorHeaders(tenantId),
      })
    );
    const getBody = getResponseSchema.parse(await getRes.json());
    expect(getBody.summary.billableResponses).toBe(0);
    expect(getBody.summary.shieldedBotFloodCount).toBe(1);
    expect(getBody.summary.mtuOverageCents).toBe(0);
  });

  test("POST rejects invalid payloads with HTTP 400", async () => {
    const tenantId = "route-tenant-invalid";
    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders(tenantId),
        body: JSON.stringify({
          tenantId,
          responseId: "",
          formId: "form-bad",
          billingPeriod: "invalid-period",
          monthlyActiveUsersObserved: -10,
          signals: {
            botScore: 1.5,
            honeypotTripped: false,
            idempotencyKey: "",
          },
        }),
      })
    );

    expect(postRes.status).toBe(400);
  });

  test("enforces ReBAC tenant isolation with HTTP 403 on cross-tenant access", async () => {
    const getRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-victim&billingPeriod=2026-12`, {
        method: "GET",
        headers: actorHeaders("tenant-attacker"),
      })
    );

    expect(getRes.status).toBe(403);
  });

  test("returns HTTP 401 when actor headers are missing", async () => {
    const getRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-anon&billingPeriod=2026-12`, {
        method: "GET",
      })
    );

    expect(getRes.status).toBe(401);
  });

  test("DELETE purges tenant ledger entries and resets subsequent GET counts", async () => {
    const tenantId = "route-tenant-delete";
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders(tenantId),
        body: JSON.stringify({
          tenantId,
          responseId: "resp-del-1",
          formId: "form-del",
          billingPeriod: "2026-12",
          monthlyActiveUsersObserved: 5_000,
          signals: {
            botScore: 0.1,
            honeypotTripped: false,
            idempotencyKey: "route-del-1",
          },
        }),
      })
    );

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?tenantId=${tenantId}&billingPeriod=2026-12`, {
        method: "DELETE",
        headers: actorHeaders(tenantId),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleteBody = deleteResponseSchema.parse(await deleteRes.json());
    expect(deleteBody.removedCount).toBe(1);

    const getRes = await GET(
      new Request(`${BASE_URL}?tenantId=${tenantId}&billingPeriod=2026-12`, {
        method: "GET",
        headers: actorHeaders(tenantId),
      })
    );
    const getBody = getResponseSchema.parse(await getRes.json());
    expect(getBody.summary.billableResponses).toBe(0);
    expect(getBody.entries).toHaveLength(0);
  });
});
