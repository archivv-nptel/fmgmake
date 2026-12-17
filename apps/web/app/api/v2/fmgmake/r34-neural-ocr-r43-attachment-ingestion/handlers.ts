import {
  type AttachmentMetadata,
  type NeuralOcrIngestionService,
  OcrAccessDeniedError,
  OcrNotFoundError,
  type OcrTableData,
  type OcrTier,
  type QuarantineScanStatus,
  R22_F30_OWNERSHIP,
  type RawWordBox,
  type RebacContext,
  type RebacPermission,
  type TierObservation,
  createInMemoryOcrJobRepository,
  createNeuralOcrIngestionService,
} from "../../../../../../../ingest/ocr/index";

const defaultRepository = createInMemoryOcrJobRepository();
const defaultService = createNeuralOcrIngestionService({
  repository: defaultRepository,
});

export function getDefaultOcrService(): NeuralOcrIngestionService {
  return defaultService;
}

export function resetDefaultOcrRepository(): void {
  defaultRepository.clear();
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRebacPermission(value: unknown): value is RebacPermission {
  return value === "ocr:ingest" || value === "ocr:read" || value === "ocr:admin";
}

function isOcrTier(value: unknown): value is OcrTier {
  return value === "tesseract" || value === "surya" || value === "paddle" || value === "minicpm_v";
}

function isQuarantineStatus(value: unknown): value is QuarantineScanStatus {
  return value === "clean" || value === "pending" || value === "quarantined" || value === "infected";
}

function parsePermissionsHeader(raw: string | null): readonly RebacPermission[] {
  if (!raw || raw.trim().length === 0) {
    return ["ocr:read"];
  }
  const parsed: RebacPermission[] = [];
  for (const token of raw.split(",")) {
    const trimmed = token.trim();
    if (isRebacPermission(trimmed)) {
      parsed.push(trimmed);
    }
  }
  return parsed;
}

function extractRebacFromHeaders(headers: Headers): RebacContext | null {
  const tenantId = headers.get("x-tenant-id")?.trim() ?? "";
  const principalId = headers.get("x-principal-id")?.trim() ?? "";
  const workspaceId = headers.get("x-workspace-id")?.trim() ?? "default";
  if (tenantId.length === 0 || principalId.length === 0) {
    return null;
  }
  return {
    tenantId,
    workspaceId,
    principalId,
    permissions: parsePermissionsHeader(headers.get("x-rebac-permissions")),
  };
}

function parseRebacFromBody(raw: unknown): RebacContext | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.tenantId !== "string" ||
    typeof raw.principalId !== "string" ||
    typeof raw.workspaceId !== "string" ||
    !Array.isArray(raw.permissions)
  ) {
    return null;
  }
  const permissions = raw.permissions.filter(isRebacPermission);
  return {
    tenantId: raw.tenantId,
    workspaceId: raw.workspaceId,
    principalId: raw.principalId,
    permissions,
  };
}

function parseAttachmentMetadata(raw: unknown): AttachmentMetadata | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.attachmentId !== "string" ||
    typeof raw.fileName !== "string" ||
    typeof raw.mimeType !== "string" ||
    typeof raw.sizeBytes !== "number" ||
    typeof raw.pageCount !== "number" ||
    typeof raw.pageWidthPx !== "number" ||
    typeof raw.pageHeightPx !== "number" ||
    !isQuarantineStatus(raw.quarantineStatus)
  ) {
    return null;
  }
  return {
    attachmentId: raw.attachmentId,
    fileName: raw.fileName,
    mimeType: raw.mimeType,
    sizeBytes: raw.sizeBytes,
    pageCount: raw.pageCount,
    pageWidthPx: raw.pageWidthPx,
    pageHeightPx: raw.pageHeightPx,
    quarantineStatus: raw.quarantineStatus,
    contentFingerprint: typeof raw.contentFingerprint === "string" ? raw.contentFingerprint : undefined,
  };
}

function parseRawWordBox(raw: unknown): RawWordBox | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    typeof raw.text !== "string" ||
    typeof raw.x !== "number" ||
    typeof raw.y !== "number" ||
    typeof raw.width !== "number" ||
    typeof raw.height !== "number" ||
    typeof raw.confidence !== "number" ||
    typeof raw.pageNumber !== "number"
  ) {
    return null;
  }
  return {
    text: raw.text,
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    confidence: raw.confidence,
    pageNumber: raw.pageNumber,
  };
}

function parseStringArray(raw: unknown): readonly string[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return null;
    }
    result.push(item);
  }
  return result;
}

function parseOcrTable(raw: unknown): OcrTableData | null {
  if (!isRecord(raw)) {
    return null;
  }
  const headers = parseStringArray(raw.headers);
  if (!headers || !Array.isArray(raw.rows)) {
    return null;
  }
  const rows: (readonly string[])[] = [];
  for (const row of raw.rows) {
    const parsedRow = parseStringArray(row);
    if (!parsedRow) {
      return null;
    }
    rows.push(parsedRow);
  }
  return {
    caption: typeof raw.caption === "string" ? raw.caption : undefined,
    headers,
    rows,
  };
}

function parseWordList(rawWords: readonly unknown[]): readonly RawWordBox[] {
  const words: RawWordBox[] = [];
  for (const item of rawWords) {
    const parsed = parseRawWordBox(item);
    if (parsed) {
      words.push(parsed);
    }
  }
  return words;
}

function parseOptionalTables(rawTables: unknown): readonly OcrTableData[] | undefined {
  if (!Array.isArray(rawTables)) {
    return undefined;
  }
  const tables: OcrTableData[] = [];
  for (const item of rawTables) {
    const parsed = parseOcrTable(item);
    if (parsed) {
      tables.push(parsed);
    }
  }
  return tables.length > 0 ? tables : undefined;
}

function parseTierObservation(raw: unknown): TierObservation | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (
    !isOcrTier(raw.tier) ||
    typeof raw.confidence !== "number" ||
    typeof raw.latencyMs !== "number" ||
    typeof raw.extractedText !== "string" ||
    !Array.isArray(raw.words)
  ) {
    return null;
  }
  return {
    tier: raw.tier,
    confidence: raw.confidence,
    latencyMs: raw.latencyMs,
    extractedText: raw.extractedText,
    words: parseWordList(raw.words),
    tables: parseOptionalTables(raw.tables),
  };
}

function parseTierObservations(raw: unknown): readonly TierObservation[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const observations: TierObservation[] = [];
  for (const item of raw) {
    const parsed = parseTierObservation(item);
    if (!parsed) {
      return null;
    }
    observations.push(parsed);
  }
  return observations;
}

function mapErrorToResponse(error: unknown): Response {
  if (error instanceof OcrAccessDeniedError) {
    return jsonResponse({ error: error.message, code: error.code }, error.statusCode);
  }
  if (error instanceof OcrNotFoundError) {
    return jsonResponse({ error: error.message, code: "NOT_FOUND" }, error.statusCode);
  }
  return jsonResponse({ error: "Internal OCR ingestion error", code: "INTERNAL_ERROR" }, 500);
}

function handleGetView(url: URL, rebac: RebacContext, service: NeuralOcrIngestionService): Response {
  const jobId = url.searchParams.get("jobId");
  if (jobId && jobId.trim().length > 0) {
    const job = service.getJob(jobId.trim(), rebac);
    return jsonResponse({ ownership: R22_F30_OWNERSHIP, job }, 200);
  }
  const view = url.searchParams.get("view") ?? "jobs";
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit ? Number(rawLimit) : undefined;
  if (view === "sla") {
    const sla = service.getTenantSlaReport(rebac);
    return jsonResponse({ ownership: R22_F30_OWNERSHIP, sla }, 200);
  }
  if (view === "events") {
    const events = service.listCloudEvents(rebac, limit);
    return jsonResponse({ ownership: R22_F30_OWNERSHIP, events }, 200);
  }
  const jobs = service.listJobs(rebac, limit);
  return jsonResponse({ ownership: R22_F30_OWNERSHIP, jobs }, 200);
}

export async function handleGetOcrIngestion(
  request: Request,
  service: NeuralOcrIngestionService = defaultService
): Promise<Response> {
  const rebac = extractRebacFromHeaders(request.headers);
  if (!rebac) {
    return jsonResponse(
      { error: "Missing required x-tenant-id or x-principal-id headers", code: "UNAUTHORIZED" },
      401
    );
  }
  try {
    const url = new URL(request.url);
    return handleGetView(url, rebac, service);
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body", code: "INVALID_JSON" }, 400);
  }
  if (!isRecord(rawBody)) {
    return jsonResponse({ error: "Request body must be a JSON object", code: "INVALID_PAYLOAD" }, 400);
  }
  return rawBody;
}

export async function handlePostOcrIngestion(
  request: Request,
  service: NeuralOcrIngestionService = defaultService
): Promise<Response> {
  const rawBody = await readJsonBody(request);
  if (rawBody instanceof Response) {
    return rawBody;
  }
  const rebac = parseRebacFromBody(rawBody.rebac) ?? extractRebacFromHeaders(request.headers);
  if (!rebac) {
    return jsonResponse({ error: "Missing ReBAC tenant/principal context", code: "UNAUTHORIZED" }, 401);
  }
  const attachment = parseAttachmentMetadata(rawBody.attachment);
  const tierObservations = parseTierObservations(rawBody.tierObservations);
  if (!attachment || !tierObservations) {
    return jsonResponse(
      { error: "Invalid attachment metadata or tierObservations payload", code: "INVALID_PAYLOAD" },
      400
    );
  }
  try {
    const outcome = service.ingestAttachment({
      rebac,
      attachment,
      tierObservations,
      gpuVlmAvailable: typeof rawBody.gpuVlmAvailable === "boolean" ? rawBody.gpuVlmAvailable : true,
      requestedAtIso: typeof rawBody.requestedAtIso === "string" ? rawBody.requestedAtIso : undefined,
    });
    const isRejected =
      outcome.job.status === "rejected_quarantine" || outcome.job.status === "rejected_validation";
    return jsonResponse({ ownership: R22_F30_OWNERSHIP, ...outcome }, isRejected ? 422 : 201);
  } catch (error: unknown) {
    return mapErrorToResponse(error);
  }
}
