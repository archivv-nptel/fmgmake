export const R22_F30_OWNERSHIP = {
  featureId: "R22-F30",
  ownershipCode: "OWN-02",
  contract: "contracts.pdf.ops.http.v1",
  adapterKind: "THIN-ADAPTER",
  owner: "R34",
  dependencies: ["R34", "R43"] as const,
  tableModel: "fmgmake_ocr_extraction_jobs_f30",
  cloudEventType: "com.meridian.r22.r34_neural_ocr_r43_attachment_ingestion.v1",
  apiRoute: "/api/v2/fmgmake/r34-neural-ocr-r43-attachment-ingestion",
  cpuFastPathSlaMsPerPage: 180,
} as const;

export type OcrTier = "tesseract" | "surya" | "paddle" | "minicpm_v";

export const OCR_TIER_ORDER: readonly OcrTier[] = ["tesseract", "surya", "paddle", "minicpm_v"] as const;

export type QuarantineScanStatus = "clean" | "pending" | "quarantined" | "infected";

export type OcrJobStatus = "completed" | "completed_degraded" | "rejected_validation" | "rejected_quarantine";

export type RebacPermission = "ocr:ingest" | "ocr:read" | "ocr:admin";

export interface RebacContext {
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly permissions: readonly RebacPermission[];
}

export type NormalizedBBox = readonly [number, number, number, number];

export interface RawWordBox {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly confidence: number;
  readonly pageNumber: number;
}

export interface NormalizedWordBox {
  readonly text: string;
  readonly bbox: NormalizedBBox;
  readonly confidence: number;
  readonly pageNumber: number;
}

export interface OcrTableData {
  readonly caption?: string;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

export interface AttachmentMetadata {
  readonly attachmentId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly pageCount: number;
  readonly pageWidthPx: number;
  readonly pageHeightPx: number;
  readonly quarantineStatus: QuarantineScanStatus;
  readonly contentFingerprint?: string;
}

export interface TierObservation {
  readonly tier: OcrTier;
  readonly confidence: number;
  readonly latencyMs: number;
  readonly words: readonly RawWordBox[];
  readonly tables?: readonly OcrTableData[];
  readonly extractedText: string;
}

export interface TierThresholdConfig {
  readonly tesseract: number;
  readonly surya: number;
  readonly paddle: number;
  readonly minicpm_v: number;
}

export interface AttachmentValidationPolicy {
  readonly allowedMimeTypes: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxPageCount: number;
  readonly requireCleanQuarantine: boolean;
}

export interface AttachmentValidationResult {
  readonly valid: boolean;
  readonly status: "accepted" | "rejected_validation" | "rejected_quarantine";
  readonly errors: readonly string[];
}

export interface OcrIngestionRequest {
  readonly rebac: RebacContext;
  readonly attachment: AttachmentMetadata;
  readonly tierObservations: readonly TierObservation[];
  readonly gpuVlmAvailable?: boolean;
  readonly requestedAtIso?: string;
}

export interface TierAttemptSummary {
  readonly tier: OcrTier;
  readonly confidence: number;
  readonly latencyMs: number;
  readonly accepted: boolean;
  readonly skippedReason?: string;
}

export interface SlaEvaluation {
  readonly totalLatencyMs: number;
  readonly pageCount: number;
  readonly msPerPage: number;
  readonly cpuFastPathBudgetMsPerPage: number;
  readonly usedCpuFastPath: boolean;
  readonly slaMet: boolean;
}

export interface OcrExtractionJobRecord {
  readonly id: string;
  readonly tableModel: typeof R22_F30_OWNERSHIP.tableModel;
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly attachmentId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly pageCount: number;
  readonly quarantineStatus: QuarantineScanStatus;
  readonly status: OcrJobStatus;
  readonly selectedTier: OcrTier | null;
  readonly confidence: number;
  readonly degradedFallback: boolean;
  readonly fallbackReason: string | null;
  readonly extractedText: string;
  readonly wordBoxes: readonly NormalizedWordBox[];
  readonly markdownTables: readonly string[];
  readonly tierTrail: readonly TierAttemptSummary[];
  readonly sla: SlaEvaluation;
  readonly validationErrors: readonly string[];
  readonly contentDigest: string;
  readonly createdAtIso: string;
}

export interface OcrCloudEventData {
  readonly jobId: string;
  readonly tableModel: typeof R22_F30_OWNERSHIP.tableModel;
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly attachmentId: string;
  readonly status: OcrJobStatus;
  readonly selectedTier: OcrTier | null;
  readonly confidence: number;
  readonly degradedFallback: boolean;
  readonly msPerPage: number;
  readonly slaMet: boolean;
  readonly wordBoxCount: number;
  readonly tableCount: number;
  readonly contentDigest: string;
}

export interface OcrCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: "/r22/ingest/ocr";
  readonly type: typeof R22_F30_OWNERSHIP.cloudEventType;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: OcrCloudEventData;
}

export interface OcrIngestionOutcome {
  readonly job: OcrExtractionJobRecord;
  readonly cloudEvent: OcrCloudEvent;
}

export interface TenantSlaReport {
  readonly tenantId: string;
  readonly totalJobs: number;
  readonly completedJobs: number;
  readonly degradedFallbackJobs: number;
  readonly rejectedJobs: number;
  readonly cpuFastPathJobs: number;
  readonly cpuFastPathSlaMetJobs: number;
  readonly cpuFastPathSlaComplianceRate: number;
  readonly avgMsPerPage: number;
  readonly p95MsPerPage: number;
  readonly tierCounts: Readonly<Record<OcrTier, number>>;
}

export interface OcrJobRepository {
  save(record: OcrExtractionJobRecord): OcrExtractionJobRecord;
  findByIdForTenant(jobId: string, tenantId: string): OcrExtractionJobRecord | undefined;
  findTenantOwner(jobId: string): string | undefined;
  listByTenant(tenantId: string, limit?: number): readonly OcrExtractionJobRecord[];
  recordCloudEvent(event: OcrCloudEvent): void;
  listCloudEventsByTenant(tenantId: string, limit?: number): readonly OcrCloudEvent[];
  clear(): void;
}
