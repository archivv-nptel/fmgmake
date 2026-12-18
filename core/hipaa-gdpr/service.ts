import type {
  ActorContext,
  ConsentLedgerSummary,
  ConsentReceipt,
  ConsentRegime,
  ConsentVerificationResult,
  DegradedModeState,
  EraseConsentInput,
  PiiDetectionResult,
  PiiViolationKind,
  RecordConsentInput,
  RecordConsentResult,
  RetentionPurgeResult,
  SetDegradedModeInput,
  VerifyConsentInput,
} from "./types";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  ConsentLedgerError,
  EraseConsentInputSchema,
  FEATURE_ID,
  RecordConsentInputSchema,
  SetDegradedModeInputSchema,
  VerifyConsentInputSchema,
} from "./types";

const FNV_OFFSET_BASIS_A = 0x811c9dc5;
const FNV_OFFSET_BASIS_B = 0x9e3779b9;
const FNV_PRIME = 0x01000193;
const DEFAULT_SALT = "meridian-r22-f07-zero-pii-salt";
const MS_PER_DAY = 86_400_000;

const PII_PATTERNS: ReadonlyArray<readonly [PiiViolationKind, RegExp, string]> = [
  ["EMAIL", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
  ["SSN", /\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]"],
  ["PHONE", /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\b\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g, "[REDACTED_PHONE]"],
  ["MRN", /\b(?:MRN|MEDREC)[-#:\s]?\d{5,12}\b/gi, "[REDACTED_MRN]"],
];

export function fnv1a32(input: string, seed = FNV_OFFSET_BASIS_A): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeSaltedPseudonym(tenantId: string, subjectToken: string, salt = DEFAULT_SALT): string {
  const partA = fnv1a32(`${salt}:${tenantId}:${subjectToken}`, FNV_OFFSET_BASIS_A);
  const partB = fnv1a32(`${tenantId}:${salt}:${subjectToken.length}:${subjectToken}`, FNV_OFFSET_BASIS_B);
  return `psn_${partA}${partB}`;
}

export function detectPiiInText(value: string): PiiViolationKind[] {
  const matched: PiiViolationKind[] = [];
  for (const [kind, pattern] of PII_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(value)) {
      matched.push(kind);
    }
  }
  return matched;
}

export function detectPiiInFields(
  entries: ReadonlyArray<readonly [string, string | undefined]>
): PiiDetectionResult {
  const kinds = new Set<PiiViolationKind>();
  const fields = new Set<string>();

  for (const [field, value] of entries) {
    if (!value) {
      continue;
    }
    const found = detectPiiInText(value);
    for (const kind of found) {
      kinds.add(kind);
      fields.add(field);
    }
  }

  return {
    detected: kinds.size > 0,
    kinds: [...kinds],
    fields: [...fields],
  };
}

export function redactPii(value: string): string {
  let redacted = value;
  for (const [, pattern, replacement] of PII_PATTERNS) {
    pattern.lastIndex = 0;
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

function assertTenantAccess(actor: ActorContext, requestedTenantId?: string): void {
  if (!actor.actorId.trim() || !actor.tenantId.trim()) {
    throw new ConsentLedgerError(
      "UNAUTHORIZED",
      401,
      "Missing required actor or tenant authentication context"
    );
  }
  if (requestedTenantId && requestedTenantId !== actor.tenantId) {
    throw new ConsentLedgerError("FORBIDDEN", 403, "Cross-tenant access denied");
  }
}

function computeReceiptId(tenantId: string, idempotencyKey: string, salt: string): string {
  const partA = fnv1a32(`rcpt:${salt}:${tenantId}:${idempotencyKey}`, FNV_OFFSET_BASIS_A);
  const partB = fnv1a32(`${idempotencyKey}:${tenantId}:${salt}`, FNV_OFFSET_BASIS_B);
  return `rcpt_${partA}${partB}`;
}

function computeTombstoneHash(
  receipt: ConsentReceipt,
  erasedAt: string,
  erasedBy: string,
  salt: string
): string {
  const payload = `${salt}:${receipt.receiptId}:${receipt.subjectPseudonym}:${erasedAt}:${erasedBy}`;
  return `tmb_${fnv1a32(payload, FNV_OFFSET_BASIS_A)}${fnv1a32(payload, FNV_OFFSET_BASIS_B)}`;
}

function createEmptyRegimeCounts(): Record<ConsentRegime, number> {
  return {
    HIPAA_BAA: 0,
    GDPR_ART6: 0,
    GDPR_ART9: 0,
  };
}

function buildTombstoneReceipt(
  receipt: ConsentReceipt,
  erasedAt: string,
  erasedBy: string,
  reason: string,
  salt: string
): ConsentReceipt {
  return {
    receiptId: receipt.receiptId,
    tenantId: receipt.tenantId,
    subjectPseudonym: receipt.subjectPseudonym,
    regime: receipt.regime,
    policyVersion: receipt.policyVersion,
    purposeCode: receipt.purposeCode,
    status: "ERASED",
    retentionDays: receipt.retentionDays,
    expiresAt: receipt.expiresAt,
    recordedAt: receipt.recordedAt,
    recordedBy: receipt.recordedBy,
    idempotencyKey: receipt.idempotencyKey,
    cloudEventType: receipt.cloudEventType,
    featureId: receipt.featureId,
    contractTier: receipt.contractTier,
    erasedAt,
    erasedBy,
    erasureReason: redactPii(reason),
    tombstoneHash: computeTombstoneHash(receipt, erasedAt, erasedBy, salt),
  };
}

export interface ZeroPiiConsentLedgerOptions {
  readonly salt?: string;
  readonly now?: () => Date;
}

export class ZeroPiiConsentLedgerService {
  private readonly receipts = new Map<string, ConsentReceipt>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly degradedByTenant = new Map<string, DegradedModeState>();
  private readonly blockedPiiByTenant = new Map<string, number>();
  private readonly salt: string;
  private readonly now: () => Date;

  constructor(options: ZeroPiiConsentLedgerOptions = {}) {
    this.salt = options.salt ?? DEFAULT_SALT;
    this.now = options.now ?? (() => new Date());
  }

  reset(): void {
    this.receipts.clear();
    this.idempotencyIndex.clear();
    this.degradedByTenant.clear();
    this.blockedPiiByTenant.clear();
  }

  getDegradedMode(tenantId: string): DegradedModeState {
    return (
      this.degradedByTenant.get(tenantId) ?? {
        degraded: false,
        reason: null,
        updatedAt: null,
        updatedBy: null,
      }
    );
  }

  setDegradedMode(actor: ActorContext, rawInput: SetDegradedModeInput): DegradedModeState {
    const parsed = SetDegradedModeInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Invalid degraded mode payload",
        parsed.error.issues.map((issue) => issue.message)
      );
    }

    assertTenantAccess(actor, parsed.data.tenantId);

    const state: DegradedModeState = {
      degraded: parsed.data.degraded,
      reason: parsed.data.reason ? redactPii(parsed.data.reason) : null,
      updatedAt: this.now().toISOString(),
      updatedBy: actor.actorId,
    };
    this.degradedByTenant.set(actor.tenantId, state);
    return state;
  }

  recordConsent(actor: ActorContext, rawInput: RecordConsentInput): RecordConsentResult {
    const parsed = RecordConsentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Invalid consent receipt payload",
        parsed.error.issues.map((issue) => issue.message)
      );
    }

    const input = parsed.data;
    assertTenantAccess(actor, input.tenantId);
    this.assertNotDegraded(actor.tenantId);
    this.assertZeroPii(actor.tenantId, [
      ["subjectToken", input.subjectToken],
      ["policyVersion", input.policyVersion],
      ["purposeCode", input.purposeCode],
      ["notes", input.notes],
    ]);

    const dedupeKey = `${actor.tenantId}:${input.idempotencyKey}`;
    const existingId = this.idempotencyIndex.get(dedupeKey);
    if (existingId) {
      const existing = this.receipts.get(existingId);
      if (existing) {
        return { receipt: existing, deduplicated: true };
      }
    }

    const nowDate = this.now();
    const receipt: ConsentReceipt = {
      receiptId: computeReceiptId(actor.tenantId, input.idempotencyKey, this.salt),
      tenantId: actor.tenantId,
      subjectPseudonym: computeSaltedPseudonym(actor.tenantId, input.subjectToken, this.salt),
      regime: input.regime,
      policyVersion: input.policyVersion,
      purposeCode: input.purposeCode,
      status: "ACTIVE",
      retentionDays: input.retentionDays,
      expiresAt: new Date(nowDate.getTime() + input.retentionDays * MS_PER_DAY).toISOString(),
      recordedAt: nowDate.toISOString(),
      recordedBy: actor.actorId,
      idempotencyKey: input.idempotencyKey,
      cloudEventType: CLOUD_EVENT_TYPE,
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      erasedAt: null,
      erasedBy: null,
      erasureReason: null,
      tombstoneHash: null,
    };

    this.receipts.set(receipt.receiptId, receipt);
    this.idempotencyIndex.set(dedupeKey, receipt.receiptId);
    return { receipt, deduplicated: false };
  }

  verifyConsent(actor: ActorContext, rawInput: VerifyConsentInput): ConsentVerificationResult {
    const parsed = VerifyConsentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Invalid consent verification payload",
        parsed.error.issues.map((issue) => issue.message)
      );
    }

    const input = parsed.data;
    assertTenantAccess(actor, input.tenantId);
    this.assertZeroPii(actor.tenantId, [["subjectToken", input.subjectToken]]);

    const subjectPseudonym = computeSaltedPseudonym(actor.tenantId, input.subjectToken, this.salt);
    const nowIso = this.now().toISOString();

    const matching = this.getTenantReceipts(actor.tenantId)
      .filter((receipt) =>
        this.isMatchingActiveReceipt(receipt, subjectPseudonym, input.regime, nowIso, input.policyVersion)
      )
      .toSorted((a, b) => b.recordedAt.localeCompare(a.recordedAt));

    const latest = matching[0];
    if (!latest) {
      return {
        valid: false,
        subjectPseudonym,
        regime: input.regime,
        activeReceiptId: null,
        policyVersion: null,
        expiresAt: null,
      };
    }

    return {
      valid: true,
      subjectPseudonym,
      regime: input.regime,
      activeReceiptId: latest.receiptId,
      policyVersion: latest.policyVersion,
      expiresAt: latest.expiresAt,
    };
  }

  eraseConsent(actor: ActorContext, rawInput: EraseConsentInput): ConsentReceipt {
    const parsed = EraseConsentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ConsentLedgerError(
        "VALIDATION_ERROR",
        400,
        "Invalid erasure request payload",
        parsed.error.issues.map((issue) => issue.message)
      );
    }

    assertTenantAccess(actor);

    const existing = this.receipts.get(parsed.data.receiptId);
    if (!existing) {
      throw new ConsentLedgerError("NOT_FOUND", 404, "Consent receipt not found");
    }

    if (existing.tenantId !== actor.tenantId) {
      throw new ConsentLedgerError("FORBIDDEN", 403, "Cross-tenant consent erasure denied");
    }

    if (existing.status === "ERASED") {
      return existing;
    }

    const tombstone = buildTombstoneReceipt(
      existing,
      this.now().toISOString(),
      actor.actorId,
      parsed.data.reason ?? "RIGHT_TO_ERASURE",
      this.salt
    );
    this.receipts.set(tombstone.receiptId, tombstone);
    return tombstone;
  }

  purgeExpiredReceipts(actor: ActorContext): RetentionPurgeResult {
    assertTenantAccess(actor);
    const nowIso = this.now().toISOString();
    const expired = this.getTenantReceipts(actor.tenantId).filter(
      (receipt) => receipt.status === "ACTIVE" && receipt.expiresAt <= nowIso
    );

    const receiptIds: string[] = [];
    for (const receipt of expired) {
      const tombstone = buildTombstoneReceipt(
        receipt,
        nowIso,
        actor.actorId,
        "AUTOMATED_RETENTION_EXPIRY",
        this.salt
      );
      this.receipts.set(tombstone.receiptId, tombstone);
      receiptIds.push(tombstone.receiptId);
    }

    return {
      erasedCount: receiptIds.length,
      receiptIds,
    };
  }

  getLedgerSummary(actor: ActorContext, requestedTenantId?: string): ConsentLedgerSummary {
    assertTenantAccess(actor, requestedTenantId);

    const tenantReceipts = this.getTenantReceipts(actor.tenantId).toSorted((a, b) =>
      b.recordedAt.localeCompare(a.recordedAt)
    );
    const nowIso = this.now().toISOString();
    const regimeCounts = createEmptyRegimeCounts();

    let activeReceipts = 0;
    let erasedReceipts = 0;
    let dueForErasureCount = 0;

    for (const receipt of tenantReceipts) {
      regimeCounts[receipt.regime] += 1;
      if (receipt.status === "ACTIVE") {
        activeReceipts += 1;
        if (receipt.expiresAt <= nowIso) {
          dueForErasureCount += 1;
        }
      } else {
        erasedReceipts += 1;
      }
    }

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      cloudEventType: CLOUD_EVENT_TYPE,
      tenantId: actor.tenantId,
      degradedMode: this.getDegradedMode(actor.tenantId),
      totalReceipts: tenantReceipts.length,
      activeReceipts,
      erasedReceipts,
      blockedPiiAttempts: this.blockedPiiByTenant.get(actor.tenantId) ?? 0,
      regimeCounts,
      dueForErasureCount,
      recentReceipts: tenantReceipts.slice(0, 20),
    };
  }

  private assertNotDegraded(tenantId: string): void {
    const state = this.getDegradedMode(tenantId);
    if (state.degraded) {
      throw new ConsentLedgerError(
        "DEGRADED_MODE_BLOCKED",
        503,
        "Degraded fail-closed mode active: new consent collection is blocked while erasure remains available"
      );
    }
  }

  private assertZeroPii(
    tenantId: string,
    entries: ReadonlyArray<readonly [string, string | undefined]>
  ): void {
    const check = detectPiiInFields(entries);
    if (!check.detected) {
      return;
    }
    const previous = this.blockedPiiByTenant.get(tenantId) ?? 0;
    this.blockedPiiByTenant.set(tenantId, previous + 1);
    throw new ConsentLedgerError(
      "PII_DETECTED",
      400,
      `Raw PII detected and rejected before persistence (${check.kinds.join(", ")})`,
      check.fields
    );
  }

  private getTenantReceipts(tenantId: string): ConsentReceipt[] {
    const result: ConsentReceipt[] = [];
    for (const receipt of this.receipts.values()) {
      if (receipt.tenantId === tenantId) {
        result.push(receipt);
      }
    }
    return result;
  }

  private isMatchingActiveReceipt(
    receipt: ConsentReceipt,
    subjectPseudonym: string,
    regime: ConsentRegime,
    nowIso: string,
    policyVersion?: string
  ): boolean {
    if (receipt.status !== "ACTIVE") {
      return false;
    }
    if (receipt.subjectPseudonym !== subjectPseudonym) {
      return false;
    }
    if (receipt.regime !== regime) {
      return false;
    }
    if (receipt.expiresAt <= nowIso) {
      return false;
    }
    if (policyVersion && receipt.policyVersion !== policyVersion) {
      return false;
    }
    return true;
  }
}

export const defaultConsentLedgerService = new ZeroPiiConsentLedgerService();
