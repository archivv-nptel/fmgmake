import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { R08_E2EE_PROTOCOL, R38_THEME_SCHEMA_VERSION } from "../../../../../../../core/employee-ex-suite";
import { resetEmployeeExSuiteStore } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/employee-360-pulse-ex-suite";

const cycleResponseSchema = z.object({
  cycle: z.object({
    id: z.string(),
    tenantId: z.string(),
    kThreshold: z.number(),
  }),
});

const reportResponseSchema = z.object({
  report: z.object({
    cycleId: z.string(),
    suppressed: z.boolean(),
    totalUniqueRespondents: z.number().nullable(),
    publishedUnits: z.array(
      z.object({
        unitId: z.string(),
        absorbedUnitIds: z.array(z.string()),
        uniqueRespondentCount: z.number(),
      })
    ),
    r38ThemePayload: z.object({
      schemaVersion: z.string(),
      suppressed: z.boolean(),
      themes: z.array(
        z.object({
          theme: z.string(),
          uniqueRespondentCount: z.number(),
        })
      ),
    }),
  }),
});

const errorResponseSchema = z.object({
  error: z.string(),
  code: z.string(),
});

const deleteResponseSchema = z.object({
  deletedCycleId: z.string(),
});

function buildHeaders(tenantId: string, actorId: string, roles: string): HeadersInit {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  };
}

async function createSampleCycle(tenantId = "tenant-one"): Promise<string> {
  const response = await POST(
    new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders(tenantId, "hr-1", "hr_admin"),
      body: JSON.stringify({
        action: "create_cycle",
        title: "Q3 Pulse EX",
        mode: "pulse",
        kThreshold: 3,
        orgUnits: [
          { id: "root", name: "All Hands", parentId: null },
          { id: "team-a", name: "Team A", parentId: "root" },
        ],
      }),
    })
  );
  expect(response.status).toBe(201);
  const parsed = cycleResponseSchema.parse(await response.json());
  expect(parsed.cycle.kThreshold).toBe(5);
  return parsed.cycle.id;
}

describe("employee-360-pulse-ex-suite route", () => {
  beforeEach(() => {
    resetEmployeeExSuiteStore();
  });

  test("creates a cycle, ingests E2EE responses, and returns rolled-up k>=5 report with R38 payload", async () => {
    const cycleId = await createSampleCycle("tenant-one");

    for (let i = 1; i <= 5; i += 1) {
      const unitId = i <= 3 ? "team-a" : "root";
      const submitRes = await POST(
        new Request(BASE_URL, {
          method: "POST",
          headers: buildHeaders("tenant-one", `emp-${i}`, "employee"),
          body: JSON.stringify({
            action: "submit_response",
            cycleId,
            orgUnitId: unitId,
            respondentId: `emp-secret-${i}`,
            scores: { engagement: 4, clarity: 5 },
            themes: ["hybrid flexibility"],
            e2eeEnvelope: {
              protocol: R08_E2EE_PROTOCOL,
              keyId: "kms-r08-route",
              algorithm: "AES-256-GCM",
              ciphertextDigest: `dig-${i}`,
              nonce: `nonce-${i}`,
              encryptedAt: "2026-07-01T12:00:00.000Z",
            },
          }),
        })
      );
      expect(submitRes.status).toBe(201);
    }

    const getRes = await GET(
      new Request(`${BASE_URL}?cycleId=${encodeURIComponent(cycleId)}`, {
        method: "GET",
        headers: buildHeaders("tenant-one", "hr-1", "hr_admin"),
      })
    );
    expect(getRes.status).toBe(200);

    const parsed = reportResponseSchema.parse(await getRes.json());
    expect(parsed.report.suppressed).toBe(false);
    expect(parsed.report.totalUniqueRespondents).toBe(5);
    expect(parsed.report.publishedUnits[0]?.unitId).toBe("root");
    expect(parsed.report.publishedUnits[0]?.absorbedUnitIds).toEqual(["team-a"]);
    expect(parsed.report.r38ThemePayload.schemaVersion).toBe(R38_THEME_SCHEMA_VERSION);
    expect(parsed.report.r38ThemePayload.themes[0]?.theme).toBe("hybrid flexibility");
  });

  test("rejects invalid POST payloads with 400 VALIDATION_ERROR", async () => {
    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-one", "hr-1", "hr_admin"),
        body: JSON.stringify({ action: "create_cycle", title: "", mode: "pulse", orgUnits: [] }),
      })
    );

    expect(response.status).toBe(400);
    const parsed = errorResponseSchema.parse(await response.json());
    expect(parsed.code).toBe("VALIDATION_ERROR");
  });

  test("rejects requests missing required ReBAC actor headers", async () => {
    const response = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(response.status).toBe(400);
    const parsed = errorResponseSchema.parse(await response.json());
    expect(parsed.code).toBe("VALIDATION_ERROR");
  });

  test("enforces tenant isolation on GET report and DELETE cycle", async () => {
    const cycleId = await createSampleCycle("tenant-one");

    const crossTenantGet = await GET(
      new Request(`${BASE_URL}?cycleId=${encodeURIComponent(cycleId)}`, {
        method: "GET",
        headers: buildHeaders("tenant-two", "hr-2", "hr_admin"),
      })
    );
    expect(crossTenantGet.status).toBe(403);
    expect(errorResponseSchema.parse(await crossTenantGet.json()).code).toBe("FORBIDDEN_TENANT");

    const crossTenantDelete = await DELETE(
      new Request(`${BASE_URL}?cycleId=${encodeURIComponent(cycleId)}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-two", "hr-2", "hr_admin"),
      })
    );
    expect(crossTenantDelete.status).toBe(403);
    expect(errorResponseSchema.parse(await crossTenantDelete.json()).code).toBe("FORBIDDEN_TENANT");
  });

  test("deletes an existing cycle for an authorized tenant admin and returns 404 afterward", async () => {
    const cycleId = await createSampleCycle("tenant-one");

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?cycleId=${encodeURIComponent(cycleId)}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-one", "hr-1", "hr_admin"),
      })
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteResponseSchema.parse(await deleteRes.json()).deletedCycleId).toBe(cycleId);

    const getAfterDelete = await GET(
      new Request(`${BASE_URL}?cycleId=${encodeURIComponent(cycleId)}`, {
        method: "GET",
        headers: buildHeaders("tenant-one", "hr-1", "hr_admin"),
      })
    );
    expect(getAfterDelete.status).toBe(404);
    expect(errorResponseSchema.parse(await getAfterDelete.json()).code).toBe("NOT_FOUND");
  });
});
