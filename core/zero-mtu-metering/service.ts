import type {
  BotShieldReason,
  BotShieldSignals,
  ChainVerificationResult,
  MeteringDecision,
  MeteringErrorCode,
  MeteringPlanConfig,
  PurgeLedgerResult,
  R20BillingExportSummary,
  RebacActorContext,
  RebacRole,
  ResponseSubmissionInput,
  UsageLedgerEntry,
} from "./types";

export const GENESIS_HASH = "0000000000000000";

const FNV1A_PRIME_32 = 0x01000193;
const FNV1A_OFFSET_PRIMARY = 0x811c9dc5;
const FNV1A_OFFSET_SECONDARY = 0x9e3779b9;

const DEFAULT_PLAN: MeteringPlanConfig = {
  planId: "fair-volume-default",
  includedResponses: 1000,
  overageRateCentsPerThousand: 200,
  maxBotScore: 0.7,
};

const READ_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "billing_admin", "analyst"]);

const WRITE_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "billing_admin"]);

const ADMIN_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin"]);

const BILLING_PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export class ZeroMtuMeteringError extends Error {
  readonly code: MeteringErrorCode;
  readonly statusCode: number;

  constructor(code: MeteringErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "ZeroMtuMeteringError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface TenantLedgerState {
  plan: MeteringPlanConfig;
  entries: UsageLedgerEntry[];
  idempotencyKeys: Set<string>;
}

function fnv1a32(input: string, offsetBasis: number): number {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME_32) >>> 0;
  }
  return hash >>> 0;
}

export function computeFnv1aHash(input: string): string {
  const high = fnv1a32(input, FNV1A_OFFSET_PRIMARY).toString(16).padStart(8, "0");
  const low = fnv1a32(`r22:${input}`, FNV1A_OFFSET_SECONDARY).toString(16).padStart(8, "0");
  return `${high}${low}`;
}

function hasAnyRole(actorRoles: readonly RebacRole[], allowed: ReadonlySet<RebacRole>): boolean {
  return actorRoles.some((role) => allowed.has(role));
}

function assertTenantActorAccess(
  actor: RebacActorContext,
  targetTenantId: string,
  allowedRoles: ReadonlySet<RebacRole>,
  requiredPermission: string
): void {
  if (!actor.actorId.trim() || !actor.tenantId.trim()) {
    throw new ZeroMtuMeteringError("UNAUTHORIZED", "Actor identity and tenant context are required.", 401);
  }
  if (!targetTenantId.trim()) {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "Target tenantId is required.", 400);
  }
  if (actor.tenantId !== targetTenantId) {
    throw new ZeroMtuMeteringError(
      "TENANT_MISMATCH",
      "Cross-tenant access denied by ReBAC isolation policy.",
      403
    );
  }
  const permitted = hasAnyRole(actor.roles, allowedRoles) || actor.permissions.includes(requiredPermission);
  if (!permitted) {
    throw new ZeroMtuMeteringError(
      "FORBIDDEN",
      `Actor lacks required permission: ${requiredPermission}.`,
      403
    );
  }
}

function validateSubmissionInput(input: ResponseSubmissionInput): void {
  if (!input.responseId.trim() || !input.formId.trim()) {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "responseId and formId must be non-empty.", 400);
  }
  if (!BILLING_PERIOD_PATTERN.test(input.billingPeriod)) {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "billingPeriod must follow YYYY-MM format.", 400);
  }
  if (!input.signals.idempotencyKey.trim()) {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "signals.idempotencyKey must be non-empty.", 400);
  }
  if (!Number.isFinite(input.signals.botScore) || input.signals.botScore < 0 || input.signals.botScore > 1) {
    throw new ZeroMtuMeteringError("INVALID_INPUT", "signals.botScore must be between 0 and 1.", 400);
  }
  if (!Number.isFinite(input.monthlyActiveUsersObserved) || input.monthlyActiveUsersObserved < 0) {
    throw new ZeroMtuMeteringError(
      "INVALID_INPUT",
      "monthlyActiveUsersObserved must be a non-negative number.",
      400
    );
  }
}

function evaluateBotShield(
  signals: BotShieldSignals,
  seenKeys: ReadonlySet<string>,
  maxBotScore: number
): BotShieldReason[] {
  const reasons: BotShieldReason[] = [];
  if (signals.botScore >= maxBotScore) {
    reasons.push("high_bot_score");
  }
  if (signals.honeypotTripped) {
    reasons.push("honeypot_tripped");
  }
  if (seenKeys.has(signals.idempotencyKey)) {
    reasons.push("duplicate_idempotency_key");
  }
  return reasons;
}

function serializeLedgerPayload(entry: Omit<UsageLedgerEntry, "chainHash">): string {
  return [
    entry.entryId,
    String(entry.sequence),
    entry.tenantId,
    entry.billingPeriod,
    entry.responseId,
    entry.formId,
    entry.idempotencyKey,
    entry.status,
    entry.shieldReasons.join(","),
    String(entry.billableUnits),
    String(entry.monthlyActiveUsersObserved),
    entry.recordedAt,
    entry.previousHash,
  ].join("|");
}

function computeResponseOverageCents(overageResponses: number, rateCentsPerThousand: number): number {
  if (overageResponses <= 0 || rateCentsPerThousand <= 0) {
    return 0;
  }
  return Math.ceil((overageResponses * rateCentsPerThousand) / 1000);
}

function rebuildChain(entries: readonly UsageLedgerEntry[]): UsageLedgerEntry[] {
  const rebuilt: UsageLedgerEntry[] = [];
  let previousHash = GENESIS_HASH;
  for (let index = 0; index < entries.length; index += 1) {
    const current = entries[index];
    if (!current) {
      continue;
    }
    const sequence = index + 1;
    const base: Omit<UsageLedgerEntry, "chainHash"> = {
      ...current,
      sequence,
      previousHash,
    };
    const chainHash = computeFnv1aHash(serializeLedgerPayload(base));
    rebuilt.push({ ...base, chainHash });
    previousHash = chainHash;
  }
  return rebuilt;
}

export class ZeroMtuMeteringService {
  private readonly defaultPlan: MeteringPlanConfig;
  private readonly tenantLedgers = new Map<string, TenantLedgerState>();

  constructor(defaultPlan?: Partial<MeteringPlanConfig>) {
    this.defaultPlan = {
      ...DEFAULT_PLAN,
      ...defaultPlan,
    };
  }

  private getOrCreateTenantState(tenantId: string): TenantLedgerState {
    const existing = this.tenantLedgers.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantLedgerState = {
      plan: { ...this.defaultPlan },
      entries: [],
      idempotencyKeys: new Set<string>(),
    };
    this.tenantLedgers.set(tenantId, created);
    return created;
  }

  configurePlan(
    actor: RebacActorContext,
    tenantId: string,
    patch: Partial<MeteringPlanConfig>
  ): MeteringPlanConfig {
    assertTenantActorAccess(actor, tenantId, ADMIN_ROLES, "metering:admin");
    const state = this.getOrCreateTenantState(tenantId);
    const nextPlan: MeteringPlanConfig = {
      planId: patch.planId ?? state.plan.planId,
      includedResponses: patch.includedResponses ?? state.plan.includedResponses,
      overageRateCentsPerThousand:
        patch.overageRateCentsPerThousand ?? state.plan.overageRateCentsPerThousand,
      maxBotScore: patch.maxBotScore ?? state.plan.maxBotScore,
    };
    state.plan = nextPlan;
    return { ...nextPlan };
  }

  recordResponse(
    actor: RebacActorContext,
    tenantId: string,
    input: ResponseSubmissionInput
  ): MeteringDecision {
    assertTenantActorAccess(actor, tenantId, WRITE_ROLES, "metering:write");
    validateSubmissionInput(input);

    const state = this.getOrCreateTenantState(tenantId);
    const shieldReasons = evaluateBotShield(input.signals, state.idempotencyKeys, state.plan.maxBotScore);
    const isShielded = shieldReasons.length > 0;

    if (!isShielded) {
      state.idempotencyKeys.add(input.signals.idempotencyKey);
    }

    const lastEntry = state.entries[state.entries.length - 1];
    const previousHash = lastEntry ? lastEntry.chainHash : GENESIS_HASH;
    const sequence = state.entries.length + 1;
    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const entryId = `mtu0_${tenantId}_${String(sequence).padStart(6, "0")}`;

    const unsignedEntry: Omit<UsageLedgerEntry, "chainHash"> = {
      entryId,
      sequence,
      tenantId,
      billingPeriod: input.billingPeriod,
      responseId: input.responseId,
      formId: input.formId,
      idempotencyKey: input.signals.idempotencyKey,
      status: isShielded ? "shielded" : "metered",
      shieldReasons,
      billableUnits: isShielded ? 0 : 1,
      monthlyActiveUsersObserved: input.monthlyActiveUsersObserved,
      recordedAt,
      previousHash,
    };

    const chainHash = computeFnv1aHash(serializeLedgerPayload(unsignedEntry));
    const entry: UsageLedgerEntry = { ...unsignedEntry, chainHash };
    state.entries.push(entry);

    return {
      accepted: !isShielded,
      billable: !isShielded,
      entry,
    };
  }

  listLedgerEntries(
    actor: RebacActorContext,
    tenantId: string,
    billingPeriod?: string
  ): readonly UsageLedgerEntry[] {
    assertTenantActorAccess(actor, tenantId, READ_ROLES, "metering:read");
    const state = this.tenantLedgers.get(tenantId);
    if (!state) {
      return [];
    }
    if (!billingPeriod) {
      return [...state.entries];
    }
    return state.entries.filter((entry) => entry.billingPeriod === billingPeriod);
  }

  verifyLedgerChain(actor: RebacActorContext, tenantId: string): ChainVerificationResult {
    assertTenantActorAccess(actor, tenantId, READ_ROLES, "metering:read");
    const state = this.tenantLedgers.get(tenantId);
    if (!state || state.entries.length === 0) {
      return { valid: true, checkedEntries: 0, brokenAtSequence: null };
    }

    let expectedPrevious = GENESIS_HASH;
    for (let index = 0; index < state.entries.length; index += 1) {
      const entry = state.entries[index];
      if (!entry) {
        continue;
      }
      const expectedHash = computeFnv1aHash(serializeLedgerPayload(entry));
      if (
        entry.sequence !== index + 1 ||
        entry.previousHash !== expectedPrevious ||
        entry.chainHash !== expectedHash
      ) {
        return {
          valid: false,
          checkedEntries: index + 1,
          brokenAtSequence: entry.sequence,
        };
      }
      expectedPrevious = entry.chainHash;
    }

    return {
      valid: true,
      checkedEntries: state.entries.length,
      brokenAtSequence: null,
    };
  }

  generateR20BillingExport(
    actor: RebacActorContext,
    tenantId: string,
    billingPeriod: string,
    generatedAt?: string
  ): R20BillingExportSummary {
    assertTenantActorAccess(actor, tenantId, READ_ROLES, "billing:export");
    if (!BILLING_PERIOD_PATTERN.test(billingPeriod)) {
      throw new ZeroMtuMeteringError("INVALID_INPUT", "billingPeriod must follow YYYY-MM format.", 400);
    }

    const state = this.getOrCreateTenantState(tenantId);
    const periodEntries = state.entries.filter((entry) => entry.billingPeriod === billingPeriod);

    let billableResponses = 0;
    let shieldedBotFloodCount = 0;
    let peakMauObserved = 0;

    for (const entry of periodEntries) {
      if (entry.billableUnits === 1) {
        billableResponses += 1;
      } else {
        shieldedBotFloodCount += 1;
      }
      if (entry.monthlyActiveUsersObserved > peakMauObserved) {
        peakMauObserved = entry.monthlyActiveUsersObserved;
      }
    }

    const overageResponses = Math.max(0, billableResponses - state.plan.includedResponses);
    const responseOverageCents = computeResponseOverageCents(
      overageResponses,
      state.plan.overageRateCentsPerThousand
    );
    const mtuOverageCents = 0 as const;
    const totalOverageCents = responseOverageCents + mtuOverageCents;
    const lastPeriodEntry = periodEntries[periodEntries.length - 1];
    const headChainHash = lastPeriodEntry ? lastPeriodEntry.chainHash : GENESIS_HASH;
    const timestamp = generatedAt ?? new Date().toISOString();

    const exportChecksum = computeFnv1aHash(
      [
        "r20.v1",
        tenantId,
        billingPeriod,
        state.plan.planId,
        String(periodEntries.length),
        String(shieldedBotFloodCount),
        String(billableResponses),
        String(responseOverageCents),
        String(mtuOverageCents),
        headChainHash,
      ].join("|")
    );

    return {
      exportVersion: "r20.v1",
      tenantId,
      billingPeriod,
      planId: state.plan.planId,
      totalSubmissionsReceived: periodEntries.length,
      shieldedBotFloodCount,
      billableResponses,
      includedResponses: state.plan.includedResponses,
      overageResponses,
      responseOverageCents,
      monthlyActiveUsersObserved: peakMauObserved,
      mtuOverageCents,
      totalOverageCents,
      headChainHash,
      exportChecksum,
      generatedAt: timestamp,
    };
  }

  purgeTenantLedger(actor: RebacActorContext, tenantId: string, billingPeriod?: string): PurgeLedgerResult {
    assertTenantActorAccess(actor, tenantId, ADMIN_ROLES, "metering:admin");
    const state = this.tenantLedgers.get(tenantId);
    if (!state) {
      return {
        tenantId,
        billingPeriod: billingPeriod ?? null,
        removedCount: 0,
      };
    }

    if (!billingPeriod) {
      const removedCount = state.entries.length;
      state.entries = [];
      state.idempotencyKeys.clear();
      return { tenantId, billingPeriod: null, removedCount };
    }

    const retained = state.entries.filter((entry) => entry.billingPeriod !== billingPeriod);
    const removedCount = state.entries.length - retained.length;
    state.entries = rebuildChain(retained);
    state.idempotencyKeys = new Set(
      state.entries.filter((entry) => entry.billableUnits === 1).map((entry) => entry.idempotencyKey)
    );

    return { tenantId, billingPeriod, removedCount };
  }
}

export function createZeroMtuMeteringService(
  defaultPlan?: Partial<MeteringPlanConfig>
): ZeroMtuMeteringService {
  return new ZeroMtuMeteringService(defaultPlan);
}

export const defaultZeroMtuMeteringService = createZeroMtuMeteringService();
