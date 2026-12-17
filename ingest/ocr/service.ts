import { createInMemoryOcrJobRepository } from "./repository";
import {
  type AttachmentMetadata,
  type AttachmentValidationPolicy,
  type AttachmentValidationResult,
  type NormalizedBBox,
  type NormalizedWordBox,
  OCR_TIER_ORDER,
  type OcrCloudEvent,
  type OcrExtractionJobRecord,
  type OcrIngestionOutcome,
  type OcrIngestionRequest,
  type OcrJobRepository,
  type OcrJobStatus,
  type OcrTableData,
  type OcrTier,
  R22_F30_OWNERSHIP,
  type RawWordBox,
  type RebacContext,
  type RebacPermission,
  type SlaEvaluation,
  type TenantSlaReport,
  type TierAttemptSummary,
  type TierObservation,
  type TierThresholdConfig,
} from "./types";

export const DEFAULT_TIER_THRESHOLDS: TierThresholdConfig = {
  tesseract: 0.88,
  surya: 0.9,
  paddle: 0.92,
  minicpm_v: 0.8,
};

export const DEFAULT_ATTACHMENT_POLICY: AttachmentValidationPolicy = {
  allowedMimeTypes: ["application/pdf", "image/png", "image/jpeg", "image/tiff", "image/webp"],
  maxSizeBytes: 25 * 1024 * 1024,
  maxPageCount: 250,
  requireCleanQuarantine: true,
};

export class OcrAccessDeniedError extends Error {
  readonly statusCode = 403;
  readonly code: string;

  constructor(message: string, code = "REBAC_ACCESS_DENIED") {
    super(message);
    this.name = "OcrAccessDeniedError";
    this.code = code;
  }
}

export class OcrNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = "OcrNotFoundError";
  }
}

export type CloudEventSink = (event: OcrCloudEvent) => void;

export interface NeuralOcrServiceOptions {
  readonly repository?: OcrJobRepository;
  readonly thresholds?: TierThresholdConfig;
  readonly attachmentPolicy?: AttachmentValidationPolicy;
  readonly cloudEventSink?: CloudEventSink;
  readonly clock?: () => string;
}

export function computeDeterministicDigest(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  const mixed = Math.imul(h1 ^ h2, 0xc2b2ae35) >>> 0;
  const part3 = mixed.toString(16).padStart(8, "0");
  return `${part1}${part2}${part3}`;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return Math.round(value * 10000) / 10000;
}

export function normalizeWordBoundingBoxes(
  words: readonly RawWordBox[],
  pageWidthPx: number,
  pageHeightPx: number
): readonly NormalizedWordBox[] {
  const safeWidth = pageWidthPx > 0 ? pageWidthPx : 1;
  const safeHeight = pageHeightPx > 0 ? pageHeightPx : 1;
  return words.map((word) => {
    const bbox: NormalizedBBox = [
      clampUnit(word.x / safeWidth),
      clampUnit(word.y / safeHeight),
      clampUnit(word.width / safeWidth),
      clampUnit(word.height / safeHeight),
    ];
    return {
      text: word.text,
      bbox,
      confidence: clampUnit(word.confidence),
      pageNumber: Math.max(1, Math.floor(word.pageNumber)),
    };
  });
}

function escapeMarkdownCell(cell: string): string {
  return cell
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .trim();
}

function padRowCells(row: readonly string[], columnCount: number): readonly string[] {
  const cells: string[] = [];
  for (let i = 0; i < columnCount; i += 1) {
    cells.push(escapeMarkdownCell(row[i] ?? ""));
  }
  return cells;
}

export function serializeTableToMarkdown(table: OcrTableData): string {
  if (table.headers.length === 0) {
    return "";
  }
  const colCount = table.headers.length;
  const headerLine = `| ${padRowCells(table.headers, colCount).join(" | ")} |`;
  const dividerLine = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const rowLines = table.rows.map((row) => `| ${padRowCells(row, colCount).join(" | ")} |`);
  const lines = [headerLine, dividerLine, ...rowLines];
  if (table.caption && table.caption.trim().length > 0) {
    lines.unshift(`**${escapeMarkdownCell(table.caption)}**`);
  }
  return lines.join("\n");
}

function collectStructuralErrors(
  attachment: AttachmentMetadata,
  policy: AttachmentValidationPolicy
): string[] {
  const errors: string[] = [];
  if (!policy.allowedMimeTypes.includes(attachment.mimeType)) {
    errors.push(`Unsupported MIME type: ${attachment.mimeType}`);
  }
  if (!Number.isFinite(attachment.sizeBytes) || attachment.sizeBytes <= 0) {
    errors.push("Attachment sizeBytes must be a positive number");
  } else if (attachment.sizeBytes > policy.maxSizeBytes) {
    errors.push(`Attachment exceeds max size of ${policy.maxSizeBytes} bytes`);
  }
  if (!Number.isFinite(attachment.pageCount) || attachment.pageCount < 1) {
    errors.push("Attachment pageCount must be at least 1");
  } else if (attachment.pageCount > policy.maxPageCount) {
    errors.push(`Attachment exceeds max page count of ${policy.maxPageCount}`);
  }
  if (attachment.fileName.includes("..") || attachment.fileName.trim().length === 0) {
    errors.push("Invalid attachment fileName");
  }
  return errors;
}

export function validateAttachmentIngestion(
  attachment: AttachmentMetadata,
  policy: AttachmentValidationPolicy = DEFAULT_ATTACHMENT_POLICY
): AttachmentValidationResult {
  if (attachment.quarantineStatus === "quarantined" || attachment.quarantineStatus === "infected") {
    return {
      valid: false,
      status: "rejected_quarantine",
      errors: [`Attachment quarantine status is ${attachment.quarantineStatus}`],
    };
  }
  if (policy.requireCleanQuarantine && attachment.quarantineStatus !== "clean") {
    return {
      valid: false,
      status: "rejected_quarantine",
      errors: ["Attachment must pass malware quarantine scan (status=clean)"],
    };
  }
  const errors = collectStructuralErrors(attachment, policy);
  if (errors.length > 0) {
    return { valid: false, status: "rejected_validation", errors };
  }
  return { valid: true, status: "accepted", errors: [] };
}

export function assertRebacPermission(rebac: RebacContext, required: RebacPermission): void {
  if (rebac.tenantId.trim().length === 0 || rebac.principalId.trim().length === 0) {
    throw new OcrAccessDeniedError("Missing tenantId or principalId in ReBAC context");
  }
  const allowed = rebac.permissions.includes("ocr:admin") || rebac.permissions.includes(required);
  if (!allowed) {
    throw new OcrAccessDeniedError(
      `Principal ${rebac.principalId} lacks ${required} in tenant ${rebac.tenantId}`
    );
  }
}

interface PipelineSelection {
  readonly selected: TierObservation | null;
  readonly trail: readonly TierAttemptSummary[];
  readonly degradedFallback: boolean;
  readonly fallbackReason: string | null;
  readonly totalLatencyMs: number;
}

function indexObservationsByTier(
  tierObservations: readonly TierObservation[]
): Map<OcrTier, TierObservation> {
  const byTier = new Map<OcrTier, TierObservation>();
  for (const obs of tierObservations) {
    byTier.set(obs.tier, obs);
  }
  return byTier;
}

function pickBestCpuObservation(observations: Map<OcrTier, TierObservation>): TierObservation | null {
  const cpuTiers: readonly OcrTier[] = ["tesseract", "surya", "paddle"];
  let best: TierObservation | null = null;
  for (const tier of cpuTiers) {
    const candidate = observations.get(tier);
    if (candidate && (!best || candidate.confidence > best.confidence)) {
      best = candidate;
    }
  }
  return best;
}

function buildGpuFallbackSelection(
  byTier: Map<OcrTier, TierObservation>,
  trail: TierAttemptSummary[],
  totalLatencyMs: number
): PipelineSelection {
  trail.push({
    tier: "minicpm_v",
    confidence: 0,
    latencyMs: 0,
    accepted: false,
    skippedReason: "GPU VLM tier unavailable; falling back to CPU fast-path",
  });
  const fallback = byTier.get("tesseract") ?? pickBestCpuObservation(byTier);
  return {
    selected: fallback,
    trail,
    degradedFallback: true,
    fallbackReason: "GPU VLM unavailable; degraded to CPU fast-path fallback",
    totalLatencyMs,
  };
}

function runConfidenceRoutedPipeline(
  tierObservations: readonly TierObservation[],
  thresholds: TierThresholdConfig,
  gpuVlmAvailable: boolean
): PipelineSelection {
  const byTier = indexObservationsByTier(tierObservations);
  const trail: TierAttemptSummary[] = [];
  let totalLatencyMs = 0;

  for (const tier of OCR_TIER_ORDER) {
    if (tier === "minicpm_v" && !gpuVlmAvailable) {
      return buildGpuFallbackSelection(byTier, trail, totalLatencyMs);
    }
    const obs = byTier.get(tier);
    if (!obs) {
      continue;
    }
    const latency = Math.max(0, obs.latencyMs);
    totalLatencyMs += latency;
    const accepted = obs.confidence >= thresholds[tier];
    trail.push({
      tier,
      confidence: clampUnit(obs.confidence),
      latencyMs: latency,
      accepted,
    });
    if (accepted) {
      return {
        selected: obs,
        trail,
        degradedFallback: false,
        fallbackReason: null,
        totalLatencyMs,
      };
    }
  }

  const bestFallback = pickBestCpuObservation(byTier) ?? byTier.get("minicpm_v") ?? null;
  return {
    selected: bestFallback,
    trail,
    degradedFallback: bestFallback !== null,
    fallbackReason: bestFallback
      ? "No tier met confidence threshold; selected highest-confidence result"
      : "No OCR tier observations provided",
    totalLatencyMs,
  };
}

function evaluateSla(totalLatencyMs: number, pageCount: number, selectedTier: OcrTier | null): SlaEvaluation {
  const safePages = Math.max(1, pageCount);
  const msPerPage = Math.round((totalLatencyMs / safePages) * 100) / 100;
  const budget = R22_F30_OWNERSHIP.cpuFastPathSlaMsPerPage;
  const usedCpuFastPath = selectedTier === "tesseract";
  const slaMet = usedCpuFastPath ? msPerPage < budget : true;
  return {
    totalLatencyMs,
    pageCount: safePages,
    msPerPage,
    cpuFastPathBudgetMsPerPage: budget,
    usedCpuFastPath,
    slaMet,
  };
}

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1)
  );
  return sortedValues[index] ?? 0;
}

interface SlaAccumulator {
  completedJobs: number;
  degradedFallbackJobs: number;
  rejectedJobs: number;
  cpuFastPathJobs: number;
  cpuFastPathSlaMetJobs: number;
  readonly msPerPageValues: number[];
  readonly tierCounts: Record<OcrTier, number>;
}

function accumulateJobMetrics(acc: SlaAccumulator, job: OcrExtractionJobRecord): void {
  if (job.status === "completed") {
    acc.completedJobs += 1;
  } else if (job.status === "completed_degraded") {
    acc.degradedFallbackJobs += 1;
  } else {
    acc.rejectedJobs += 1;
  }
  if (job.selectedTier) {
    acc.tierCounts[job.selectedTier] += 1;
    acc.msPerPageValues.push(job.sla.msPerPage);
  }
  if (job.sla.usedCpuFastPath) {
    acc.cpuFastPathJobs += 1;
    acc.cpuFastPathSlaMetJobs += job.sla.slaMet ? 1 : 0;
  }
}

export class NeuralOcrIngestionService {
  private readonly repository: OcrJobRepository;
  private readonly thresholds: TierThresholdConfig;
  private readonly policy: AttachmentValidationPolicy;
  private readonly cloudEventSink?: CloudEventSink;
  private readonly clock: () => string;
  private sequenceCounter = 0;

  constructor(options: NeuralOcrServiceOptions = {}) {
    this.repository = options.repository ?? createInMemoryOcrJobRepository();
    this.thresholds = options.thresholds ?? DEFAULT_TIER_THRESHOLDS;
    this.policy = options.attachmentPolicy ?? DEFAULT_ATTACHMENT_POLICY;
    this.cloudEventSink = options.cloudEventSink;
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  ingestAttachment(request: OcrIngestionRequest): OcrIngestionOutcome {
    assertRebacPermission(request.rebac, "ocr:ingest");
    const createdAtIso = request.requestedAtIso ?? this.clock();
    this.sequenceCounter += 1;
    const validation = validateAttachmentIngestion(request.attachment, this.policy);

    if (!validation.valid) {
      return this.finalizeRejectedJob(request, validation, createdAtIso);
    }

    const gpuAvailable = request.gpuVlmAvailable ?? true;
    const selection = runConfidenceRoutedPipeline(request.tierObservations, this.thresholds, gpuAvailable);
    return this.finalizeProcessedJob(request, selection, createdAtIso);
  }

  getJob(jobId: string, rebac: RebacContext): OcrExtractionJobRecord {
    assertRebacPermission(rebac, "ocr:read");
    const ownerTenant = this.repository.findTenantOwner(jobId);
    if (!ownerTenant) {
      throw new OcrNotFoundError(`OCR extraction job ${jobId} not found`);
    }
    if (ownerTenant !== rebac.tenantId) {
      throw new OcrAccessDeniedError(
        `Cross-tenant access denied for job ${jobId}`,
        "CROSS_TENANT_ACCESS_DENIED"
      );
    }
    const job = this.repository.findByIdForTenant(jobId, rebac.tenantId);
    if (!job) {
      throw new OcrNotFoundError(`OCR extraction job ${jobId} not found`);
    }
    return job;
  }

  listJobs(rebac: RebacContext, limit?: number): readonly OcrExtractionJobRecord[] {
    assertRebacPermission(rebac, "ocr:read");
    return this.repository.listByTenant(rebac.tenantId, limit);
  }

  listCloudEvents(rebac: RebacContext, limit?: number): readonly OcrCloudEvent[] {
    assertRebacPermission(rebac, "ocr:read");
    return this.repository.listCloudEventsByTenant(rebac.tenantId, limit);
  }

  getTenantSlaReport(rebac: RebacContext): TenantSlaReport {
    assertRebacPermission(rebac, "ocr:read");
    const jobs = this.repository.listByTenant(rebac.tenantId, 500);
    const acc: SlaAccumulator = {
      completedJobs: 0,
      degradedFallbackJobs: 0,
      rejectedJobs: 0,
      cpuFastPathJobs: 0,
      cpuFastPathSlaMetJobs: 0,
      msPerPageValues: [],
      tierCounts: { tesseract: 0, surya: 0, paddle: 0, minicpm_v: 0 },
    };
    for (const job of jobs) {
      accumulateJobMetrics(acc, job);
    }
    const sortedLatencies = acc.msPerPageValues.toSorted((a, b) => a - b);
    const sumLatency = sortedLatencies.reduce((sum, v) => sum + v, 0);
    const avgMsPerPage =
      sortedLatencies.length > 0 ? Math.round((sumLatency / sortedLatencies.length) * 100) / 100 : 0;
    const complianceRate =
      acc.cpuFastPathJobs > 0
        ? Math.round((acc.cpuFastPathSlaMetJobs / acc.cpuFastPathJobs) * 10000) / 10000
        : 1;

    return {
      tenantId: rebac.tenantId,
      totalJobs: jobs.length,
      completedJobs: acc.completedJobs,
      degradedFallbackJobs: acc.degradedFallbackJobs,
      rejectedJobs: acc.rejectedJobs,
      cpuFastPathJobs: acc.cpuFastPathJobs,
      cpuFastPathSlaMetJobs: acc.cpuFastPathSlaMetJobs,
      cpuFastPathSlaComplianceRate: complianceRate,
      avgMsPerPage,
      p95MsPerPage: computePercentile(sortedLatencies, 95),
      tierCounts: acc.tierCounts,
    };
  }

  private finalizeRejectedJob(
    request: OcrIngestionRequest,
    validation: AttachmentValidationResult,
    createdAtIso: string
  ): OcrIngestionOutcome {
    const status: OcrJobStatus =
      validation.status === "rejected_quarantine" ? "rejected_quarantine" : "rejected_validation";
    const digest = computeDeterministicDigest(
      `${request.rebac.tenantId}|${request.attachment.attachmentId}|${status}|${this.sequenceCounter}`
    );
    const job: OcrExtractionJobRecord = {
      id: `ocr_f30_${digest.slice(0, 12)}`,
      tableModel: R22_F30_OWNERSHIP.tableModel,
      tenantId: request.rebac.tenantId,
      workspaceId: request.rebac.workspaceId,
      principalId: request.rebac.principalId,
      attachmentId: request.attachment.attachmentId,
      fileName: request.attachment.fileName,
      mimeType: request.attachment.mimeType,
      sizeBytes: request.attachment.sizeBytes,
      pageCount: request.attachment.pageCount,
      quarantineStatus: request.attachment.quarantineStatus,
      status,
      selectedTier: null,
      confidence: 0,
      degradedFallback: false,
      fallbackReason: null,
      extractedText: "",
      wordBoxes: [],
      markdownTables: [],
      tierTrail: [],
      sla: evaluateSla(0, Math.max(1, request.attachment.pageCount), null),
      validationErrors: validation.errors,
      contentDigest: digest,
      createdAtIso,
    };
    return this.persistAndEmit(job);
  }

  private finalizeProcessedJob(
    request: OcrIngestionRequest,
    selection: PipelineSelection,
    createdAtIso: string
  ): OcrIngestionOutcome {
    const selected = selection.selected;
    const wordBoxes = selected
      ? normalizeWordBoundingBoxes(
          selected.words,
          request.attachment.pageWidthPx,
          request.attachment.pageHeightPx
        )
      : [];
    const markdownTables = (selected?.tables ?? [])
      .map((table) => serializeTableToMarkdown(table))
      .filter((md) => md.length > 0);
    const extractedText = selected ? selected.extractedText : "";
    const status: OcrJobStatus = selection.degradedFallback ? "completed_degraded" : "completed";
    const digest = computeDeterministicDigest(
      `${request.rebac.tenantId}|${request.attachment.attachmentId}|${selected?.tier ?? "none"}|${extractedText}|${this.sequenceCounter}`
    );
    const job: OcrExtractionJobRecord = {
      id: `ocr_f30_${digest.slice(0, 12)}`,
      tableModel: R22_F30_OWNERSHIP.tableModel,
      tenantId: request.rebac.tenantId,
      workspaceId: request.rebac.workspaceId,
      principalId: request.rebac.principalId,
      attachmentId: request.attachment.attachmentId,
      fileName: request.attachment.fileName,
      mimeType: request.attachment.mimeType,
      sizeBytes: request.attachment.sizeBytes,
      pageCount: request.attachment.pageCount,
      quarantineStatus: request.attachment.quarantineStatus,
      status,
      selectedTier: selected ? selected.tier : null,
      confidence: selected ? clampUnit(selected.confidence) : 0,
      degradedFallback: selection.degradedFallback,
      fallbackReason: selection.fallbackReason,
      extractedText,
      wordBoxes,
      markdownTables,
      tierTrail: selection.trail,
      sla: evaluateSla(
        selection.totalLatencyMs,
        request.attachment.pageCount,
        selected ? selected.tier : null
      ),
      validationErrors: [],
      contentDigest: digest,
      createdAtIso,
    };
    return this.persistAndEmit(job);
  }

  private persistAndEmit(job: OcrExtractionJobRecord): OcrIngestionOutcome {
    this.repository.save(job);
    const eventId = `ce_f30_${computeDeterministicDigest(`${job.id}|${job.createdAtIso}|event`).slice(0, 14)}`;
    const cloudEvent: OcrCloudEvent = {
      specversion: "1.0",
      id: eventId,
      source: "/r22/ingest/ocr",
      type: R22_F30_OWNERSHIP.cloudEventType,
      subject: `fmgmake_ocr_extraction_jobs_f30/${job.id}`,
      time: job.createdAtIso,
      datacontenttype: "application/json",
      data: {
        jobId: job.id,
        tableModel: job.tableModel,
        tenantId: job.tenantId,
        workspaceId: job.workspaceId,
        attachmentId: job.attachmentId,
        status: job.status,
        selectedTier: job.selectedTier,
        confidence: job.confidence,
        degradedFallback: job.degradedFallback,
        msPerPage: job.sla.msPerPage,
        slaMet: job.sla.slaMet,
        wordBoxCount: job.wordBoxes.length,
        tableCount: job.markdownTables.length,
        contentDigest: job.contentDigest,
      },
    };
    this.repository.recordCloudEvent(cloudEvent);
    if (this.cloudEventSink) {
      this.cloudEventSink(cloudEvent);
    }
    return { job, cloudEvent };
  }
}

export function createNeuralOcrIngestionService(
  options?: NeuralOcrServiceOptions
): NeuralOcrIngestionService {
  return new NeuralOcrIngestionService(options);
}
