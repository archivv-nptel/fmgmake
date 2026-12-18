import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { resetNpsRegressionHandlerStore } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.local/api/v2/fmgmake/key-driver-econometric-nps-regression";

const RunEnvelopeSchema = z.object({
  data: z.object({
    runId: z.string(),
    rSquared: z.number(),
    meetsTargetR2: z.boolean(),
    drivers: z.array(
      z.object({
        driverKey: z.string(),
        shapleySharePct: z.number(),
        attributedRevenueUsd: z.number(),
      })
    ),
    confidenceBand: z.object({
      isSmallSample: z.boolean(),
      warning: z.string().nullable(),
    }),
    telemetry: z.object({
      featureCode: z.literal("R22-F41"),
      r37EventName: z.string(),
      r07MetricNamespace: z.string(),
    }),
  }),
});

const ListEnvelopeSchema = z.object({
  data: z.array(z.object({ runId: z.string() })),
  count: z.number(),
});

const DeleteEnvelopeSchema = z.object({
  deleted: z.boolean(),
  runId: z.string(),
});

function buildHeaders(tenantId: string, actorId: string, roles: string): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  });
}

function buildValidPayload(sampleSize = 42): Record<string, unknown> {
  return {
    cohortId: "cohort-smb-q4",
    cohortName: "SMB Q4",
    periodLabel: "2026-Q4",
    driverKeys: ["onboarding", "support"],
    sampleSize,
    ridgeLambda: 0.05,
    observations: [
      { observationId: "o1", npsScore: 24, revenueUsd: 12000, driverScores: { onboarding: 2, support: 3 } },
      { observationId: "o2", npsScore: 38, revenueUsd: 16000, driverScores: { onboarding: 4, support: 4 } },
      { observationId: "o3", npsScore: 52, revenueUsd: 21000, driverScores: { onboarding: 6, support: 5 } },
      { observationId: "o4", npsScore: 68, revenueUsd: 27000, driverScores: { onboarding: 8, support: 7 } },
      { observationId: "o5", npsScore: 44, revenueUsd: 18500, driverScores: { onboarding: 5, support: 4 } },
    ],
  };
}

describe("R22-F41 key-driver-econometric-nps-regression API route", () => {
  beforeEach(() => {
    resetNpsRegressionHandlerStore();
  });

  test("creates a regression run on POST and retrieves it on GET", async () => {
    const postReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders("tenant-1", "user-1", "analyst"),
      body: JSON.stringify(buildValidPayload(45)),
    });

    const postRes = await POST(postReq);
    expect(postRes.status).toBe(201);
    const created = RunEnvelopeSchema.parse(await postRes.json());
    expect(created.data.meetsTargetR2).toBe(true);
    expect(created.data.confidenceBand.isSmallSample).toBe(false);
    expect(created.data.telemetry.featureCode).toBe("R22-F41");

    const getRes = await GET(
      new Request(`${BASE_URL}?runId=${encodeURIComponent(created.data.runId)}`, {
        method: "GET",
        headers: buildHeaders("tenant-1", "user-viewer", "viewer"),
      })
    );
    expect(getRes.status).toBe(200);
    const fetched = RunEnvelopeSchema.parse(await getRes.json());
    expect(fetched.data.runId).toBe(created.data.runId);
  });

  test("returns 400 when POST payload fails Zod validation", async () => {
    const badReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders("tenant-1", "user-1", "analyst"),
      body: JSON.stringify({ cohortId: "", driverKeys: [], observations: [] }),
    });

    const res = await POST(badReq);
    expect(res.status).toBe(400);
  });

  test("returns 401 when ReBAC headers are missing and 403 for viewer on POST", async () => {
    const missingAuthRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(missingAuthRes.status).toBe(401);

    const viewerPostRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "user-viewer", "viewer"),
        body: JSON.stringify(buildValidPayload()),
      })
    );
    expect(viewerPostRes.status).toBe(403);
  });

  test("isolates runs across tenants on GET and DELETE", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "user-1", "analyst"),
        body: JSON.stringify(buildValidPayload()),
      })
    );
    const created = RunEnvelopeSchema.parse(await createRes.json());

    const crossTenantList = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildHeaders("tenant-2", "user-2", "analyst"),
      })
    );
    expect(crossTenantList.status).toBe(200);
    const listBody = ListEnvelopeSchema.parse(await crossTenantList.json());
    expect(listBody.count).toBe(0);

    const crossTenantDelete = await DELETE(
      new Request(`${BASE_URL}?runId=${encodeURIComponent(created.data.runId)}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-2", "user-2", "admin"),
      })
    );
    expect(crossTenantDelete.status).toBe(404);
  });

  test("deletes an existing run on DELETE and returns 404 afterwards", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "user-1", "admin"),
        body: JSON.stringify(buildValidPayload()),
      })
    );
    const created = RunEnvelopeSchema.parse(await createRes.json());

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?runId=${encodeURIComponent(created.data.runId)}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-1", "user-1", "admin"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleted = DeleteEnvelopeSchema.parse(await deleteRes.json());
    expect(deleted.deleted).toBe(true);
    expect(deleted.runId).toBe(created.data.runId);

    const missingRes = await GET(
      new Request(`${BASE_URL}?runId=${encodeURIComponent(created.data.runId)}`, {
        method: "GET",
        headers: buildHeaders("tenant-1", "user-1", "viewer"),
      })
    );
    expect(missingRes.status).toBe(404);
  });

  test("propagates small-N confidence band warning when sampleSize < 30", async () => {
    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "user-1", "analyst"),
        body: JSON.stringify(buildValidPayload(16)),
      })
    );
    expect(res.status).toBe(201);
    const parsed = RunEnvelopeSchema.parse(await res.json());
    expect(parsed.data.confidenceBand.isSmallSample).toBe(true);
    expect(parsed.data.confidenceBand.warning).toContain("Small-N confidence band warning");
  });
});
