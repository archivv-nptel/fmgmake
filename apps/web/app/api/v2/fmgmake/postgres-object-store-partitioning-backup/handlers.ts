import {
  type BackupMode,
  type PartitionStatus,
  type RetentionCompactionPolicy,
  STORAGE_FEATURE_ID,
  STORAGE_OWNERSHIP,
  STORAGE_TABLE_MODEL,
  type SlaOperation,
  StoragePartitionBackupService,
  type StorageTier,
} from "../../../../../../../db/storage/index";

let storageServiceSingleton = new StoragePartitionBackupService();

export function getStorageService(): StoragePartitionBackupService {
  return storageServiceSingleton;
}

export function resetStorageServiceForTests(): void {
  storageServiceSingleton = new StoragePartitionBackupService();
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readRequiredString(obj: Record<string, unknown>, key: string): string {
  const value = readOptionalString(obj, key);
  if (value === undefined) {
    throw new Error(`${key} is required and must be a non-empty string`);
  }
  return value;
}

function readOptionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} must be a finite number`);
  }
  return value;
}

function readRequiredNumber(obj: Record<string, unknown>, key: string): number {
  const value = readOptionalNumber(obj, key);
  if (value === undefined) {
    throw new Error(`${key} is required and must be a finite number`);
  }
  return value;
}

function readOptionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`${key} must be a boolean`);
  }
  return value;
}

function readRequiredStringArray(obj: Record<string, unknown>, key: string): string[] {
  const value = obj[key];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value;
}

function readStorageTier(obj: Record<string, unknown>, key: string): StorageTier | undefined {
  const value = readOptionalString(obj, key);
  if (value === undefined) {
    return undefined;
  }
  if (value === "hot" || value === "warm" || value === "cold" || value === "archived") {
    return value;
  }
  throw new Error(`${key} must be one of hot, warm, cold, archived`);
}

function readPartitionStatus(obj: Record<string, unknown>, key: string): PartitionStatus | undefined {
  const value = readOptionalString(obj, key);
  if (value === undefined) {
    return undefined;
  }
  if (
    value === "active" ||
    value === "compacting" ||
    value === "readonly" ||
    value === "archived" ||
    value === "expired"
  ) {
    return value;
  }
  throw new Error(`${key} must be one of active, compacting, readonly, archived, expired`);
}

function readBackupMode(obj: Record<string, unknown>, key: string): BackupMode {
  const value = readRequiredString(obj, key);
  if (value === "full_snapshot" || value === "incremental_wal" || value === "pitr_checkpoint") {
    return value;
  }
  throw new Error(`${key} must be one of full_snapshot, incremental_wal, pitr_checkpoint`);
}

function readSlaOperation(obj: Record<string, unknown>, key: string): SlaOperation {
  const value = readRequiredString(obj, key);
  if (
    value === "partition_route" ||
    value === "snapshot_backup" ||
    value === "pitr_restore" ||
    value === "compaction"
  ) {
    return value;
  }
  throw new Error(`${key} must be one of partition_route, snapshot_backup, pitr_restore, compaction`);
}

function readPolicyOverrides(value: unknown): Partial<RetentionCompactionPolicy> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("policy must be an object");
  }
  const overrides: Partial<RetentionCompactionPolicy> = {};
  const hotRetentionDays = readOptionalNumber(value, "hotRetentionDays");
  const warmRetentionDays = readOptionalNumber(value, "warmRetentionDays");
  const coldRetentionDays = readOptionalNumber(value, "coldRetentionDays");
  const compactionMinRows = readOptionalNumber(value, "compactionMinRows");
  const compactionMaxBytes = readOptionalNumber(value, "compactionMaxBytes");

  if (hotRetentionDays !== undefined) {
    overrides.hotRetentionDays = hotRetentionDays;
  }
  if (warmRetentionDays !== undefined) {
    overrides.warmRetentionDays = warmRetentionDays;
  }
  if (coldRetentionDays !== undefined) {
    overrides.coldRetentionDays = coldRetentionDays;
  }
  if (compactionMinRows !== undefined) {
    overrides.compactionMinRows = compactionMinRows;
  }
  if (compactionMaxBytes !== undefined) {
    overrides.compactionMaxBytes = compactionMaxBytes;
  }
  return overrides;
}

function resolveOrganizationId(request: Request, body?: Record<string, unknown>): string | undefined {
  const fromBody = body ? readOptionalString(body, "organizationId") : undefined;
  if (fromBody) {
    return fromBody;
  }
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("organizationId")?.trim();
  if (fromQuery) {
    return fromQuery;
  }
  const fromHeader = request.headers.get("x-organization-id")?.trim();
  if (fromHeader) {
    return fromHeader;
  }
  return undefined;
}

export async function handleGetStorageCatalog(request: Request): Promise<Response> {
  const organizationId = resolveOrganizationId(request);
  if (!organizationId) {
    return jsonResponse(
      {
        error: "organizationId is required via query parameter or x-organization-id header",
        featureId: STORAGE_FEATURE_ID,
      },
      400
    );
  }

  const service = getStorageService();
  const url = new URL(request.url);
  const action = url.searchParams.get("action")?.trim() ?? "snapshot";

  try {
    if (action === "sla") {
      return jsonResponse({
        featureId: STORAGE_FEATURE_ID,
        tableModel: STORAGE_TABLE_MODEL,
        ownership: STORAGE_OWNERSHIP,
        slaReport: service.getSlaLatencyReport(organizationId),
      });
    }

    if (action === "retention") {
      const evaluatedAtIso = url.searchParams.get("evaluatedAtIso")?.trim() || undefined;
      return jsonResponse({
        featureId: STORAGE_FEATURE_ID,
        tableModel: STORAGE_TABLE_MODEL,
        ownership: STORAGE_OWNERSHIP,
        retention: service.evaluateRetentionAndCompaction(organizationId, undefined, evaluatedAtIso),
      });
    }

    if (action === "snapshot") {
      return jsonResponse(service.getCatalogSnapshot(organizationId));
    }

    return jsonResponse(
      {
        error: `Unsupported GET action: ${action}`,
        featureId: STORAGE_FEATURE_ID,
      },
      400
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error";
    return jsonResponse({ error: message, featureId: STORAGE_FEATURE_ID }, 400);
  }
}

function dispatchStoragePostAction(
  action: string,
  organizationId: string,
  rawBody: Record<string, unknown>
): Response {
  const service = getStorageService();
  switch (action) {
    case "register_partition": {
      const result = service.registerPartition({
        organizationId,
        idempotencyKey: readOptionalString(rawBody, "idempotencyKey"),
        tableName: readRequiredString(rawBody, "tableName"),
        tenantBucketCount: readOptionalNumber(rawBody, "tenantBucketCount"),
        rangeStartIso: readRequiredString(rawBody, "rangeStartIso"),
        rangeEndIso: readRequiredString(rawBody, "rangeEndIso"),
        storageTier: readStorageTier(rawBody, "storageTier"),
        status: readPartitionStatus(rawBody, "status"),
        rowCount: readOptionalNumber(rawBody, "rowCount"),
        sizeBytes: readOptionalNumber(rawBody, "sizeBytes"),
        objectStoreBucket: readOptionalString(rawBody, "objectStoreBucket"),
      });
      return jsonResponse(
        { featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, ...result },
        result.created ? 201 : 200
      );
    }
    case "plan_routing": {
      const plan = service.planPartitionRouting({
        organizationId,
        tableName: readRequiredString(rawBody, "tableName"),
        rangeStartIso: readRequiredString(rawBody, "rangeStartIso"),
        rangeEndIso: readRequiredString(rawBody, "rangeEndIso"),
        includeArchived: readOptionalBoolean(rawBody, "includeArchived"),
      });
      return jsonResponse({ featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, plan });
    }
    case "register_backup": {
      const result = service.registerBackupManifest({
        organizationId,
        idempotencyKey: readOptionalString(rawBody, "idempotencyKey"),
        tableName: readRequiredString(rawBody, "tableName"),
        mode: readBackupMode(rawBody, "mode"),
        objectStoreBucket: readOptionalString(rawBody, "objectStoreBucket"),
        walLsnStart: readRequiredString(rawBody, "walLsnStart"),
        walLsnEnd: readRequiredString(rawBody, "walLsnEnd"),
        pitrTimestampIso: readRequiredString(rawBody, "pitrTimestampIso"),
        partitionIds: readRequiredStringArray(rawBody, "partitionIds"),
        rowCount: readOptionalNumber(rawBody, "rowCount"),
        sizeBytes: readOptionalNumber(rawBody, "sizeBytes"),
      });
      return jsonResponse(
        { featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, ...result },
        result.created ? 201 : 200
      );
    }
    case "plan_restore": {
      const plan = service.planPointInTimeRestore({
        organizationId,
        tableName: readRequiredString(rawBody, "tableName"),
        targetTimestampIso: readRequiredString(rawBody, "targetTimestampIso"),
      });
      return jsonResponse({ featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, plan });
    }
    case "evaluate_retention": {
      const evaluation = service.evaluateRetentionAndCompaction(
        organizationId,
        readPolicyOverrides(rawBody.policy),
        readOptionalString(rawBody, "evaluatedAtIso")
      );
      return jsonResponse({ featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, evaluation });
    }
    case "record_sla": {
      const result = service.recordSlaLatency({
        organizationId,
        operation: readSlaOperation(rawBody, "operation"),
        latencyMs: readRequiredNumber(rawBody, "latencyMs"),
        rowCount: readRequiredNumber(rawBody, "rowCount"),
        recordedAtIso: readOptionalString(rawBody, "recordedAtIso"),
      });
      return jsonResponse({ featureId: STORAGE_FEATURE_ID, tableModel: STORAGE_TABLE_MODEL, ...result }, 201);
    }
    default:
      return jsonResponse(
        { error: `Unsupported POST action: ${action}`, featureId: STORAGE_FEATURE_ID },
        400
      );
  }
}

export async function handlePostStorageOperation(request: Request): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON", featureId: STORAGE_FEATURE_ID }, 400);
  }

  if (!isRecord(rawBody)) {
    return jsonResponse({ error: "Request body must be a JSON object", featureId: STORAGE_FEATURE_ID }, 400);
  }

  const organizationId = resolveOrganizationId(request, rawBody);
  if (!organizationId) {
    return jsonResponse(
      {
        error: "organizationId is required in request body or x-organization-id header",
        featureId: STORAGE_FEATURE_ID,
      },
      400
    );
  }

  const action = readOptionalString(rawBody, "action") ?? "register_partition";
  try {
    return dispatchStoragePostAction(action, organizationId, rawBody);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected error";
    return jsonResponse({ error: message, featureId: STORAGE_FEATURE_ID }, 400);
  }
}
