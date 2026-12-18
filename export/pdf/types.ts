export const EXPORT_MODULE_OWNERSHIP = "OWN-01";
export const EXPORT_CONTRACT_ID = "contracts.pdf.render.http.v1";
export const EXPORT_ADAPTER_PATTERN = "THIN-ADAPTER";
export const EXPORT_OWNER = "R01";
export const EXPORT_JOBS_TABLE = "fmgmake_document_export_jobs_f24";
export const EXPORT_CLOUDEVENT_TYPE = "com.meridian.r22.r01_deterministic_pdf_branded_report_export.v1";
export const EXPORT_API_ROUTE = "/api/v2/fmgmake/r01-deterministic-pdf-branded-report-export";
export const PDF_RENDER_P95_SLA_MS = 900;

export type PdfEngine = "chromium" | "libreoffice";
export type PdfAConformance = "PDF/A-1b" | "PDF/A-2b" | "PDF/A-3b";
export type ExportJobStatus = "queued" | "completed" | "degraded_fallback" | "failed";
export type ExportPermission = "export:pdf:write" | "export:pdf:read";

export interface RebacContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly permissions: readonly ExportPermission[];
}

export interface BrandTheme {
  readonly themeId: string;
  readonly brandName: string;
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly headerText: string;
  readonly footerText: string;
  readonly logoUrl?: string;
  readonly watermarkText?: string;
}

export type ReportSectionType = "heading" | "paragraph" | "table" | "metric_grid" | "callout" | "list";

export interface ReportMetricItem {
  readonly label: string;
  readonly value: string;
}

export interface ReportSectionInput {
  readonly id: string;
  readonly type: ReportSectionType;
  readonly title?: string;
  readonly body?: string;
  readonly items?: readonly string[];
  readonly columns?: readonly string[];
  readonly rows?: readonly (readonly string[])[];
  readonly metrics?: readonly ReportMetricItem[];
}

export interface ReportTemplateInput {
  readonly templateId: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly generatedAtIso?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly theme: BrandTheme;
  readonly sections: readonly ReportSectionInput[];
}

export interface SerializedAstNode {
  readonly id: string;
  readonly tag: string;
  readonly type: ReportSectionType;
  readonly text?: string;
  readonly children?: readonly SerializedAstNode[];
  readonly attributes: Readonly<Record<string, string>>;
}

export interface SerializedDocument {
  readonly templateId: string;
  readonly title: string;
  readonly html: string;
  readonly ast: readonly SerializedAstNode[];
  readonly contentChecksum: string;
  readonly byteLength: number;
}

export interface PdfRenderRequest {
  readonly jobId: string;
  readonly tenantId: string;
  readonly html: string;
  readonly engine: PdfEngine;
  readonly conformance: PdfAConformance;
  readonly contentChecksum: string;
}

export interface PdfRenderResult {
  readonly engine: PdfEngine;
  readonly conformance: PdfAConformance;
  readonly pdfBase64: string;
  readonly pdfChecksum: string;
  readonly byteLength: number;
  readonly durationMs: number;
}

export interface PdfRendererAdapter {
  readonly contractId: string;
  readonly owner: string;
  readonly pattern: string;
  readonly render: (request: PdfRenderRequest) => Promise<PdfRenderResult>;
}

export interface ExportJobRequest {
  readonly idempotencyKey: string;
  readonly engine?: PdfEngine;
  readonly conformance?: PdfAConformance;
  readonly template: ReportTemplateInput;
}

export interface DocumentExportJobRecord {
  readonly table: typeof EXPORT_JOBS_TABLE;
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly idempotencyKey: string;
  readonly requestDigest: string;
  readonly templateId: string;
  readonly engine: PdfEngine;
  readonly conformance: PdfAConformance;
  readonly status: ExportJobStatus;
  readonly fallbackUsed: boolean;
  readonly fallbackReason?: string;
  readonly serialized: SerializedDocument;
  readonly pdfResult?: PdfRenderResult;
  readonly renderDurationMs: number;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

export interface ExportCloudEventData {
  readonly jobId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly templateId: string;
  readonly status: ExportJobStatus;
  readonly engine: PdfEngine;
  readonly conformance: PdfAConformance;
  readonly fallbackUsed: boolean;
  readonly renderDurationMs: number;
  readonly contentChecksum: string;
  readonly table: typeof EXPORT_JOBS_TABLE;
  readonly contractId: string;
}

export interface ExportCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof EXPORT_CLOUDEVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: ExportCloudEventData;
}

export interface CloudEventEmitter {
  readonly emit: (event: ExportCloudEvent) => Promise<void> | void;
}

export interface SlaMetricsSnapshot {
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly thresholdMs: number;
  readonly withinSla: boolean;
}

export interface ExportExecutionResponse {
  readonly job: DocumentExportJobRecord;
  readonly idempotentReplay: boolean;
  readonly cloudEvent: ExportCloudEvent;
  readonly sla: SlaMetricsSnapshot;
}

export class ExportServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = "ExportServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class TenantIsolationError extends ExportServiceError {
  constructor(message: string) {
    super(message, "TENANT_ISOLATION_VIOLATION", 403);
    this.name = "TenantIsolationError";
  }
}

export class IdempotencyConflictError extends ExportServiceError {
  constructor(message: string) {
    super(message, "IDEMPOTENCY_CONFLICT", 409);
    this.name = "IdempotencyConflictError";
  }
}

export class ExportValidationError extends ExportServiceError {
  constructor(message: string) {
    super(message, "EXPORT_VALIDATION_ERROR", 400);
    this.name = "ExportValidationError";
  }
}

export class ExportJobNotFoundError extends ExportServiceError {
  constructor(jobId: string) {
    super(`Export job not found: ${jobId}`, "EXPORT_JOB_NOT_FOUND", 404);
    this.name = "ExportJobNotFoundError";
  }
}
