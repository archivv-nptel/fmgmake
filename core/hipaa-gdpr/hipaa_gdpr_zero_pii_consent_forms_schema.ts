import { z } from "zod";

export const F07_FEATURE_ID = "R22-F07" as const;
export const F07_CONTRACT_VERSION = "2.0.0" as const;
export const F07_ENTITY_NAME = "fmgmake_core_f07_state_f07" as const;
export const F07_CLOUDEVENT_TYPE = "com.meridian.r22.hipaa_gdpr_zero_pii_consent_forms.v1" as const;
export const F07_CLOUDEVENT_SOURCE = "/fmgmake/core/hipaa-gdpr/hipaa-gdpr-zero-pii-consent-forms" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F07_REUSE_ENTITY = "R22-E001" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F07_DISPATCH_LAG_BUDGET_MS = 1_500;
export const F07_FALLBACK_BUDGET_MS = 500;
export const F07_SUSTAINED_TRIGGERS_PER_MIN_TARGET = 10_000;
export const F07_MAX_TRIGGERS_PER_BATCH = 500;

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

export class ZeroPiiViolationError extends Error {
  public readonly code = "ZERO_PII_POLICY_VIOLATION" as const;
  public readonly detectedKinds: readonly string[];

  constructor(detectedKinds: readonly string[]) {
    super(`Raw PII detected in Zero-PII consent payload: ${detectedKinds.join(", ")}`);
    this.name = "ZeroPiiViolationError";
    this.detectedKinds = detectedKinds;
  }
}

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const ComplianceRegimeSchema = z.enum(["HIPAA", "GDPR", "HIPAA_AND_GDPR"]);
export type ComplianceRegime = z.infer<typeof ComplianceRegimeSchema>;

export const ConsentTriggerItemSchema = z.object({
  triggerId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  subjectPseudonym: z
    .string()
    .min(4)
    .max(128)
    .regex(/^[a-zA-Z0-9_.:-]+$/),
  consentPurpose: z.string().min(2).max(128),
  granted: z.boolean(),
  jurisdiction: z.string().min(2).max(16),
  scheduledAtMs: z.number().int().nonnegative().optional(),
  targetId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  webhookUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), { message: "Webhook target URL must use HTTPS" })
    .optional(),
  metadata: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
});
export type ConsentTriggerItem = z.infer<typeof ConsentTriggerItemSchema>;

export const ConsentFormDispatchRequestSchema = z.object({
  schemaVersion: z.literal(F07_CONTRACT_VERSION),
  formId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  regime: ComplianceRegimeSchema,
  retentionDays: z.number().int().min(1).max(3650).optional().default(365),
  strictZeroPiiReject: z.boolean().optional().default(true),
  maxRetries: z.number().int().min(0).max(5).optional().default(2),
  triggers: z.array(ConsentTriggerItemSchema).min(1).max(F07_MAX_TRIGGERS_PER_BATCH),
  openMls: OpenMlsContextSchema.optional(),
});
export type ConsentFormDispatchRequest = z.infer<typeof ConsentFormDispatchRequestSchema>;

export const F07StateStatusSchema = z.enum([
  "PENDING",
  "ENQUEUED",
  "DISPATCHED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
]);
export type F07StateStatus = z.infer<typeof F07StateStatusSchema>;

export const F07StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F07StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F07StateRecord = z.infer<typeof F07StateRecordSchema>;

export const TriggerDeliveryReceiptSchema = z.object({
  triggerId: z.string().min(1),
  targetId: z.string().min(1),
  consentToken: z.string().regex(/^consent_tok_[a-f0-9]{24}$/),
  deliveryStatus: z.enum(["DELIVERED", "QUEUED_FALLBACK", "DEDUPED"]),
  attempts: z.number().int().nonnegative(),
  backoffAppliedMs: z.number().int().nonnegative(),
  dispatchLagMs: z.number().nonnegative(),
  circuitState: z.enum(["CLOSED", "OPEN", "HALF_OPEN"]),
  zeroPiiVerified: z.boolean(),
});
export type TriggerDeliveryReceipt = z.infer<typeof TriggerDeliveryReceiptSchema>;

export const F07CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F07_CLOUDEVENT_TYPE),
  source: z.literal(F07_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F07_FEATURE_ID),
    contractVersion: z.literal(F07_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    formId: z.string().min(1),
    regime: ComplianceRegimeSchema,
    triggerCount: z.number().int().positive(),
    deliveredCount: z.number().int().nonnegative(),
    queuedFallbackCount: z.number().int().nonnegative(),
    dedupedCount: z.number().int().nonnegative(),
    degradedFallback: z.boolean(),
    correlationId: z.string().min(1),
  }),
});
export type F07CloudEvent = z.infer<typeof F07CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F07_FEATURE_ID;
    readonly contractVersion: typeof F07_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F07HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F07_FEATURE_ID;
  readonly contractVersion: typeof F07_CONTRACT_VERSION;
  readonly entityName: typeof F07_ENTITY_NAME;
  readonly cloudEventType: typeof F07_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F07_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly openTargetCircuits: number;
  readonly slaBudgets: {
    readonly sustainedTriggersPerMin: number;
    readonly dispatchLagMs: number;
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

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? TEXT_ENCODER.encode(input) : input;
  const digest = sha256Bytes(bytes);
  let out = "";
  for (let i = 0; i < 32; i += 1) {
    out += HEX_TABLE[digest[i]];
  }
  return out;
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
  readonly status: F07StateStatus;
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

const PII_PATTERNS: readonly { readonly kind: string; readonly regex: RegExp }[] = [
  { kind: "email", regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/ },
  { kind: "ssn", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  { kind: "phone", regex: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/ },
  { kind: "ipv4", regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
];

export function detectPiiKinds(input: string): readonly string[] {
  const found: string[] = [];
  for (const rule of PII_PATTERNS) {
    if (rule.regex.test(input)) {
      found.push(rule.kind);
    }
  }
  return found;
}

export function assertZeroPiiTrigger(trigger: ConsentTriggerItem): void {
  const candidates = [trigger.consentPurpose, ...Object.values(trigger.metadata ?? {})];
  const detected = new Set<string>();
  for (const text of candidates) {
    for (const kind of detectPiiKinds(text)) {
      detected.add(kind);
    }
  }
  if (detected.size > 0) {
    throw new ZeroPiiViolationError([...detected].toSorted());
  }
}

export function deriveZeroPiiConsentToken(params: {
  readonly tenantId: string;
  readonly formId: string;
  readonly subjectPseudonym: string;
  readonly regime: ComplianceRegime;
}): string {
  const hash = sha256Hex(`${params.tenantId}:${params.formId}:${params.regime}:${params.subjectPseudonym}`);
  return `consent_tok_${hash.slice(0, 24)}`;
}

export function computeExponentialJitterDelayMs(params: {
  readonly attempt: number;
  readonly seedKey: string;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}): number {
  const base = params.baseDelayMs ?? 10;
  const cap = params.maxDelayMs ?? 200;
  const exp = Math.min(cap, base * 2 ** Math.max(0, params.attempt));
  const hashInt = Number.parseInt(sha256Hex(`${params.seedKey}:${params.attempt}`).slice(0, 8), 16);
  const jitterFactor = (hashInt % 1000) / 1000;
  return Math.max(1, Math.round(exp * (0.5 + 0.5 * jitterFactor)));
}
