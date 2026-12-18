import { describe, expect, test } from "vitest";
import { z } from "zod";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/account-level-b2b-health-rollups";

const okAccountResponseSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    accountId: z.string(),
    crmAccountId: z.string(),
    territory: z.string(),
  }),
});

const okIngestResponseSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    responseId: z.string(),
    accountId: z.string().nullable(),
    matchStatus: z.string(),
  }),
});

const okRollupResponseSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    accounts: z.array(
      z.object({
        accountId: z.string(),
        territory: z.string(),
        churnRiskBand: z.string(),
      })
    ),
    r38Summary: z.object({
      totalAccounts: z.number(),
      matchedResponseCount: z.number(),
      unmatchedFreeMailCount: z.number(),
    }),
    r26SyncPayload: z.object({
      syncBatchId: z.string(),
      records: z.array(z.object({ crmAccountId: z.string() })),
    }),
  }),
});

const errorResponseSchema = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

async function resetStoreAsAdmin(): Promise<void> {
  const res = await DELETE(
    new Request(BASE_URL, {
      method: "DELETE",
      headers: {
        "x-actor-id": "admin-test",
        "x-actor-admin": "true",
      },
    })
  );
  expect(res.status).toBe(200);
}

describe("account-level-b2b-health-rollups route", () => {
  test("registers an account, auto-matches a corporate response, ignores gmail, and returns GET rollup", async () => {
    await resetStoreAsAdmin();

    const registerRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
        body: JSON.stringify({
          action: "register_account",
          account: {
            crmAccountId: "r26-route-1",
            name: "Vertex Labs",
            domains: ["vertexlabs.io"],
            territory: "NA-WEST",
            arrUsd: 500000,
          },
        }),
      })
    );
    expect(registerRes.status).toBe(201);
    const registered = okAccountResponseSchema.parse(await registerRes.json());

    const corpRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "ingest_response",
          response: {
            respondentEmail: "vp@vertexlabs.io",
            role: "executive",
            npsScore: 10,
            vocSentimentScore: 92,
          },
        }),
      })
    );
    expect(corpRes.status).toBe(201);
    const corpBody = okIngestResponseSchema.parse(await corpRes.json());
    expect(corpBody.data.accountId).toBe(registered.data.accountId);
    expect(corpBody.data.matchStatus).toBe("domain_matched");

    const freeMailRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "ingest_response",
          response: {
            respondentEmail: "someone@gmail.com",
            role: "champion",
            npsScore: 9,
            vocSentimentScore: 88,
          },
        }),
      })
    );
    expect(freeMailRes.status).toBe(201);
    const freeMailBody = okIngestResponseSchema.parse(await freeMailRes.json());
    expect(freeMailBody.data.accountId).toBeNull();
    expect(freeMailBody.data.matchStatus).toBe("unmatched_freemail");

    const getRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: {
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
      })
    );
    expect(getRes.status).toBe(200);
    const rollup = okRollupResponseSchema.parse(await getRes.json());
    expect(rollup.data.accounts).toHaveLength(1);
    expect(rollup.data.r38Summary.matchedResponseCount).toBe(1);
    expect(rollup.data.r38Summary.unmatchedFreeMailCount).toBe(1);
    expect(rollup.data.r26SyncPayload.records).toHaveLength(1);
  });

  test("rejects invalid POST payloads with 400 validation error", async () => {
    await resetStoreAsAdmin();

    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "ingest_response",
          response: {
            respondentEmail: "not-an-email",
            role: "executive",
            npsScore: 15,
            vocSentimentScore: 120,
          },
        }),
      })
    );

    expect(res.status).toBe(400);
    const body = errorResponseSchema.parse(await res.json());
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });

  test("enforces R22 territory scopes with 403 on unauthorized GET and POST requests", async () => {
    await resetStoreAsAdmin();

    const forbiddenPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
        body: JSON.stringify({
          action: "register_account",
          account: {
            crmAccountId: "r26-apac-1",
            name: "APAC Corp",
            domains: ["apac.io"],
            territory: "APAC",
            arrUsd: 120000,
          },
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);
    const postError = errorResponseSchema.parse(await forbiddenPost.json());
    expect(postError.error.code).toBe("TERRITORY_FORBIDDEN");

    const forbiddenGet = await GET(
      new Request(`${BASE_URL}?territory=APAC`, {
        method: "GET",
        headers: {
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
      })
    );
    expect(forbiddenGet.status).toBe(403);
    const getError = errorResponseSchema.parse(await forbiddenGet.json());
    expect(getError.error.code).toBe("TERRITORY_FORBIDDEN");
  });

  test("supports POST compute_rollup action with explicit territory filter", async () => {
    await resetStoreAsAdmin();

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "admin-1",
          "x-actor-admin": "true",
        },
        body: JSON.stringify({
          action: "register_account",
          account: {
            crmAccountId: "r26-eu-1",
            name: "EuroTech",
            domains: ["eurotech.eu"],
            territory: "EMEA",
            arrUsd: 350000,
          },
        }),
      })
    );

    const computeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "rep-emea",
          "x-actor-territories": "EMEA",
        },
        body: JSON.stringify({
          action: "compute_rollup",
          territory: "EMEA",
          generatedAt: "2026-12-18T12:00:00.000Z",
        }),
      })
    );

    expect(computeRes.status).toBe(200);
    const body = okRollupResponseSchema.parse(await computeRes.json());
    expect(body.data.accounts).toHaveLength(1);
    expect(body.data.accounts[0]?.territory).toBe("EMEA");
  });

  test("handles scoped account deletion and rejects non-admin store resets via DELETE", async () => {
    await resetStoreAsAdmin();

    const registerRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
        body: JSON.stringify({
          action: "register_account",
          account: {
            crmAccountId: "r26-del-1",
            name: "DeleteMe Inc",
            domains: ["deleteme.io"],
            territory: "NA-WEST",
            arrUsd: 80000,
          },
        }),
      })
    );
    const registered = okAccountResponseSchema.parse(await registerRes.json());

    const forbiddenReset = await DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: {
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
      })
    );
    expect(forbiddenReset.status).toBe(403);

    const deleteAccountRes = await DELETE(
      new Request(`${BASE_URL}?accountId=${encodeURIComponent(registered.data.accountId)}`, {
        method: "DELETE",
        headers: {
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
      })
    );
    expect(deleteAccountRes.status).toBe(200);

    const missingDeleteRes = await DELETE(
      new Request(`${BASE_URL}?accountId=${encodeURIComponent(registered.data.accountId)}`, {
        method: "DELETE",
        headers: {
          "x-actor-id": "rep-na",
          "x-actor-territories": "NA-WEST",
        },
      })
    );
    expect(missingDeleteRes.status).toBe(404);
  });
});
