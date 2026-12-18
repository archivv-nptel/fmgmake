import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { resetDefaultService } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/maxdiff-conjoint-pricing-research";

const TENANT_A_OWNER_HEADERS = {
  "content-type": "application/json",
  "x-tenant-id": "tenant-alpha",
  "x-user-id": "user-alpha-1",
  "x-actor-roles": "owner",
};

const TENANT_B_OWNER_HEADERS = {
  "content-type": "application/json",
  "x-tenant-id": "tenant-beta",
  "x-user-id": "user-beta-1",
  "x-actor-roles": "owner",
};

const SAMPLE_ITEMS = [
  { id: "sso", label: "Enterprise SSO", attribute: "security", priceDelta: 30 },
  { id: "audit", label: "Audit Logs", attribute: "security", priceDelta: 20 },
  { id: "ai", label: "AI Copilot", attribute: "automation", priceDelta: 45 },
  { id: "sla", label: "99.9% SLA", attribute: "reliability", priceDelta: 25 },
  { id: "api", label: "Unlimited API", attribute: "platform", priceDelta: 15 },
];

const STUDY_RESPONSE_SCHEMA = z.object({
  study: z.object({
    id: z.string(),
    tenantId: z.string(),
    design: z.object({
      tasksPerRespondent: z.number(),
      fatigueCapApplied: z.boolean(),
      tasks: z.array(
        z.object({
          taskIndex: z.number(),
          itemIds: z.array(z.string()),
        })
      ),
    }),
  }),
});

const ANALYSIS_RESPONSE_SCHEMA = z.object({
  analysis: z.object({
    studyId: z.string(),
    respondentCount: z.number(),
    items: z.array(
      z.object({
        itemId: z.string(),
        preferenceSharePct: z.number(),
        zeroCenteredUtility: z.number(),
      })
    ),
    pricingTradeoff: z.object({
      averageElasticity: z.number(),
      optimalPricePoint: z.number(),
    }),
  }),
});

const EXPORT_RESPONSE_SCHEMA = z.object({
  exportPayload: z.object({
    schemaVersion: z.literal("r37.v1"),
    featureCode: z.literal("R22-F50"),
    exportId: z.string(),
    summary: z.object({
      preferenceShareSumPct: z.number(),
    }),
  }),
});

const DELETE_RESPONSE_SCHEMA = z.object({
  deleted: z.literal(true),
  studyId: z.string(),
});

async function createSampleStudy(): Promise<z.infer<typeof STUDY_RESPONSE_SCHEMA>> {
  const response = await POST(
    new Request(BASE_URL, {
      method: "POST",
      headers: TENANT_A_OWNER_HEADERS,
      body: JSON.stringify({
        action: "create_study",
        name: "Q4 Pricing Study",
        mode: "hybrid",
        basePrice: 100,
        items: SAMPLE_ITEMS,
        requestedTasksPerRespondent: 12,
      }),
    })
  );
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  return STUDY_RESPONSE_SCHEMA.parse(body);
}

describe("maxdiff-conjoint-pricing-research API route (R22-F50)", () => {
  beforeEach(() => {
    resetDefaultService();
  });

  test("creates a study enforcing the 8-task fatigue cap and fetches it via GET", async () => {
    const created = await createSampleStudy();
    expect(created.study.design.tasksPerRespondent).toBe(8);
    expect(created.study.design.fatigueCapApplied).toBe(true);

    const getRes = await GET(
      new Request(`${BASE_URL}?studyId=${created.study.id}`, {
        method: "GET",
        headers: TENANT_A_OWNER_HEADERS,
      })
    );
    expect(getRes.status).toBe(200);
    const fetched = STUDY_RESPONSE_SCHEMA.parse(await getRes.json());
    expect(fetched.study.id).toBe(created.study.id);
  });

  test("submits respondent choices and returns utility analysis summing to 100%", async () => {
    const created = await createSampleStudy();
    const choices = created.study.design.tasks.map((task) => ({
      taskIndex: task.taskIndex,
      bestItemId: task.itemIds[0] ?? "sso",
      worstItemId: task.itemIds.at(-1) ?? "api",
      selectedPrice: 110,
    }));

    const submitRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: TENANT_A_OWNER_HEADERS,
        body: JSON.stringify({
          action: "submit_response",
          studyId: created.study.id,
          respondentKey: "resp-route-1",
          choices,
        }),
      })
    );
    expect(submitRes.status).toBe(201);

    const analysisRes = await GET(
      new Request(`${BASE_URL}?studyId=${created.study.id}&view=analysis`, {
        method: "GET",
        headers: TENANT_A_OWNER_HEADERS,
      })
    );
    expect(analysisRes.status).toBe(200);
    const parsed = ANALYSIS_RESPONSE_SCHEMA.parse(await analysisRes.json());
    expect(parsed.analysis.respondentCount).toBe(1);

    const shareSum = parsed.analysis.items.reduce((acc, item) => acc + item.preferenceSharePct, 0);
    expect(Math.round(shareSum * 100) / 100).toBe(100);
    expect(parsed.analysis.pricingTradeoff.averageElasticity).toBeLessThan(0);
  });

  test("returns the R37 analytics export payload via GET and POST", async () => {
    const created = await createSampleStudy();

    const getExport = await GET(
      new Request(`${BASE_URL}?studyId=${created.study.id}&view=r37-export`, {
        method: "GET",
        headers: TENANT_A_OWNER_HEADERS,
      })
    );
    expect(getExport.status).toBe(200);
    const parsedGet = EXPORT_RESPONSE_SCHEMA.parse(await getExport.json());
    expect(parsedGet.exportPayload.featureCode).toBe("R22-F50");
    expect(parsedGet.exportPayload.summary.preferenceShareSumPct).toBe(100);

    const postExport = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: TENANT_A_OWNER_HEADERS,
        body: JSON.stringify({
          action: "export_r37",
          studyId: created.study.id,
        }),
      })
    );
    expect(postExport.status).toBe(200);
    const parsedPost = EXPORT_RESPONSE_SCHEMA.parse(await postExport.json());
    expect(parsedPost.exportPayload.exportId).toBe(parsedGet.exportPayload.exportId);
  });

  test("enforces tenant isolation across GET and DELETE requests", async () => {
    const created = await createSampleStudy();

    const crossTenantGet = await GET(
      new Request(`${BASE_URL}?studyId=${created.study.id}`, {
        method: "GET",
        headers: TENANT_B_OWNER_HEADERS,
      })
    );
    expect(crossTenantGet.status).toBe(403);

    const crossTenantDelete = await DELETE(
      new Request(`${BASE_URL}?studyId=${created.study.id}`, {
        method: "DELETE",
        headers: TENANT_B_OWNER_HEADERS,
      })
    );
    expect(crossTenantDelete.status).toBe(403);
  });

  test("returns 400 on invalid Zod body and 401 when auth headers are missing", async () => {
    const unauthRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(unauthRes.status).toBe(401);

    const invalidBodyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: TENANT_A_OWNER_HEADERS,
        body: JSON.stringify({
          action: "create_study",
          name: "",
          mode: "maxdiff",
          items: [{ id: "only-one", label: "Single Item" }],
        }),
      })
    );
    expect(invalidBodyRes.status).toBe(400);
  });

  test("deletes a study for an authorized owner and returns 404 thereafter", async () => {
    const created = await createSampleStudy();

    const delRes = await DELETE(
      new Request(`${BASE_URL}?studyId=${created.study.id}`, {
        method: "DELETE",
        headers: TENANT_A_OWNER_HEADERS,
      })
    );
    expect(delRes.status).toBe(200);
    const parsed = DELETE_RESPONSE_SCHEMA.parse(await delRes.json());
    expect(parsed).toEqual({ deleted: true, studyId: created.study.id });

    const afterDelGet = await GET(
      new Request(`${BASE_URL}?studyId=${created.study.id}`, {
        method: "GET",
        headers: TENANT_A_OWNER_HEADERS,
      })
    );
    expect(afterDelGet.status).toBe(404);
  });
});
