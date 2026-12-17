import { describe, expect, test } from "vitest";
import {
  type AttachmentMetadata,
  DEFAULT_ATTACHMENT_POLICY,
  OcrAccessDeniedError,
  type OcrCloudEvent,
  OcrNotFoundError,
  R22_F30_OWNERSHIP,
  type RebacContext,
  type TierObservation,
  computeDeterministicDigest,
  createInMemoryOcrJobRepository,
  createNeuralOcrIngestionService,
  normalizeWordBoundingBoxes,
  serializeTableToMarkdown,
  validateAttachmentIngestion,
} from "./index";

function buildRebac(overrides?: Partial<RebacContext>): RebacContext {
  return {
    tenantId: "tenant-alpha",
    workspaceId: "ws-001",
    principalId: "user-r34",
    permissions: ["ocr:ingest", "ocr:read"],
    ...overrides,
  };
}

function buildAttachment(overrides?: Partial<AttachmentMetadata>): AttachmentMetadata {
  return {
    attachmentId: "att-1001",
    fileName: "invoice-q4.pdf",
    mimeType: "application/pdf",
    sizeBytes: 245_000,
    pageCount: 2,
    pageWidthPx: 1000,
    pageHeightPx: 2000,
    quarantineStatus: "clean",
    ...overrides,
  };
}

function buildObservation(
  tier: TierObservation["tier"],
  confidence: number,
  latencyMs: number,
  extractedText = "Sample extracted text"
): TierObservation {
  return {
    tier,
    confidence,
    latencyMs,
    extractedText,
    words: [
      {
        text: "Invoice",
        x: 100,
        y: 200,
        width: 150,
        height: 40,
        confidence,
        pageNumber: 1,
      },
    ],
  };
}

describe("R22-F30 Neural OCR & R43 Attachment Ingestion", () => {
  test("selects Tesseract CPU fast-path when confidence meets threshold and tracks <180ms/page SLA", () => {
    const service = createNeuralOcrIngestionService({
      clock: () => "2026-12-17T18:00:00.000Z",
    });
    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment({ pageCount: 2 }),
      tierObservations: [
        buildObservation("tesseract", 0.93, 240, "Fast CPU text"),
        buildObservation("surya", 0.96, 620, "Surya text"),
      ],
    });

    expect(outcome.job.tableModel).toBe("fmgmake_ocr_extraction_jobs_f30");
    expect(outcome.job.status).toBe("completed");
    expect(outcome.job.selectedTier).toBe("tesseract");
    expect(outcome.job.degradedFallback).toBe(false);
    expect(outcome.job.tierTrail).toHaveLength(1);
    expect(outcome.job.sla.usedCpuFastPath).toBe(true);
    expect(outcome.job.sla.msPerPage).toBe(120);
    expect(outcome.job.sla.slaMet).toBe(true);
  });

  test("escalates through Tesseract -> Surya -> Paddle -> MiniCPM-V when lower tiers fail confidence threshold", () => {
    const service = createNeuralOcrIngestionService({
      clock: () => "2026-12-17T18:01:00.000Z",
    });
    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment({ pageCount: 1 }),
      tierObservations: [
        buildObservation("tesseract", 0.62, 110, "noisy"),
        buildObservation("surya", 0.78, 280, "better"),
        buildObservation("paddle", 0.85, 340, "close"),
        buildObservation("minicpm_v", 0.95, 890, "High-accuracy VLM output"),
      ],
      gpuVlmAvailable: true,
    });

    expect(outcome.job.selectedTier).toBe("minicpm_v");
    expect(outcome.job.status).toBe("completed");
    expect(outcome.job.extractedText).toBe("High-accuracy VLM output");
    expect(outcome.job.tierTrail).toHaveLength(4);
    expect(outcome.job.tierTrail[3]?.accepted).toBe(true);
  });

  test("stops at intermediate Surya tier when Surya satisfies threshold", () => {
    const service = createNeuralOcrIngestionService();
    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment(),
      tierObservations: [
        buildObservation("tesseract", 0.72, 100),
        buildObservation("surya", 0.92, 260, "Surya winner"),
        buildObservation("paddle", 0.95, 300),
      ],
    });

    expect(outcome.job.selectedTier).toBe("surya");
    expect(outcome.job.tierTrail).toHaveLength(2);
    expect(outcome.job.extractedText).toBe("Surya winner");
  });

  test("[SES-2] falls back to CPU fast-path gracefully when GPU VLM tier is unavailable", () => {
    const service = createNeuralOcrIngestionService();
    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment({ pageCount: 2 }),
      tierObservations: [
        buildObservation("tesseract", 0.74, 180, "CPU fallback text"),
        buildObservation("surya", 0.81, 260, "Surya text"),
        buildObservation("paddle", 0.84, 310, "Paddle text"),
        buildObservation("minicpm_v", 0.96, 900, "Unavailable VLM"),
      ],
      gpuVlmAvailable: false,
    });

    expect(outcome.job.status).toBe("completed_degraded");
    expect(outcome.job.degradedFallback).toBe(true);
    expect(outcome.job.selectedTier).toBe("tesseract");
    expect(outcome.job.fallbackReason).toContain("GPU VLM unavailable");
    expect(outcome.job.tierTrail).toHaveLength(4);
    expect(outcome.job.tierTrail[3]?.skippedReason).toContain("CPU fast-path");
  });

  test("normalizes word bounding boxes to [x, y, width, height] unit coordinates and clamps outliers", () => {
    const normalized = normalizeWordBoundingBoxes(
      [
        { text: "Header", x: 250, y: 500, width: 500, height: 100, confidence: 0.97, pageNumber: 1 },
        { text: "Edge", x: -20, y: 2500, width: 1500, height: 400, confidence: 1.4, pageNumber: 0 },
      ],
      1000,
      2000
    );

    expect(normalized).toHaveLength(2);
    expect(normalized[0]?.bbox).toEqual([0.25, 0.25, 0.5, 0.05]);
    expect(normalized[1]?.bbox).toEqual([0, 1, 1, 0.2]);
    expect(normalized[1]?.confidence).toBe(1);
    expect(normalized[1]?.pageNumber).toBe(1);
  });

  test("serializes structured OCR tables to escaped GFM Markdown tables", () => {
    const markdown = serializeTableToMarkdown({
      caption: "Q4 | Summary",
      headers: ["Item", "Amount (USD)", "Notes"],
      rows: [
        ["GPU | Cluster", "1200", "Line1\nLine2"],
        ["CPU Pool", "450"],
      ],
    });

    expect(markdown).toContain("**Q4 \\| Summary**");
    expect(markdown).toContain("| Item | Amount (USD) | Notes |");
    expect(markdown).toContain("| --- | --- | --- |");
    expect(markdown).toContain("| GPU \\| Cluster | 1200 | Line1 Line2 |");
    expect(markdown).toContain("| CPU Pool | 450 |  |");
  });

  test("rejects attachments with unsupported MIME type, oversized payload, or path traversal", () => {
    const result = validateAttachmentIngestion(
      buildAttachment({
        fileName: "../etc/passwd",
        mimeType: "application/x-executable",
        sizeBytes: DEFAULT_ATTACHMENT_POLICY.maxSizeBytes + 1,
        pageCount: 0,
      })
    );

    expect(result.valid).toBe(false);
    expect(result.status).toBe("rejected_validation");
    expect(result.errors).toHaveLength(4);
  });

  test("rejects quarantined or infected R43 attachments before OCR execution", () => {
    const service = createNeuralOcrIngestionService();
    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment({ quarantineStatus: "infected" }),
      tierObservations: [buildObservation("tesseract", 0.99, 80)],
    });

    expect(outcome.job.status).toBe("rejected_quarantine");
    expect(outcome.job.selectedTier).toBeNull();
    expect(outcome.job.tierTrail).toHaveLength(0);
    expect(outcome.job.validationErrors).toHaveLength(1);
  });

  test("[SES-1] enforces ReBAC tenant isolation and blocks cross-tenant reads", () => {
    const service = createNeuralOcrIngestionService();
    const alphaRebac = buildRebac({ tenantId: "tenant-alpha" });
    const betaRebac = buildRebac({ tenantId: "tenant-beta" });

    const { job } = service.ingestAttachment({
      rebac: alphaRebac,
      attachment: buildAttachment(),
      tierObservations: [buildObservation("tesseract", 0.95, 100)],
    });

    expect(service.getJob(job.id, alphaRebac).id).toBe(job.id);
    expect(() => service.getJob(job.id, betaRebac)).toThrow(OcrAccessDeniedError);
    expect(service.listJobs(betaRebac)).toHaveLength(0);
  });

  test("denies ingestion when ReBAC principal lacks ocr:ingest permission and throws 404 for unknown jobs", () => {
    const service = createNeuralOcrIngestionService();
    const readOnlyRebac = buildRebac({ permissions: ["ocr:read"] });

    expect(() =>
      service.ingestAttachment({
        rebac: readOnlyRebac,
        attachment: buildAttachment(),
        tierObservations: [buildObservation("tesseract", 0.95, 100)],
      })
    ).toThrow(OcrAccessDeniedError);

    expect(() => service.getJob("ocr_f30_missing", readOnlyRebac)).toThrow(OcrNotFoundError);
  });

  test("[SES-3] emits CloudEvents v1.0 envelope with exact R22-F30 type to sink and repository", () => {
    const emitted: OcrCloudEvent[] = [];
    const service = createNeuralOcrIngestionService({
      cloudEventSink: (ev) => {
        emitted.push(ev);
      },
      clock: () => "2026-12-17T18:05:00.000Z",
    });

    const outcome = service.ingestAttachment({
      rebac: buildRebac(),
      attachment: buildAttachment(),
      tierObservations: [
        {
          ...buildObservation("tesseract", 0.94, 140),
          tables: [{ headers: ["ColA"], rows: [["Val1"]] }],
        },
      ],
    });

    expect(emitted).toHaveLength(1);
    expect(outcome.cloudEvent.specversion).toBe("1.0");
    expect(outcome.cloudEvent.type).toBe(R22_F30_OWNERSHIP.cloudEventType);
    expect(outcome.cloudEvent.data.tableModel).toBe("fmgmake_ocr_extraction_jobs_f30");
    expect(outcome.cloudEvent.data.tableCount).toBe(1);
    expect(service.listCloudEvents(buildRebac())).toHaveLength(1);
  });

  test("computes deterministic pure-TS digests and accurate tenant SLA compliance reports", () => {
    const d1 = computeDeterministicDigest("doc-a");
    const d2 = computeDeterministicDigest("doc-a");
    const d3 = computeDeterministicDigest("doc-b");
    expect(d1).toBe(d2);
    expect(d1).not.toBe(d3);

    const repo = createInMemoryOcrJobRepository();
    const service = createNeuralOcrIngestionService({ repository: repo });
    const rebac = buildRebac();

    service.ingestAttachment({
      rebac,
      attachment: buildAttachment({ attachmentId: "att-fast", pageCount: 2 }),
      tierObservations: [buildObservation("tesseract", 0.92, 200)],
      requestedAtIso: "2026-12-17T18:10:00.000Z",
    });
    service.ingestAttachment({
      rebac,
      attachment: buildAttachment({ attachmentId: "att-slow", pageCount: 1 }),
      tierObservations: [buildObservation("tesseract", 0.91, 250)],
      requestedAtIso: "2026-12-17T18:11:00.000Z",
    });

    const report = service.getTenantSlaReport(rebac);
    expect(report.totalJobs).toBe(2);
    expect(report.cpuFastPathJobs).toBe(2);
    expect(report.cpuFastPathSlaMetJobs).toBe(1);
    expect(report.cpuFastPathSlaComplianceRate).toBe(0.5);
    expect(report.avgMsPerPage).toBe(175);
    expect(report.p95MsPerPage).toBe(250);
  });
});
