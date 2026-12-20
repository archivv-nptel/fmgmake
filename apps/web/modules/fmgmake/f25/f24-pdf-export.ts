import { sha256Hex } from "../crypto";
import { type PdfExportJobCreateInput } from "./schemas";

export const F24_CLOUDEVENT_TYPE = "com.meridian.r22.r01_deterministic_pdf_branded_report_export.v1";

export interface DocumentExportJobRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly templateId: string;
  readonly format: string;
  readonly payloadJson: string;
  readonly renderedDigest: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DocumentExportJobRepository {
  create(
    data: Omit<DocumentExportJobRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<DocumentExportJobRecord>;
  list(tenantId: string, templateId?: string, limit?: number): Promise<DocumentExportJobRecord[]>;
  findById?(tenantId: string, id: string): Promise<DocumentExportJobRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class ProductionPdfExportService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: DocumentExportJobRepository) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async renderBrandedExport(
    tenantId: string,
    input: PdfExportJobCreateInput
  ): Promise<{
    record: DocumentExportJobRecord;
    htmlPreview: string;
    cloudEvent: Record<string, unknown>;
    degraded: boolean;
  }> {
    const degraded = this.isDegraded(tenantId);
    const payloadJson = JSON.stringify(input.data);
    const canonicalAst = `${input.templateId}|${input.format}|${input.title}|${input.brandColor}|${payloadJson}`;
    const renderedDigest = await sha256Hex(canonicalAst);
    const cloudEventId = `ce-f24-${renderedDigest.slice(0, 16)}`;

    const htmlPreview = `<article data-template="${escapeHtml(input.templateId)}" style="border-top:4px solid ${escapeHtml(input.brandColor)}"><h1>${escapeHtml(input.title)}</h1><pre>${escapeHtml(payloadJson)}</pre></article>`;

    const record = await this.repo.create({
      tenantId,
      templateId: input.templateId,
      format: input.format,
      payloadJson,
      renderedDigest,
      status: degraded ? "queued_fallback" : "completed",
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r01-pdf-export",
      type: F24_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.templateId}/${record.id}`,
      time: record.createdAt.toISOString(),
      data: {
        tenantId,
        jobId: record.id,
        format: record.format,
        renderedDigest: record.renderedDigest,
        status: record.status,
      },
    };

    return { record, htmlPreview, cloudEvent, degraded };
  }

  async listJobs(
    tenantId: string,
    templateId?: string
  ): Promise<{ degraded: boolean; records: DocumentExportJobRecord[] }> {
    const records = await this.repo.list(tenantId, templateId, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getExportById(tenantId: string, id: string): Promise<DocumentExportJobRecord | null> {
    if (this.repo.findById) {
      const record = await this.repo.findById(tenantId, id);
      return record && record.tenantId === tenantId ? record : null;
    }
    const records = await this.repo.list(tenantId, undefined, 100);
    return records.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
  }

  async deleteJob(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
