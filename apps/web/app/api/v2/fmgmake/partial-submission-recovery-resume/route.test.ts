import { describe, expect, test } from "vitest";
import { PARTIAL_RECOVERY_TTL_MS } from "../../../../../../../core/partial-recovery";
import { resetPartialRecoveryService } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://fmgmake.local/api/v2/fmgmake/partial-submission-recovery-resume";

function buildHeaders(tenantId: string, actorId: string, roles: string): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  });
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected JSON object response.");
  }
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    record[key] = value;
  }
  return record;
}

function getNestedRecord(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = obj[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected object at key "${key}".`);
  }
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    record[k] = v;
  }
  return record;
}

describe("API /api/v2/fmgmake/partial-submission-recovery-resume", () => {
  test("autosaves a draft via POST and resumes it via GET with magic-link token", async () => {
    resetPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    const saveReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders("tenant-1", "actor-1", "editor"),
      body: JSON.stringify({
        action: "autosave",
        formId: "intake-form",
        respondentEmail: "meera@example.com",
        currentPageIndex: 2,
        totalPages: 4,
        fields: { company: "NPTEL Labs", seats: 12 },
        nowMs: t0,
      }),
    });

    const saveRes = await POST(saveReq);
    expect(saveRes.status).toBe(201);
    const saveJson = await readJson(saveRes);
    const saveData = getNestedRecord(saveJson, "data");
    const token = saveData["resumeToken"];
    expect(typeof token).toBe("string");

    const getRes = await GET(
      new Request(`${BASE_URL}?token=${encodeURIComponent(String(token))}&nowMs=${t0 + 5_000}`, {
        method: "GET",
        headers: buildHeaders("tenant-1", "actor-2", "viewer"),
      })
    );
    expect(getRes.status).toBe(200);
    const getJson = await readJson(getRes);
    const resumedData = getNestedRecord(getJson, "data");
    expect(resumedData["currentPageIndex"]).toBe(2);
    expect(resumedData["status"]).toBe("resumed");
    expect(getNestedRecord(resumedData, "fields")).toEqual({
      company: "NPTEL Labs",
      seats: 12,
    });
  });

  test("rejects invalid POST payloads with 400 Zod validation errors", async () => {
    resetPartialRecoveryService();

    const invalidReq = new Request(BASE_URL, {
      method: "POST",
      headers: buildHeaders("tenant-1", "actor-1", "editor"),
      body: JSON.stringify({
        action: "autosave",
        formId: "intake-form",
        respondentEmail: "not-an-email",
        currentPageIndex: -1,
        totalPages: 0,
        fields: {},
      }),
    });

    const res = await POST(invalidReq);
    expect(res.status).toBe(400);
    const json = await readJson(res);
    const error = getNestedRecord(json, "error");
    expect(error["code"]).toBe("INVALID_INPUT");
  });

  test("enforces ReBAC headers and returns 401 when actor headers are missing", async () => {
    resetPartialRecoveryService();

    const res = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(res.status).toBe(401);
    const json = await readJson(res);
    const error = getNestedRecord(json, "error");
    expect(error["code"]).toBe("UNAUTHORIZED");
  });

  test("completes a resumed draft, computes completion lift stats, and generates R25 reminders", async () => {
    resetPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    const saveFirst = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "autosave",
          formId: "demo-form",
          respondentEmail: "a@example.com",
          currentPageIndex: 1,
          totalPages: 3,
          fields: { name: "A" },
          nowMs: t0,
        }),
      })
    );
    const firstData = getNestedRecord(await readJson(saveFirst), "data");
    const firstDraft = getNestedRecord(firstData, "draft");
    const firstToken = String(firstData["resumeToken"]);
    const firstDraftId = String(firstDraft["draftId"]);

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "resume",
          resumeToken: firstToken,
          nowMs: t0 + 10_000,
        }),
      })
    );

    const completeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "complete",
          draftId: firstDraftId,
          nowMs: t0 + 20_000,
        }),
      })
    );
    expect(completeRes.status).toBe(200);

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "autosave",
          formId: "demo-form",
          respondentEmail: "b@example.com",
          currentPageIndex: 0,
          totalPages: 3,
          fields: { name: "B" },
          nowMs: t0,
        }),
      })
    );

    const remindRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "remind",
          channel: "R25_EMAIL",
          formId: "demo-form",
          nowMs: t0 + 60_000,
        }),
      })
    );
    expect(remindRes.status).toBe(200);
    const remindData = getNestedRecord(await readJson(remindRes), "data");
    expect(remindData["count"]).toBe(1);

    const statsRes = await GET(
      new Request(`${BASE_URL}?view=stats&formId=demo-form&nowMs=${t0 + 60_000}`, {
        method: "GET",
        headers: buildHeaders("tenant-1", "actor-1", "admin"),
      })
    );
    expect(statsRes.status).toBe(200);
    const statsData = getNestedRecord(await readJson(statsRes), "data");
    expect(statsData["totalDrafts"]).toBe(2);
    expect(statsData["completedAfterResumeCount"]).toBe(1);
    expect(statsData["completionLiftPoints"]).toBe(50);
  });

  test("purges expired unfinished drafts via DELETE and blocks non-admin purge attempts", async () => {
    resetPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
        body: JSON.stringify({
          action: "autosave",
          formId: "pii-form",
          respondentEmail: "pii@example.com",
          currentPageIndex: 0,
          totalPages: 2,
          fields: { taxId: "TX-123" },
          nowMs: t0,
        }),
      })
    );

    const afterTtl = t0 + PARTIAL_RECOVERY_TTL_MS + 100;

    const forbiddenPurge = await DELETE(
      new Request(`${BASE_URL}?nowMs=${afterTtl}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-1", "actor-1", "editor"),
      })
    );
    expect(forbiddenPurge.status).toBe(403);

    const adminPurge = await DELETE(
      new Request(`${BASE_URL}?nowMs=${afterTtl}`, {
        method: "DELETE",
        headers: buildHeaders("tenant-1", "admin-1", "admin"),
      })
    );
    expect(adminPurge.status).toBe(200);
    const purgeData = getNestedRecord(await readJson(adminPurge), "data");
    expect(purgeData["purgedCount"]).toBe(1);
    expect(purgeData["remainingCount"]).toBe(0);
  });

  test("blocks cross-tenant token resume via GET with 403", async () => {
    resetPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    const saveRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildHeaders("tenant-alpha", "actor-1", "editor"),
        body: JSON.stringify({
          action: "autosave",
          formId: "private-form",
          respondentEmail: "secret@example.com",
          currentPageIndex: 1,
          totalPages: 3,
          fields: { secret: "alpha-only" },
          nowMs: t0,
        }),
      })
    );
    const saveData = getNestedRecord(await readJson(saveRes), "data");
    const token = String(saveData["resumeToken"]);

    const crossTenantRes = await GET(
      new Request(`${BASE_URL}?token=${encodeURIComponent(token)}&nowMs=${t0 + 1_000}`, {
        method: "GET",
        headers: buildHeaders("tenant-beta", "actor-2", "admin"),
      })
    );
    expect(crossTenantRes.status).toBe(403);
    const json = await readJson(crossTenantRes);
    const error = getNestedRecord(json, "error");
    expect(error["code"]).toBe("FORBIDDEN");
  });
});
