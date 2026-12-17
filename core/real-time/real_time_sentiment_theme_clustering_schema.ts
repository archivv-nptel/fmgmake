import { z } from "zod";

export const F04_FEATURE_ID = "R22-F04" as const;
export const F04_CONTRACT_VERSION = "2.0.0" as const;
export const F04_ENTITY_NAME = "fmgmake_core_f04_state_f04" as const;
export const F04_CLOUDEVENT_TYPE = "com.meridian.r22.real_time_sentiment_theme_clustering.v1" as const;
export const F04_CLOUDEVENT_SOURCE = "/fmgmake/core/real-time/real-time-sentiment-theme-clustering" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F04_REUSE_ENTITY = "R22-E004" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F04_INFERENCE_P95_BUDGET_MS = 950;
export const F04_DETERMINISTIC_FALLBACK_BUDGET_MS = 35;
export const F04_SES2_FALLBACK_BUDGET_MS = 500;
export const F04_MAX_RESPONSES_PER_BATCH = 200;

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

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const SurveyResponseItemSchema = z.object({
  responseId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  text: z.string().min(1).max(4096),
  locale: z.string().min(2).max(16).optional().default("en-US"),
  submittedAtIso: z.string().min(10).max(64).optional(),
});
export type SurveyResponseItem = z.infer<typeof SurveyResponseItemSchema>;

export const WebhookCallbackSchema = z.object({
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://"), { message: "Webhook callback URL must use HTTPS" }),
  signingKeyId: z.string().min(1).max(64),
});
export type WebhookCallbackConfig = z.infer<typeof WebhookCallbackSchema>;

export const SentimentClusteringRequestSchema = z.object({
  schemaVersion: z.literal(F04_CONTRACT_VERSION),
  surveyId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  maxThemes: z.number().int().min(1).max(12).optional().default(5),
  minConfidence: z.number().min(0).max(1).optional().default(0.5),
  responses: z.array(SurveyResponseItemSchema).min(1).max(F04_MAX_RESPONSES_PER_BATCH),
  webhookCallback: WebhookCallbackSchema.optional(),
  openMls: OpenMlsContextSchema.optional(),
});
export type SentimentClusteringRequest = z.infer<typeof SentimentClusteringRequestSchema>;

export const SentimentPolaritySchema = z.enum(["positive", "neutral", "negative", "mixed"]);
export type SentimentPolarity = z.infer<typeof SentimentPolaritySchema>;

export const SourceSpanSchema = z.object({
  responseId: z.string().min(1),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  quotedText: z.string().min(1),
  verified: z.boolean(),
});
export type SourceSpan = z.infer<typeof SourceSpanSchema>;

export const ResponseSentimentScoreSchema = z.object({
  responseId: z.string().min(1),
  polarity: SentimentPolaritySchema,
  rawScore: z.number().min(-1).max(1),
  calibratedConfidence: z.number().min(0).max(1),
  matchedThemes: z.array(z.string().min(1)),
  spans: z.array(SourceSpanSchema),
});
export type ResponseSentimentScore = z.infer<typeof ResponseSentimentScoreSchema>;

export const ThemeClusterSchema = z.object({
  clusterId: z.string().min(1),
  theme: z.string().min(1),
  mentionCount: z.number().int().positive(),
  dominantPolarity: SentimentPolaritySchema,
  averageSentiment: z.number().min(-1).max(1),
  calibratedConfidence: z.number().min(0).max(1),
  groundedSpans: z.array(SourceSpanSchema).min(1),
});
export type ThemeCluster = z.infer<typeof ThemeClusterSchema>;

export const F04StateStatusSchema = z.enum([
  "PENDING",
  "SCORING",
  "CLUSTERED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
]);
export type F04StateStatus = z.infer<typeof F04StateStatusSchema>;

export const F04StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F04StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F04StateRecord = z.infer<typeof F04StateRecordSchema>;

export const F04CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F04_CLOUDEVENT_TYPE),
  source: z.literal(F04_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F04_FEATURE_ID),
    contractVersion: z.literal(F04_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    surveyId: z.string().min(1),
    responseCount: z.number().int().positive(),
    themeCount: z.number().int().nonnegative(),
    schemaComplianceRate: z.number().min(0).max(1),
    degradedFallback: z.boolean(),
    correlationId: z.string().min(1),
  }),
});
export type F04CloudEvent = z.infer<typeof F04CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F04_FEATURE_ID;
    readonly contractVersion: typeof F04_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F04HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F04_FEATURE_ID;
  readonly contractVersion: typeof F04_CONTRACT_VERSION;
  readonly entityName: typeof F04_ENTITY_NAME;
  readonly cloudEventType: typeof F04_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F04_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly poolCircuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly slaBudgetsMs: {
    readonly structuredInferenceP95: number;
    readonly deterministicFallback: number;
    readonly ses2Fallback: number;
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
  readonly status: F04StateStatus;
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

export function calibrateConfidence(rawConfidence: number, evidenceCount: number): number {
  const clamped = Math.max(0.05, Math.min(0.99, rawConfidence));
  const boost = Math.min(0.08, Math.log2(evidenceCount + 1) * 0.03);
  const calibrated = 1 / (1 + Math.exp(-(clamped * 3.2 - 1.1 + boost)));
  return Math.round(Math.max(0.05, Math.min(0.99, calibrated)) * 1000) / 1000;
}

export function verifySourceSpan(sourceText: string, span: SourceSpan): SourceSpan {
  const validBounds =
    span.startOffset >= 0 && span.endOffset > span.startOffset && span.endOffset <= sourceText.length;
  const exactMatch = validBounds && sourceText.slice(span.startOffset, span.endOffset) === span.quotedText;
  return { ...span, verified: exactMatch };
}
