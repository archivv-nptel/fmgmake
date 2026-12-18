import {
  type AttachmentInput,
  DOWNSTREAM_TARGETS,
  type DownstreamSyncLogInput,
  type DownstreamTarget,
  type DsarErasureSweepService,
  type JsonObject,
  REGULATION_FRAMEWORKS,
  type RegulationFramework,
  createDsarErasureSweepService,
} from "../../../../../../../core/dsar-erasure-sweep";

let defaultService: DsarErasureSweepService = createDsarErasureSweepService();

export function resetDsarErasureSweepService(): void {
  defaultService = createDsarErasureSweepService();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonObject(value: unknown): value is JsonObject {
  return isRecord(value);
}

function readRequiredString(obj: Record<string, unknown>, field: string): string {
  const val = obj[field];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return val.trim();
}

function readOptionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const val = obj[field];
  if (typeof val !== "string") {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalNumber(obj: Record<string, unknown>, field: string): number | undefined {
  const val = obj[field];
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  return undefined;
}

function parseRegulation(value: unknown): RegulationFramework {
  if (typeof value === "string") {
    const match = REGULATION_FRAMEWORKS.find((item) => item === value);
    if (match) {
      return match;
    }
  }
  throw new Error("regulation must be one of: gdpr_art17, ccpa");
}

function parseDownstreamTarget(value: unknown): DownstreamTarget {
  if (typeof value === "string") {
    const match = DOWNSTREAM_TARGETS.find((item) => item === value);
    if (match) {
      return match;
    }
  }
  throw new Error("downstreamSyncLogs target must be one of: r26_crm, r21_support");
}

function parseAttachments(value: unknown): AttachmentInput[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error("attachments must be an array");
  }
  return value.map((item) => {
    if (!isRecord(item)) {
      throw new Error("Each attachment must be an object");
    }
    return {
      attachmentId: readRequiredString(item, "attachmentId"),
      fileName: readRequiredString(item, "fileName"),
      contentType: readRequiredString(item, "contentType"),
      storageKey: readRequiredString(item, "storageKey"),
    };
  });
}

function parseSyncLogs(value: unknown): DownstreamSyncLogInput[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error("downstreamSyncLogs must be an array");
  }
  return value.map((item) => {
    if (!isRecord(item) || !isJsonObject(item.payloadSnapshot)) {
      throw new Error("Each downstreamSyncLog must include a payloadSnapshot object");
    }
    return {
      logId: readRequiredString(item, "logId"),
      target: parseDownstreamTarget(item.target),
      externalRecordId: readRequiredString(item, "externalRecordId"),
      syncedAtIso: readRequiredString(item, "syncedAtIso"),
      payloadSnapshot: item.payloadSnapshot,
    };
  });
}

function handleIngestAction(body: Record<string, unknown>, service: DsarErasureSweepService): Response {
  if (!isJsonObject(body.payload)) {
    return Response.json({ error: "payload must be a JSON object" }, { status: 400 });
  }
  const response = service.ingestResponse({
    tenantId: readRequiredString(body, "tenantId"),
    responseId: readRequiredString(body, "responseId"),
    surveyId: readRequiredString(body, "surveyId"),
    cohortKey: readRequiredString(body, "cohortKey"),
    respondentIdentifier: readRequiredString(body, "respondentIdentifier"),
    npsScore: readOptionalNumber(body, "npsScore"),
    csatScore: readOptionalNumber(body, "csatScore"),
    payload: body.payload,
    attachments: parseAttachments(body.attachments),
    downstreamSyncLogs: parseSyncLogs(body.downstreamSyncLogs),
    submittedAtIso: readOptionalString(body, "submittedAtIso"),
  });
  return Response.json({ ok: true, response }, { status: 201 });
}

function handleSweepAction(body: Record<string, unknown>, service: DsarErasureSweepService): Response {
  const certificate = service.executeErasureSweep({
    tenantId: readRequiredString(body, "tenantId"),
    respondentIdentifier: readOptionalString(body, "respondentIdentifier"),
    respondentHash: readOptionalString(body, "respondentHash"),
    regulation: parseRegulation(body.regulation),
    requestedBy: readRequiredString(body, "requestedBy"),
    reason: readOptionalString(body, "reason"),
  });
  return Response.json({ ok: true, certificate }, { status: 200 });
}

function handleCohortStatsAction(body: Record<string, unknown>, service: DsarErasureSweepService): Response {
  const tenantId = readRequiredString(body, "tenantId");
  const cohortKey = readOptionalString(body, "cohortKey");
  const cohorts = service.getCohortStats(tenantId, cohortKey);
  return Response.json({ ok: true, cohorts }, { status: 200 });
}

export async function handleDsarGet(
  request: Request,
  service: DsarErasureSweepService = defaultService
): Promise<Response> {
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";
  if (tenantId.length === 0) {
    return Response.json({ error: "tenantId query parameter is required" }, { status: 400 });
  }

  const certificateId = url.searchParams.get("certificateId")?.trim() ?? "";
  if (certificateId.length > 0) {
    const certificate = service.getCertificateById(tenantId, certificateId);
    if (!certificate) {
      return Response.json({ error: "Erasure certificate not found" }, { status: 404 });
    }
    return Response.json({ ok: true, certificate }, { status: 200 });
  }

  const status = service.getComplianceStatus(tenantId);
  return Response.json({ ok: true, status }, { status: 200 });
}

export async function handleDsarPost(
  request: Request,
  service: DsarErasureSweepService = defaultService
): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  if (!isRecord(rawBody)) {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  const action = rawBody.action;
  try {
    if (action === "ingest_response") {
      return handleIngestAction(rawBody, service);
    }
    if (action === "execute_erasure_sweep") {
      return handleSweepAction(rawBody, service);
    }
    if (action === "get_cohort_stats") {
      return handleCohortStatsAction(rawBody, service);
    }
    return Response.json(
      { error: "Unsupported action; expected ingest_response, execute_erasure_sweep, or get_cohort_stats" },
      { status: 400 }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Bad request";
    return Response.json({ error: message }, { status: 400 });
  }
}
