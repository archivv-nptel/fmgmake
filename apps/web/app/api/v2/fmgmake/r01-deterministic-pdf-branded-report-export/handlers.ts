import {
  type BrandTheme,
  EXPORT_ADAPTER_PATTERN,
  EXPORT_API_ROUTE,
  EXPORT_CLOUDEVENT_TYPE,
  EXPORT_CONTRACT_ID,
  EXPORT_JOBS_TABLE,
  EXPORT_MODULE_OWNERSHIP,
  EXPORT_OWNER,
  type ExportJobRequest,
  type ExportPermission,
  ExportServiceError,
  ExportValidationError,
  type PdfAConformance,
  PdfBrandedReportExportService,
  type PdfEngine,
  type RebacContext,
  type ReportMetricItem,
  type ReportSectionInput,
  type ReportSectionType,
  type ReportTemplateInput,
} from "../../../../../../../export/pdf/index";

let defaultService: PdfBrandedReportExportService | undefined;

export function getDefaultExportService(): PdfBrandedReportExportService {
  if (defaultService === undefined) {
    defaultService = new PdfBrandedReportExportService();
  }
  return defaultService;
}

export function resetDefaultExportService(customService?: PdfBrandedReportExportService): void {
  defaultService = customService;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function readRequiredString(record: Record<string, unknown>, key: string): string {
  const value = readString(record, key);
  if (value === undefined || value.trim() === "") {
    throw new ExportValidationError(`Missing required string field "${key}"`);
  }
  return value;
}

function parsePermissions(headerValue: string | null): ExportPermission[] {
  if (headerValue === null || headerValue.trim() === "") {
    return [];
  }
  const permissions: ExportPermission[] = [];
  for (const part of headerValue.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "export:pdf:write" || trimmed === "export:pdf:read") {
      permissions.push(trimmed);
    }
  }
  return permissions;
}

export function extractRebacContext(request: Request): RebacContext {
  const tenantId = request.headers.get("x-tenant-id") ?? "";
  const actorId = request.headers.get("x-actor-id") ?? "";
  const permissions = parsePermissions(request.headers.get("x-permissions"));
  return { tenantId, actorId, permissions };
}

function parseEngine(value: unknown): PdfEngine | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "chromium" || value === "libreoffice") {
    return value;
  }
  throw new ExportValidationError('engine must be "chromium" or "libreoffice"');
}

function parseConformance(value: unknown): PdfAConformance | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "PDF/A-1b" || value === "PDF/A-2b" || value === "PDF/A-3b") {
    return value;
  }
  throw new ExportValidationError('conformance must be "PDF/A-1b", "PDF/A-2b", or "PDF/A-3b"');
}

function parseSectionType(value: unknown): ReportSectionType {
  if (
    value === "heading" ||
    value === "paragraph" ||
    value === "table" ||
    value === "metric_grid" ||
    value === "callout" ||
    value === "list"
  ) {
    return value;
  }
  throw new ExportValidationError("Invalid section type");
}

function parseStringArray(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ExportValidationError("Expected an array of strings");
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new ExportValidationError("Array elements must be strings");
    }
    result.push(item);
  }
  return result;
}

function parseTableRows(value: unknown): string[][] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ExportValidationError("rows must be a 2D array of strings");
  }
  return value.map((row) => parseStringArray(row) ?? []);
}

function parseMetrics(value: unknown): ReportMetricItem[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new ExportValidationError("metrics must be an array");
  }
  return value.map((item) => {
    if (!isRecord(item)) {
      throw new ExportValidationError("Each metric item must be an object");
    }
    return {
      label: readRequiredString(item, "label"),
      value: readRequiredString(item, "value"),
    };
  });
}

function parseBrandTheme(value: unknown): BrandTheme {
  if (!isRecord(value)) {
    throw new ExportValidationError("template.theme must be an object");
  }
  return {
    themeId: readRequiredString(value, "themeId"),
    brandName: readRequiredString(value, "brandName"),
    primaryColor: readRequiredString(value, "primaryColor"),
    accentColor: readRequiredString(value, "accentColor"),
    headerText: readRequiredString(value, "headerText"),
    footerText: readRequiredString(value, "footerText"),
    logoUrl: readString(value, "logoUrl"),
    watermarkText: readString(value, "watermarkText"),
  };
}

function parseSection(value: unknown): ReportSectionInput {
  if (!isRecord(value)) {
    throw new ExportValidationError("Each template section must be an object");
  }
  return {
    id: readRequiredString(value, "id"),
    type: parseSectionType(value.type),
    title: readString(value, "title"),
    body: readString(value, "body"),
    items: parseStringArray(value.items),
    columns: parseStringArray(value.columns),
    rows: parseTableRows(value.rows),
    metrics: parseMetrics(value.metrics),
  };
}

function parseMetadata(value: unknown): Record<string, string> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new ExportValidationError("template.metadata must be an object");
  }
  const result: Record<string, string> = {};
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (typeof entry === "string") {
      result[key] = entry;
    }
  }
  return result;
}

function parseTemplateInput(value: unknown): ReportTemplateInput {
  if (!isRecord(value)) {
    throw new ExportValidationError("template must be an object");
  }
  if (!Array.isArray(value.sections)) {
    throw new ExportValidationError("template.sections must be an array");
  }
  return {
    templateId: readRequiredString(value, "templateId"),
    title: readRequiredString(value, "title"),
    subtitle: readString(value, "subtitle"),
    generatedAtIso: readString(value, "generatedAtIso"),
    metadata: parseMetadata(value.metadata),
    theme: parseBrandTheme(value.theme),
    sections: value.sections.map((section) => parseSection(section)),
  };
}

function parseExportJobRequest(body: Record<string, unknown>): ExportJobRequest {
  return {
    idempotencyKey: readRequiredString(body, "idempotencyKey"),
    engine: parseEngine(body.engine),
    conformance: parseConformance(body.conformance),
    template: parseTemplateInput(body.template),
  };
}

function buildContractMetadata() {
  return {
    ownership: EXPORT_MODULE_OWNERSHIP,
    contractId: EXPORT_CONTRACT_ID,
    pattern: EXPORT_ADAPTER_PATTERN,
    owner: EXPORT_OWNER,
    table: EXPORT_JOBS_TABLE,
    cloudEventType: EXPORT_CLOUDEVENT_TYPE,
    route: EXPORT_API_ROUTE,
  };
}

function formatErrorResponse(error: unknown): Response {
  if (error instanceof ExportServiceError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.statusCode }
    );
  }
  const message = error instanceof Error ? error.message : "Unexpected export error";
  return Response.json({ error: { code: "INTERNAL_EXPORT_ERROR", message } }, { status: 500 });
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ExportValidationError("Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new ExportValidationError("Request body must be a JSON object");
  }
  return parsed;
}

function handleGetSlaView(service: PdfBrandedReportExportService, rebac: RebacContext): Response {
  const jobs = service.listJobs(rebac);
  return Response.json(
    {
      meta: buildContractMetadata(),
      sla: service.getSlaMetrics(),
      tenantJobCount: jobs.length,
    },
    { status: 200 }
  );
}

function handleGetSingleJob(
  service: PdfBrandedReportExportService,
  rebac: RebacContext,
  jobId: string
): Response {
  const job = service.getJob(rebac, jobId);
  return Response.json({ meta: buildContractMetadata(), job }, { status: 200 });
}

export async function handleGetRequest(
  request: Request,
  service: PdfBrandedReportExportService = getDefaultExportService()
): Promise<Response> {
  try {
    const rebac = extractRebacContext(request);
    const url = new URL(request.url);
    const view = url.searchParams.get("view");
    if (view === "sla") {
      return handleGetSlaView(service, rebac);
    }

    const jobId = url.searchParams.get("jobId");
    if (jobId !== null && jobId.trim() !== "") {
      return handleGetSingleJob(service, rebac, jobId.trim());
    }

    const jobs = service.listJobs(rebac);
    return Response.json(
      {
        meta: buildContractMetadata(),
        jobs,
        sla: service.getSlaMetrics(),
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    return formatErrorResponse(error);
  }
}

async function handlePreviewAction(
  service: PdfBrandedReportExportService,
  rebac: RebacContext,
  body: Record<string, unknown>
): Promise<Response> {
  const template = parseTemplateInput(body.template);
  const serialized = service.previewSerialization(rebac, template);
  return Response.json({ meta: buildContractMetadata(), serialized }, { status: 200 });
}

async function handleExportAction(
  service: PdfBrandedReportExportService,
  rebac: RebacContext,
  body: Record<string, unknown>
): Promise<Response> {
  const exportRequest = parseExportJobRequest(body);
  const result = await service.exportReport(rebac, exportRequest);
  const status = result.idempotentReplay ? 200 : 201;
  return Response.json({ meta: buildContractMetadata(), ...result }, { status });
}

export async function handlePostRequest(
  request: Request,
  service: PdfBrandedReportExportService = getDefaultExportService()
): Promise<Response> {
  try {
    const rebac = extractRebacContext(request);
    const body = await parseJsonBody(request);
    const action = readString(body, "action") ?? "export";

    if (action === "serialize_preview") {
      return await handlePreviewAction(service, rebac, body);
    }
    if (action === "export") {
      return await handleExportAction(service, rebac, body);
    }
    throw new ExportValidationError(`Unsupported action "${action}"`);
  } catch (error: unknown) {
    return formatErrorResponse(error);
  }
}
