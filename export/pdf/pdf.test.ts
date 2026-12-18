import { describe, expect, test } from "vitest";
import {
  EXPORT_CLOUDEVENT_TYPE,
  EXPORT_CONTRACT_ID,
  EXPORT_JOBS_TABLE,
  EXPORT_OWNER,
  ExportJobNotFoundError,
  ExportValidationError,
  IdempotencyConflictError,
  InMemoryCloudEventEmitter,
  InMemoryDocumentExportJobRepository,
  PDF_RENDER_P95_SLA_MS,
  PdfBrandedReportExportService,
  PdfRenderSlaTracker,
  type RebacContext,
  type ReportTemplateInput,
  TenantIsolationError,
  computeDeterministicChecksum,
  createR01ThinPdfRendererAdapter,
  escapeHtml,
  serializeReportTemplate,
} from "./index";

function createSampleTemplate(overrides: Partial<ReportTemplateInput> = {}): ReportTemplateInput {
  return {
    templateId: "tpl-quarterly-exec",
    title: "Q4 Revenue & Risk Summary",
    subtitle: "Executive Board Package",
    generatedAtIso: "2026-12-17T10:00:00.000Z",
    metadata: {
      region: "EMEA",
      author: "Finance Ops",
    },
    theme: {
      themeId: "meridian-dark-blue",
      brandName: "Meridian Analytics",
      primaryColor: "#1B365D",
      accentColor: "#0D9488",
      headerText: "CONFIDENTIAL REPORT",
      footerText: "Meridian Inc. All rights reserved.",
      logoUrl: "https://cdn.meridian.example/logo.svg",
      watermarkText: "INTERNAL",
    },
    sections: [
      {
        id: "sec-summary",
        type: "paragraph",
        title: "Overview",
        body: "Net revenue grew 18% year-over-year.",
      },
      {
        id: "sec-kpis",
        type: "metric_grid",
        title: "Key Metrics",
        metrics: [
          { label: "ARR", value: "$42.5M" },
          { label: "NRR", value: "124%" },
        ],
      },
      {
        id: "sec-table",
        type: "table",
        title: "Regional Breakdown",
        columns: ["Region", "Revenue"],
        rows: [
          ["NA", "$24.0M"],
          ["EMEA", "$18.5M"],
        ],
      },
    ],
    ...overrides,
  };
}

const TENANT_A_WRITER: RebacContext = {
  tenantId: "tenant-alpha",
  actorId: "user-alice",
  permissions: ["export:pdf:write", "export:pdf:read"],
};

const TENANT_B_READER: RebacContext = {
  tenantId: "tenant-beta",
  actorId: "user-bob",
  permissions: ["export:pdf:read"],
};

describe("R22-F24 deterministic PDF branded report export module", () => {
  test("produces identical HTML, AST, and checksum for repeated serialization regardless of metadata key order", () => {
    const first = serializeReportTemplate(
      createSampleTemplate({
        metadata: { zKey: "last", aKey: "first" },
      })
    );
    const second = serializeReportTemplate(
      createSampleTemplate({
        metadata: { aKey: "first", zKey: "last" },
      })
    );

    expect(first.html).toBe(second.html);
    expect(first.ast).toEqual(second.ast);
    expect(first.contentChecksum).toBe(second.contentChecksum);
    expect(first.ast).toHaveLength(3);
  });

  test("escapes XSS payloads in title, sections, and rejects unsafe javascript logo URLs", () => {
    const serialized = serializeReportTemplate(
      createSampleTemplate({
        title: '<script>alert("xss")</script>',
        theme: {
          themeId: "theme-xss",
          brandName: "<b>Evil</b>",
          primaryColor: "javascript:alert(1)",
          accentColor: "#00AA88",
          headerText: "Header",
          footerText: "Footer",
          logoUrl: "javascript:alert(1)",
        },
        sections: [
          {
            id: "sec-1",
            type: "callout",
            body: "<img src=x onerror=alert(1) />",
          },
        ],
      })
    );

    expect(serialized.html).not.toContain("<script>");
    expect(serialized.html).not.toContain("javascript:");
    expect(serialized.html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;&#x2F;script&gt;");
    expect(serialized.html).toContain("&lt;img src=x onerror=alert(1) &#x2F;&gt;");
    expect(serialized.html).toContain("--brand-primary:#1b365d;");
  });

  test("deterministic checksum helper produces distinct 32-hex digests without crypto.createHash", () => {
    const digestA = computeDeterministicChecksum("report-payload-alpha");
    const digestB = computeDeterministicChecksum("report-payload-beta");
    const digestARepeat = computeDeterministicChecksum("report-payload-alpha");

    expect(digestA).toHaveLength(32);
    expect(digestA).toBe(digestARepeat);
    expect(digestA).not.toBe(digestB);
    expect(escapeHtml("a & b")).toBe("a &amp; b");
  });

  test("executes PDF/A export via R01 thin adapter and persists job in fmgmake_document_export_jobs_f24", async () => {
    const emitter = new InMemoryCloudEventEmitter();
    const service = new PdfBrandedReportExportService({
      renderer: createR01ThinPdfRendererAdapter({ simulatedLatencyMs: 240 }),
      cloudEventEmitter: emitter,
    });

    const result = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-001",
      engine: "chromium",
      conformance: "PDF/A-2b",
      template: createSampleTemplate(),
    });

    expect(result.idempotentReplay).toBe(false);
    expect(result.job.table).toBe(EXPORT_JOBS_TABLE);
    expect(result.job.status).toBe("completed");
    expect(result.job.fallbackUsed).toBe(false);
    expect(result.job.pdfResult?.engine).toBe("chromium");
    expect(result.job.pdfResult?.conformance).toBe("PDF/A-2b");
    expect(result.job.renderDurationMs).toBe(240);
    expect(emitter.getEvents()).toHaveLength(1);
  });

  test("supports LibreOffice PDF/A-3b rendering engine via R01 adapter contract", async () => {
    const adapter = createR01ThinPdfRendererAdapter({ simulatedLatencyMs: 310 });
    expect(adapter.contractId).toBe(EXPORT_CONTRACT_ID);
    expect(adapter.owner).toBe(EXPORT_OWNER);

    const service = new PdfBrandedReportExportService({ renderer: adapter });
    const result = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-libreoffice",
      engine: "libreoffice",
      conformance: "PDF/A-3b",
      template: createSampleTemplate(),
    });

    const decodedPdf = Buffer.from(result.job.pdfResult?.pdfBase64 ?? "", "base64").toString("utf8");
    expect(decodedPdf).toContain("%PDF-1.7");
    expect(decodedPdf).toContain("% Engine: libreoffice");
    expect(decodedPdf).toContain("% Conformance: PDF/A-3b");
  });

  test("replays existing job idempotently when same tenant and idempotencyKey repeat identical payload", async () => {
    const emitter = new InMemoryCloudEventEmitter();
    const service = new PdfBrandedReportExportService({
      cloudEventEmitter: emitter,
    });
    const template = createSampleTemplate();

    const first = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-repeat-1",
      template,
    });
    const second = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-repeat-1",
      template,
    });

    expect(first.idempotentReplay).toBe(false);
    expect(second.idempotentReplay).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    expect(emitter.getEvents()).toHaveLength(1);
    expect(service.listJobs(TENANT_A_WRITER)).toHaveLength(1);
  });

  test("throws IdempotencyConflictError when reusing idempotencyKey with a modified payload", async () => {
    const service = new PdfBrandedReportExportService();

    await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-conflict",
      template: createSampleTemplate({ title: "Original Title" }),
    });

    await expect(
      service.exportReport(TENANT_A_WRITER, {
        idempotencyKey: "idem-conflict",
        template: createSampleTemplate({ title: "Mutated Title" }),
      })
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
  });

  test("[SES-1] enforces ReBAC tenant isolation and permission checks across tenants", async () => {
    const service = new PdfBrandedReportExportService();
    const created = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-tenant-a",
      template: createSampleTemplate(),
    });

    expect(() => service.getJob(TENANT_B_READER, created.job.id)).toThrow(TenantIsolationError);
    expect(service.listJobs(TENANT_B_READER)).toHaveLength(0);

    await expect(
      service.exportReport(TENANT_B_READER, {
        idempotencyKey: "idem-unauth-write",
        template: createSampleTemplate(),
      })
    ).rejects.toBeInstanceOf(TenantIsolationError);
  });

  test("[SES-2] degrades gracefully to HTML/AST fallback when PDF renderer is unavailable", async () => {
    const emitter = new InMemoryCloudEventEmitter();
    const service = new PdfBrandedReportExportService({
      renderer: createR01ThinPdfRendererAdapter({
        available: false,
        unavailableReason: "Chromium sandbox crashed",
      }),
      cloudEventEmitter: emitter,
    });

    const result = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-fallback",
      template: createSampleTemplate(),
    });

    expect(result.job.status).toBe("degraded_fallback");
    expect(result.job.fallbackUsed).toBe(true);
    expect(result.job.fallbackReason).toContain("[SES-2]");
    expect(result.job.fallbackReason).toContain("Chromium sandbox crashed");
    expect(result.job.pdfResult).toBeUndefined();
    expect(result.job.serialized.html).toContain("<!DOCTYPE html>");
    expect(result.job.serialized.ast).toHaveLength(3);
    expect(emitter.getEvents()).toHaveLength(1);
  });

  test("[SES-3] emits compliant CloudEvent with expected type, source, and job metadata", async () => {
    const emitter = new InMemoryCloudEventEmitter();
    const service = new PdfBrandedReportExportService({
      cloudEventEmitter: emitter,
    });

    const result = await service.exportReport(TENANT_A_WRITER, {
      idempotencyKey: "idem-cloudevent",
      template: createSampleTemplate(),
    });

    const emitted = emitter.getEvents();
    expect(emitted).toHaveLength(1);
    expect(emitted[0].specversion).toBe("1.0");
    expect(emitted[0].type).toBe(EXPORT_CLOUDEVENT_TYPE);
    expect(emitted[0].data.jobId).toBe(result.job.id);
    expect(emitted[0].data.tenantId).toBe("tenant-alpha");
    expect(emitted[0].data.table).toBe(EXPORT_JOBS_TABLE);
  });

  test("tracks P50/P95 render SLA and flags breach when P95 reaches 900ms threshold", () => {
    const tracker = new PdfRenderSlaTracker(PDF_RENDER_P95_SLA_MS);
    for (const ms of [120, 200, 350, 410, 620]) {
      tracker.record(ms);
    }

    const healthy = tracker.getSnapshot();
    expect(healthy.sampleCount).toBe(5);
    expect(healthy.p95Ms).toBe(620);
    expect(healthy.withinSla).toBe(true);

    tracker.record(950);
    const breached = tracker.getSnapshot();
    expect(breached.p95Ms).toBe(950);
    expect(breached.withinSla).toBe(false);
  });

  test("validates template inputs and throws ExportJobNotFoundError for unknown job IDs", async () => {
    const repo = new InMemoryDocumentExportJobRepository();
    const service = new PdfBrandedReportExportService({ repository: repo });

    expect(() =>
      service.previewSerialization(TENANT_A_WRITER, createSampleTemplate({ sections: [] }))
    ).toThrow(ExportValidationError);

    expect(() => service.getJob(TENANT_A_WRITER, "exp_nonexistent")).toThrow(ExportJobNotFoundError);

    const preview = service.previewSerialization(
      TENANT_A_WRITER,
      createSampleTemplate({
        sections: [
          { id: "h1", type: "heading", body: "Agenda" },
          { id: "l1", type: "list", items: ["Item A", "Item B"] },
        ],
      })
    );
    expect(preview.ast).toHaveLength(2);
    expect(preview.html).toContain('<ul class="report-list">');
  });
});
