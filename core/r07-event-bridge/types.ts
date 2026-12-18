export type RebacRole = "owner" | "admin" | "editor" | "viewer";

export interface RebacActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly RebacRole[];
}

export type PredicateOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains";

export type AttributeValue = string | number | boolean;

export interface AttributePredicate {
  readonly key: string;
  readonly operator: PredicateOperator;
  readonly value: AttributeValue;
}

export interface RegisterSubscriptionInput {
  readonly eventName: string;
  readonly surveyId: string;
  readonly attributePredicates?: readonly AttributePredicate[];
  readonly cooldownMs: number;
  readonly maxPromptsPerWindow: number;
  readonly windowMs?: number;
  readonly enabled?: boolean;
}

export interface TriggerSubscription {
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly eventName: string;
  readonly surveyId: string;
  readonly attributePredicates: readonly AttributePredicate[];
  readonly cooldownMs: number;
  readonly maxPromptsPerWindow: number;
  readonly windowMs: number;
  readonly cookieFree: true;
  readonly enabled: boolean;
  readonly createdAtMs: number;
  readonly createdBy: string;
}

export interface R07BehavioralEvent {
  readonly eventId?: string;
  readonly eventName: string;
  readonly clientSessionId: string;
  readonly occurredAtMs?: number;
  readonly attributes: Readonly<Record<string, AttributeValue>>;
}

export interface EvaluateBatchInput {
  readonly events: readonly R07BehavioralEvent[];
  readonly receivedAtMs?: number;
}

export type DropReason =
  | "cooldown_active"
  | "window_cap_reached"
  | "flood_dropped"
  | "predicate_mismatch"
  | "no_subscription";

export interface MatchedPromptTrigger {
  readonly triggerId: string;
  readonly subscriptionId: string;
  readonly surveyId: string;
  readonly eventName: string;
  readonly clientSessionId: string;
  readonly cookieFree: true;
  readonly evaluatedAtMs: number;
}

export interface DroppedEventRecord {
  readonly eventName: string;
  readonly clientSessionId: string;
  readonly reason: DropReason;
}

export interface BatchEvaluationResult {
  readonly batchId: string;
  readonly tenantId: string;
  readonly cookieFree: true;
  readonly processedCount: number;
  readonly triggeredPrompts: readonly MatchedPromptTrigger[];
  readonly droppedEvents: readonly DroppedEventRecord[];
  readonly throttledCount: number;
  readonly latencyMs: number;
  readonly latencyBudgetMs: number;
  readonly withinLatencyBudget: boolean;
}

export interface BridgeMetricsSnapshot {
  readonly tenantId: string;
  readonly cookieFree: true;
  readonly activeSubscriptions: number;
  readonly totalBatchesEvaluated: number;
  readonly totalEventsProcessed: number;
  readonly totalPromptsTriggered: number;
  readonly totalThrottledEvents: number;
  readonly totalCooldownSkips: number;
  readonly totalWindowCapSkips: number;
  readonly totalLatencyBudgetBreaches: number;
  readonly maxObservedLatencyMs: number;
}

export interface BridgeConfig {
  readonly latencyBudgetMs?: number;
  readonly maxBurstEventsPerBatch?: number;
  readonly defaultWindowMs?: number;
  readonly now?: () => number;
}

export type BridgeErrorCode = "FORBIDDEN" | "INVALID_ACTOR" | "NOT_FOUND" | "VALIDATION_ERROR";
