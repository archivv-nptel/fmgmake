import { z } from "zod";

export const F08_FEATURE_ID = "R22-F08" as const;
export const F08_CONTRACT_VERSION = "2.0.0" as const;
export const F08_ENTITY_NAME = "fmgmake_core_f08_state_f08" as const;
export const F08_CLOUDEVENT_TYPE = "com.meridian.r22.webhook_r03_trigger_automation.v1" as const;
export const F08_CLOUDEVENT_SOURCE = "/fmgmake/core/webhook/webhook-r03-trigger-automation" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F08_REUSE_ENTITY = "R22-E002" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F08_ISOLATE_COLD_START_BUDGET_MS = 20;
export const F08_QUOTA_ENFORCEMENT_BUDGET_MS = 5;
export const F08_FALLBACK_BUDGET_MS = 500;
export const F08_MAX_TRIGGERS_PER_BATCH = 200;

export const ALLOWED_OPENMLS_CIPHERSUITES = [
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
] as const;

export const ALLOWED_ISOLATE_CAPABILITIES = [
  "net:webhook:https",
  "r03:trigger:emit",
  "crypto:hmac_sha256",
  "state:read_only",
] as const;
export type IsolateCapability = (typeof ALLOWED_ISOLATE_CAPABILITIES)[number];

export const SUPPORTED_ABI_VERSIONS = ["1.0.0", "2.0.0"] as const;
export type AbiVersion = (typeof SUPPORTED_ABI_VERSIONS)[number];

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OPENMLS_DOWNGRADE_REJECTED" as const;
  public readonly receivedSuite: string;

  constructor(receivedSuite: string, message?: string) {
    super(message ?? `Rejected disallowed or downgraded OpenMLS ciphersuite: ${receivedSuite}`);
    this.name = "OpenMlsDowngradeError";
    this.receivedSuite = receivedSuite;
  }
}

export class CapabilityViolationError extends Error {
  public readonly code = "ISOLATE_CAPABILITY_DENIED" as const;
  public readonly deniedCapabilities: readonly string[];

  constructor(deniedCapabilities: readonly string[]) {
    super(`Sandboxed isolate requested disallowed capabilities: ${deniedCapabilities.join(", ")}`);
    this.name = "CapabilityViolationError";
    this.deniedCapabilities = deniedCapabilities;
  }
}

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const IsolateQuotaSchema = z.object({
  maxCpuMs: z.number().min(1).max(250).optional().default(15),
  maxMemoryKb: z.number().int().min(128).max(65536).optional().default(4096),
});
export type IsolateQuota = z.infer<typeof IsolateQuotaSchema>;

export const WebhookR03TriggerItemSchema = z.object({
  triggerId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  pluginId: z
    .string()
    .min(2)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,127}$/),
  abiVersion: z.enum(SUPPORTED_ABI_VERSIONS).optional().default("2.0.0"),
  runtimeKind: z.enum(["v8-isolate", "wasm-abi", "microvm"]).optional().default("v8-isolate"),
  requestedCapabilities: z.array(z.string().min(2).max(64)).min(1).max(8),
  r03EventName: z
    .string()
    .min(2)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,127}$/),
  webhookUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), { message: "Webhook URL must use HTTPS" }),
  payload: z.record(z.string().min(1).max(64), z.union([z.string().max(1024), z.number(), z.boolean()])),
  simulatedCpuMs: z.number().min(0).max(500).optional().default(1),
  simulatedMemoryKb: z.number().int().min(64).max(131072).optional().default(512),
  simulatePluginCrash: z.boolean().optional().default(false),
});
export type WebhookR03TriggerItem = z.infer<typeof WebhookR03TriggerItemSchema>;

export const WebhookR03AutomationRequestSchema = z.object({
  schemaVersion: z.literal(F08_CONTRACT_VERSION),
  automationId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  quota: IsolateQuotaSchema.optional().default({ maxCpuMs: 15, maxMemoryKb: 4096 }),
  signingKeyId: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_.:-]+$/)
    .optional()
    .default("r03_hmac_v2"),
  triggers: z.array(WebhookR03TriggerItemSchema).min(1).max(F08_MAX_TRIGGERS_PER_BATCH),
  openMls: OpenMlsContextSchema.optional(),
});
export type WebhookR03AutomationRequest = z.infer<typeof WebhookR03AutomationRequestSchema>;

export const F08StateStatusSchema = z.enum([
  "PENDING",
  "SCHEDULED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "PARTIAL_ISOLATE_FAILURE",
  "FAILED",
]);
export type F08StateStatus = z.infer<typeof F08StateStatusSchema>;

export const F08StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F08StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F08StateRecord = z.infer<typeof F08StateRecordSchema>;

export const IsolateLifecycleHookSchema = z.enum([
  "init",
  "abi_lens",
  "transform",
  "sign",
  "emit",
  "dispose",
]);
export type IsolateLifecycleHook = z.infer<typeof IsolateLifecycleHookSchema>;

export const IsolateExecutionReceiptSchema = z.object({
  triggerId: z.string().min(1),
  pluginId: z.string().min(1),
  runtimeKind: z.enum(["v8-isolate", "wasm-abi", "microvm"]),
  sourceAbiVersion: z.enum(SUPPORTED_ABI_VERSIONS),
  projectedAbiVersion: z.literal(F08_CONTRACT_VERSION),
  executionStatus: z.enum(["DELIVERED", "QUEUED_FALLBACK", "QUOTA_EXCEEDED", "ISOLATE_CRASH_CONTAINED"]),
  lifecycleTrace: z.array(IsolateLifecycleHookSchema),
  coldStartMs: z.number().nonnegative(),
  quotaCheckMs: z.number().nonnegative(),
  executionMs: z.number().nonnegative(),
  hostProcessCrashed: z.literal(false),
  webhookSignature: z
    .string()
    .regex(/^sha256=[a-f0-9]{64}$/)
    .optional(),
  errorCode: z.string().optional(),
});
export type IsolateExecutionReceipt = z.infer<typeof IsolateExecutionReceiptSchema>;

export const F08CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F08_CLOUDEVENT_TYPE),
  source: z.literal(F08_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F08_FEATURE_ID),
    contractVersion: z.literal(F08_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    automationId: z.string().min(1),
    triggerCount: z.number().int().positive(),
    deliveredCount: z.number().int().nonnegative(),
    queuedFallbackCount: z.number().int().nonnegative(),
    quotaExceededCount: z.number().int().nonnegative(),
    containedCrashCount: z.number().int().nonnegative(),
    degradedFallback: z.boolean(),
    correlationId: z.string().min(1),
  }),
});
export type F08CloudEvent = z.infer<typeof F08CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F08_FEATURE_ID;
    readonly contractVersion: typeof F08_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F08HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F08_FEATURE_ID;
  readonly contractVersion: typeof F08_CONTRACT_VERSION;
  readonly entityName: typeof F08_ENTITY_NAME;
  readonly cloudEventType: typeof F08_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F08_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly slaBudgets: {
    readonly isolateColdStartMs: number;
    readonly quotaEnforcementMs: number;
    readonly ses2FallbackMs: number;
  };
  readonly readCacheTtlMs: number;
}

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

export function bytesToHex(bytes: Uint8Array): string {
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

export function hmacSha256Hex(key: string, message: string): string {
  const blockSize = 64;
  let keyBytes: Uint8Array = TEXT_ENCODER.encode(key);
  if (keyBytes.byteLength > blockSize) {
    keyBytes = sha256Bytes(keyBytes);
  }
  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(keyBytes, 0);

  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i += 1) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = TEXT_ENCODER.encode(message);
  const innerInput = new Uint8Array(blockSize + msgBytes.byteLength);
  innerInput.set(iKeyPad, 0);
  innerInput.set(msgBytes, blockSize);
  const innerHash = sha256Bytes(innerInput);

  const outerInput = new Uint8Array(blockSize + innerHash.byteLength);
  outerInput.set(oKeyPad, 0);
  outerInput.set(innerHash, blockSize);
  return bytesToHex(sha256Bytes(outerInput));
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
  readonly status: F08StateStatus;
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

export function assertValidOpenMlsContext(openMls: OpenMlsContext | undefined): void {
  if (!openMls) {
    return;
  }
  const allowed: readonly string[] = ALLOWED_OPENMLS_CIPHERSUITES;
  if (!allowed.includes(openMls.ciphersuite)) {
    throw new OpenMlsDowngradeError(openMls.ciphersuite);
  }
}

function matchAllowedCapability(cap: string): IsolateCapability | undefined {
  for (const allowed of ALLOWED_ISOLATE_CAPABILITIES) {
    if (allowed === cap) {
      return allowed;
    }
  }
  return undefined;
}

export function assertAllowedCapabilities(requested: readonly string[]): readonly IsolateCapability[] {
  const denied: string[] = [];
  const granted: IsolateCapability[] = [];

  for (const cap of requested) {
    const matched = matchAllowedCapability(cap);
    if (!matched) {
      denied.push(cap);
    } else {
      granted.push(matched);
    }
  }
  if (denied.length > 0) {
    throw new CapabilityViolationError(denied.toSorted());
  }
  return granted;
}

export interface ProjectedAbiPayloadV2 {
  readonly abiVersion: typeof F08_CONTRACT_VERSION;
  readonly upgradedFromAbi: AbiVersion;
  readonly r03EventName: string;
  readonly tenantId: string;
  readonly triggerId: string;
  readonly pluginId: string;
  readonly attributes: Readonly<Record<string, string | number | boolean>>;
}

export function projectThroughAbiLens(params: {
  readonly tenantId: string;
  readonly trigger: WebhookR03TriggerItem;
}): ProjectedAbiPayloadV2 {
  const normalizedAttributes: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(params.trigger.payload).toSorted(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    normalizedAttributes[k] = v;
  }
  if (params.trigger.abiVersion === "1.0.0") {
    normalizedAttributes["__abi_lens_migrated"] = true;
  }
  return {
    abiVersion: F08_CONTRACT_VERSION,
    upgradedFromAbi: params.trigger.abiVersion,
    r03EventName: params.trigger.r03EventName,
    tenantId: params.tenantId,
    triggerId: params.trigger.triggerId,
    pluginId: params.trigger.pluginId,
    attributes: normalizedAttributes,
  };
}
