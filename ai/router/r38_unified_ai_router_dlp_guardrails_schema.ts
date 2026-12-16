/**
 * R22-F10: R38 Unified AI Router & DLP Guardrails — Schema, Contracts & Pure-TS SHA-256
 * Part of #7 (R22-F10)
 *
 * Ownership: THIN-ADAPTER | Owner: R38 | Reuse: R22-E004 | Contract: contracts.ai.router.openai.v1
 */
import { z } from "zod";

export const R22_F10_FEATURE_ID = "R22-F10" as const;
export const R22_F10_CONTRACT_ID = "contracts.ai.router.openai.v1" as const;
export const R22_F10_CLOUDEVENT_TYPE = "com.meridian.r22.r38_unified_ai_router_dlp_guardrails.v1" as const;
export const R22_F10_CLOUDEVENT_SOURCE = "/api/v2/fmgmake/r38-unified-ai-router-dlp-guardrails" as const;
export const R22_F10_ENTITY_NAME = "fmgmake_ai_routing_traces_f10" as const;
export const R22_F10_OWNER = "R38" as const;
export const R22_F10_OWNERSHIP_MODE = "THIN-ADAPTER" as const;
export const R22_F10_REUSE_ID = "R22-E004" as const;
export const R22_F10_SLA_OVERHEAD_P99_MS = 10 as const;
export const R22_F10_SES2_FALLBACK_BUDGET_MS = 500 as const;

export const OPENMLS_ALLOWED_CIPHERSUITES = [
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448",
  "MLS_256_DHKEMX448_CHACHA20POLY1305_SHA512_Ed448",
] as const;

export const OPENMLS_ALLOWED_CIPHERSUITE_SET: ReadonlySet<string> = new Set(OPENMLS_ALLOWED_CIPHERSUITES);

export const RoutingProfileSchema = z.enum(["balanced", "lowest_cost", "lowest_latency", "highest_quality"]);
export type TRoutingProfile = z.infer<typeof RoutingProfileSchema>;

export const DlpModeSchema = z.enum(["block", "redact"]);
export type TDlpMode = z.infer<typeof DlpModeSchema>;

export const DlpEntityKindSchema = z.enum(["EMAIL", "SSN", "CREDIT_CARD", "API_KEY", "IPV4"]);
export type TDlpEntityKind = z.infer<typeof DlpEntityKindSchema>;

export const StreamModeSchema = z.enum(["json", "sse", "ndjson"]);
export type TStreamMode = z.infer<typeof StreamModeSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string().min(1),
});
export type TChatMessage = z.infer<typeof ChatMessageSchema>;

export const CandidateModelSchema = z.object({
  modelId: z.string().min(1),
  provider: z.string().min(1),
  costPer1kTokensUsd: z.number().nonnegative(),
  estimatedLatencyMs: z.number().positive(),
  qualityScore: z.number().min(0).max(1),
  maxContextTokens: z.number().int().positive().default(128000),
  capabilities: z.array(z.string().min(1)).default(["chat"]),
});
export type TCandidateModel = z.infer<typeof CandidateModelSchema>;

export const TenantConstraintsSchema = z.object({
  maxCostPer1kTokensUsd: z.number().nonnegative().optional(),
  maxLatencyMs: z.number().positive().optional(),
  minQualityScore: z.number().min(0).max(1).optional(),
  allowedProviders: z.array(z.string().min(1)).optional(),
});
export type TTenantConstraints = z.infer<typeof TenantConstraintsSchema>;

export const RouterRequestSchema = z
  .object({
    tenantId: z.string().min(1).optional(),
    subjectId: z.string().min(1).default("system"),
    prompt: z.string().min(1).optional(),
    context: z.string().optional(),
    messages: z.array(ChatMessageSchema).min(1).optional(),
    routingProfile: RoutingProfileSchema.default("balanced"),
    dlpMode: DlpModeSchema.default("redact"),
    streamMode: StreamModeSchema.optional(),
    candidates: z.array(CandidateModelSchema).min(1).optional(),
    constraints: TenantConstraintsSchema.optional(),
    openMlsCiphersuite: z.string().min(1).optional(),
  })
  .refine((data) => Boolean(data.prompt) || (Array.isArray(data.messages) && data.messages.length > 0), {
    message: "Either 'prompt' or non-empty 'messages' must be provided",
  });
export type TRouterRequest = z.infer<typeof RouterRequestSchema>;

export const DlpReportSchema = z.object({
  mode: DlpModeSchema,
  hasViolations: z.boolean(),
  totalFindings: z.number().int().nonnegative(),
  redactedCount: z.number().int().nonnegative(),
  findingsByKind: z.record(DlpEntityKindSchema, z.number().int().nonnegative()),
});
export type TDlpReport = z.infer<typeof DlpReportSchema>;

export const TraceStatusSchema = z.enum(["COMPLETED", "BLOCKED_DLP", "FALLBACK_LOCAL", "FAILED"]);
export type TTraceStatus = z.infer<typeof TraceStatusSchema>;

export const RoutingTraceEntitySchema = z.object({
  id: z.string().min(1),
  tenant_id: z.string().min(1),
  idempotency_key: z.string().min(1),
  status: TraceStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().length(64),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type TRoutingTraceEntity = z.infer<typeof RoutingTraceEntitySchema>;

export const CloudEventEnvelopeSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  source: z.string().min(1),
  type: z.literal(R22_F10_CLOUDEVENT_TYPE),
  time: z.string().min(1),
  datacontenttype: z.literal("application/json"),
  subject: z.string().min(1),
  data: z.object({
    featureId: z.literal(R22_F10_FEATURE_ID),
    contractId: z.literal(R22_F10_CONTRACT_ID),
    tenantId: z.string().min(1),
    traceId: z.string().min(1),
    selectedModelId: z.string().min(1),
    selectedProvider: z.string().min(1),
    routingProfile: RoutingProfileSchema,
    executionMode: z.enum(["upstream_r38", "local_pareto", "local_fallback"]),
    paretoFrontierIds: z.array(z.string()),
    dlpReport: DlpReportSchema,
    routerOverheadMs: z.number().nonnegative(),
    auditChecksum: z.string().length(64),
  }),
});
export type TCloudEventEnvelope = z.infer<typeof CloudEventEnvelopeSchema>;

export const DEFAULT_CANDIDATE_MODELS: readonly TCandidateModel[] = [
  {
    modelId: "r38-nano-fast-v1",
    provider: "r38-openai-compat",
    costPer1kTokensUsd: 0.0004,
    estimatedLatencyMs: 110,
    qualityScore: 0.78,
    maxContextTokens: 128000,
    capabilities: ["chat", "json"],
  },
  {
    modelId: "r38-balanced-pro-v1",
    provider: "r38-openai-compat",
    costPer1kTokensUsd: 0.0025,
    estimatedLatencyMs: 240,
    qualityScore: 0.91,
    maxContextTokens: 200000,
    capabilities: ["chat", "json", "tools"],
  },
  {
    modelId: "r38-frontier-max-v1",
    provider: "r38-openai-compat",
    costPer1kTokensUsd: 0.012,
    estimatedLatencyMs: 420,
    qualityScore: 0.98,
    maxContextTokens: 256000,
    capabilities: ["chat", "json", "tools", "reasoning"],
  },
  {
    modelId: "r38-legacy-dominated-v1",
    provider: "r38-legacy",
    costPer1kTokensUsd: 0.006,
    estimatedLatencyMs: 380,
    qualityScore: 0.82,
    maxContextTokens: 64000,
    capabilities: ["chat"],
  },
];

export class RouterDomainError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  public constructor(code: string, message: string, httpStatus: number, details?: Record<string, unknown>) {
    super(message);
    this.name = "RouterDomainError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export class DlpViolationError extends RouterDomainError {
  public readonly report: TDlpReport;

  public constructor(report: TDlpReport) {
    super(
      "DLP_VIOLATION_BLOCKED",
      `Request blocked by DLP guardrail: detected ${String(report.totalFindings)} sensitive item(s)`,
      422,
      { dlpReport: report }
    );
    this.name = "DlpViolationError";
    this.report = report;
  }
}

export class NoEligibleModelError extends RouterDomainError {
  public constructor(reason: string) {
    super("NO_ELIGIBLE_MODEL", reason, 422);
    this.name = "NoEligibleModelError";
  }
}

export class IdempotencyConflictError extends RouterDomainError {
  public constructor(idempotencyKey: string) {
    super(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency-Key '${idempotencyKey}' was already used with a different request payload`,
      409,
      { idempotencyKey }
    );
    this.name = "IdempotencyConflictError";
  }
}

export class TenantUnauthorizedError extends RouterDomainError {
  public constructor(message = "Missing required x-tenant-id header") {
    super("TENANT_UNAUTHORIZED", message, 401);
    this.name = "TenantUnauthorizedError";
  }
}

export class TenantForbiddenError extends RouterDomainError {
  public constructor(message = "Cross-tenant access denied (IDOR protection)") {
    super("TENANT_FORBIDDEN", message, 403);
    this.name = "TenantForbiddenError";
  }
}

export class OpenMlsDowngradeError extends RouterDomainError {
  public constructor(ciphersuite: string) {
    super(
      "OPENMLS_CIPHERSUITE_REJECTED",
      `OpenMLS ciphersuite '${ciphersuite}' is not in the approved allowlist`,
      403,
      { ciphersuite, allowedCiphersuites: [...OPENMLS_ALLOWED_CIPHERSUITES] }
    );
    this.name = "OpenMlsDowngradeError";
  }
}

export class RebacPermissionDeniedError extends RouterDomainError {
  public constructor(subjectId: string, permission: string) {
    super(
      "REBAC_PERMISSION_DENIED",
      `Subject '${subjectId}' lacks required permission '${permission}'`,
      403,
      { subjectId, permission }
    );
    this.name = "RebacPermissionDeniedError";
  }
}

// ============================================================================
// Pure-TS FIPS 180-4 SHA-256 (immune to global Vitest node:crypto mock)
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const rotr = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

const padSha256Message = (data: Uint8Array): Uint8Array => {
  const bitLen = data.length * 8;
  const totalLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(totalLen - 8, highBits, false);
  view.setUint32(totalLen - 4, lowBits, false);
  return padded;
};

const compressSha256Block = (state: Uint32Array, blockView: DataView, offset: number): void => {
  const w = new Uint32Array(64);
  for (let i = 0; i < 16; i += 1) {
    w[i] = blockView.getUint32(offset + i * 4, false);
  }
  for (let i = 16; i < 64; i += 1) {
    const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
    const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
  }

  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i += 1) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (s0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  state[0] = (state[0] + a) >>> 0;
  state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0;
  state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0;
  state[5] = (state[5] + f) >>> 0;
  state[6] = (state[6] + g) >>> 0;
  state[7] = (state[7] + h) >>> 0;
};

export const sha256Bytes = (input: string | Uint8Array): Uint8Array => {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const padded = padSha256Message(bytes);
  const view = new DataView(padded.buffer);
  const state = new Uint32Array(SHA256_INIT);

  for (let offset = 0; offset < padded.length; offset += 64) {
    compressSha256Block(state, view, offset);
  }

  const digest = new Uint8Array(32);
  const outView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, state[i], false);
  }
  return digest;
};

export const sha256Hex = (input: string | Uint8Array): string => {
  const digest = sha256Bytes(input);
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
};

const normalizeForCanonicalJson = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForCanonicalJson(item));
  }
  const entries = Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b));
  const sorted: Record<string, unknown> = {};
  for (const [key, val] of entries) {
    if (val !== undefined) {
      sorted[key] = normalizeForCanonicalJson(val);
    }
  }
  return sorted;
};

export const canonicalJsonStringify = (value: unknown): string =>
  JSON.stringify(normalizeForCanonicalJson(value));
