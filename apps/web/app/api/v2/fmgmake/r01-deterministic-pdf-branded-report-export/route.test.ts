import { beforeEach, describe, expect, test } from "vitest";
import {
  EXPORT_CLOUDEVENT_TYPE,
  EXPORT_JOBS_TABLE,
  PdfBrandedReportExportService,
  createR01ThinPdfRendererAdapter,
} from "../../../../../../../export/pdf/index";
import { resetDefaultExportService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export";

function buildAuthHeaders(
  tenantId = "tenant-alpha",
  actorId = "actor-1",
  permissions = "export:pdf:write,export:pdf:read"
): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-permissions": permissions,
  });
}

function buildValidPayload(idempotencyKey = "route-idem-1") {
  return {
    idempotencyKey,
    engine: "chromium",
    conformance: "PDF/A-2b",
    template: {
      templateId: "tpl-board-deck",
      title: "Monthly Operations Report",
      subtitle: "December 2026",
      theme: {
        themeId: "theme-exec",
        brandName: "Meridian",
        primaryColor: "#1b365d",
        accentColor: "#0d9488",
        headerText: "Operations",
        footerText: "Confidential",
      },
      sections: [
        {
          id: "sec-intro",
          type: "paragraph",
          title: "Executive Summary",
          body: "All regional pipelines met SLA targets.",
        },
      ],
    },
  };
}

describe("R22-F24 API route /api/v2/fmgmake/r01-deterministic-pdf-branded-report-export", () => {
  beforeEach(() => {
    resetDefaultExportService(new PdfBrandedReportExportService());
  });

  test("POST creates deterministic PDF/A export job and returns 201 with CloudEvent and SLA snapshot", async () => {
    const request = new Request(BASE_URL, {
      method: "POST",
      headers: buildAuthHeaders(),
      body: JSON.stringify(buildValidPayload("route-create-1")),
    });

    const response = await POST(request);
    expect(response.status).toBe(201);

    const payload = await response.json();
    expect(payload.meta.table).toBe(EXPORT_JOBS_TABLE);
    expect(payload.job.status).toBe("completed");
    expect(payload.idempotentReplay).toBe(false);
    expect(payload.cloudEvent.type).toBe(EXPORT_CLOUDEVENT_TYPE);
    expect(payload.sla.withinSla).toBe(true);
  });

  test("POST replays identical idempotencyKey with HTTP 200 and idempotentReplay true", async () => {
    const body = JSON.stringify(buildValidPayload("route-replay-1"));
    const first = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders(),
        body,
      })
    );
    const second = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders(),
        body,
      })
    );

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    const secondJson = await second.json();
    expect(secondJson.idempotentReplay).toBe(true);
  });

  test("GET lists tenant jobs, fetches job by jobId, and returns SLA view", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders(),
        body: JSON.stringify(buildValidPayload("route-get-1")),
      })
    );
    const created = await createRes.json();

    const listRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: buildAuthHeaders(),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.jobs).toHaveLength(1);

    const singleRes = await GET(
      new Request(`${BASE_URL}?jobId=${created.job.id}`, {
        method: "GET",
        headers: buildAuthHeaders(),
      })
    );
    expect(singleRes.status).toBe(200);
    const singleJson = await singleRes.json();
    expect(singleJson.job.id).toBe(created.job.id);

    const slaRes = await GET(
      new Request(`${BASE_URL}?view=sla`, {
        method: "GET",
        headers: buildAuthHeaders(),
      })
    );
    expect(slaRes.status).toBe(200);
    const slaJson = await slaRes.json();
    expect(slaJson.tenantJobCount).toBe(1);
    expect(slaJson.sla.withinSla).toBe(true);
  });

  test("[SES-1] enforces 403 tenant isolation on cross-tenant GET and missing permissions", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha"),
        body: JSON.stringify(buildValidPayload("route-iso-1")),
      })
    );
    const created = await createRes.json();

    const crossTenantRes = await GET(
      new Request(`${BASE_URL}?jobId=${created.job.id}`, {
        method: "GET",
        headers: buildAuthHeaders("tenant-beta", "actor-2", "export:pdf:read"),
      })
    );
    expect(crossTenantRes.status).toBe(403);
    const errorJson = await crossTenantRes.json();
    expect(errorJson.error.code).toBe("TENANT_ISOLATION_VIOLATION");
  });

  test("[SES-2] returns degraded HTML/AST fallback via POST when renderer is unavailable and supports serialize_preview", async () => {
    resetDefaultExportService(
      new PdfBrandedReportExportService({
        renderer: createR01ThinPdfRendererAdapter({ available: false }),
      })
    );

    const fallbackRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders(),
        body: JSON.stringify(buildValidPayload("route-fallback-1")),
      })
    );
    expect(fallbackRes.status).toBe(201);
    const fallbackJson = await fallbackRes.json();
    expect(fallbackJson.job.status).toBe("degraded_fallback");
    expect(fallbackJson.job.fallbackUsed).toBe(true);
    expect(fallbackJson.job.serialized.html).toContain("<!DOCTYPE html>");

    const previewRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: buildAuthHeaders("tenant-alpha", "actor-1", "export:pdf:read"),
        body: JSON.stringify({
          action: "serialize_preview",
          template: buildValidPayload().template,
        }),
      })
    );
    expect(previewRes.status).toBe(200);
    const previewJson = await previewRes.json();
    expect(previewJson.serialized.ast).toHaveLength(1);
  });
});
