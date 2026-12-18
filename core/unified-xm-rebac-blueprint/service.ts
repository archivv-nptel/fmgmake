import {
  type CloudEventEnvelope,
  DEFAULT_PHI_FIELDS,
  type DrainOutboxResult,
  type EmitXmEventInput,
  type EmitXmEventResult,
  type HipaaEnforcementMode,
  type L1CachedProjection,
  type OutboxEntry,
  PARTNER_CATALOG,
  PARTNER_CODES,
  type PartnerDeliveryOutcome,
  type PartnerHealthRecord,
  type PartnerHealthStatus,
  type PartnerRepoCode,
  type PlatformCode,
  type RebacGrant,
  type RebacGrantInput,
  type RebacRelation,
  type TenantSyncStatus,
} from "./types";

const FNV_PRIME_32 = 0x01000193;
const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x9e3779b1;
const DEFAULT_TIME = "2026-12-18T00:00:00.000Z";

interface MutableL1State {
  lastEventId: string | null;
  lastEventType: string | null;
  lastUpdatedAt: string | null;
  deliveredCount: number;
  byPlatform: Record<PlatformCode, number>;
  byPartner: Record<PartnerRepoCode, number>;
}

interface TenantState {
  grants: Map<string, RebacGrant>;
  partnerHealth: Map<PartnerRepoCode, PartnerHealthRecord>;
  outbox: OutboxEntry[];
  delivered: CloudEventEnvelope[];
  l1Cache: MutableL1State;
}

interface SanitizeResult {
  readonly blocked: boolean;
  readonly sanitizedData: Record<string, unknown>;
  readonly strippedPhiFields: readonly string[];
  readonly reason?: string;
}

function fnv1a32Hex(input: string, offsetBasis: number): string {
  let hash = offsetBasis >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME_32) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function computeDeterministicId(prefix: string, parts: readonly string[]): string {
  const joined = parts.join("|");
  const left = fnv1a32Hex(joined, FNV_OFFSET_A);
  const right = fnv1a32Hex(joined, FNV_OFFSET_B);
  return `${prefix}_${left}${right}`;
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return trimmed;
}

function validateCloudEventType(eventType: string): `r22.${string}` {
  const trimmed = requireNonEmpty(eventType, "eventType");
  if (!trimmed.startsWith("r22.") || trimmed.length <= 4) {
    throw new Error("eventType must use the r22.* namespace");
  }
  return `r22.${trimmed.slice(4)}`;
}

function buildGrantKey(actorId: string, relation: RebacRelation, resourceType: string): string {
  return `${actorId}::${relation}::${resourceType}`;
}

function createInitialL1State(): MutableL1State {
  return {
    lastEventId: null,
    lastEventType: null,
    lastUpdatedAt: null,
    deliveredCount: 0,
    byPlatform: { P1: 0, P6: 0, P7: 0 },
    byPartner: { R07: 0, R16: 0, R21: 0, R26: 0, R33: 0, R37: 0 },
  };
}

function createInitialTenantState(tenantId: string): TenantState {
  const partnerHealth = new Map<PartnerRepoCode, PartnerHealthRecord>();
  for (const partner of PARTNER_CODES) {
    partnerHealth.set(partner, {
      tenantId,
      partner,
      status: "healthy",
      updatedAt: DEFAULT_TIME,
    });
  }
  return {
    grants: new Map<string, RebacGrant>(),
    partnerHealth,
    outbox: [],
    delivered: [],
    l1Cache: createInitialL1State(),
  };
}

function resolveTargetPartners(
  platform: PlatformCode,
  requested?: readonly PartnerRepoCode[]
): readonly PartnerRepoCode[] {
  if (requested && requested.length > 0) {
    const unique = new Set<PartnerRepoCode>(requested);
    return Array.from(unique).toSorted();
  }
  return PARTNER_CODES.filter((code) => PARTNER_CATALOG[code].platform === platform).toSorted();
}

function buildPhiFieldSet(extraPhiFields?: readonly string[]): ReadonlySet<string> {
  const fields = new Set<string>();
  for (const field of DEFAULT_PHI_FIELDS) {
    fields.add(field.toLowerCase());
  }
  if (extraPhiFields) {
    for (const field of extraPhiFields) {
      const normalized = field.trim().toLowerCase();
      if (normalized.length > 0) {
        fields.add(normalized);
      }
    }
  }
  return fields;
}

function inspectAndSanitizePayload(
  payload: Record<string, unknown>,
  phiFieldSet: ReadonlySet<string>,
  partner: PartnerRepoCode,
  hipaaMode: HipaaEnforcementMode,
  grantHipaaAuthorized: boolean
): SanitizeResult {
  const descriptor = PARTNER_CATALOG[partner];
  const detectedPhi: string[] = [];
  const sanitizedData: Record<string, unknown> = {};

  for (const key of Object.keys(payload).toSorted()) {
    const isPhi = phiFieldSet.has(key.toLowerCase());
    if (isPhi) {
      detectedPhi.push(key);
    }
    if (!isPhi || descriptor.hipaaEligible) {
      sanitizedData[key] = payload[key];
    }
  }

  if (detectedPhi.length === 0) {
    return { blocked: false, sanitizedData, strippedPhiFields: [] };
  }

  if (descriptor.hipaaEligible) {
    if (!grantHipaaAuthorized) {
      return {
        blocked: true,
        sanitizedData: {},
        strippedPhiFields: [],
        reason: "hipaa_authorization_required",
      };
    }
    return { blocked: false, sanitizedData, strippedPhiFields: [] };
  }

  if (hipaaMode === "block") {
    return {
      blocked: true,
      sanitizedData: {},
      strippedPhiFields: detectedPhi,
      reason: "phi_blocked_for_non_hipaa_partner",
    };
  }

  return {
    blocked: false,
    sanitizedData,
    strippedPhiFields: detectedPhi,
  };
}

function summarizeEmissionStatus(outcomes: readonly PartnerDeliveryOutcome[]): EmitXmEventResult["status"] {
  let delivered = 0;
  let queued = 0;
  let blocked = 0;

  for (const outcome of outcomes) {
    if (outcome.status === "delivered") {
      delivered += 1;
    } else if (outcome.status === "queued") {
      queued += 1;
    } else {
      blocked += 1;
    }
  }

  if (blocked === outcomes.length) {
    return "blocked";
  }
  if (delivered === outcomes.length) {
    return "delivered";
  }
  if (queued === outcomes.length) {
    return "queued";
  }
  return "partial";
}

function recordDeliveredIntoL1(state: TenantState, envelope: CloudEventEnvelope): void {
  state.delivered.push(envelope);
  state.l1Cache.deliveredCount += 1;
  state.l1Cache.lastEventId = envelope.id;
  state.l1Cache.lastEventType = envelope.type;
  state.l1Cache.lastUpdatedAt = envelope.time;
  state.l1Cache.byPlatform[envelope.platform] += 1;
  state.l1Cache.byPartner[envelope.targetpartner] += 1;
}

export class UnifiedXmRebacBlueprintService {
  private readonly tenants = new Map<string, TenantState>();

  private getOrCreateTenant(tenantId: string): TenantState {
    const normalized = requireNonEmpty(tenantId, "tenantId");
    const existing = this.tenants.get(normalized);
    if (existing) {
      return existing;
    }
    const created = createInitialTenantState(normalized);
    this.tenants.set(normalized, created);
    return created;
  }

  registerRebacGrant(input: RebacGrantInput): RebacGrant {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const actorId = requireNonEmpty(input.actorId, "actorId");
    const resourceType = requireNonEmpty(input.resourceType, "resourceType");
    const grantedAt = input.grantedAt ?? new Date().toISOString();
    const hipaaAuthorized = Boolean(input.hipaaAuthorized);
    const state = this.getOrCreateTenant(tenantId);

    const grantId = computeDeterministicId("grt", [tenantId, actorId, input.relation, resourceType]);
    const grant: RebacGrant = {
      grantId,
      tenantId,
      actorId,
      relation: input.relation,
      resourceType,
      hipaaAuthorized,
      grantedAt,
    };

    state.grants.set(buildGrantKey(actorId, input.relation, resourceType), grant);
    return grant;
  }

  hasRebacGrant(
    tenantId: string,
    actorId: string,
    relation: RebacRelation,
    resourceType: string
  ): RebacGrant | undefined {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.tenants.get(normalizedTenant);
    if (!state) {
      return undefined;
    }
    return state.grants.get(buildGrantKey(actorId.trim(), relation, resourceType.trim()));
  }

  setPartnerHealth(
    tenantId: string,
    partner: PartnerRepoCode,
    status: PartnerHealthStatus,
    reason?: string,
    updatedAt?: string
  ): PartnerHealthRecord {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.getOrCreateTenant(normalizedTenant);
    const record: PartnerHealthRecord = {
      tenantId: normalizedTenant,
      partner,
      status,
      reason,
      updatedAt: updatedAt ?? new Date().toISOString(),
    };
    state.partnerHealth.set(partner, record);
    return record;
  }

  getPartnerHealth(tenantId: string, partner: PartnerRepoCode): PartnerHealthRecord {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.getOrCreateTenant(normalizedTenant);
    const record = state.partnerHealth.get(partner);
    if (record) {
      return record;
    }
    return {
      tenantId: normalizedTenant,
      partner,
      status: "healthy",
      updatedAt: DEFAULT_TIME,
    };
  }

  emitXmEvent(input: EmitXmEventInput): EmitXmEventResult {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const actorId = requireNonEmpty(input.actorId, "actorId");
    const resourceType = requireNonEmpty(input.resourceType, "resourceType");
    const validatedType = validateCloudEventType(input.eventType);
    const grant = this.hasRebacGrant(tenantId, actorId, input.relation, resourceType);

    if (!grant) {
      return {
        allowed: false,
        status: "denied",
        tenantId,
        platform: input.platform,
        reason: "rebac_denied",
        outcomes: [],
      };
    }

    const state = this.getOrCreateTenant(tenantId);
    const targets = resolveTargetPartners(input.platform, input.targetPartners);
    const phiFieldSet = buildPhiFieldSet(input.extraPhiFields);
    const hipaaMode: HipaaEnforcementMode = input.hipaaMode ?? "strip";
    const occurredAt = input.occurredAt ?? new Date().toISOString();
    const outcomes: PartnerDeliveryOutcome[] = [];

    for (const partner of targets) {
      const outcome = this.dispatchToPartner(
        state,
        input,
        validatedType,
        partner,
        phiFieldSet,
        hipaaMode,
        grant.hipaaAuthorized,
        occurredAt
      );
      outcomes.push(outcome);
    }

    const status = summarizeEmissionStatus(outcomes);
    return {
      allowed: status !== "blocked",
      status,
      tenantId,
      platform: input.platform,
      reason: status === "blocked" ? "hipaa_policy_blocked" : undefined,
      outcomes,
    };
  }

  private dispatchToPartner(
    state: TenantState,
    input: EmitXmEventInput,
    validatedType: `r22.${string}`,
    partner: PartnerRepoCode,
    phiFieldSet: ReadonlySet<string>,
    hipaaMode: HipaaEnforcementMode,
    grantHipaaAuthorized: boolean,
    occurredAt: string
  ): PartnerDeliveryOutcome {
    const sanitized = inspectAndSanitizePayload(
      input.payload,
      phiFieldSet,
      partner,
      hipaaMode,
      grantHipaaAuthorized
    );

    if (sanitized.blocked) {
      return {
        partner,
        status: "blocked",
        strippedPhiFields: sanitized.strippedPhiFields,
        reason: sanitized.reason,
      };
    }

    const eventId = computeDeterministicId("evt", [
      input.tenantId.trim(),
      input.platform,
      partner,
      validatedType,
      occurredAt,
      JSON.stringify(sanitized.sanitizedData),
    ]);

    const envelope: CloudEventEnvelope = {
      specversion: "1.0",
      id: eventId,
      source: input.source ?? `urn:r22:xm-spine:${input.platform.toLowerCase()}`,
      type: validatedType,
      time: occurredAt,
      datacontenttype: "application/json",
      subject: input.subject ?? `${input.resourceType}:${input.actorId}`,
      tenantid: input.tenantId.trim(),
      platform: input.platform,
      targetpartner: partner,
      hipaasanitized: sanitized.strippedPhiFields.length > 0,
      data: sanitized.sanitizedData,
    };

    const health = state.partnerHealth.get(partner);
    const isPartnerHealthy = !health || health.status === "healthy";

    if (isPartnerHealthy) {
      recordDeliveredIntoL1(state, envelope);
      return {
        partner,
        status: "delivered",
        eventId,
        envelope,
        strippedPhiFields: sanitized.strippedPhiFields,
      };
    }

    const outboxId = computeDeterministicId("obx", [input.tenantId.trim(), partner, eventId]);
    state.outbox.push({
      outboxId,
      tenantId: input.tenantId.trim(),
      partner,
      envelope,
      strippedPhiFields: sanitized.strippedPhiFields,
      queuedAt: occurredAt,
      attempts: 1,
    });

    return {
      partner,
      status: "queued",
      eventId,
      envelope,
      strippedPhiFields: sanitized.strippedPhiFields,
      reason: `partner_${health.status}`,
    };
  }

  drainOutbox(tenantId: string, targetPartner?: PartnerRepoCode): DrainOutboxResult {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.getOrCreateTenant(normalizedTenant);
    const remaining: OutboxEntry[] = [];
    const drainedIds: string[] = [];
    const skippedSet = new Set<PartnerRepoCode>();

    for (const entry of state.outbox) {
      if (targetPartner && entry.partner !== targetPartner) {
        remaining.push(entry);
        continue;
      }
      const health = state.partnerHealth.get(entry.partner);
      if (health && health.status !== "healthy") {
        skippedSet.add(entry.partner);
        remaining.push({ ...entry, attempts: entry.attempts + 1 });
        continue;
      }
      recordDeliveredIntoL1(state, entry.envelope);
      drainedIds.push(entry.outboxId);
    }

    state.outbox = remaining;
    return {
      tenantId: normalizedTenant,
      drainedCount: drainedIds.length,
      remainingCount: remaining.length,
      drainedIds,
      skippedPartners: Array.from(skippedSet).toSorted(),
    };
  }

  getTenantSyncStatus(tenantId: string, filterPartner?: PartnerRepoCode): TenantSyncStatus {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.getOrCreateTenant(normalizedTenant);

    const outboxEntries = filterPartner
      ? state.outbox.filter((entry) => entry.partner === filterPartner)
      : [...state.outbox];

    const partnerHealth = PARTNER_CODES.filter((code) => !filterPartner || code === filterPartner)
      .toSorted()
      .map((code) => this.getPartnerHealth(normalizedTenant, code));

    const hasDegradedPartner = partnerHealth.some((record) => record.status !== "healthy");

    const l1Summary: L1CachedProjection = {
      tenantId: normalizedTenant,
      lastEventId: state.l1Cache.lastEventId,
      lastEventType: state.l1Cache.lastEventType,
      lastUpdatedAt: state.l1Cache.lastUpdatedAt,
      deliveredCount: state.l1Cache.deliveredCount,
      queuedCount: state.outbox.length,
      servingFromL1Cache: hasDegradedPartner || state.outbox.length > 0,
      byPlatform: { ...state.l1Cache.byPlatform },
      byPartner: { ...state.l1Cache.byPartner },
    };

    return {
      tenantId: normalizedTenant,
      outboxDepth: outboxEntries.length,
      outboxEntries,
      partnerHealth,
      l1Summary,
      rebacGrantCount: state.grants.size,
    };
  }

  getDeliveredEvents(tenantId: string): readonly CloudEventEnvelope[] {
    const normalizedTenant = requireNonEmpty(tenantId, "tenantId");
    const state = this.tenants.get(normalizedTenant);
    if (!state) {
      return [];
    }
    return [...state.delivered];
  }
}

export function createUnifiedXmRebacBlueprintService(): UnifiedXmRebacBlueprintService {
  return new UnifiedXmRebacBlueprintService();
}
