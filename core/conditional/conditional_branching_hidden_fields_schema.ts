import { z } from "zod";

export const F05_FEATURE_ID = "R22-F05" as const;
export const F05_CONTRACT_VERSION = "2.0.0" as const;
export const F05_ENTITY_NAME = "fmgmake_core_f05_state_f05" as const;
export const F05_CLOUDEVENT_TYPE = "com.meridian.r22.conditional_branching_hidden_fields.v1" as const;
export const F05_CLOUDEVENT_SOURCE = "/fmgmake/core/conditional/conditional-branching-hidden-fields" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F05_REUSE_ENTITY = "R22-E005" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F05_VERIFICATION_CACHED_P99_BUDGET_MS = 12;
export const F05_VERIFICATION_COLD_P99_BUDGET_MS = 45;
export const F05_FALLBACK_BUDGET_MS = 500;
export const F05_MAX_RULES_PER_EVAL = 256;
export const F05_MAX_HIDDEN_FIELDS = 128;
export const F05_GENESIS_AUDIT_HASH = "0".repeat(64);
export const F05_AUDIT_SIGNATURE_ALGORITHM = "HMAC-SHA256-ED25519-CHAIN-V1" as const;

export const ALLOWED_OPENMLS_CIPHERSUITES = [
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
] as const;

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OPENMLS_DOWNGRADE_REJECTED" as const;
  public readonly receivedSuite: string;

  constructor(receivedSuite: string, message?: string) {
    super(message ?? `Rejected disallowed or downgraded OpenMLS ciphersuite: ${receivedSuite}`);
    this.name = "OpenMlsDowngradeError";
    this.receivedSuite = receivedSuite;
  }
}

export class DagCycleError extends Error {
  public readonly code = "F05_DAG_CYCLE_DETECTED" as const;
  public readonly cycleNodes: readonly string[];

  constructor(cycleNodes: readonly string[]) {
    super(`Cyclic dependency detected in conditional branching DAG: ${cycleNodes.join(", ")}`);
    this.name = "DagCycleError";
    this.cycleNodes = cycleNodes;
  }
}

export class DagBoundaryViolationError extends Error {
  public readonly code = "F05_DAG_BOUNDARY_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "DagBoundaryViolationError";
  }
}

export class FailClosedBoundaryError extends Error {
  public readonly code = "F05_FAIL_CLOSED_BOUNDARY_DENIED" as const;
  public readonly fieldKey: string;

  constructor(fieldKey: string, reason: string) {
    super(`Fail-closed hidden-field boundary violation on "${fieldKey}": ${reason}`);
    this.name = "FailClosedBoundaryError";
    this.fieldKey = fieldKey;
  }
}

export const PrimitiveValueSchema = z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]);
export type PrimitiveValue = z.infer<typeof PrimitiveValueSchema>;

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const ConditionOperatorSchema = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "in",
  "exists",
  "regex",
]);
export type ConditionOperator = z.infer<typeof ConditionOperatorSchema>;

export const ConditionPredicateSchema = z.object({
  field: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/),
  operator: ConditionOperatorSchema,
  value: z.union([PrimitiveValueSchema, z.array(PrimitiveValueSchema).max(64)]).optional(),
});
export type ConditionPredicate = z.infer<typeof ConditionPredicateSchema>;

export const HiddenFieldActionSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/),
  mode: z.enum(["inject", "scrub", "mask"]),
  value: PrimitiveValueSchema.optional(),
  classification: z.enum(["public", "internal", "pii", "restricted"]).optional().default("internal"),
});
export type HiddenFieldAction = z.infer<typeof HiddenFieldActionSchema>;

export const BranchingRuleNodeSchema = z.object({
  nodeId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  priority: z.number().int().min(0).max(10_000).optional().default(100),
  dependsOn: z
    .array(
      z
        .string()
        .min(1)
        .max(128)
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/)
    )
    .max(32)
    .optional()
    .default([]),
  predicates: z.array(ConditionPredicateSchema).max(32).optional().default([]),
  matchMode: z.enum(["all", "any"]).optional().default("all"),
  targetQuestionId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/)
    .nullable()
    .optional()
    .default(null),
  hiddenFieldActions: z.array(HiddenFieldActionSchema).max(32).optional().default([]),
  failClosed: z.boolean().optional().default(true),
});
export type BranchingRuleNode = z.infer<typeof BranchingRuleNodeSchema>;

export const HiddenFieldPolicySchema = z.object({
  allowedKeys: z.array(z.string().min(1).max(128)).max(F05_MAX_HIDDEN_FIELDS).optional().default([]),
  denyKeys: z.array(z.string().min(1).max(128)).max(F05_MAX_HIDDEN_FIELDS).optional().default([]),
  scrubPiiOnExternalRoute: z.boolean().optional().default(true),
  strictBoundaryEnforcement: z.boolean().optional().default(true),
});
export type HiddenFieldPolicy = z.infer<typeof HiddenFieldPolicySchema>;

export const ConditionalEvaluationRequestSchema = z.object({
  schemaVersion: z.literal(F05_CONTRACT_VERSION),
  ruleSetId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  surveyId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  responseId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/)
    .optional(),
  currentNodeId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  answers: z.record(z.string().min(1).max(128), PrimitiveValueSchema).default({}),
  incomingHiddenFields: z.record(z.string().min(1).max(128), PrimitiveValueSchema).optional().default({}),
  rules: z.array(BranchingRuleNodeSchema).min(1).max(F05_MAX_RULES_PER_EVAL),
  hiddenFieldPolicy: HiddenFieldPolicySchema.optional(),
  openMls: OpenMlsContextSchema.optional(),
  streamMode: z.enum(["json", "ndjson", "sse"]).optional().default("json"),
});
export type ConditionalEvaluationRequest = z.infer<typeof ConditionalEvaluationRequestSchema>;

export const F05StateStatusSchema = z.enum([
  "PENDING",
  "EVALUATING",
  "VERIFIED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
]);
export type F05StateStatus = z.infer<typeof F05StateStatusSchema>;

export const F05StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F05StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F05StateRecord = z.infer<typeof F05StateRecordSchema>;

export const AuditChainEntrySchema = z.object({
  sequence: z.number().int().positive(),
  tenantId: z.string().min(1),
  ruleSetId: z.string().min(1),
  previousHash: z.string().regex(/^[a-f0-9]{64}$/),
  payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
  entryHash: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  algorithm: z.literal(F05_AUDIT_SIGNATURE_ALGORITHM),
  keyId: z.string().min(1),
  timestampIso: z.string().min(10),
});
export type AuditChainEntry = z.infer<typeof AuditChainEntrySchema>;

export const DagEvaluationOutcomeSchema = z.object({
  topologicalOrder: z.array(z.string()),
  matchedRuleIds: z.array(z.string()),
  nextQuestionId: z.string().nullable(),
  resolvedHiddenFields: z.record(z.string(), PrimitiveValueSchema),
  scrubbedKeys: z.array(z.string()),
  maskedKeys: z.array(z.string()),
  injectedKeys: z.array(z.string()),
  evaluationDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type DagEvaluationOutcome = z.infer<typeof DagEvaluationOutcomeSchema>;

export const F05CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F05_CLOUDEVENT_TYPE),
  source: z.literal(F05_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F05_FEATURE_ID),
    contractVersion: z.literal(F05_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    ruleSetId: z.string().min(1),
    surveyId: z.string().min(1),
    nextQuestionId: z.string().nullable(),
    matchedRuleCount: z.number().int().nonnegative(),
    evaluationDigest: z.string().regex(/^[a-f0-9]{64}$/),
    auditEntryHash: z.string().regex(/^[a-f0-9]{64}$/),
    degradedFallback: z.boolean(),
    correlationId: z.string().min(1),
  }),
});
export type F05CloudEvent = z.infer<typeof F05CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F05_FEATURE_ID;
    readonly contractVersion: typeof F05_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F05HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F05_FEATURE_ID;
  readonly contractVersion: typeof F05_CONTRACT_VERSION;
  readonly entityName: typeof F05_ENTITY_NAME;
  readonly cloudEventType: typeof F05_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F05_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly poolCircuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly slaBudgetsMs: {
    readonly verificationCachedP99: number;
    readonly verificationColdP99: number;
    readonly ses2Fallback: number;
  };
  readonly readCacheTtlMs: number;
}

// Pure FIPS 180-4 SHA-256 (runtime-portable and immune to mocked node:crypto in unit tests)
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

const TEXT_ENCODER = new TextEncoder();
const SHA256_W = new Int32Array(64);
const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

export function sha256Bytes(input: Uint8Array): Uint8Array {
  const len = input.byteLength;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(input, 0);
  padded[len] = 0x80;
  const bitLen = len * 8;
  const high = Math.floor(bitLen / 0x100000000);
  padded[paddedLen - 8] = (high >>> 24) & 0xff;
  padded[paddedLen - 7] = (high >>> 16) & 0xff;
  padded[paddedLen - 6] = (high >>> 8) & 0xff;
  padded[paddedLen - 5] = high & 0xff;
  padded[paddedLen - 4] = (bitLen >>> 24) & 0xff;
  padded[paddedLen - 3] = (bitLen >>> 16) & 0xff;
  padded[paddedLen - 2] = (bitLen >>> 8) & 0xff;
  padded[paddedLen - 1] = bitLen & 0xff;

  let h0 = 0x6a09e667 | 0;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372 | 0;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f | 0;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab | 0;
  let h7 = 0x5be0cd19 | 0;
  const w = SHA256_W;
  const k = SHA256_K;

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + (i << 2);
      w[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3];
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const w2 = w[i - 2];
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let hh = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + ch + k[i] + w[i]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) | 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + hh) | 0;
  }

  const digest = new Uint8Array(32);
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i += 1) {
    const val = words[i];
    const j = i << 2;
    digest[j] = (val >>> 24) & 0xff;
    digest[j + 1] = (val >>> 16) & 0xff;
    digest[j + 2] = (val >>> 8) & 0xff;
    digest[j + 3] = val & 0xff;
  }
  return digest;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += HEX_TABLE[bytes[i]];
  }
  return out;
}

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? TEXT_ENCODER.encode(input) : input;
  return bytesToHex(sha256Bytes(bytes));
}

export function hmacSha256Hex(secret: string | Uint8Array, message: string | Uint8Array): string {
  const blockSize = 64;
  const rawKey = typeof secret === "string" ? TEXT_ENCODER.encode(secret) : secret;
  const normalizedKey = rawKey.byteLength > blockSize ? sha256Bytes(rawKey) : rawKey;
  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(normalizedKey, 0);

  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i += 1) {
    oKeyPad[i] = keyBlock[i] ^ 0x5c;
    iKeyPad[i] = keyBlock[i] ^ 0x36;
  }

  const msgBytes = typeof message === "string" ? TEXT_ENCODER.encode(message) : message;
  const inner = new Uint8Array(blockSize + msgBytes.byteLength);
  inner.set(iKeyPad, 0);
  inner.set(msgBytes, blockSize);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(blockSize + 32);
  outer.set(oKeyPad, 0);
  outer.set(innerHash, blockSize);
  return bytesToHex(sha256Bytes(outer));
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonStringify(v)}`).join(",")}}`;
}

export function computeAuditChecksum(params: {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F05StateStatus;
  readonly payload_json: string;
}): string {
  return sha256Hex(
    canonicalJsonStringify({
      id: params.id,
      tenant_id: params.tenant_id,
      idempotency_key: params.idempotency_key,
      status: params.status,
      payload_json: params.payload_json,
    })
  );
}

export function createAuditChainEntry(params: {
  readonly sequence: number;
  readonly tenantId: string;
  readonly ruleSetId: string;
  readonly previousHash: string;
  readonly payloadDigest: string;
  readonly keyId: string;
  readonly signingSecret: string;
  readonly timestampIso: string;
}): AuditChainEntry {
  const canonicalBody = canonicalJsonStringify({
    sequence: params.sequence,
    tenantId: params.tenantId,
    ruleSetId: params.ruleSetId,
    previousHash: params.previousHash,
    payloadDigest: params.payloadDigest,
    keyId: params.keyId,
    timestampIso: params.timestampIso,
  });
  const entryHash = sha256Hex(canonicalBody);
  const signature = hmacSha256Hex(params.signingSecret, `${F05_AUDIT_SIGNATURE_ALGORITHM}:${entryHash}`);
  return {
    sequence: params.sequence,
    tenantId: params.tenantId,
    ruleSetId: params.ruleSetId,
    previousHash: params.previousHash,
    payloadDigest: params.payloadDigest,
    entryHash,
    signature,
    algorithm: F05_AUDIT_SIGNATURE_ALGORITHM,
    keyId: params.keyId,
    timestampIso: params.timestampIso,
  };
}

export interface AuditChainVerificationResult {
  readonly valid: boolean;
  readonly verifiedCount: number;
  readonly headHash: string;
  readonly brokenIndex?: number;
  readonly reason?: string;
}

export function verifyAuditChain(
  entries: readonly AuditChainEntry[],
  signingSecret: string
): AuditChainVerificationResult {
  let expectedPrevious = F05_GENESIS_AUDIT_HASH;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.sequence !== i + 1) {
      return {
        valid: false,
        verifiedCount: i,
        headHash: expectedPrevious,
        brokenIndex: i,
        reason: "sequence_gap",
      };
    }
    if (entry.previousHash !== expectedPrevious) {
      return {
        valid: false,
        verifiedCount: i,
        headHash: expectedPrevious,
        brokenIndex: i,
        reason: "previous_hash_mismatch",
      };
    }
    const recomputed = createAuditChainEntry({
      sequence: entry.sequence,
      tenantId: entry.tenantId,
      ruleSetId: entry.ruleSetId,
      previousHash: entry.previousHash,
      payloadDigest: entry.payloadDigest,
      keyId: entry.keyId,
      signingSecret,
      timestampIso: entry.timestampIso,
    });
    if (recomputed.entryHash !== entry.entryHash) {
      return {
        valid: false,
        verifiedCount: i,
        headHash: expectedPrevious,
        brokenIndex: i,
        reason: "entry_hash_mismatch",
      };
    }
    if (recomputed.signature !== entry.signature) {
      return {
        valid: false,
        verifiedCount: i,
        headHash: expectedPrevious,
        brokenIndex: i,
        reason: "signature_mismatch",
      };
    }
    expectedPrevious = entry.entryHash;
  }
  return { valid: true, verifiedCount: entries.length, headHash: expectedPrevious };
}

export function assertValidOpenMlsContext(openMls: OpenMlsContext | undefined): void {
  if (!openMls) {
    return;
  }
  const allowed: readonly string[] = ALLOWED_OPENMLS_CIPHERSUITES;
  if (!allowed.includes(openMls.ciphersuite)) {
    throw new OpenMlsDowngradeError(openMls.ciphersuite);
  }
}

export function validateAndToposortRuleDag(
  rules: readonly BranchingRuleNode[]
): readonly BranchingRuleNode[] {
  const nodeMap = new Map<string, BranchingRuleNode>();
  for (const rule of rules) {
    if (nodeMap.has(rule.nodeId)) {
      throw new DagBoundaryViolationError(`Duplicate DAG nodeId "${rule.nodeId}"`);
    }
    nodeMap.set(rule.nodeId, rule);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const rule of rules) {
    inDegree.set(rule.nodeId, rule.dependsOn.length);
    for (const dep of rule.dependsOn) {
      if (!nodeMap.has(dep)) {
        throw new DagBoundaryViolationError(`Rule "${rule.nodeId}" references unknown dependency "${dep}"`);
      }
      const list = dependents.get(dep) ?? [];
      list.push(rule.nodeId);
      dependents.set(dep, list);
    }
  }

  const compareNodes = (aId: string, bId: string): number => {
    const aNode = nodeMap.get(aId);
    const bNode = nodeMap.get(bId);
    const pDiff = (aNode?.priority ?? 100) - (bNode?.priority ?? 100);
    if (pDiff !== 0) {
      return pDiff;
    }
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  };

  let ready = rules
    .filter((r) => (inDegree.get(r.nodeId) ?? 0) === 0)
    .map((r) => r.nodeId)
    .toSorted(compareNodes);

  const ordered: BranchingRuleNode[] = [];
  while (ready.length > 0) {
    const currentId = ready[0];
    ready = ready.slice(1);
    const currentNode = nodeMap.get(currentId);
    if (currentNode) {
      ordered.push(currentNode);
    }
    const children = dependents.get(currentId) ?? [];
    let added = false;
    for (const childId of children) {
      const nextDegree = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, nextDegree);
      if (nextDegree === 0) {
        ready.push(childId);
        added = true;
      }
    }
    if (added) {
      ready = ready.toSorted(compareNodes);
    }
  }

  if (ordered.length !== rules.length) {
    const remaining = rules
      .filter((r) => (inDegree.get(r.nodeId) ?? 0) > 0)
      .map((r) => r.nodeId)
      .toSorted();
    throw new DagCycleError(remaining);
  }

  return ordered;
}

function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 128) {
    return false;
  }
  // Reject obvious nested quantifiers to prevent ReDoS
  if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) {
    return false;
  }
  return true;
}

function compareNumeric(
  actual: PrimitiveValue | undefined,
  expected: PrimitiveValue | PrimitiveValue[] | undefined,
  op: "gt" | "gte" | "lt" | "lte"
): boolean {
  if (typeof actual !== "number" || typeof expected !== "number") {
    return false;
  }
  if (op === "gt") {
    return actual > expected;
  }
  if (op === "gte") {
    return actual >= expected;
  }
  if (op === "lt") {
    return actual < expected;
  }
  return actual <= expected;
}

function evaluateStringOrCollectionPredicate(
  actual: PrimitiveValue | undefined,
  expected: PrimitiveValue | PrimitiveValue[] | undefined,
  operator: "contains" | "in" | "regex"
): boolean {
  if (operator === "contains") {
    return typeof actual === "string" && typeof expected === "string" && actual.includes(expected);
  }
  if (operator === "in") {
    return Array.isArray(expected) && actual !== undefined && expected.includes(actual);
  }
  if (typeof actual !== "string" || typeof expected !== "string" || !isSafeRegexPattern(expected)) {
    return false;
  }
  try {
    return new RegExp(expected).test(actual);
  } catch {
    return false;
  }
}

export function evaluatePredicate(
  predicate: ConditionPredicate,
  context: Readonly<Record<string, PrimitiveValue>>
): boolean {
  const actual = context[predicate.field];
  const expected = predicate.value;

  if (predicate.operator === "exists") {
    const present = actual !== undefined && actual !== null && actual !== "";
    return expected === false ? !present : present;
  }
  if (predicate.operator === "eq") {
    return actual === expected;
  }
  if (predicate.operator === "neq") {
    return actual !== expected;
  }
  if (
    predicate.operator === "gt" ||
    predicate.operator === "gte" ||
    predicate.operator === "lt" ||
    predicate.operator === "lte"
  ) {
    return compareNumeric(actual, expected, predicate.operator);
  }
  return evaluateStringOrCollectionPredicate(actual, expected, predicate.operator);
}

export function evaluateRulePredicates(
  rule: BranchingRuleNode,
  context: Readonly<Record<string, PrimitiveValue>>
): boolean {
  if (rule.predicates.length === 0) {
    return true;
  }
  if (rule.matchMode === "any") {
    return rule.predicates.some((predicate) => evaluatePredicate(predicate, context));
  }
  return rule.predicates.every((predicate) => evaluatePredicate(predicate, context));
}

function sanitizeInitialHiddenFields(
  incoming: Readonly<Record<string, PrimitiveValue>>,
  policy: HiddenFieldPolicy
): {
  readonly fields: Record<string, PrimitiveValue>;
  readonly scrubbedKeys: Set<string>;
} {
  const allowSet = new Set(policy.allowedKeys);
  const denySet = new Set(policy.denyKeys);
  const fields: Record<string, PrimitiveValue> = {};
  const scrubbedKeys = new Set<string>();

  for (const [key, value] of Object.entries(incoming).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const isDenied = denySet.has(key);
    const isDisallowed = allowSet.size > 0 && !allowSet.has(key);
    if (isDenied || isDisallowed) {
      scrubbedKeys.add(key);
      continue;
    }
    fields[key] = value;
  }
  return { fields, scrubbedKeys };
}

function applySingleHiddenFieldAction(params: {
  readonly action: HiddenFieldAction;
  readonly policy: HiddenFieldPolicy;
  readonly ruleFailClosed: boolean;
  readonly allowSet: ReadonlySet<string>;
  readonly denySet: ReadonlySet<string>;
  readonly fields: Record<string, PrimitiveValue>;
  readonly scrubbedKeys: Set<string>;
  readonly maskedKeys: Set<string>;
  readonly injectedKeys: Set<string>;
}): void {
  const {
    action,
    policy,
    ruleFailClosed,
    allowSet,
    denySet,
    fields,
    scrubbedKeys,
    maskedKeys,
    injectedKeys,
  } = params;

  if (action.mode === "scrub") {
    delete fields[action.key];
    scrubbedKeys.add(action.key);
    return;
  }

  if (action.mode === "mask") {
    const existing = fields[action.key];
    const sourceVal =
      existing !== undefined && existing !== null ? String(existing) : String(action.value ?? "");
    fields[action.key] = `masked_${sha256Hex(sourceVal).slice(0, 12)}`;
    maskedKeys.add(action.key);
    return;
  }

  // mode === "inject"
  if (denySet.has(action.key)) {
    if (policy.strictBoundaryEnforcement && ruleFailClosed) {
      throw new FailClosedBoundaryError(action.key, "key is explicitly listed in denyKeys");
    }
    delete fields[action.key];
    scrubbedKeys.add(action.key);
    return;
  }

  if (allowSet.size > 0 && !allowSet.has(action.key)) {
    if (policy.strictBoundaryEnforcement && ruleFailClosed) {
      throw new FailClosedBoundaryError(action.key, "key is outside policy allowedKeys");
    }
    scrubbedKeys.add(action.key);
    return;
  }

  if (
    policy.scrubPiiOnExternalRoute &&
    (action.classification === "pii" || action.classification === "restricted")
  ) {
    delete fields[action.key];
    scrubbedKeys.add(action.key);
    return;
  }

  fields[action.key] = action.value ?? null;
  injectedKeys.add(action.key);
}

export function evaluateConditionalDag(request: ConditionalEvaluationRequest): DagEvaluationOutcome {
  const orderedRules = validateAndToposortRuleDag(request.rules);
  const policy: HiddenFieldPolicy = request.hiddenFieldPolicy ?? {
    allowedKeys: [],
    denyKeys: [],
    scrubPiiOnExternalRoute: true,
    strictBoundaryEnforcement: true,
  };

  const allowSet = new Set(policy.allowedKeys);
  const denySet = new Set(policy.denyKeys);
  const { fields: hiddenFields, scrubbedKeys } = sanitizeInitialHiddenFields(
    request.incomingHiddenFields,
    policy
  );
  const maskedKeys = new Set<string>();
  const injectedKeys = new Set<string>();
  const matchedRuleIds: string[] = [];
  let nextQuestionId: string | null = null;

  for (const rule of orderedRules) {
    const evalContext: Record<string, PrimitiveValue> = {
      ...request.answers,
      ...hiddenFields,
      __currentNodeId: request.currentNodeId,
    };

    if (!evaluateRulePredicates(rule, evalContext)) {
      continue;
    }

    matchedRuleIds.push(rule.nodeId);
    if (nextQuestionId === null && rule.targetQuestionId !== null) {
      nextQuestionId = rule.targetQuestionId;
    }

    for (const action of rule.hiddenFieldActions) {
      applySingleHiddenFieldAction({
        action,
        policy,
        ruleFailClosed: rule.failClosed,
        allowSet,
        denySet,
        fields: hiddenFields,
        scrubbedKeys,
        maskedKeys,
        injectedKeys,
      });
    }
  }

  const sortedHiddenFields: Record<string, PrimitiveValue> = {};
  for (const key of Object.keys(hiddenFields).toSorted()) {
    sortedHiddenFields[key] = hiddenFields[key];
  }

  const topologicalOrder = orderedRules.map((r) => r.nodeId);
  const scrubbedList = [...scrubbedKeys].toSorted();
  const maskedList = [...maskedKeys].toSorted();
  const injectedList = [...injectedKeys].toSorted();

  const evaluationDigest = sha256Hex(
    canonicalJsonStringify({
      ruleSetId: request.ruleSetId,
      surveyId: request.surveyId,
      currentNodeId: request.currentNodeId,
      topologicalOrder,
      matchedRuleIds,
      nextQuestionId,
      resolvedHiddenFields: sortedHiddenFields,
      scrubbedKeys: scrubbedList,
      maskedKeys: maskedList,
      injectedKeys: injectedList,
    })
  );

  return {
    topologicalOrder,
    matchedRuleIds,
    nextQuestionId,
    resolvedHiddenFields: sortedHiddenFields,
    scrubbedKeys: scrubbedList,
    maskedKeys: maskedList,
    injectedKeys: injectedList,
    evaluationDigest,
  };
}
