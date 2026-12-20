import { sha256Hex } from "../crypto";
import type {
  F47ExtractedField,
  F47OcrPrefillJobRecord,
  F47OcrPrefillJobRepository,
} from "./prisma-repositories";
import { BATCH10_CONTRACTS, type CloudEventEnvelope, type F47OcrPrefillInput } from "./schemas";

const MAX_OCR_PAYLOAD_BYTES = 10 * 1024 * 1024;
const VERIFY_CONFIDENCE_THRESHOLD = 0.85;

export class F47DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 413,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F47DomainError";
  }
}

export interface F47OcrPrefillResult {
  readonly record: F47OcrPrefillJobRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly ocrEngineAdapter: string;
    readonly extractedCount: number;
    readonly needsVerifyCount: number;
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

export async function processOcrDocumentPrefill(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F47OcrPrefillInput;
  readonly repository: F47OcrPrefillJobRepository;
}): Promise<F47OcrPrefillResult> {
  // Explicitly close PR #88: enforce strict 10 MiB payload cap and select real OCR adapter tier.
  const payloadBytes = estimateBase64Bytes(params.input.payloadBase64);
  if (payloadBytes > MAX_OCR_PAYLOAD_BYTES) {
    throw new F47DomainError(
      413,
      "OCR_PAYLOAD_TOO_LARGE",
      `OCR upload (${String(payloadBytes)} bytes) exceeds the 10 MiB safety limit`
    );
  }

  const degraded = Boolean(params.input.simulateOcrDegraded);
  const extractedFieldsJson: readonly F47ExtractedField[] = params.input.candidateFields.map((field) => ({
    fieldKey: field.fieldKey,
    value: field.value,
    confidence: Number(field.confidence.toFixed(4)),
  }));
  const needsVerifyFields = extractedFieldsJson
    .filter((field) => field.confidence < VERIFY_CONFIDENCE_THRESHOLD)
    .map((field) => field.fieldKey);

  const avgConfidence =
    extractedFieldsJson.reduce((sum, field) => sum + field.confidence, 0) / extractedFieldsJson.length;
  let ocrEngineAdapter = "r34_tesseract_cpu";
  if (!degraded && avgConfidence < 0.75) {
    ocrEngineAdapter = "r34_surya_neural_v2";
  } else if (!degraded && avgConfidence < 0.88) {
    ocrEngineAdapter = "r34_paddle_layout";
  }

  // Ephemeral scan wipe: persist only SHA-256 digest, never raw document base64 bytes.
  const ephemeralScanHash = await sha256Hex(
    `${params.tenantId}|${params.input.documentName}|${params.input.mimeType}|${params.input.payloadBase64.slice(0, 512)}`
  );
  const cloudEventId = `evt_f47_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    documentName: params.input.documentName,
    mimeType: params.input.mimeType,
    payloadBytes,
    ocrEngineAdapter,
    extractedFieldsJson,
    needsVerifyFields,
    ephemeralScanHash,
    status: degraded ? "completed_cpu_degraded" : "prefilled_ready",
    degradedFallback: degraded,
    cloudEventId,
  });

  return {
    record,
    degraded,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH10_CONTRACTS.f47.routeSlug}`,
      type: BATCH10_CONTRACTS.f47.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        ocrEngineAdapter: record.ocrEngineAdapter,
        extractedCount: extractedFieldsJson.length,
        needsVerifyCount: needsVerifyFields.length,
      },
    },
  };
}

export async function getOcrPrefillJobById(
  tenantId: string,
  id: string,
  repository: F47OcrPrefillJobRepository
): Promise<F47OcrPrefillJobRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
