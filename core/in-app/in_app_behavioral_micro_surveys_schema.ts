import { createHash } from "node:crypto";
import { z } from "zod";

// ============================================================================
// Frozen OWN-19 & Feature 02 (R22-F02) Constants
// ============================================================================

export const OWN19_OWNER = "R22" as const;
export const OWN19_CONTRACT_ID = "OWN-19" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const OWN19_REBAC_GRPC_CONTRACT = "contracts.auth.rebac.grpc.v1" as const;
export const OWN19_OPENMLS_CONTRACT = "contracts.e2ee.openmls.v1" as const;
export const F02_FEATURE_ID = "R22-F02" as const;
export const F02_CLOUDEVENT_TYPE = "com.meridian.r22.in_app_behavioral_micro_surveys.v1" as const;
export const F02_CLOUDEVENT_SPECVERSION = "1.0" as const;
export const F02_API_PATH = "/api/v2/fmgmake/in-app-behavioral-micro-surveys" as const;
export const OWN19_PROVIDER_UNAVAILABLE_CODE = "OWN19_PROVIDER_UNAVAILABLE" as const;

export const SES2_TIMEOUTS_MS = {
  connect: 1500,
  sync: 5000,
  mediaPdf: 30_000,
} as const;

export const SES2_RETRY_MAX_ATTEMPTS = 3 as const;

export const SES2_CIRCUIT_BREAKER = {
  failureThreshold: 5,
  windowMs: 30_000,
  healthProbeIntervalMs: 15_000,
} as const;

export const SES1_READ_CACHE_TTL_MS = 60_000 as const;
export const SES3_OTEL_RING_BUFFER_CAPACITY = 1000 as const;

// Bounded pipeline & backpressure safety caps (prevents OOM under 5x burst)
export const MAX_EVENTS_PER_BATCH = 500 as const;
export const MAX_RULES_PER_BATCH = 100 as const;
export const MAX_STREAM_CHUNKS = 256 as const;
export const MAX_CHUNK_BYTES = 65_536 as const;
export const MAX_HIGH_WATER_MARK = 64 as const;
export const MAX_WORKER_CONCURRENCY = 16 as const;

// ============================================================================
// Shared Zod v4 Primitives & Contract Schemas
// ============================================================================

export const IsoTimestampSchema = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), "Invalid ISO timestamp");

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, "Expected 64-character SHA-256 hex digest");

export const Own19ConsistencyModeSchema = z.enum([
  "minimize_latency",
  "at_least_as_fresh",
  "at_exact_snapshot",
  "fully_consistent",
]);

export type Own19ConsistencyMode = z.infer<typeof Own19ConsistencyModeSchema>;

export const OpenMlsCipherSuiteSchema = z.enum([
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
]);

export type OpenMlsCipherSuite = z.infer<typeof OpenMlsCipherSuiteSchema>;

export const OpenMlsSecurityModeSchema = z.enum(["e2ee_required", "e2ee_mls_ratchet"]);

export type OpenMlsSecurityMode = z.infer<typeof OpenMlsSecurityModeSchema>;

export const OpenMlsRoomMetadataSchema = z.object({
  roomId: z.string().min(1).max(128),
  tenantId: z.string().min(1).max(128),
  groupId: z.string().min(1).max(128),
  epoch: z.number().int().nonnegative(),
  cipherSuite: OpenMlsCipherSuiteSchema,
  securityMode: OpenMlsSecurityModeSchema,
  treeHashSha256: Sha256HexSchema,
  allowDowngrade: z.literal(false),
  memberCount: z.number().int().min(1),
});

export type OpenMlsRoomMetadata = z.infer<typeof OpenMlsRoomMetadataSchema>;

export interface OpenMlsValidationResult {
  valid: boolean;
  contract: typeof OWN19_OPENMLS_CONTRACT;
  roomId: string;
  tenantId: string;
  epoch: number;
  cipherSuite: OpenMlsCipherSuite;
  securityMode: OpenMlsSecurityMode;
  treeHashSha256: string;
  downgradeAttempted: false;
  downgradeBlocked: true;
  validatedAt: string;
}

// ============================================================================
// Behavioral Micro-Survey Domain Schemas
// ============================================================================

export const BehavioralEventSchema = z.object({
  eventId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  eventName: z.string().min(1).max(128),
  timestamp: IsoTimestampSchema,
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

export type BehavioralEvent = z.infer<typeof BehavioralEventSchema>;

export const MicroSurveyRuleSchema = z.object({
  surveyId: z.string().min(1).max(128),
  triggerEvent: z.string().min(1).max(128),
  cooldownSeconds: z
    .number()
    .int()
    .min(0)
    .max(86_400 * 365)
    .default(3600),
  samplingRate: z.number().min(0).max(1).default(1),
  priority: z.number().int().min(0).max(1000).default(100),
  segmentFilter: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  promptHeadline: z.string().min(1).max(256).optional(),
});

export type MicroSurveyRule = z.infer<typeof MicroSurveyRuleSchema>;

export const StreamTransformChunkSchema = z.object({
  sequence: z.number().int().nonnegative(),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
  payload: z.string().min(1).max(MAX_CHUNK_BYTES),
  expectedSha256: Sha256HexSchema.optional(),
});

export type StreamTransformChunk = z.infer<typeof StreamTransformChunkSchema>;

export const InAppMicroSurveyOperationSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("evaluate_triggers"),
    events: z.array(BehavioralEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
    rules: z.array(MicroSurveyRuleSchema).min(1).max(MAX_RULES_PER_BATCH),
    highWaterMark: z.number().int().min(1).max(MAX_HIGH_WATER_MARK).default(16),
    workerConcurrency: z.number().int().min(1).max(MAX_WORKER_CONCURRENCY).default(4),
    consistency: Own19ConsistencyModeSchema.optional(),
    zedToken: z.string().min(1).max(512).optional(),
    openMls: OpenMlsRoomMetadataSchema.optional(),
  }),
  z.object({
    operation: z.literal("transform_stream_batch"),
    batchId: z.string().min(1).max(128),
    chunks: z.array(StreamTransformChunkSchema).min(1).max(MAX_STREAM_CHUNKS),
    highWaterMark: z.number().int().min(1).max(MAX_HIGH_WATER_MARK).default(16),
    workerConcurrency: z.number().int().min(1).max(MAX_WORKER_CONCURRENCY).default(4),
    sliceSizeBytes: z.number().int().min(64).max(MAX_CHUNK_BYTES).default(4096),
    openMls: OpenMlsRoomMetadataSchema.optional(),
  }),
  z.object({
    operation: z.literal("submit_micro_response"),
    surveyId: z.string().min(1).max(128),
    userId: z.string().min(1).max(128),
    answers: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])),
    zedToken: z.string().min(1).max(512).optional(),
    openMls: OpenMlsRoomMetadataSchema.optional(),
  }),
  z.object({
    operation: z.literal("validate_e2ee_room"),
    room: OpenMlsRoomMetadataSchema,
  }),
  z.object({
    operation: z.literal("health_probe"),
  }),
]);

export type InAppMicroSurveyOperation = z.infer<typeof InAppMicroSurveyOperationSchema>;

export const InAppMicroSurveyRequestSchema = z.object({
  schemaVersion: z.literal("v1"),
  tenant_id: z.string().min(1).max(128),
  correlation_id: z.string().min(1).max(128).optional(),
  payload: InAppMicroSurveyOperationSchema,
});

export type InAppMicroSurveyRequest = z.infer<typeof InAppMicroSurveyRequestSchema>;

// ============================================================================
// Persistent State Entity: fmgmake_core_f02_state_f02
// ============================================================================

export const FmgmakeCoreF02StatusSchema = z.enum([
  "PENDING",
  "VALIDATED",
  "STREAMING",
  "EXECUTING",
  "COMPLETED",
  "DEGRADED_COMPLETED",
  "FAILED",
]);

export type FmgmakeCoreF02Status = z.infer<typeof FmgmakeCoreF02StatusSchema>;

export const FmgmakeCoreF02StateSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: FmgmakeCoreF02StatusSchema,
  payload_json: z.string(),
  audit_checksum: Sha256HexSchema,
});

export type FmgmakeCoreF02StateRecord = z.infer<typeof FmgmakeCoreF02StateSchema>;

export const FMGMAKE_CORE_F02_STATE_SQL_DDL = `
CREATE TABLE IF NOT EXISTS fmgmake_core_f02_state_f02 (
  id VARCHAR(128) PRIMARY KEY,
  tenant_id VARCHAR(128) NOT NULL,
  idempotency_key VARCHAR(256) NOT NULL,
  status VARCHAR(32) NOT NULL,
  payload_json TEXT NOT NULL,
  audit_checksum CHAR(64) NOT NULL,
  CONSTRAINT uq_fmgmake_core_f02_tenant_idem UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_fmgmake_core_f02_tenant_status
  ON fmgmake_core_f02_state_f02 (tenant_id, status);
`.trim();

// ============================================================================
// CloudEvent & [SES-2] Error Envelope Schemas
// ============================================================================

export const F02CloudEventSchema = z.object({
  specversion: z.literal(F02_CLOUDEVENT_SPECVERSION),
  id: z.string().min(1).max(128),
  source: z.string().min(1).max(256),
  type: z.literal(F02_CLOUDEVENT_TYPE),
  datacontenttype: z.literal("application/json"),
  time: IsoTimestampSchema,
  subject: z.string().min(1).max(256),
  tenantid: z.string().min(1).max(128),
  correlationid: z.string().min(1).max(128),
  auditchecksum: Sha256HexSchema,
  data: z.record(z.string(), z.unknown()),
});

export type F02CloudEvent = z.infer<typeof F02CloudEventSchema>;

export const Ses2ErrorEnvelopeSchema = z.object({
  code: z.string().min(1).max(128),
  retryable: z.boolean(),
  degraded_fallback_used: z.boolean(),
  correlation_id: z.string().min(1).max(128),
  message: z.string().min(1).max(1024).optional(),
  httpStatus: z.number().int().min(400).max(599).optional(),
  timestamp: IsoTimestampSchema.optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type Ses2ErrorEnvelope = z.infer<typeof Ses2ErrorEnvelopeSchema>;

export interface F02HealthResponse {
  status: "healthy" | "degraded" | "unavailable";
  featureId: typeof F02_FEATURE_ID;
  contract: typeof OWN19_CONTRACT_ID;
  owner: typeof OWN19_OWNER;
  milestone: typeof OWN19_FROZEN_MILESTONE;
  circuitBreakerState: "closed" | "open" | "half_open";
  cacheTtlMs: number;
  otelRingBufferCapacity: number;
  checkedAt: string;
}

// ============================================================================
// Deterministic Canonicalization & SHA-256 Audit Checksums
// ============================================================================

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    const serializedItems = value.map((item) => (item === undefined ? "null" : canonicalizeJson(item)));
    return `[${serializedItems.join(",")}]`;
  }
  if (isPlainRecord(value)) {
    const sortedEntries = Object.entries(value).toSorted(([keyA], [keyB]) => compareCodeUnits(keyA, keyB));
    const entries: string[] = [];
    for (const [key, propValue] of sortedEntries) {
      if (propValue === undefined) {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
    }
    return `{${entries.join(",")}}`;
  }
  return "null";
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function computeAuditChecksum(params: {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: FmgmakeCoreF02Status;
  readonly payloadJson: string;
  readonly previousChecksum?: string;
}): string {
  const canonicalPayload = canonicalizeJson({
    contract: OWN19_CONTRACT_ID,
    feature: F02_FEATURE_ID,
    tenant_id: params.tenantId,
    idempotency_key: params.idempotencyKey,
    status: params.status,
    payload_json: params.payloadJson,
    previous_checksum: params.previousChecksum ?? "GENESIS",
  });
  return sha256Hex(canonicalPayload);
}

// ============================================================================
// OpenMLS E2EE No-Downgrade Validator ([SES-1] / contracts.e2ee.openmls.v1)
// ============================================================================

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OWN19_E2EE_DOWNGRADE_FORBIDDEN" as const;
  public readonly httpStatus = 422 as const;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "OpenMlsDowngradeError";
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const FORBIDDEN_WEAK_CIPHER_PATTERN =
  /(?:^|[_-])(none|null|plain|plaintext|cleartext|unencrypted|rc4|des|3des|md5|sha1)(?:$|[_-])/i;

export function extractCipherSuiteStrengthBits(cipherSuite: string): number {
  const normalized = cipherSuite.trim();
  if (normalized.length === 0 || FORBIDDEN_WEAK_CIPHER_PATTERN.test(normalized)) {
    return 0;
  }
  if (/AES[-_]?256|CHACHA20[-_]?POLY1305|^MLS_256_/i.test(normalized)) {
    return 256;
  }
  if (/AES[-_]?192|^MLS_192_/i.test(normalized)) {
    return 192;
  }
  if (/AES[-_]?128|^MLS_128_/i.test(normalized)) {
    return 128;
  }
  return 0;
}

const SECURITY_MODE_RANK: Readonly<Record<OpenMlsSecurityMode, number>> = Object.freeze({
  e2ee_required: 1,
  e2ee_mls_ratchet: 2,
});

export function validateOpenMlsNoDowngrade(
  incoming: unknown,
  existingRoom?: OpenMlsRoomMetadata
): OpenMlsValidationResult {
  if (!isPlainRecord(incoming)) {
    throw new OpenMlsDowngradeError(
      "OpenMLS metadata must be a valid object adhering to contracts.e2ee.openmls.v1",
      { contract: OWN19_OPENMLS_CONTRACT }
    );
  }

  if (incoming["allowDowngrade"] !== false) {
    throw new OpenMlsDowngradeError(
      "OpenMLS allowDowngrade must be strictly false; E2EE downgrade is forbidden",
      { contract: OWN19_OPENMLS_CONTRACT, receivedAllowDowngrade: incoming["allowDowngrade"] }
    );
  }

  if (incoming["securityMode"] !== "e2ee_required" && incoming["securityMode"] !== "e2ee_mls_ratchet") {
    throw new OpenMlsDowngradeError(
      `Unsupported or non-E2EE securityMode "${String(incoming["securityMode"])}" is forbidden`,
      { contract: OWN19_OPENMLS_CONTRACT, receivedSecurityMode: incoming["securityMode"] }
    );
  }

  const parsedResult = OpenMlsRoomMetadataSchema.safeParse(incoming);
  if (!parsedResult.success) {
    throw new OpenMlsDowngradeError(
      "OpenMLS room metadata failed strict contracts.e2ee.openmls.v1 validation",
      {
        contract: OWN19_OPENMLS_CONTRACT,
        issues: parsedResult.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      }
    );
  }

  const room = parsedResult.data;
  const incomingStrengthBits = extractCipherSuiteStrengthBits(room.cipherSuite);
  if (incomingStrengthBits < 128) {
    throw new OpenMlsDowngradeError(
      `OpenMLS cipherSuite "${room.cipherSuite}" does not meet minimum 128-bit AEAD security requirement`,
      { contract: OWN19_OPENMLS_CONTRACT, roomId: room.roomId, cipherSuite: room.cipherSuite }
    );
  }

  if (existingRoom !== undefined) {
    if (
      room.tenantId !== existingRoom.tenantId ||
      room.roomId !== existingRoom.roomId ||
      room.groupId !== existingRoom.groupId
    ) {
      throw new OpenMlsDowngradeError(
        "OpenMLS room identity mismatch (tenantId, roomId, or groupId cannot change)",
        { contract: OWN19_OPENMLS_CONTRACT, roomId: room.roomId }
      );
    }

    if (room.epoch < existingRoom.epoch) {
      throw new OpenMlsDowngradeError(
        `OpenMLS epoch rollback detected for room "${room.roomId}": ${room.epoch} < ${existingRoom.epoch}`,
        { contract: OWN19_OPENMLS_CONTRACT, roomId: room.roomId }
      );
    }

    if (SECURITY_MODE_RANK[room.securityMode] < SECURITY_MODE_RANK[existingRoom.securityMode]) {
      throw new OpenMlsDowngradeError(`OpenMLS securityMode downgrade detected for room "${room.roomId}"`, {
        contract: OWN19_OPENMLS_CONTRACT,
        roomId: room.roomId,
      });
    }

    const existingStrengthBits = extractCipherSuiteStrengthBits(existingRoom.cipherSuite);
    if (incomingStrengthBits < existingStrengthBits) {
      throw new OpenMlsDowngradeError(
        `OpenMLS cipherSuite downgrade detected for room "${room.roomId}": ${existingStrengthBits}-bit -> ${incomingStrengthBits}-bit`,
        { contract: OWN19_OPENMLS_CONTRACT, roomId: room.roomId }
      );
    }
  }

  return {
    valid: true,
    contract: OWN19_OPENMLS_CONTRACT,
    roomId: room.roomId,
    tenantId: room.tenantId,
    epoch: room.epoch,
    cipherSuite: room.cipherSuite,
    securityMode: room.securityMode,
    treeHashSha256: room.treeHashSha256,
    downgradeAttempted: false,
    downgradeBlocked: true,
    validatedAt: new Date().toISOString(),
  };
}
