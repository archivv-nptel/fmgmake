import { z } from "zod";

export const F06_FEATURE_ID = "R22-F06" as const;
export const F06_CONTRACT_VERSION = "2.0.0" as const;
export const F06_ENTITY_NAME = "fmgmake_core_f06_state_f06" as const;
export const F06_CLOUDEVENT_TYPE = "com.meridian.r22.amp_for_email_interactive_1_click_polls.v1" as const;
export const F06_CLOUDEVENT_SOURCE =
  "/fmgmake/core/amp-for-email/amp-for-email-interactive-1-click-polls" as const;
export const OWN19_CONTRACT_ID = "contracts.auth.rebac.grpc.v1+contracts.e2ee.openmls.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const F06_REUSE_ENTITY = "R22-E006" as const;

export const SES1_READ_CACHE_TTL_MS = 10_000;
export const F06_COMPLEX_QUERY_P95_BUDGET_MS = 120;
export const F06_FALLBACK_BUDGET_MS = 500;
export const F06_MEMORY_CEILING_MB = 512;
export const F06_MEMORY_CEILING_BYTES = F06_MEMORY_CEILING_MB * 1024 * 1024;
export const F06_MEMORY_SPILL_THRESHOLD_RATIO = 0.85;
export const F06_DEFAULT_RRF_K = 60;
export const F06_MAX_PAGE_LIMIT = 100;
export const F06_DEFAULT_PAGE_LIMIT = 25;
export const F06_MAX_SOURCES = 8;
export const F06_MAX_PREDICATES = 24;

export const ALLOWED_OPENMLS_CIPHERSUITES = [
  "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "MLS_256_DHKEMP384_AES256GCM_SHA384_P384",
  "MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519",
] as const;

export const FEDERATED_POLL_SOURCES = [
  "amp_email_votes",
  "formbricks_responses",
  "crm_contact_segments",
  "campaign_events",
] as const;

export type FederatedPollSourceName = (typeof FEDERATED_POLL_SOURCES)[number];

export class OpenMlsDowngradeError extends Error {
  public readonly code = "OPENMLS_DOWNGRADE_REJECTED" as const;
  public readonly receivedSuite: string;

  constructor(receivedSuite: string, message?: string) {
    super(message ?? `Rejected disallowed or downgraded OpenMLS ciphersuite: ${receivedSuite}`);
    this.name = "OpenMlsDowngradeError";
    this.receivedSuite = receivedSuite;
  }
}

export class InvalidCursorError extends Error {
  public readonly code = "INVALID_PAGINATION_CURSOR" as const;

  constructor(message: string) {
    super(message);
    this.name = "InvalidCursorError";
  }
}

export const OpenMlsContextSchema = z.object({
  groupId: z.string().min(4).max(128),
  epoch: z.number().int().nonnegative(),
  ciphersuite: z.string().min(4).max(128),
  keyPackageThumbprint: z.string().regex(/^[a-f0-9]{16,128}$/i),
});
export type OpenMlsContext = z.infer<typeof OpenMlsContextSchema>;

export const QueryPredicateSchema = z.object({
  field: z.enum([
    "poll_id",
    "option_id",
    "campaign_id",
    "channel",
    "verified_amp",
    "segment_id",
    "locale",
    "created_after_ms",
  ]),
  operator: z.enum(["eq", "in", "gte"]),
  value: z.union([
    z.string().min(1).max(256),
    z.number(),
    z.boolean(),
    z.array(z.string().min(1).max(128)).min(1).max(32),
  ]),
});
export type QueryPredicate = z.infer<typeof QueryPredicateSchema>;

export const AmpPollVoteEventSchema = z.object({
  voteId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  pollId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  optionId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  respondentHash: z.string().regex(/^[a-f0-9]{16,128}$/i),
  campaignId: z.string().min(1).max(128).optional().default("default_campaign"),
  segmentId: z.string().min(1).max(128).optional().default("general"),
  channel: z.enum(["amp_gmail", "amp_yahoo", "amp_mailru", "html_fallback"]).optional().default("amp_gmail"),
  verifiedAmp: z.boolean().optional().default(true),
  locale: z.string().min(2).max(16).optional().default("en-US"),
  submittedAtMs: z.number().int().nonnegative(),
  relevanceScore: z.number().min(0).max(100).optional().default(1),
});
export type AmpPollVoteEvent = z.infer<typeof AmpPollVoteEventSchema>;

export const AmpPollQueryRequestSchema = z.object({
  schemaVersion: z.literal(F06_CONTRACT_VERSION),
  pollId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
  queryText: z.string().min(1).max(1024),
  sources: z
    .array(z.enum(FEDERATED_POLL_SOURCES))
    .min(1)
    .max(F06_MAX_SOURCES)
    .optional()
    .default(["amp_email_votes", "formbricks_responses", "crm_contact_segments"]),
  predicates: z.array(QueryPredicateSchema).max(F06_MAX_PREDICATES).optional().default([]),
  rrfK: z.number().int().min(1).max(1000).optional().default(F06_DEFAULT_RRF_K),
  limit: z.number().int().min(1).max(F06_MAX_PAGE_LIMIT).optional().default(F06_DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(8).max(512).optional(),
  ingestVotes: z.array(AmpPollVoteEventSchema).max(200).optional().default([]),
  simulatedWorkingSetMb: z.number().min(0).max(2048).optional().default(0),
  openMls: OpenMlsContextSchema.optional(),
  streamMode: z.enum(["json", "ndjson", "sse"]).optional().default("json"),
});
export type AmpPollQueryRequest = z.infer<typeof AmpPollQueryRequestSchema>;

export const F06StateStatusSchema = z.enum([
  "PENDING",
  "PLANNING",
  "FEDERATING",
  "FUSING",
  "COMPLETED",
  "DEGRADED_FALLBACK",
  "FAILED",
]);
export type F06StateStatus = z.infer<typeof F06StateStatusSchema>;

export const F06StateRecordSchema = z.object({
  id: z.string().min(1).max(128),
  tenant_id: z.string().min(1).max(128),
  idempotency_key: z.string().min(1).max(256),
  status: F06StateStatusSchema,
  payload_json: z.string().min(2),
  audit_checksum: z.string().regex(/^[a-f0-9]{64}$/),
  created_at_ms: z.number().int().nonnegative(),
  updated_at_ms: z.number().int().nonnegative(),
});
export type F06StateRecord = z.infer<typeof F06StateRecordSchema>;

export interface PlannedSourceStep {
  readonly source: FederatedPollSourceName;
  readonly scanStrategy: "bitmap_prefilter_index" | "index_scan" | "full_scan";
  readonly pushedPredicates: readonly QueryPredicate[];
  readonly residualPredicates: readonly QueryPredicate[];
  readonly estimatedInputRows: number;
  readonly estimatedOutputRows: number;
  readonly estimatedCost: number;
  readonly weight: number;
}

export interface QueryExecutionPlan {
  readonly planId: string;
  readonly pollId: string;
  readonly totalEstimatedCost: number;
  readonly pushdownPredicateCount: number;
  readonly residualPredicateCount: number;
  readonly steps: readonly PlannedSourceStep[];
}

export interface MemoryCeilingTelemetry {
  readonly ceilingBytes: number;
  readonly spillThresholdBytes: number;
  readonly estimatedPeakBytes: number;
  readonly residentBytes: number;
  readonly spilledToDisk: boolean;
  readonly spillPartitionCount: number;
}

export interface FusedPollDocument {
  readonly docId: string;
  readonly pollId: string;
  readonly optionId: string;
  readonly campaignId: string;
  readonly segmentId: string;
  readonly channel: string;
  readonly verifiedAmp: boolean;
  readonly locale: string;
  readonly submittedAtMs: number;
  readonly rrfScore: number;
  readonly sourceRanks: Readonly<Record<string, number>>;
}

export interface CursorPayload {
  readonly offset: number;
  readonly limit: number;
  readonly queryChecksum: string;
  readonly lastDocId: string;
}

export const F06CloudEventSchema = z.object({
  specversion: z.literal("1.0"),
  id: z.string().min(1),
  type: z.literal(F06_CLOUDEVENT_TYPE),
  source: z.literal(F06_CLOUDEVENT_SOURCE),
  subject: z.string().min(1),
  time: z.string().min(10),
  datacontenttype: z.literal("application/json"),
  data: z.object({
    featureId: z.literal(F06_FEATURE_ID),
    contractVersion: z.literal(F06_CONTRACT_VERSION),
    tenantId: z.string().min(1),
    queryId: z.string().min(1),
    pollId: z.string().min(1),
    totalMatched: z.number().int().nonnegative(),
    returnedCount: z.number().int().nonnegative(),
    spilledToDisk: z.boolean(),
    degradedFallback: z.boolean(),
    auditChecksum: z.string().regex(/^[a-f0-9]{64}$/),
    correlationId: z.string().min(1),
  }),
});
export type F06CloudEvent = z.infer<typeof F06CloudEventSchema>;

export interface Ses2ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly featureId: typeof F06_FEATURE_ID;
    readonly contractVersion: typeof F06_CONTRACT_VERSION;
    readonly correlationId: string;
    readonly retryable: boolean;
    readonly degradedFallbackAvailable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export interface F06HealthResponse {
  readonly status: "healthy" | "degraded";
  readonly featureId: typeof F06_FEATURE_ID;
  readonly contractVersion: typeof F06_CONTRACT_VERSION;
  readonly entityName: typeof F06_ENTITY_NAME;
  readonly cloudEventType: typeof F06_CLOUDEVENT_TYPE;
  readonly own19: {
    readonly contractId: typeof OWN19_CONTRACT_ID;
    readonly owner: typeof OWN19_OWNER;
    readonly frozenMilestone: typeof OWN19_FROZEN_MILESTONE;
    readonly reuseEntity: typeof F06_REUSE_ENTITY;
  };
  readonly authzed: {
    readonly enabled: boolean;
    readonly status: "healthy" | "disabled" | "unhealthy";
  };
  readonly poolCircuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly slaBudgets: {
    readonly complexQueryP95Ms: number;
    readonly ses2FallbackMs: number;
    readonly memoryCeilingMb: number;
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
  readonly status: F06StateStatus;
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

// --- R22 Pre-Filter Bitmap Intersection (Uint32Array bitset) ---

export function createBitset(bitCapacity: number): Uint32Array {
  const words = Math.max(1, Math.ceil(bitCapacity / 32));
  return new Uint32Array(words);
}

export function setBit(bitset: Uint32Array, index: number): void {
  if (index < 0) {
    return;
  }
  const wordIdx = index >>> 5;
  if (wordIdx >= bitset.length) {
    return;
  }
  bitset[wordIdx] |= 1 << (index & 31);
}

export function hasBit(bitset: Uint32Array, index: number): boolean {
  if (index < 0) {
    return false;
  }
  const wordIdx = index >>> 5;
  if (wordIdx >= bitset.length) {
    return false;
  }
  return (bitset[wordIdx] & (1 << (index & 31))) !== 0;
}

export function intersectBitsets(bitsets: readonly Uint32Array[]): Uint32Array {
  if (bitsets.length === 0) {
    return new Uint32Array(0);
  }
  const minWords = bitsets.reduce((min, b) => Math.min(min, b.length), bitsets[0].length);
  const result = new Uint32Array(minWords);
  result.set(bitsets[0].subarray(0, minWords));
  for (let s = 1; s < bitsets.length; s += 1) {
    const current = bitsets[s];
    for (let w = 0; w < minWords; w += 1) {
      result[w] &= current[w];
    }
  }
  return result;
}

function popcount32(v: number): number {
  let x = v >>> 0;
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function popcountBitset(bitset: Uint32Array): number {
  let total = 0;
  for (const word of bitset) {
    if (word !== 0) {
      total += popcount32(word);
    }
  }
  return total;
}

export function extractSetBits(bitset: Uint32Array): number[] {
  const indices: number[] = [];
  for (let w = 0; w < bitset.length; w += 1) {
    let word = bitset[w] >>> 0;
    const base = w << 5;
    while (word !== 0) {
      const lsb = word & -word;
      const bitPos = 31 - Math.clz32(lsb);
      indices.push(base + bitPos);
      word ^= lsb;
    }
  }
  return indices;
}

// --- Reciprocal Rank Fusion (RRF: 1 / (k + rank)) ---

export interface RankedSourceItem {
  readonly docId: string;
  readonly rank: number;
}

export interface RrfSourceInput {
  readonly source: string;
  readonly weight?: number;
  readonly items: readonly RankedSourceItem[];
}

export interface RrfFusedEntry {
  readonly docId: string;
  readonly score: number;
  readonly sourceRanks: Readonly<Record<string, number>>;
}

export function computeReciprocalRankFusion(
  sourceInputs: readonly RrfSourceInput[],
  k = F06_DEFAULT_RRF_K
): RrfFusedEntry[] {
  const safeK = Math.max(1, Math.floor(k));
  const scores = new Map<string, number>();
  const ranksByDoc = new Map<string, Record<string, number>>();

  for (const input of sourceInputs) {
    const weight = input.weight ?? 1;
    for (const item of input.items) {
      const safeRank = Math.max(1, item.rank);
      const contribution = weight / (safeK + safeRank);
      scores.set(item.docId, (scores.get(item.docId) ?? 0) + contribution);
      const docRanks = ranksByDoc.get(item.docId) ?? {};
      docRanks[input.source] = safeRank;
      ranksByDoc.set(item.docId, docRanks);
    }
  }

  const entries: RrfFusedEntry[] = [];
  for (const [docId, rawScore] of scores.entries()) {
    entries.push({
      docId,
      score: Number(rawScore.toFixed(8)),
      sourceRanks: ranksByDoc.get(docId) ?? {},
    });
  }

  return entries.toSorted((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
  });
}

// --- Cost-Based Query Planner with Predicate Pushdown ---

const SOURCE_PUSHDOWN_CAPABILITIES: Readonly<Record<FederatedPollSourceName, readonly string[]>> = {
  amp_email_votes: ["poll_id", "option_id", "campaign_id", "channel", "verified_amp", "created_after_ms"],
  formbricks_responses: ["poll_id", "option_id", "locale", "created_after_ms"],
  crm_contact_segments: ["segment_id", "locale", "campaign_id"],
  campaign_events: ["campaign_id", "channel", "created_after_ms"],
};

const SOURCE_DEFAULT_WEIGHTS: Readonly<Record<FederatedPollSourceName, number>> = {
  amp_email_votes: 1.25,
  formbricks_responses: 1.15,
  crm_contact_segments: 0.9,
  campaign_events: 0.85,
};

const PREDICATE_SELECTIVITY: Readonly<Record<QueryPredicate["field"], number>> = {
  poll_id: 0.12,
  option_id: 0.25,
  campaign_id: 0.3,
  channel: 0.4,
  verified_amp: 0.65,
  segment_id: 0.35,
  locale: 0.45,
  created_after_ms: 0.5,
};

function selectScanStrategy(
  pushedCount: number,
  selectivity: number
): "bitmap_prefilter_index" | "index_scan" | "full_scan" {
  if (pushedCount >= 2 || selectivity <= 0.2) {
    return "bitmap_prefilter_index";
  }
  if (pushedCount === 1) {
    return "index_scan";
  }
  return "full_scan";
}

export function buildCostBasedQueryPlan(params: {
  readonly pollId: string;
  readonly sources: readonly FederatedPollSourceName[];
  readonly predicates: readonly QueryPredicate[];
  readonly sourceRowCounts?: Readonly<Partial<Record<FederatedPollSourceName, number>>>;
}): QueryExecutionPlan {
  const uniqueSources = [...new Set(params.sources)];
  const steps: PlannedSourceStep[] = [];
  let pushdownCount = 0;
  let residualCount = 0;

  for (const source of uniqueSources) {
    const supported = SOURCE_PUSHDOWN_CAPABILITIES[source];
    const pushed: QueryPredicate[] = [];
    const residual: QueryPredicate[] = [];

    for (const pred of params.predicates) {
      if (supported.includes(pred.field)) {
        pushed.push(pred);
      } else {
        residual.push(pred);
      }
    }

    const inputRows = Math.max(1, params.sourceRowCounts?.[source] ?? 1000);
    let selectivity = 1;
    for (const pred of pushed) {
      selectivity *= PREDICATE_SELECTIVITY[pred.field];
    }

    const strategy = selectScanStrategy(pushed.length, selectivity);
    const strategyFactor =
      strategy === "bitmap_prefilter_index" ? 0.18 : strategy === "index_scan" ? 0.42 : 1.0;
    const outputRows = Math.max(1, Math.round(inputRows * selectivity));
    const estimatedCost = Number(
      (inputRows * strategyFactor + outputRows * 0.25 + residual.length * 4).toFixed(2)
    );

    pushdownCount += pushed.length;
    residualCount += residual.length;

    steps.push({
      source,
      scanStrategy: strategy,
      pushedPredicates: pushed,
      residualPredicates: residual,
      estimatedInputRows: inputRows,
      estimatedOutputRows: outputRows,
      estimatedCost,
      weight: SOURCE_DEFAULT_WEIGHTS[source],
    });
  }

  const orderedSteps = steps.toSorted((a, b) => {
    if (a.estimatedCost !== b.estimatedCost) {
      return a.estimatedCost - b.estimatedCost;
    }
    return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
  });

  const totalEstimatedCost = Number(orderedSteps.reduce((acc, s) => acc + s.estimatedCost, 0).toFixed(2));
  const planId = `plan_f06_${sha256Hex(canonicalJsonStringify({ pollId: params.pollId, orderedSteps })).slice(
    0,
    16
  )}`;

  return {
    planId,
    pollId: params.pollId,
    totalEstimatedCost,
    pushdownPredicateCount: pushdownCount,
    residualPredicateCount: residualCount,
    steps: orderedSteps,
  };
}

// --- Memory Ceiling Guard (512 MB hard ceiling with spill-to-disk tracking) ---

export function evaluateMemoryCeiling(params: {
  readonly bitmapBytes: number;
  readonly candidateCount: number;
  readonly rowBytes?: number;
  readonly simulatedWorkingSetMb?: number;
  readonly ceilingBytes?: number;
}): MemoryCeilingTelemetry {
  const ceilingBytes = params.ceilingBytes ?? F06_MEMORY_CEILING_BYTES;
  const spillThresholdBytes = Math.floor(ceilingBytes * F06_MEMORY_SPILL_THRESHOLD_RATIO);
  const rowBytes = params.rowBytes ?? 512;
  const simulatedBytes = Math.max(0, Math.round((params.simulatedWorkingSetMb ?? 0) * 1024 * 1024));
  const baseOverheadBytes = 256 * 1024;
  const estimatedPeakBytes =
    baseOverheadBytes +
    Math.max(0, params.bitmapBytes) +
    Math.max(0, params.candidateCount) * rowBytes +
    simulatedBytes;

  if (estimatedPeakBytes <= spillThresholdBytes) {
    return {
      ceilingBytes,
      spillThresholdBytes,
      estimatedPeakBytes,
      residentBytes: estimatedPeakBytes,
      spilledToDisk: false,
      spillPartitionCount: 0,
    };
  }

  const partitionSizeBytes = Math.max(1, Math.floor(ceilingBytes * 0.25));
  const spillPartitionCount = Math.max(1, Math.ceil(estimatedPeakBytes / partitionSizeBytes));
  const residentBytes = Math.min(ceilingBytes, spillThresholdBytes);

  return {
    ceilingBytes,
    spillThresholdBytes,
    estimatedPeakBytes,
    residentBytes,
    spilledToDisk: true,
    spillPartitionCount,
  };
}

// --- Deterministic Signed Cursor Pagination ---

const CursorPayloadSchema = z.object({
  offset: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(F06_MAX_PAGE_LIMIT),
  queryChecksum: z.string().regex(/^[a-f0-9]{16,64}$/),
  lastDocId: z.string().max(256),
});

export function encodePaginationCursor(payload: CursorPayload): string {
  const canonical = canonicalJsonStringify(payload);
  const sig = sha256Hex(`f06_cursor:${canonical}`).slice(0, 16);
  const envelope = JSON.stringify({ p: payload, s: sig });
  return Buffer.from(envelope, "utf8").toString("base64url");
}

export function decodePaginationCursor(cursor: string): CursorPayload {
  let decodedText: string;
  try {
    decodedText = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    throw new InvalidCursorError("Cursor is not valid base64url");
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(decodedText);
  } catch {
    throw new InvalidCursorError("Cursor payload is not valid JSON");
  }

  const envelopeSchema = z.object({
    p: CursorPayloadSchema,
    s: z.string().regex(/^[a-f0-9]{16}$/),
  });

  const checked = envelopeSchema.safeParse(parsedUnknown);
  if (!checked.success) {
    throw new InvalidCursorError("Cursor structure failed schema validation");
  }

  const expectedSig = sha256Hex(`f06_cursor:${canonicalJsonStringify(checked.data.p)}`).slice(0, 16);
  if (expectedSig !== checked.data.s) {
    throw new InvalidCursorError("Cursor integrity signature mismatch");
  }

  return checked.data.p;
}
