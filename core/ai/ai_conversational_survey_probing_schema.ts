import { z } from "zod";

export const F03_FEATURE_ID = "R22-F03" as const;
export const F03_CONTRACT_VERSION = "2.0.0" as const;
export const F03_ENTITY_NAME = "fmgmake_core_f03_state_f03" as const;
export const F03_CLOUDEVENT_TYPE = "com.meridian.r22.ai_conversational_survey_probing.v1" as const;
export const F03_CLOUDEVENT_SOURCE = "/fmgmake/core/ai/ai-conversational-survey-probing" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F03_REUSE_ENTITY = "R22-E003" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F03_PROPAGATION_P95_BUDGET_MS = 45;
export const F03_RECONNECT_CATCHUP_BUDGET_MS = 250;
export const F03_FALLBACK_BUDGET_MS = 500;
export const F03_MAX_DELTAS_PER_BATCH = 512;
export const F03_MAX_PROBES = 5;

export const ALLOWED_OPENMLS_CIPHERSUITES = [
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
] as const;

export const WS_FRAME_MAGIC = new Uint8Array([0x46, 0x30, 0x33, 0x01]); // "F03\x01"
export const WS_FRAME_HEADER_BYTES = 17; // 4 magic + 1 type + 4 seq + 4 lamport + 4 payloadLen
export const WS_FRAME_TRAILER_BYTES = 32; // SHA-256 digest

export const WS_FRAME_TYPE_CODE = {
  DELTA: 1,
  SNAPSHOT: 2,
  CATCHUP_ACK: 3,
  HEARTBEAT: 4,
} as const;

export type WsFrameType = keyof typeof WS_FRAME_TYPE_CODE;

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OPENMLS_DOWNGRADE_REJECTED" as const;
  public readonly receivedSuite: string;

  constructor(receivedSuite: string, message?: string) {
    super(message ?? `Rejected disallowed or downgraded OpenMLS ciphersuite: ${receivedSuite}`);
    this.name = "OpenMlsDowngradeError";
    this.receivedSuite = receivedSuite;
  }
}

export class BinaryFrameIntegrityError extends Error {
  public readonly code = "WS_BINARY_FRAME_CORRUPT" as const;

  constructor(message: string) {
    super(message);
    this.name = "BinaryFrameIntegrityError";
  }
}

export const VectorClockSchema = z.record(z.string().min(1).max(64), z.number().int().nonnegative());
export type VectorClock = z.infer<typeof VectorClockSchema>;

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const ProbingDeltaOperationSchema = z.object({
  opId: z.string().min(1).max(128),
  nodeId: z.string().min(1).max(64),
  lamportClock: z.number().int().nonnegative(),
  vectorClock: VectorClockSchema,
  fieldPath: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_.-]+$/),
  value: z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]),
  deleted: z.boolean().optional().default(false),
  timestampIso: z.string().min(10).max(64).optional(),
});
export type ProbingDeltaOperation = z.infer<typeof ProbingDeltaOperationSchema>;

export const ProbingSyncRequestSchema = z.object({
  schemaVersion: z.literal(F03_CONTRACT_VERSION),
  sessionId: z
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
  respondentPrompt: z.string().min(1).max(4096),
  locale: z.string().min(2).max(16).optional().default("en-US"),
  maxProbes: z.number().int().min(1).max(F03_MAX_PROBES).optional().default(2),
  sinceLamportClock: z.number().int().nonnegative().optional(),
  deltas: z.array(ProbingDeltaOperationSchema).min(1).max(F03_MAX_DELTAS_PER_BATCH),
  openMls: OpenMlsContextSchema.optional(),
  streamMode: z.enum(["json", "ndjson", "sse", "ws_binary"]).optional().default("json"),
});
export type ProbingSyncRequest = z.infer<typeof ProbingSyncRequestSchema>;

export const F03StateStatusSchema = z.enum([
  "PENDING",
  "RECONCILING",
  "COMPACTED",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
]);
export type F03StateStatus = z.infer<typeof F03StateStatusSchema>;

export const F03StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F03StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F03StateRecord = z.infer<typeof F03StateRecordSchema>;

export const GeneratedProbeSchema = z.object({
  probeId: z.string().min(1),
  question: z.string().min(1),
  rationale: z.string().min(1),
  targetFieldPath: z.string().min(1),
  confidence: z.number().min(0).max(1),
  source: z.enum(["ai_engine", "ses2_deterministic_fallback"]),
});
export type GeneratedProbe = z.infer<typeof GeneratedProbeSchema>;

export const CompactedSnapshotSchema = z.object({
  sessionId: z.string().min(1),
  surveyId: z.string().min(1),
  tenantId: z.string().min(1),
  lamportClock: z.number().int().nonnegative(),
  vectorClock: VectorClockSchema,
  compactionWatermark: z.number().int().nonnegative(),
  appliedOpCount: z.number().int().nonnegative(),
  fields: z.record(
    z.string(),
    z.object({
      value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
      deleted: z.boolean(),
      lamportClock: z.number().int().nonnegative(),
      nodeId: z.string(),
      opId: z.string(),
    })
  ),
  snapshotChecksum: z.string().regex(/^[a-f0-9]{64}$/),
});
export type CompactedSnapshot = z.infer<typeof CompactedSnapshotSchema>;

export const F03CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F03_CLOUDEVENT_TYPE),
  source: z.literal(F03_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F03_FEATURE_ID),
    contractVersion: z.literal(F03_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    sessionId: z.string().min(1),
    surveyId: z.string().min(1),
    lamportClock: z.number().int().nonnegative(),
    snapshotChecksum: z.string().regex(/^[a-f0-9]{64}$/),
    probeCount: z.number().int().nonnegative(),
    degradedFallback: z.boolean(),
    correlationId: z.string().min(1),
  }),
});
export type F03CloudEvent = z.infer<typeof F03CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F03_FEATURE_ID;
    readonly contractVersion: typeof F03_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F03HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F03_FEATURE_ID;
  readonly contractVersion: typeof F03_CONTRACT_VERSION;
  readonly entityName: typeof F03_ENTITY_NAME;
  readonly cloudEventType: typeof F03_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F03_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly poolCircuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly slaBudgetsMs: {
    readonly propagationP95: number;
    readonly reconnectCatchUp: number;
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
  readonly status: F03StateStatus;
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

export function mergeVectorClocks(a: VectorClock, b: VectorClock): VectorClock {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const merged: Record<string, number> = {};
  for (const key of [...keys].toSorted()) {
    merged[key] = Math.max(a[key] ?? 0, b[key] ?? 0);
  }
  return merged;
}

export function compareVectorClocks(
  a: VectorClock,
  b: VectorClock
): "before" | "after" | "equal" | "concurrent" {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let aLess = false;
  let bLess = false;
  for (const key of keys) {
    const va = a[key] ?? 0;
    const vb = b[key] ?? 0;
    if (va < vb) {
      aLess = true;
    } else if (va > vb) {
      bLess = true;
    }
  }
  if (!aLess && !bLess) {
    return "equal";
  }
  if (aLess && !bLess) {
    return "before";
  }
  if (!aLess && bLess) {
    return "after";
  }
  return "concurrent";
}

export function nextLamportClock(localClock: number, remoteClock: number): number {
  return Math.max(localClock, remoteClock) + 1;
}

export function compareDeltaPrecedence(
  candidate: { readonly lamportClock: number; readonly nodeId: string; readonly opId: string },
  existing: { readonly lamportClock: number; readonly nodeId: string; readonly opId: string }
): number {
  if (candidate.lamportClock !== existing.lamportClock) {
    return candidate.lamportClock - existing.lamportClock;
  }
  if (candidate.nodeId !== existing.nodeId) {
    return candidate.nodeId < existing.nodeId ? -1 : 1;
  }
  if (candidate.opId !== existing.opId) {
    return candidate.opId < existing.opId ? -1 : 1;
  }
  return 0;
}

export interface DecodedWsBinaryFrame {
  readonly frameType: WsFrameType;
  readonly sequence: number;
  readonly lamportClock: number;
  readonly payload: Uint8Array;
  readonly checksumHex: string;
}

const CODE_TO_FRAME_TYPE: Readonly<Record<number, WsFrameType>> = {
  1: "DELTA",
  2: "SNAPSHOT",
  3: "CATCHUP_ACK",
  4: "HEARTBEAT",
};

export function encodeWsBinaryFrame(params: {
  readonly frameType: WsFrameType;
  readonly sequence: number;
  readonly lamportClock: number;
  readonly payload: Uint8Array;
}): Uint8Array {
  const totalLength = WS_FRAME_HEADER_BYTES + params.payload.byteLength + WS_FRAME_TRAILER_BYTES;
  const frame = new Uint8Array(totalLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

  frame.set(WS_FRAME_MAGIC, 0);
  view.setUint8(4, WS_FRAME_TYPE_CODE[params.frameType]);
  view.setUint32(5, params.sequence >>> 0, false);
  view.setUint32(9, params.lamportClock >>> 0, false);
  view.setUint32(13, params.payload.byteLength >>> 0, false);
  frame.set(params.payload, WS_FRAME_HEADER_BYTES);

  const bodySlice = frame.subarray(0, WS_FRAME_HEADER_BYTES + params.payload.byteLength);
  const digest = sha256Bytes(bodySlice);
  frame.set(digest, WS_FRAME_HEADER_BYTES + params.payload.byteLength);
  return frame;
}

export function decodeWsBinaryFrame(rawFrame: Uint8Array): DecodedWsBinaryFrame {
  if (rawFrame.byteLength < WS_FRAME_HEADER_BYTES + WS_FRAME_TRAILER_BYTES) {
    throw new BinaryFrameIntegrityError("WebSocket binary frame is truncated");
  }
  for (let i = 0; i < WS_FRAME_MAGIC.byteLength; i += 1) {
    if (rawFrame[i] !== WS_FRAME_MAGIC[i]) {
      throw new BinaryFrameIntegrityError("Invalid WebSocket binary frame magic header");
    }
  }
  const view = new DataView(rawFrame.buffer, rawFrame.byteOffset, rawFrame.byteLength);
  const frameTypeCode = view.getUint8(4);
  const frameType = CODE_TO_FRAME_TYPE[frameTypeCode];
  if (!frameType) {
    throw new BinaryFrameIntegrityError(`Unknown WebSocket binary frame type: ${frameTypeCode}`);
  }
  const sequence = view.getUint32(5, false);
  const lamportClock = view.getUint32(9, false);
  const payloadLength = view.getUint32(13, false);
  const expectedTotal = WS_FRAME_HEADER_BYTES + payloadLength + WS_FRAME_TRAILER_BYTES;
  if (rawFrame.byteLength !== expectedTotal) {
    throw new BinaryFrameIntegrityError(
      `Frame length mismatch: expected ${expectedTotal}, got ${rawFrame.byteLength}`
    );
  }

  const bodyEnd = WS_FRAME_HEADER_BYTES + payloadLength;
  const bodySlice = rawFrame.subarray(0, bodyEnd);
  const trailerSlice = rawFrame.subarray(bodyEnd);
  const expectedDigest = sha256Bytes(bodySlice);
  for (let i = 0; i < WS_FRAME_TRAILER_BYTES; i += 1) {
    if (trailerSlice[i] !== expectedDigest[i]) {
      throw new BinaryFrameIntegrityError("WebSocket binary frame SHA-256 checksum mismatch");
    }
  }

  const checksumHex = Array.from(trailerSlice, (b) => b.toString(16).padStart(2, "0")).join("");
  const payload = rawFrame.subarray(WS_FRAME_HEADER_BYTES, bodyEnd);
  return {
    frameType,
    sequence,
    lamportClock,
    payload,
    checksumHex,
  };
}
