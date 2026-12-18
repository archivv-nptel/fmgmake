import type {
  AttributePredicate,
  AttributeValue,
  BatchEvaluationResult,
  BridgeConfig,
  BridgeErrorCode,
  BridgeMetricsSnapshot,
  DroppedEventRecord,
  EvaluateBatchInput,
  MatchedPromptTrigger,
  PredicateOperator,
  R07BehavioralEvent,
  RebacActorContext,
  RebacRole,
  RegisterSubscriptionInput,
  TriggerSubscription,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const DEFAULT_LATENCY_BUDGET_MS = 20;
const DEFAULT_MAX_BURST_EVENTS = 50;
const DEFAULT_WINDOW_MS = 3_600_000;

const WRITE_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "editor"]);
const READ_ROLES: ReadonlySet<RebacRole> = new Set(["owner", "admin", "editor", "viewer"]);

interface MutableMetrics {
  totalBatchesEvaluated: number;
  totalEventsProcessed: number;
  totalPromptsTriggered: number;
  totalThrottledEvents: number;
  totalCooldownSkips: number;
  totalWindowCapSkips: number;
  totalLatencyBudgetBreaches: number;
  maxObservedLatencyMs: number;
}

export class BridgeAccessError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = "BridgeAccessError";
    this.code = code;
  }
}

export function fnv1aHex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function createDeterministicId(prefix: string, parts: readonly string[]): string {
  const payload = parts.join("|");
  const primary = fnv1aHex(payload);
  const secondary = fnv1aHex(`${prefix}:${payload}`);
  return `${prefix}_${primary}${secondary}`;
}

function createEmptyMetrics(): MutableMetrics {
  return {
    totalBatchesEvaluated: 0,
    totalEventsProcessed: 0,
    totalPromptsTriggered: 0,
    totalThrottledEvents: 0,
    totalCooldownSkips: 0,
    totalWindowCapSkips: 0,
    totalLatencyBudgetBreaches: 0,
    maxObservedLatencyMs: 0,
  };
}

function assertActorAuthorized(actor: RebacActorContext, allowedRoles: ReadonlySet<RebacRole>): void {
  if (!actor.tenantId.trim() || !actor.actorId.trim()) {
    throw new BridgeAccessError("INVALID_ACTOR", "Actor context requires non-empty tenantId and actorId.");
  }
  const hasPermission = actor.roles.some((role) => allowedRoles.has(role));
  if (!hasPermission) {
    throw new BridgeAccessError("FORBIDDEN", "Actor lacks required ReBAC role for this operation.");
  }
}

function compareNumericValues(
  actual: AttributeValue,
  expected: AttributeValue,
  op: PredicateOperator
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

function matchesPredicate(
  attributes: Readonly<Record<string, AttributeValue>>,
  predicate: AttributePredicate
): boolean {
  const actual = attributes[predicate.key];
  if (actual === undefined) {
    return false;
  }
  if (predicate.operator === "eq") {
    return actual === predicate.value;
  }
  if (predicate.operator === "neq") {
    return actual !== predicate.value;
  }
  if (predicate.operator === "contains") {
    return (
      typeof actual === "string" && typeof predicate.value === "string" && actual.includes(predicate.value)
    );
  }
  return compareNumericValues(actual, predicate.value, predicate.operator);
}

function matchesAllPredicates(
  attributes: Readonly<Record<string, AttributeValue>>,
  predicates: readonly AttributePredicate[]
): boolean {
  return predicates.every((predicate) => matchesPredicate(attributes, predicate));
}

function serializePredicates(predicates: readonly AttributePredicate[]): string {
  return predicates.map((p) => `${p.key}:${p.operator}:${String(p.value)}`).join(",");
}

function validateSubscriptionInput(input: RegisterSubscriptionInput): void {
  if (!input.eventName.trim() || !input.surveyId.trim()) {
    throw new BridgeAccessError("VALIDATION_ERROR", "eventName and surveyId must be non-empty.");
  }
  if (input.cooldownMs < 0 || !Number.isFinite(input.cooldownMs)) {
    throw new BridgeAccessError("VALIDATION_ERROR", "cooldownMs must be a non-negative finite number.");
  }
  if (input.maxPromptsPerWindow < 1 || !Number.isInteger(input.maxPromptsPerWindow)) {
    throw new BridgeAccessError("VALIDATION_ERROR", "maxPromptsPerWindow must be a positive integer.");
  }
  if (input.windowMs !== undefined && (input.windowMs <= 0 || !Number.isFinite(input.windowMs))) {
    throw new BridgeAccessError("VALIDATION_ERROR", "windowMs must be a positive finite number.");
  }
}

export class R07EventTriggerBridgeService {
  private readonly latencyBudgetMs: number;
  private readonly maxBurstEventsPerBatch: number;
  private readonly defaultWindowMs: number;
  private readonly now: () => number;

  private readonly subscriptionsByTenant = new Map<string, Map<string, TriggerSubscription>>();
  private readonly promptHistory = new Map<string, number[]>();
  private readonly metricsByTenant = new Map<string, MutableMetrics>();

  constructor(config: BridgeConfig = {}) {
    this.latencyBudgetMs = config.latencyBudgetMs ?? DEFAULT_LATENCY_BUDGET_MS;
    this.maxBurstEventsPerBatch = config.maxBurstEventsPerBatch ?? DEFAULT_MAX_BURST_EVENTS;
    this.defaultWindowMs = config.defaultWindowMs ?? DEFAULT_WINDOW_MS;
    this.now = config.now ?? (() => Date.now());
  }

  registerSubscription(actor: RebacActorContext, input: RegisterSubscriptionInput): TriggerSubscription {
    assertActorAuthorized(actor, WRITE_ROLES);
    validateSubscriptionInput(input);

    const predicates = input.attributePredicates ? [...input.attributePredicates] : [];
    const windowMs = input.windowMs ?? this.defaultWindowMs;
    const subscriptionId = createDeterministicId("sub", [
      actor.tenantId,
      input.eventName,
      input.surveyId,
      serializePredicates(predicates),
    ]);

    const subscription: TriggerSubscription = {
      subscriptionId,
      tenantId: actor.tenantId,
      eventName: input.eventName,
      surveyId: input.surveyId,
      attributePredicates: predicates,
      cooldownMs: input.cooldownMs,
      maxPromptsPerWindow: input.maxPromptsPerWindow,
      windowMs,
      cookieFree: true,
      enabled: input.enabled ?? true,
      createdAtMs: this.now(),
      createdBy: actor.actorId,
    };

    const tenantSubs = this.getOrCreateTenantSubscriptions(actor.tenantId);
    tenantSubs.set(subscriptionId, subscription);
    return subscription;
  }

  listSubscriptions(actor: RebacActorContext): readonly TriggerSubscription[] {
    assertActorAuthorized(actor, READ_ROLES);
    const tenantSubs = this.subscriptionsByTenant.get(actor.tenantId);
    return tenantSubs ? Array.from(tenantSubs.values()) : [];
  }

  deleteSubscription(actor: RebacActorContext, subscriptionId: string): boolean {
    assertActorAuthorized(actor, WRITE_ROLES);
    const tenantSubs = this.subscriptionsByTenant.get(actor.tenantId);
    if (!tenantSubs || !tenantSubs.has(subscriptionId)) {
      throw new BridgeAccessError("NOT_FOUND", `Subscription ${subscriptionId} not found for tenant.`);
    }
    tenantSubs.delete(subscriptionId);
    return true;
  }

  evaluateBatch(actor: RebacActorContext, input: EvaluateBatchInput): BatchEvaluationResult {
    assertActorAuthorized(actor, READ_ROLES);

    const startMs = this.now();
    const metrics = this.getOrCreateMetrics(actor.tenantId);
    const activeSubs = this.getActiveSubscriptions(actor.tenantId);
    const acceptedEvents = input.events.slice(0, this.maxBurstEventsPerBatch);
    const overflowEvents = input.events.slice(this.maxBurstEventsPerBatch);

    const triggeredPrompts: MatchedPromptTrigger[] = [];
    const droppedEvents: DroppedEventRecord[] = [];

    for (const event of acceptedEvents) {
      const eventTimeMs = event.occurredAtMs ?? input.receivedAtMs ?? startMs;
      this.evaluateSingleEvent(
        actor.tenantId,
        event,
        eventTimeMs,
        activeSubs,
        metrics,
        triggeredPrompts,
        droppedEvents
      );
    }

    for (const overflow of overflowEvents) {
      droppedEvents.push({
        eventName: overflow.eventName,
        clientSessionId: overflow.clientSessionId,
        reason: "flood_dropped",
      });
    }

    const throttledCount = overflowEvents.length;
    const endMs = this.now();
    const latencyMs = Math.max(0, endMs - startMs);
    const withinLatencyBudget = latencyMs < this.latencyBudgetMs;

    this.recordBatchMetrics(
      metrics,
      acceptedEvents.length,
      triggeredPrompts.length,
      throttledCount,
      latencyMs,
      withinLatencyBudget
    );

    const batchId = createDeterministicId("bat", [
      actor.tenantId,
      String(input.receivedAtMs ?? startMs),
      String(input.events.length),
      String(triggeredPrompts.length),
    ]);

    return {
      batchId,
      tenantId: actor.tenantId,
      cookieFree: true,
      processedCount: acceptedEvents.length,
      triggeredPrompts,
      droppedEvents,
      throttledCount,
      latencyMs,
      latencyBudgetMs: this.latencyBudgetMs,
      withinLatencyBudget,
    };
  }

  getMetrics(actor: RebacActorContext): BridgeMetricsSnapshot {
    assertActorAuthorized(actor, READ_ROLES);
    const metrics = this.getOrCreateMetrics(actor.tenantId);
    const activeSubscriptions = this.getActiveSubscriptions(actor.tenantId).length;

    return {
      tenantId: actor.tenantId,
      cookieFree: true,
      activeSubscriptions,
      totalBatchesEvaluated: metrics.totalBatchesEvaluated,
      totalEventsProcessed: metrics.totalEventsProcessed,
      totalPromptsTriggered: metrics.totalPromptsTriggered,
      totalThrottledEvents: metrics.totalThrottledEvents,
      totalCooldownSkips: metrics.totalCooldownSkips,
      totalWindowCapSkips: metrics.totalWindowCapSkips,
      totalLatencyBudgetBreaches: metrics.totalLatencyBudgetBreaches,
      maxObservedLatencyMs: metrics.maxObservedLatencyMs,
    };
  }

  private getOrCreateTenantSubscriptions(tenantId: string): Map<string, TriggerSubscription> {
    let tenantSubs = this.subscriptionsByTenant.get(tenantId);
    if (!tenantSubs) {
      tenantSubs = new Map<string, TriggerSubscription>();
      this.subscriptionsByTenant.set(tenantId, tenantSubs);
    }
    return tenantSubs;
  }

  private getActiveSubscriptions(tenantId: string): readonly TriggerSubscription[] {
    const tenantSubs = this.subscriptionsByTenant.get(tenantId);
    if (!tenantSubs) {
      return [];
    }
    return Array.from(tenantSubs.values()).filter((sub) => sub.enabled);
  }

  private getOrCreateMetrics(tenantId: string): MutableMetrics {
    let metrics = this.metricsByTenant.get(tenantId);
    if (!metrics) {
      metrics = createEmptyMetrics();
      this.metricsByTenant.set(tenantId, metrics);
    }
    return metrics;
  }

  private evaluateSingleEvent(
    tenantId: string,
    event: R07BehavioralEvent,
    eventTimeMs: number,
    activeSubs: readonly TriggerSubscription[],
    metrics: MutableMetrics,
    triggeredPrompts: MatchedPromptTrigger[],
    droppedEvents: DroppedEventRecord[]
  ): void {
    const matchingNameSubs = activeSubs.filter((sub) => sub.eventName === event.eventName);
    if (matchingNameSubs.length === 0) {
      droppedEvents.push({
        eventName: event.eventName,
        clientSessionId: event.clientSessionId,
        reason: "no_subscription",
      });
      return;
    }

    let matchedAnyPredicate = false;
    for (const sub of matchingNameSubs) {
      if (!matchesAllPredicates(event.attributes, sub.attributePredicates)) {
        continue;
      }
      matchedAnyPredicate = true;
      this.applySubscriptionToEvent(
        tenantId,
        event,
        eventTimeMs,
        sub,
        metrics,
        triggeredPrompts,
        droppedEvents
      );
    }

    if (!matchedAnyPredicate) {
      droppedEvents.push({
        eventName: event.eventName,
        clientSessionId: event.clientSessionId,
        reason: "predicate_mismatch",
      });
    }
  }

  private applySubscriptionToEvent(
    tenantId: string,
    event: R07BehavioralEvent,
    eventTimeMs: number,
    sub: TriggerSubscription,
    metrics: MutableMetrics,
    triggeredPrompts: MatchedPromptTrigger[],
    droppedEvents: DroppedEventRecord[]
  ): void {
    const historyKey = `${tenantId}::${sub.subscriptionId}::${event.clientSessionId}`;
    const existing = this.promptHistory.get(historyKey) ?? [];
    const windowStartMs = eventTimeMs - sub.windowMs;
    const recent = existing.filter((ts) => ts >= windowStartMs);

    const lastPromptTs = recent.length > 0 ? recent[recent.length - 1] : undefined;
    if (lastPromptTs !== undefined && eventTimeMs - lastPromptTs < sub.cooldownMs) {
      metrics.totalCooldownSkips += 1;
      droppedEvents.push({
        eventName: event.eventName,
        clientSessionId: event.clientSessionId,
        reason: "cooldown_active",
      });
      this.promptHistory.set(historyKey, recent);
      return;
    }

    if (recent.length >= sub.maxPromptsPerWindow) {
      metrics.totalWindowCapSkips += 1;
      droppedEvents.push({
        eventName: event.eventName,
        clientSessionId: event.clientSessionId,
        reason: "window_cap_reached",
      });
      this.promptHistory.set(historyKey, recent);
      return;
    }

    recent.push(eventTimeMs);
    this.promptHistory.set(historyKey, recent);

    const triggerId = createDeterministicId("trg", [
      tenantId,
      sub.subscriptionId,
      event.clientSessionId,
      String(eventTimeMs),
    ]);

    triggeredPrompts.push({
      triggerId,
      subscriptionId: sub.subscriptionId,
      surveyId: sub.surveyId,
      eventName: event.eventName,
      clientSessionId: event.clientSessionId,
      cookieFree: true,
      evaluatedAtMs: eventTimeMs,
    });
  }

  private recordBatchMetrics(
    metrics: MutableMetrics,
    processedCount: number,
    triggeredCount: number,
    throttledCount: number,
    latencyMs: number,
    withinLatencyBudget: boolean
  ): void {
    metrics.totalBatchesEvaluated += 1;
    metrics.totalEventsProcessed += processedCount;
    metrics.totalPromptsTriggered += triggeredCount;
    metrics.totalThrottledEvents += throttledCount;
    metrics.maxObservedLatencyMs = Math.max(metrics.maxObservedLatencyMs, latencyMs);
    if (!withinLatencyBudget) {
      metrics.totalLatencyBudgetBreaches += 1;
    }
  }
}

export function createR07EventBridgeService(config?: BridgeConfig): R07EventTriggerBridgeService {
  return new R07EventTriggerBridgeService(config);
}
