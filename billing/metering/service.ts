import {
  type BillingMeteringRepository,
  InMemoryBillingMeteringRepository,
  fromMicros,
  resolveBillingPeriodKey,
  toMicros,
} from "./repository";
import {
  type AggregationMode,
  BILLING_ENTITLEMENTS_TABLE,
  type Clock,
  type CloudEventSink,
  DEFAULT_ENTITLEMENT_CACHE_TTL_MS,
  DEFAULT_SOFT_LIMIT_RATIO,
  type EntitlementEvaluationResult,
  type EntitlementRecord,
  type EvaluateEntitlementInput,
  type IngestUsageResult,
  METERING_ADAPTER_MODE,
  METERING_CLOUDEVENT_TYPE,
  METERING_CONTRACT,
  METERING_OWNERSHIP,
  type MeterUsageEventInput,
  type MeteringCloudEvent,
  type MeteringCloudEventAction,
  type RecordedMeterUsageEvent,
  type StripeMeterRollupPayload,
  type ThresholdAlert,
  type ThresholdState,
  type UpsertEntitlementInput,
  type UsageRollupRecord,
} from "./types";

export class BillingMeteringError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = "BillingMeteringError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface BillingMeteringServiceOptions {
  readonly repository?: BillingMeteringRepository;
  readonly cacheTtlMs?: number;
  readonly clock?: Clock;
  readonly eventSink?: CloudEventSink;
  readonly source?: string;
}

interface CachedEntitlementEntry {
  readonly record: EntitlementRecord;
  readonly expiresAtMs: number;
}

const PERIOD_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

function nowHighResMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new BillingMeteringError("INVALID_INPUT", 400, `${fieldName} must be a non-empty string.`);
  }
  return trimmed;
}

function validateQuantity(quantity: number, fieldName: string): number {
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw new BillingMeteringError(
      "INVALID_QUANTITY",
      400,
      `${fieldName} must be a finite non-negative number.`
    );
  }
  return quantity;
}

function validatePeriodKey(periodKey: string): string {
  const trimmed = periodKey.trim();
  if (!PERIOD_KEY_PATTERN.test(trimmed)) {
    throw new BillingMeteringError(
      "INVALID_PERIOD_KEY",
      400,
      `periodKey must match YYYY-MM format (received "${periodKey}").`
    );
  }
  return trimmed;
}

export class BillingMeteringService {
  private readonly repository: BillingMeteringRepository;
  private readonly cacheTtlMs: number;
  private readonly clock: Clock;
  private readonly eventSink?: CloudEventSink;
  private readonly source: string;
  private readonly entitlementCache = new Map<string, CachedEntitlementEntry>();
  private readonly emittedEvents: MeteringCloudEvent[] = [];
  private sequenceCounter = 0;

  constructor(options: BillingMeteringServiceOptions = {}) {
    this.repository = options.repository ?? new InMemoryBillingMeteringRepository();
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_ENTITLEMENT_CACHE_TTL_MS;
    this.clock = options.clock ?? (() => new Date());
    this.eventSink = options.eventSink;
    this.source = options.source ?? "/billing/metering/f20";
  }

  upsertEntitlement(input: UpsertEntitlementInput): EntitlementRecord {
    const organizationId = requireNonEmpty(input.organizationId, "organizationId");
    const metricKey = requireNonEmpty(input.metricKey, "metricKey");
    const hardLimit = validateQuantity(input.hardLimit, "hardLimit");
    const softLimitRatio = input.softLimitRatio ?? DEFAULT_SOFT_LIMIT_RATIO;

    if (!Number.isFinite(softLimitRatio) || softLimitRatio <= 0 || softLimitRatio > 1) {
      throw new BillingMeteringError(
        "INVALID_SOFT_LIMIT_RATIO",
        400,
        "softLimitRatio must be greater than 0 and at most 1."
      );
    }

    const now = this.clock();
    const nowIso = now.toISOString();
    const record: EntitlementRecord = {
      table: BILLING_ENTITLEMENTS_TABLE,
      id: `ent_${organizationId}_${metricKey}`,
      organizationId,
      planTier: input.planTier,
      metricKey,
      stripeCustomerId: input.stripeCustomerId,
      stripeSubscriptionId: input.stripeSubscriptionId,
      hardLimit: fromMicros(toMicros(hardLimit)),
      softLimitRatio,
      aggregationMode: input.aggregationMode ?? "sum",
      allowOverage: input.allowOverage ?? false,
      updatedAtIso: nowIso,
    };

    this.repository.upsertEntitlement(record);
    this.setCachedEntitlement(record, now.getTime());

    this.emitCloudEvent("entitlement.upserted", organizationId, metricKey, undefined, {
      entitlementId: record.id,
      planTier: record.planTier,
      hardLimit: record.hardLimit,
      softLimitRatio: record.softLimitRatio,
      aggregationMode: record.aggregationMode,
      allowOverage: record.allowOverage,
    });

    return record;
  }

  getEntitlement(
    organizationId: string,
    metricKey: string
  ): { readonly record: EntitlementRecord; readonly cacheHit: boolean } | undefined {
    const orgId = requireNonEmpty(organizationId, "organizationId");
    const metric = requireNonEmpty(metricKey, "metricKey");
    const key = this.cacheKey(orgId, metric);
    const nowMs = this.clock().getTime();
    const cached = this.entitlementCache.get(key);

    if (cached !== undefined) {
      if (nowMs < cached.expiresAtMs) {
        return { record: cached.record, cacheHit: true };
      }
      this.entitlementCache.delete(key);
    }

    const record = this.repository.getEntitlement(orgId, metric);
    if (record === undefined) {
      return undefined;
    }

    this.setCachedEntitlement(record, nowMs);
    return { record, cacheHit: false };
  }

  listEntitlements(organizationId: string): readonly EntitlementRecord[] {
    const orgId = requireNonEmpty(organizationId, "organizationId");
    return this.repository.listEntitlements(orgId);
  }

  invalidateEntitlementCache(organizationId?: string, metricKey?: string): void {
    if (organizationId === undefined) {
      this.entitlementCache.clear();
      return;
    }
    if (metricKey !== undefined) {
      this.entitlementCache.delete(this.cacheKey(organizationId, metricKey));
      return;
    }
    const prefix = `${organizationId}::`;
    for (const key of this.entitlementCache.keys()) {
      if (key.startsWith(prefix)) {
        this.entitlementCache.delete(key);
      }
    }
  }

  ingestUsageEvent(input: MeterUsageEventInput): IngestUsageResult {
    const organizationId = requireNonEmpty(input.organizationId, "organizationId");
    const idempotencyKey = requireNonEmpty(input.idempotencyKey, "idempotencyKey");
    const metricKey = requireNonEmpty(input.metricKey, "metricKey");
    const quantity = validateQuantity(input.quantity, "quantity");

    const existingEvent = this.repository.findEventByIdempotencyKey(organizationId, idempotencyKey);
    if (existingEvent !== undefined) {
      const existingRollup =
        this.repository.getRollup(organizationId, existingEvent.periodKey, existingEvent.metricKey) ??
        this.createEmptyRollup(
          organizationId,
          existingEvent.periodKey,
          existingEvent.metricKey,
          "sum",
          existingEvent.timestampIso
        );
      const entitlementLookup = this.getEntitlement(organizationId, existingEvent.metricKey);
      const evaluation =
        entitlementLookup !== undefined
          ? this.evaluateEntitlement({
              organizationId,
              metricKey: existingEvent.metricKey,
              periodKey: existingEvent.periodKey,
            })
          : undefined;
      return {
        deduplicated: true,
        event: existingEvent,
        rollup: existingRollup,
        evaluation,
      };
    }

    const now = this.clock();
    const recordedAtIso = now.toISOString();
    const timestampIso = input.timestampIso ?? recordedAtIso;
    let periodKey: string;
    try {
      periodKey = resolveBillingPeriodKey(timestampIso);
    } catch {
      throw new BillingMeteringError(
        "INVALID_TIMESTAMP",
        400,
        `Invalid timestampIso value: "${timestampIso}".`
      );
    }

    const quantityMicros = toMicros(quantity);
    const normalizedQuantity = fromMicros(quantityMicros);

    const event: RecordedMeterUsageEvent = {
      id: this.nextId("evt"),
      organizationId,
      idempotencyKey,
      metricKey,
      quantity: normalizedQuantity,
      quantityMicros,
      periodKey,
      timestampIso,
      recordedAtIso,
      stripeCustomerId: input.stripeCustomerId,
      stripeMeterEventName: input.stripeMeterEventName,
      metadata: input.metadata ? { ...input.metadata } : {},
    };

    this.repository.saveEvent(event);

    const entitlementLookup = this.getEntitlement(organizationId, metricKey);
    const aggregationMode: AggregationMode = entitlementLookup?.record.aggregationMode ?? "sum";

    const currentRollup = this.repository.getRollup(organizationId, periodKey, metricKey);
    const updatedRollup = this.computeNextRollup(currentRollup, event, aggregationMode, recordedAtIso);
    this.repository.saveRollup(updatedRollup);

    this.emitCloudEvent("usage.ingested", organizationId, metricKey, periodKey, {
      eventId: event.id,
      idempotencyKey: event.idempotencyKey,
      quantity: event.quantity,
      totalQuantity: updatedRollup.totalQuantity,
      eventCount: updatedRollup.eventCount,
      stripeMeterEventName: event.stripeMeterEventName,
    });

    if (entitlementLookup === undefined) {
      return {
        deduplicated: false,
        event,
        rollup: updatedRollup,
      };
    }

    const evaluation = this.evaluateEntitlement({
      organizationId,
      metricKey,
      periodKey,
    });

    const alert = this.maybeEmitThresholdAlert(evaluation, recordedAtIso);

    return {
      deduplicated: false,
      event,
      rollup: updatedRollup,
      alert,
      evaluation,
    };
  }

  evaluateEntitlement(input: EvaluateEntitlementInput): EntitlementEvaluationResult {
    const startMs = nowHighResMs();
    const organizationId = requireNonEmpty(input.organizationId, "organizationId");
    const metricKey = requireNonEmpty(input.metricKey, "metricKey");
    const requestedQuantity = validateQuantity(input.requestedQuantity ?? 0, "requestedQuantity");

    const now = this.clock();
    const evaluatedAtIso = now.toISOString();
    const periodKey =
      input.periodKey !== undefined
        ? validatePeriodKey(input.periodKey)
        : resolveBillingPeriodKey(evaluatedAtIso);

    const lookup = this.getEntitlement(organizationId, metricKey);
    if (lookup === undefined) {
      throw new BillingMeteringError(
        "ENTITLEMENT_NOT_FOUND",
        404,
        `No entitlement configured for organization "${organizationId}" and metric "${metricKey}".`
      );
    }

    const { record, cacheHit } = lookup;
    const rollup = this.repository.getRollup(organizationId, periodKey, metricKey);
    const usedMicros = rollup?.totalMicros ?? 0;
    const requestedMicros = toMicros(requestedQuantity);
    const projectedMicros = usedMicros + requestedMicros;
    const hardLimitMicros = toMicros(record.hardLimit);
    const softLimitMicros = Math.round(hardLimitMicros * record.softLimitRatio);

    let thresholdState: ThresholdState;
    if (hardLimitMicros === 0) {
      thresholdState = projectedMicros > 0 ? "hard_limit_exceeded" : "ok";
    } else if (projectedMicros >= hardLimitMicros) {
      thresholdState = "hard_limit_exceeded";
    } else if (projectedMicros >= softLimitMicros) {
      thresholdState = "soft_limit_reached";
    } else {
      thresholdState = "ok";
    }

    const allowed = projectedMicros <= hardLimitMicros || record.allowOverage;
    const remainingMicros = Math.max(0, hardLimitMicros - projectedMicros);
    const utilizationRatio =
      hardLimitMicros === 0
        ? projectedMicros > 0
          ? 1
          : 0
        : Number((projectedMicros / hardLimitMicros).toFixed(6));

    const evaluationDurationMs = Number(Math.max(0, nowHighResMs() - startMs).toFixed(4));

    return {
      organizationId,
      metricKey,
      periodKey,
      planTier: record.planTier,
      allowed,
      allowOverage: record.allowOverage,
      thresholdState,
      usedQuantity: fromMicros(usedMicros),
      requestedQuantity: fromMicros(requestedMicros),
      projectedQuantity: fromMicros(projectedMicros),
      hardLimit: record.hardLimit,
      softLimit: fromMicros(softLimitMicros),
      remainingQuantity: fromMicros(remainingMicros),
      utilizationRatio,
      cacheHit,
      evaluationDurationMs,
      evaluatedAtIso,
    };
  }

  getRollups(organizationId: string, periodKey?: string): readonly UsageRollupRecord[] {
    const orgId = requireNonEmpty(organizationId, "organizationId");
    const validatedPeriod = periodKey !== undefined ? validatePeriodKey(periodKey) : undefined;
    return this.repository.listRollups(orgId, validatedPeriod);
  }

  listAlerts(organizationId: string, periodKey?: string): readonly ThresholdAlert[] {
    const orgId = requireNonEmpty(organizationId, "organizationId");
    const validatedPeriod = periodKey !== undefined ? validatePeriodKey(periodKey) : undefined;
    return this.repository.listAlerts(orgId, validatedPeriod);
  }

  buildStripeMeterRollups(organizationId: string, periodKey: string): readonly StripeMeterRollupPayload[] {
    const orgId = requireNonEmpty(organizationId, "organizationId");
    const validatedPeriod = validatePeriodKey(periodKey);
    const rollups = this.repository.listRollups(orgId, validatedPeriod);
    const flushedAtIso = this.clock().toISOString();

    return rollups.map((rollup) => {
      const entitlement = this.repository.getEntitlement(orgId, rollup.metricKey);
      const payload: StripeMeterRollupPayload = {
        organizationId: orgId,
        stripeCustomerId: entitlement?.stripeCustomerId,
        metricKey: rollup.metricKey,
        periodKey: rollup.periodKey,
        value: rollup.totalQuantity,
        eventCount: rollup.eventCount,
        idempotencyKey: `stripe_rollup_${orgId}_${rollup.periodKey}_${rollup.metricKey}_${rollup.eventCount}`,
        flushedAtIso,
      };

      this.emitCloudEvent("stripe.rollup_flushed", orgId, rollup.metricKey, rollup.periodKey, {
        stripeCustomerId: payload.stripeCustomerId,
        value: payload.value,
        eventCount: payload.eventCount,
        idempotencyKey: payload.idempotencyKey,
      });

      return payload;
    });
  }

  getEmittedCloudEvents(organizationId?: string): readonly MeteringCloudEvent[] {
    if (organizationId === undefined) {
      return [...this.emittedEvents];
    }
    const orgId = requireNonEmpty(organizationId, "organizationId");
    return this.emittedEvents.filter((event) => event.data.organizationId === orgId);
  }

  private cacheKey(organizationId: string, metricKey: string): string {
    return `${organizationId}::${metricKey}`;
  }

  private setCachedEntitlement(record: EntitlementRecord, nowMs: number): void {
    this.entitlementCache.set(this.cacheKey(record.organizationId, record.metricKey), {
      record,
      expiresAtMs: nowMs + this.cacheTtlMs,
    });
  }

  private createEmptyRollup(
    organizationId: string,
    periodKey: string,
    metricKey: string,
    aggregationMode: AggregationMode,
    timestampIso: string
  ): UsageRollupRecord {
    return {
      organizationId,
      periodKey,
      metricKey,
      aggregationMode,
      totalQuantity: 0,
      totalMicros: 0,
      eventCount: 0,
      lastEventTimestampIso: timestampIso,
      updatedAtIso: timestampIso,
    };
  }

  private computeNextRollup(
    existing: UsageRollupRecord | undefined,
    event: RecordedMeterUsageEvent,
    aggregationMode: AggregationMode,
    updatedAtIso: string
  ): UsageRollupRecord {
    if (existing === undefined) {
      return {
        organizationId: event.organizationId,
        periodKey: event.periodKey,
        metricKey: event.metricKey,
        aggregationMode,
        totalQuantity: event.quantity,
        totalMicros: event.quantityMicros,
        eventCount: 1,
        lastEventTimestampIso: event.timestampIso,
        updatedAtIso,
      };
    }

    let nextMicros: number;
    let nextLastTimestamp = existing.lastEventTimestampIso;

    if (aggregationMode === "sum") {
      nextMicros = existing.totalMicros + event.quantityMicros;
      if (event.timestampIso > nextLastTimestamp) {
        nextLastTimestamp = event.timestampIso;
      }
    } else if (aggregationMode === "max") {
      nextMicros = Math.max(existing.totalMicros, event.quantityMicros);
      if (event.timestampIso > nextLastTimestamp) {
        nextLastTimestamp = event.timestampIso;
      }
    } else {
      if (event.timestampIso >= existing.lastEventTimestampIso) {
        nextMicros = event.quantityMicros;
        nextLastTimestamp = event.timestampIso;
      } else {
        nextMicros = existing.totalMicros;
      }
    }

    return {
      organizationId: existing.organizationId,
      periodKey: existing.periodKey,
      metricKey: existing.metricKey,
      aggregationMode,
      totalQuantity: fromMicros(nextMicros),
      totalMicros: nextMicros,
      eventCount: existing.eventCount + 1,
      lastEventTimestampIso: nextLastTimestamp,
      updatedAtIso,
    };
  }

  private maybeEmitThresholdAlert(
    evaluation: EntitlementEvaluationResult,
    triggeredAtIso: string
  ): ThresholdAlert | undefined {
    if (evaluation.thresholdState === "ok") {
      return undefined;
    }

    const state = evaluation.thresholdState;
    if (
      this.repository.hasAlert(evaluation.organizationId, evaluation.periodKey, evaluation.metricKey, state)
    ) {
      return undefined;
    }

    const alert: ThresholdAlert = {
      id: this.nextId("alrt"),
      organizationId: evaluation.organizationId,
      metricKey: evaluation.metricKey,
      periodKey: evaluation.periodKey,
      severity: state === "hard_limit_exceeded" ? "critical" : "warning",
      state,
      usedQuantity: evaluation.usedQuantity,
      hardLimit: evaluation.hardLimit,
      utilizationRatio: evaluation.utilizationRatio,
      triggeredAtIso,
    };

    this.repository.saveAlert(alert);

    const action: MeteringCloudEventAction =
      state === "hard_limit_exceeded" ? "threshold.hard_limit_exceeded" : "threshold.soft_limit_reached";

    this.emitCloudEvent(action, evaluation.organizationId, evaluation.metricKey, evaluation.periodKey, {
      alertId: alert.id,
      severity: alert.severity,
      usedQuantity: alert.usedQuantity,
      hardLimit: alert.hardLimit,
      utilizationRatio: alert.utilizationRatio,
      allowed: evaluation.allowed,
    });

    return alert;
  }

  private emitCloudEvent(
    action: MeteringCloudEventAction,
    organizationId: string,
    metricKey: string | undefined,
    periodKey: string | undefined,
    payload: Readonly<Record<string, unknown>>
  ): MeteringCloudEvent {
    const event: MeteringCloudEvent = {
      specversion: "1.0",
      id: this.nextId("ce"),
      type: METERING_CLOUDEVENT_TYPE,
      source: this.source,
      subject: metricKey ? `${organizationId}/${metricKey}` : organizationId,
      time: this.clock().toISOString(),
      datacontenttype: "application/json",
      data: {
        ownership: METERING_OWNERSHIP,
        contract: METERING_CONTRACT,
        adapterMode: METERING_ADAPTER_MODE,
        table: BILLING_ENTITLEMENTS_TABLE,
        action,
        organizationId,
        metricKey,
        periodKey,
        payload,
      },
    };

    this.emittedEvents.push(event);
    if (this.eventSink !== undefined) {
      this.eventSink(event);
    }
    return event;
  }

  private nextId(prefix: string): string {
    this.sequenceCounter += 1;
    return `${prefix}_${this.clock().getTime()}_${this.sequenceCounter}`;
  }
}
