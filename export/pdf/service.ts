import { type DocumentExportJobRepository, InMemoryDocumentExportJobRepository } from "./repository";
import {
  type BrandTheme,
  type CloudEventEmitter,
  type DocumentExportJobRecord,
  EXPORT_ADAPTER_PATTERN,
  EXPORT_API_ROUTE,
  EXPORT_CLOUDEVENT_TYPE,
  EXPORT_CONTRACT_ID,
  EXPORT_JOBS_TABLE,
  EXPORT_OWNER,
  type ExportCloudEvent,
  type ExportExecutionResponse,
  ExportJobNotFoundError,
  type ExportJobRequest,
  type ExportPermission,
  ExportValidationError,
  PDF_RENDER_P95_SLA_MS,
  type PdfAConformance,
  type PdfEngine,
  type PdfRenderRequest,
  type PdfRenderResult,
  type PdfRendererAdapter,
  type RebacContext,
  type ReportMetricItem,
  type ReportSectionInput,
  type ReportTemplateInput,
  type SerializedAstNode,
  type SerializedDocument,
  type SlaMetricsSnapshot,
  TenantIsolationError,
} from "./types";

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const SAFE_URL_PATTERN = /^https?:\/\/[^\s"'<>]+$/i;

export function computeDeterministicChecksum(input: string): string {
  let lane1 = 0x811c9dc5;
  let lane2 = 0x9e3779b9;
  let lane3 = 0x243f6a88;
  let lane4 = 0xb7e15162;

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    lane1 = Math.imul(lane1 ^ code, 0x01000193) >>> 0;
    lane2 = Math.imul(lane2 ^ (code + index), 0x85ebca6b) >>> 0;
    lane3 = Math.imul(lane3 ^ (code * 31 + index), 0xc2b2ae35) >>> 0;
    lane4 = Math.imul(lane4 ^ (code + 0x27d4eb2d), 0x165667b1) >>> 0;
  }

  return [lane1, lane2, lane3, lane4].map((lane) => lane.toString(16).padStart(8, "0")).join("");
}

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("/", "&#x2F;");
}

function sanitizeColor(color: string, fallback: string): string {
  return HEX_COLOR_PATTERN.test(color) ? color.toLowerCase() : fallback;
}

function sanitizeLogoUrl(url: string | undefined): string | undefined {
  if (url === undefined || url.trim() === "") {
    return undefined;
  }
  const trimmed = url.trim();
  return SAFE_URL_PATTERN.test(trimmed) ? trimmed : undefined;
}

function serializeMetricItems(metrics: readonly ReportMetricItem[]): {
  html: string;
  nodes: SerializedAstNode[];
} {
  const nodes: SerializedAstNode[] = [];
  const parts: string[] = [];

  for (let idx = 0; idx < metrics.length; idx += 1) {
    const item = metrics[idx];
    const safeLabel = escapeHtml(item.label);
    const safeValue = escapeHtml(item.value);
    parts.push(
      `<div class="metric-card"><span class="metric-label">${safeLabel}</span><strong class="metric-value">${safeValue}</strong></div>`
    );
    nodes.push({
      id: `metric-${idx}`,
      tag: "div",
      type: "metric_grid",
      text: `${safeLabel}: ${safeValue}`,
      attributes: { class: "metric-card" },
    });
  }

  return { html: `<div class="metric-grid">${parts.join("")}</div>`, nodes };
}

function serializeTableSection(section: ReportSectionInput): {
  html: string;
  nodes: SerializedAstNode[];
} {
  const columns = section.columns ?? [];
  const rows = section.rows ?? [];
  const headerCells = columns.map((col) => `<th>${escapeHtml(col)}</th>`).join("");
  const bodyRows = rows
    .map((row) => {
      const cells = row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");

  const html = `<table class="report-table"><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
  const nodes: SerializedAstNode[] = rows.map((row, idx) => ({
    id: `${section.id}-row-${idx}`,
    tag: "tr",
    type: "table",
    text: row.map((cell) => escapeHtml(cell)).join(" | "),
    attributes: { "data-row": String(idx) },
  }));

  return { html, nodes };
}

function serializeListSection(section: ReportSectionInput): {
  html: string;
  nodes: SerializedAstNode[];
} {
  const items = section.items ?? [];
  const htmlItems = items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const nodes: SerializedAstNode[] = items.map((item, idx) => ({
    id: `${section.id}-item-${idx}`,
    tag: "li",
    type: "list",
    text: escapeHtml(item),
    attributes: {},
  }));

  return { html: `<ul class="report-list">${htmlItems}</ul>`, nodes };
}

function serializeSectionBody(section: ReportSectionInput): {
  html: string;
  children?: SerializedAstNode[];
  text?: string;
} {
  if (section.type === "table") {
    const table = serializeTableSection(section);
    return { html: table.html, children: table.nodes };
  }
  if (section.type === "metric_grid") {
    const metrics = serializeMetricItems(section.metrics ?? []);
    return { html: metrics.html, children: metrics.nodes };
  }
  if (section.type === "list") {
    const list = serializeListSection(section);
    return { html: list.html, children: list.nodes };
  }
  const safeBody = escapeHtml(section.body ?? "");
  if (section.type === "heading") {
    return { html: `<h2>${safeBody}</h2>`, text: safeBody };
  }
  if (section.type === "callout") {
    return { html: `<aside class="callout">${safeBody}</aside>`, text: safeBody };
  }
  return { html: `<p>${safeBody}</p>`, text: safeBody };
}

function serializeSingleSection(section: ReportSectionInput): {
  html: string;
  node: SerializedAstNode;
} {
  const safeId = escapeHtml(section.id);
  const titleHtml =
    section.title !== undefined && section.title.trim() !== ""
      ? `<h3 class="section-title">${escapeHtml(section.title)}</h3>`
      : "";
  const body = serializeSectionBody(section);
  const html = `<section id="${safeId}" data-section-type="${section.type}">${titleHtml}${body.html}</section>`;
  const node: SerializedAstNode = {
    id: safeId,
    tag: "section",
    type: section.type,
    text: body.text,
    children: body.children,
    attributes: {
      id: safeId,
      "data-section-type": section.type,
    },
  };

  return { html, node };
}

function buildMetadataHtml(metadata: Readonly<Record<string, string>> | undefined): string {
  if (metadata === undefined) {
    return "";
  }
  const sortedKeys = Object.keys(metadata).toSorted((a, b) => a.localeCompare(b));
  if (sortedKeys.length === 0) {
    return "";
  }
  const pairs = sortedKeys
    .map(
      (key) =>
        `<span class="meta-item"><strong>${escapeHtml(key)}:</strong> ${escapeHtml(metadata[key])}</span>`
    )
    .join("");
  return `<div class="report-metadata">${pairs}</div>`;
}

function buildBrandedHeader(theme: BrandTheme, title: string, subtitle?: string): string {
  const primary = sanitizeColor(theme.primaryColor, "#1b365d");
  const accent = sanitizeColor(theme.accentColor, "#0d9488");
  const safeLogo = sanitizeLogoUrl(theme.logoUrl);
  const logoHtml =
    safeLogo !== undefined
      ? `<img class="brand-logo" src="${escapeHtml(safeLogo)}" alt="${escapeHtml(theme.brandName)}" />`
      : "";
  const subtitleHtml =
    subtitle !== undefined && subtitle.trim() !== ""
      ? `<p class="report-subtitle">${escapeHtml(subtitle)}</p>`
      : "";

  return [
    `<header class="branded-header" data-theme-id="${escapeHtml(theme.themeId)}" style="border-bottom:3px solid ${primary};color:${primary};">`,
    logoHtml,
    `<div class="brand-bar" style="color:${accent};">${escapeHtml(theme.brandName)} &middot; ${escapeHtml(theme.headerText)}</div>`,
    `<h1 class="report-title">${escapeHtml(title)}</h1>`,
    subtitleHtml,
    "</header>",
  ].join("");
}

function buildBrandedFooter(theme: BrandTheme, generatedAtIso: string): string {
  const watermarkHtml =
    theme.watermarkText !== undefined && theme.watermarkText.trim() !== ""
      ? `<span class="watermark">${escapeHtml(theme.watermarkText)}</span>`
      : "";
  return `<footer class="branded-footer" data-theme-id="${escapeHtml(theme.themeId)}"><span>${escapeHtml(theme.footerText)}</span>${watermarkHtml}<time datetime="${escapeHtml(generatedAtIso)}">${escapeHtml(generatedAtIso)}</time></footer>`;
}

export function serializeReportTemplate(template: ReportTemplateInput): SerializedDocument {
  if (template.templateId.trim() === "" || template.title.trim() === "") {
    throw new ExportValidationError("Template requires non-empty templateId and title");
  }
  if (template.sections.length === 0) {
    throw new ExportValidationError("Template must contain at least one section");
  }

  const generatedAtIso = template.generatedAtIso ?? "2026-01-01T00:00:00.000Z";
  const renderedSections = template.sections.map((section) => serializeSingleSection(section));
  const sectionsHtml = renderedSections.map((entry) => entry.html).join("");
  const ast = renderedSections.map((entry) => entry.node);
  const headerHtml = buildBrandedHeader(template.theme, template.title, template.subtitle);
  const metadataHtml = buildMetadataHtml(template.metadata);
  const footerHtml = buildBrandedFooter(template.theme, generatedAtIso);
  const primary = sanitizeColor(template.theme.primaryColor, "#1b365d");
  const accent = sanitizeColor(template.theme.accentColor, "#0d9488");

  const html = [
    "<!DOCTYPE html>",
    `<html lang="en" data-template-id="${escapeHtml(template.templateId)}">`,
    `<head><meta charset="utf-8" /><title>${escapeHtml(template.title)}</title>`,
    `<style>:root{--brand-primary:${primary};--brand-accent:${accent};}body{font-family:sans-serif;margin:24px;}</style></head>`,
    `<body>${headerHtml}${metadataHtml}<main>${sectionsHtml}</main>${footerHtml}</body></html>`,
  ].join("");

  const contentChecksum = computeDeterministicChecksum(`${html}::${JSON.stringify(ast)}`);

  return {
    templateId: template.templateId,
    title: template.title,
    html,
    ast,
    contentChecksum,
    byteLength: new TextEncoder().encode(html).length,
  };
}

export interface DefaultPdfAdapterOptions {
  readonly available?: boolean;
  readonly simulatedLatencyMs?: number;
  readonly unavailableReason?: string;
}

export function createR01ThinPdfRendererAdapter(options: DefaultPdfAdapterOptions = {}): PdfRendererAdapter {
  const available = options.available ?? true;
  const simulatedLatencyMs = options.simulatedLatencyMs ?? 120;
  const unavailableReason =
    options.unavailableReason ?? "R01 Chromium/LibreOffice PDF/A renderer is unavailable";

  return {
    contractId: EXPORT_CONTRACT_ID,
    owner: EXPORT_OWNER,
    pattern: EXPORT_ADAPTER_PATTERN,
    async render(request: PdfRenderRequest): Promise<PdfRenderResult> {
      if (!available) {
        throw new Error(unavailableReason);
      }

      const envelope = [
        "%PDF-1.7",
        `% Conformance: ${request.conformance}`,
        `% Engine: ${request.engine}`,
        `% Contract: ${EXPORT_CONTRACT_ID}`,
        `% Tenant: ${request.tenantId}`,
        `% Job: ${request.jobId}`,
        `% ContentChecksum: ${request.contentChecksum}`,
        "%%EOF",
      ].join("\n");

      const pdfBase64 = Buffer.from(envelope, "utf8").toString("base64");
      const pdfChecksum = computeDeterministicChecksum(envelope);

      return {
        engine: request.engine,
        conformance: request.conformance,
        pdfBase64,
        pdfChecksum,
        byteLength: Buffer.byteLength(envelope, "utf8"),
        durationMs: simulatedLatencyMs,
      };
    },
  };
}

export class InMemoryCloudEventEmitter implements CloudEventEmitter {
  private readonly events: ExportCloudEvent[] = [];

  emit(event: ExportCloudEvent): void {
    this.events.push(event);
  }

  getEvents(): readonly ExportCloudEvent[] {
    return [...this.events];
  }

  clear(): void {
    this.events.length = 0;
  }
}

export class PdfRenderSlaTracker {
  private readonly samplesMs: number[] = [];
  private readonly thresholdMs: number;

  constructor(thresholdMs = PDF_RENDER_P95_SLA_MS) {
    this.thresholdMs = thresholdMs;
  }

  record(durationMs: number): void {
    const normalized = Math.max(0, Math.round(durationMs));
    this.samplesMs.push(normalized);
  }

  getSnapshot(): SlaMetricsSnapshot {
    const count = this.samplesMs.length;
    if (count === 0) {
      return {
        sampleCount: 0,
        p50Ms: 0,
        p95Ms: 0,
        maxMs: 0,
        thresholdMs: this.thresholdMs,
        withinSla: true,
      };
    }

    const sorted = this.samplesMs.toSorted((left, right) => left - right);
    const p50Index = Math.min(count - 1, Math.floor((count - 1) * 0.5));
    const p95Index = Math.min(count - 1, Math.ceil(count * 0.95) - 1);
    const p50Ms = sorted[p50Index];
    const p95Ms = sorted[p95Index];
    const maxMs = sorted[count - 1];

    return {
      sampleCount: count,
      p50Ms,
      p95Ms,
      maxMs,
      thresholdMs: this.thresholdMs,
      withinSla: p95Ms < this.thresholdMs,
    };
  }

  clear(): void {
    this.samplesMs.length = 0;
  }
}

export interface PdfExportServiceDependencies {
  readonly repository?: DocumentExportJobRepository;
  readonly renderer?: PdfRendererAdapter;
  readonly cloudEventEmitter?: CloudEventEmitter;
  readonly slaTracker?: PdfRenderSlaTracker;
  readonly now?: () => Date;
}

function assertRebacPermission(context: RebacContext, requiredPermission: ExportPermission): void {
  if (context.tenantId.trim() === "" || context.actorId.trim() === "") {
    throw new TenantIsolationError("[SES-1] ReBAC context requires non-empty tenantId and actorId");
  }
  if (!context.permissions.includes(requiredPermission)) {
    throw new TenantIsolationError(
      `[SES-1] Actor "${context.actorId}" lacks "${requiredPermission}" in tenant "${context.tenantId}"`
    );
  }
}

function buildCloudEvent(job: DocumentExportJobRecord, timestampIso: string): ExportCloudEvent {
  const eventSeed = `${job.id}:${job.status}:${job.serialized.contentChecksum}:${timestampIso}`;
  return {
    specversion: "1.0",
    id: `evt_${computeDeterministicChecksum(eventSeed).slice(0, 16)}`,
    source: EXPORT_API_ROUTE,
    type: EXPORT_CLOUDEVENT_TYPE,
    subject: `tenants/${job.tenantId}/export-jobs/${job.id}`,
    time: timestampIso,
    datacontenttype: "application/json",
    data: {
      jobId: job.id,
      tenantId: job.tenantId,
      actorId: job.actorId,
      templateId: job.templateId,
      status: job.status,
      engine: job.engine,
      conformance: job.conformance,
      fallbackUsed: job.fallbackUsed,
      renderDurationMs: job.renderDurationMs,
      contentChecksum: job.serialized.contentChecksum,
      table: EXPORT_JOBS_TABLE,
      contractId: EXPORT_CONTRACT_ID,
    },
  };
}

export class PdfBrandedReportExportService {
  private readonly repository: DocumentExportJobRepository;
  private readonly renderer: PdfRendererAdapter;
  private readonly cloudEventEmitter: CloudEventEmitter;
  private readonly slaTracker: PdfRenderSlaTracker;
  private readonly now: () => Date;

  constructor(deps: PdfExportServiceDependencies = {}) {
    this.repository = deps.repository ?? new InMemoryDocumentExportJobRepository();
    this.renderer = deps.renderer ?? createR01ThinPdfRendererAdapter();
    this.cloudEventEmitter = deps.cloudEventEmitter ?? new InMemoryCloudEventEmitter();
    this.slaTracker = deps.slaTracker ?? new PdfRenderSlaTracker();
    this.now = deps.now ?? (() => new Date());
  }

  previewSerialization(context: RebacContext, template: ReportTemplateInput): SerializedDocument {
    assertRebacPermission(context, "export:pdf:read");
    return serializeReportTemplate(template);
  }

  async exportReport(context: RebacContext, request: ExportJobRequest): Promise<ExportExecutionResponse> {
    assertRebacPermission(context, "export:pdf:write");
    if (request.idempotencyKey.trim() === "") {
      throw new ExportValidationError("idempotencyKey must be non-empty");
    }

    const engine: PdfEngine = request.engine ?? "chromium";
    const conformance: PdfAConformance = request.conformance ?? "PDF/A-2b";
    const serialized = serializeReportTemplate(request.template);
    const requestDigest = computeDeterministicChecksum(
      JSON.stringify({
        engine,
        conformance,
        contentChecksum: serialized.contentChecksum,
      })
    );

    const existing = this.repository.findByIdempotencyKey(
      context.tenantId,
      request.idempotencyKey,
      requestDigest
    );
    if (existing !== undefined) {
      const replayEvent = buildCloudEvent(existing, this.now().toISOString());
      return {
        job: existing,
        idempotentReplay: true,
        cloudEvent: replayEvent,
        sla: this.slaTracker.getSnapshot(),
      };
    }

    const createdAtIso = this.now().toISOString();
    const jobId = `exp_${computeDeterministicChecksum(`${context.tenantId}:${request.idempotencyKey}:${requestDigest}`).slice(0, 16)}`;
    const record = await this.executeRenderWithFallback({
      jobId,
      context,
      idempotencyKey: request.idempotencyKey,
      requestDigest,
      engine,
      conformance,
      serialized,
      createdAtIso,
    });

    this.repository.save(record);
    this.slaTracker.record(record.renderDurationMs);
    const cloudEvent = buildCloudEvent(record, this.now().toISOString());
    await this.cloudEventEmitter.emit(cloudEvent);

    return {
      job: record,
      idempotentReplay: false,
      cloudEvent,
      sla: this.slaTracker.getSnapshot(),
    };
  }

  getJob(context: RebacContext, jobId: string): DocumentExportJobRecord {
    assertRebacPermission(context, "export:pdf:read");
    const found = this.repository.findByIdForTenant(context.tenantId, jobId);
    if (found === undefined) {
      throw new ExportJobNotFoundError(jobId);
    }
    return found;
  }

  listJobs(context: RebacContext): DocumentExportJobRecord[] {
    assertRebacPermission(context, "export:pdf:read");
    return this.repository.listByTenant(context.tenantId);
  }

  getSlaMetrics(): SlaMetricsSnapshot {
    return this.slaTracker.getSnapshot();
  }

  private async executeRenderWithFallback(params: {
    readonly jobId: string;
    readonly context: RebacContext;
    readonly idempotencyKey: string;
    readonly requestDigest: string;
    readonly engine: PdfEngine;
    readonly conformance: PdfAConformance;
    readonly serialized: SerializedDocument;
    readonly createdAtIso: string;
  }): Promise<DocumentExportJobRecord> {
    try {
      const pdfResult = await this.renderer.render({
        jobId: params.jobId,
        tenantId: params.context.tenantId,
        html: params.serialized.html,
        engine: params.engine,
        conformance: params.conformance,
        contentChecksum: params.serialized.contentChecksum,
      });

      return {
        table: EXPORT_JOBS_TABLE,
        id: params.jobId,
        tenantId: params.context.tenantId,
        actorId: params.context.actorId,
        idempotencyKey: params.idempotencyKey,
        requestDigest: params.requestDigest,
        templateId: params.serialized.templateId,
        engine: params.engine,
        conformance: params.conformance,
        status: "completed",
        fallbackUsed: false,
        serialized: params.serialized,
        pdfResult,
        renderDurationMs: pdfResult.durationMs,
        createdAtIso: params.createdAtIso,
        updatedAtIso: this.now().toISOString(),
      };
    } catch (error: unknown) {
      const reason =
        error instanceof Error ? error.message : "PDF renderer unavailable; fell back to HTML/AST";

      return {
        table: EXPORT_JOBS_TABLE,
        id: params.jobId,
        tenantId: params.context.tenantId,
        actorId: params.context.actorId,
        idempotencyKey: params.idempotencyKey,
        requestDigest: params.requestDigest,
        templateId: params.serialized.templateId,
        engine: params.engine,
        conformance: params.conformance,
        status: "degraded_fallback",
        fallbackUsed: true,
        fallbackReason: `[SES-2] ${reason}`,
        serialized: params.serialized,
        renderDurationMs: 0,
        createdAtIso: params.createdAtIso,
        updatedAtIso: this.now().toISOString(),
      };
    }
  }
}
