import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultOcrRepository } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildValidPayload(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    rebac: {
      tenantId: "tenant-r22",
      workspaceId: "ws-ops",
      principalId: "svc-r34",
      permissions: ["ocr:ingest", "ocr:read"],
    },
    attachment: {
      attachmentId: "att-900",
      fileName: "statement.pdf",
      mimeType: "application/pdf",
      sizeBytes: 120_000,
      pageCount: 2,
      pageWidthPx: 1000,
      pageHeightPx: 1500,
      quarantineStatus: "clean",
    },
    tierObservations: [
      {
        tier: "tesseract",
        confidence: 0.94,
        latencyMs: 220,
        extractedText: "Verified statement total 4200",
        words: [
          {
            text: "Verified",
            x: 100,
            y: 150,
            width: 200,
            height: 30,
            confidence: 0.94,
            pageNumber: 1,
          },
        ],
        tables: [
          {
            headers: ["Metric", "Value"],
            rows: [["Total", "4200"]],
          },
        ],
      },
    ],
    gpuVlmAvailable: true,
    ...overrides,
  };
}

describe("R22-F30 API Route /api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion", () => {
  beforeEach(() => {
    resetDefaultOcrRepository();
  });

  test("POST ingests a valid R43 attachment, returns 201 with normalized boxes and CloudEvent", async () => {
    const req = new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildValidPayload()),
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    const body: unknown = await res.json();
    expect(isRecord(body)).toBe(true);
    if (!isRecord(body) || !isRecord(body.job) || !isRecord(body.cloudEvent)) {
      return;
    }
    expect(body.job.selectedTier).toBe("tesseract");
    expect(body.job.tableModel).toBe("fmgmake_ocr_extraction_jobs_f30");
    expect(body.cloudEvent.type).toBe("com.meridian.r22.r34_neural_ocr_r43_attachment_ingestion.v1");
  });

  test("POST returns 422 when attachment fails R43 quarantine validation", async () => {
    const payload = buildValidPayload({
      attachment: {
        attachmentId: "att-bad",
        fileName: "infected.pdf",
        mimeType: "application/pdf",
        sizeBytes: 5000,
        pageCount: 1,
        pageWidthPx: 1000,
        pageHeightPx: 1000,
        quarantineStatus: "quarantined",
      },
    });
    const req = new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    const res = await POST(req);
    expect(res.status).toBe(422);
    const body: unknown = await res.json();
    if (!isRecord(body) || !isRecord(body.job)) {
      return;
    }
    expect(body.job.status).toBe("rejected_quarantine");
  });

  test("GET returns 401 when ReBAC headers are missing", async () => {
    const res = await GET(new Request(BASE_URL));
    expect(res.status).toBe(401);
  });

  test("GET enforces cross-tenant ReBAC isolation with 403 on foreign jobId", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildValidPayload()),
      })
    );
    const created: unknown = await createRes.json();
    if (!isRecord(created) || !isRecord(created.job) || typeof created.job.id !== "string") {
      throw new Error("Expected created job id");
    }

    const foreignReq = new Request(`${BASE_URL}?jobId=${created.job.id}`, {
      headers: {
        "x-tenant-id": "tenant-other",
        "x-principal-id": "user-other",
        "x-rebac-permissions": "ocr:read",
      },
    });
    const foreignRes = await GET(foreignReq);
    expect(foreignRes.status).toBe(403);
  });

  test("GET supports jobs, sla, and events views for the authenticated tenant", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildValidPayload()),
      })
    );

    const headers = {
      "x-tenant-id": "tenant-r22",
      "x-principal-id": "svc-r34",
      "x-rebac-permissions": "ocr:read",
    };

    const jobsRes = await GET(new Request(`${BASE_URL}?view=jobs`, { headers }));
    expect(jobsRes.status).toBe(200);
    const jobsBody: unknown = await jobsRes.json();
    if (isRecord(jobsBody) && Array.isArray(jobsBody.jobs)) {
      expect(jobsBody.jobs).toHaveLength(1);
    }

    const slaRes = await GET(new Request(`${BASE_URL}?view=sla`, { headers }));
    expect(slaRes.status).toBe(200);
    const slaBody: unknown = await slaRes.json();
    if (isRecord(slaBody) && isRecord(slaBody.sla)) {
      expect(slaBody.sla.cpuFastPathJobs).toBe(1);
      expect(slaBody.sla.cpuFastPathSlaComplianceRate).toBe(1);
    }

    const eventsRes = await GET(new Request(`${BASE_URL}?view=events`, { headers }));
    expect(eventsRes.status).toBe(200);
    const eventsBody: unknown = await eventsRes.json();
    if (isRecord(eventsBody) && Array.isArray(eventsBody.events)) {
      expect(eventsBody.events).toHaveLength(1);
    }
  });

  test("POST returns 400 on malformed JSON body", async () => {
    const res = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid-json",
      })
    );
    expect(res.status).toBe(400);
  });
});
