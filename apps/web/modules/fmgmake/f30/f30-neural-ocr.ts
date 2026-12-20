import { sha256Hex } from "../crypto";
import type {
  F30OcrBoundingBox,
  F30OcrExtractionJobRecord,
  F30OcrExtractionJobRepository,
} from "./prisma-repositories";
import { BATCH6_CONTRACTS, type CloudEventEnvelope, type F30OcrInput } from "./schemas";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export class F30DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 413,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F30DomainError";
  }
}

export interface F30OcrExtractionResult {
  readonly record: F30OcrExtractionJobRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly ocrEngineTier: string;
    readonly pageCount: number;
    readonly confidenceScore: number;
    readonly status: string;
  }>;
}

function estimateBase64Bytes(base64Payload: string): number {
  const sanitized = base64Payload.replace(/\s+/g, "");
  let padding = 0;
  if (sanitized.endsWith("==")) {
    padding = 2;
  } else if (sanitized.endsWith("=")) {
    padding = 1;
  }
  return Math.max(0, Math.floor((sanitized.length * 3) / 4) - padding);
}

function selectOcrEngineTier(confidence: number, degraded: boolean): string {
  if (degraded || confidence >= 0.85) {
    return "tesseract_cpu_fast";
  }
  if (confidence >= 0.65) {
    return "surya_paddle_layout";
  }
  return "minicpm_v_vision";
}

function buildNormalizedBoxes(
  lines: readonly string[],
  pageCount: number,
  confidence: number
): readonly F30OcrBoundingBox[] {
  return lines.map((text, idx) => ({
    page: Math.min(pageCount, (idx % pageCount) + 1),
    text,
    x: 40,
    y: 40 + idx * 28,
    width: Math.min(800, Math.max(80, text.length * 9)),
    height: 22,
    confidence,
  }));
}

function buildMarkdownTable(boxes: readonly F30OcrBoundingBox[]): string {
  const header = "| Page | Line | Confidence |\n| --- | --- | --- |";
  const rows = boxes.map((box) => {
    const escaped = box.text.replace(/\|/g, String.raw`\|`);
    return `| ${String(box.page)} | ${escaped} | ${box.confidence.toFixed(2)} |`;
  });
  return `${header}\n${rows.join("\n")}`;
}

export async function processNeuralOcrIngestion(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F30OcrInput;
  readonly repository: F30OcrExtractionJobRepository;
}): Promise<F30OcrExtractionResult> {
  const startedAt = Date.now();
  const payloadBytes = estimateBase64Bytes(params.input.payloadBase64);
  if (payloadBytes > MAX_ATTACHMENT_BYTES) {
    throw new F30DomainError(
      413,
      "ATTACHMENT_TOO_LARGE",
      `Attachment payload (${String(payloadBytes)} bytes) exceeds the 10 MiB safety limit`
    );
  }

  const degraded = Boolean(params.input.simulateGpuDegraded);
  const ocrEngineTier = selectOcrEngineTier(params.input.initialConfidence, degraded);
  const boxesJson = buildNormalizedBoxes(
    params.input.extractedLines,
    params.input.pageCount,
    params.input.initialConfidence
  );
  const markdownTable = buildMarkdownTable(boxesJson);
  const contentHashHex = await sha256Hex(
    `${params.tenantId}|${params.input.attachmentName}|${params.input.mimeType}|${params.input.payloadBase64.slice(0, 512)}`
  );
  const elapsedMs = Math.max(1, Date.now() - startedAt);
  const perPageLatencyMs = Math.max(1, Math.round(elapsedMs / params.input.pageCount));
  const status = degraded ? "completed_cpu_degraded" : "completed_routed";
  const cloudEventId = `evt_f30_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    attachmentName: params.input.attachmentName,
    mimeType: params.input.mimeType,
    payloadBytes,
    pageCount: params.input.pageCount,
    ocrEngineTier,
    confidenceScore: params.input.initialConfidence,
    boxesJson,
    markdownTable,
    perPageLatencyMs,
    contentHashHex,
    status,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly ocrEngineTier: string;
    readonly pageCount: number;
    readonly confidenceScore: number;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH6_CONTRACTS.f30.routeSlug}`,
    type: BATCH6_CONTRACTS.f30.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      ocrEngineTier: record.ocrEngineTier,
      pageCount: record.pageCount,
      confidenceScore: record.confidenceScore,
      status: record.status,
    },
  };

  return { record, degraded, cloudEvent };
}

export async function getOcrExtractionJobById(
  tenantId: string,
  id: string,
  repository: F30OcrExtractionJobRepository
): Promise<F30OcrExtractionJobRecord | null> {
  const records = await repository.listByTenant(tenantId, 100);
  const match = records.find((record) => record.id === id && record.tenantId === tenantId);
  return match ?? null;
}
