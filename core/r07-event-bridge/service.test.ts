import { describe, expect, test } from "vitest";
import {
  BridgeAccessError,
  type RebacActorContext,
  createDeterministicId,
  createR07EventBridgeService,
} from "./index";

const TENANT_A_EDITOR: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-1",
  roles: ["editor"],
};

const TENANT_A_VIEWER: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-2",
  roles: ["viewer"],
};

const TENANT_B_ADMIN: RebacActorContext = {
  tenantId: "tenant-beta",
  actorId: "user-9",
  roles: ["admin"],
};

describe("R07EventTriggerBridgeService", () => {
  test("registers cookie-free subscriptions with deterministic FNV-1a IDs", () => {
    const service = createR07EventBridgeService({ now: () => 1_000 });
    const first = service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "checkout.abandoned",
      surveyId: "survey-exit-01",
      attributePredicates: [{ key: "cartValue", operator: "gte", value: 50 }],
      cooldownMs: 60_000,
      maxPromptsPerWindow: 2,
    });

    const expectedId = createDeterministicId("sub", [
      "tenant-alpha",
      "checkout.abandoned",
      "survey-exit-01",
      "cartValue:gte:50",
    ]);

    expect(first.subscriptionId).toBe(expectedId);
    expect(first.cookieFree).toBe(true);
    expect(service.listSubscriptions(TENANT_A_VIEWER)).toHaveLength(1);
  });

  test("evaluates matching R07 event batches with attribute predicates within latency budget", () => {
    let clock = 5_000;
    const service = createR07EventBridgeService({
      latencyBudgetMs: 20,
      now: () => {
        const current = clock;
        clock += 2;
        return current;
      },
    });

    service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "feature.used",
      surveyId: "survey-nps",
      attributePredicates: [
        { key: "plan", operator: "eq", value: "pro" },
        { key: "usageCount", operator: "gt", value: 3 },
      ],
      cooldownMs: 10_000,
      maxPromptsPerWindow: 3,
    });

    const result = service.evaluateBatch(TENANT_A_VIEWER, {
      events: [
        {
          eventName: "feature.used",
          clientSessionId: "sess-100",
          occurredAtMs: 5_010,
          attributes: { plan: "pro", usageCount: 5 },
        },
        {
          eventName: "feature.used",
          clientSessionId: "sess-101",
          occurredAtMs: 5_012,
          attributes: { plan: "free", usageCount: 5 },
        },
      ],
    });

    expect(result.cookieFree).toBe(true);
    expect(result.withinLatencyBudget).toBe(true);
    expect(result.latencyMs).toBeLessThan(20);
    expect(result.triggeredPrompts).toHaveLength(1);
    expect(result.triggeredPrompts[0]?.surveyId).toBe("survey-nps");
    expect(result.droppedEvents).toEqual([
      {
        eventName: "feature.used",
        clientSessionId: "sess-101",
        reason: "predicate_mismatch",
      },
    ]);
  });

  test("enforces client cooldown cap across consecutive matching events", () => {
    const service = createR07EventBridgeService({ now: () => 10_000 });
    service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "page.scroll_deep",
      surveyId: "survey-readability",
      cooldownMs: 30_000,
      maxPromptsPerWindow: 5,
    });

    const result = service.evaluateBatch(TENANT_A_EDITOR, {
      events: [
        {
          eventName: "page.scroll_deep",
          clientSessionId: "sess-cool",
          occurredAtMs: 10_000,
          attributes: {},
        },
        {
          eventName: "page.scroll_deep",
          clientSessionId: "sess-cool",
          occurredAtMs: 25_000,
          attributes: {},
        },
        {
          eventName: "page.scroll_deep",
          clientSessionId: "sess-cool",
          occurredAtMs: 45_000,
          attributes: {},
        },
      ],
    });

    expect(result.triggeredPrompts).toHaveLength(2);
    expect(result.droppedEvents).toEqual([
      {
        eventName: "page.scroll_deep",
        clientSessionId: "sess-cool",
        reason: "cooldown_active",
      },
    ]);
    expect(service.getMetrics(TENANT_A_VIEWER).totalCooldownSkips).toBe(1);
  });

  test("enforces maxPromptsPerWindow cap and resets once the sliding window expires", () => {
    const service = createR07EventBridgeService({ now: () => 1_000 });
    service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "search.zero_results",
      surveyId: "survey-search",
      cooldownMs: 1_000,
      maxPromptsPerWindow: 2,
      windowMs: 60_000,
    });

    const result = service.evaluateBatch(TENANT_A_EDITOR, {
      events: [
        { eventName: "search.zero_results", clientSessionId: "sess-w", occurredAtMs: 10_000, attributes: {} },
        { eventName: "search.zero_results", clientSessionId: "sess-w", occurredAtMs: 20_000, attributes: {} },
        { eventName: "search.zero_results", clientSessionId: "sess-w", occurredAtMs: 30_000, attributes: {} },
        { eventName: "search.zero_results", clientSessionId: "sess-w", occurredAtMs: 75_000, attributes: {} },
      ],
    });

    expect(result.triggeredPrompts).toHaveLength(3);
    expect(result.droppedEvents).toEqual([
      {
        eventName: "search.zero_results",
        clientSessionId: "sess-w",
        reason: "window_cap_reached",
      },
    ]);
    expect(service.getMetrics(TENANT_A_EDITOR).totalWindowCapSkips).toBe(1);
  });

  test("drops excess events above burst cap and records throttled metrics", () => {
    const service = createR07EventBridgeService({
      maxBurstEventsPerBatch: 2,
      now: () => 2_000,
    });

    service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "button.clicked",
      surveyId: "survey-click",
      cooldownMs: 0,
      maxPromptsPerWindow: 10,
    });

    const result = service.evaluateBatch(TENANT_A_EDITOR, {
      events: [
        { eventName: "button.clicked", clientSessionId: "s1", occurredAtMs: 2_001, attributes: {} },
        { eventName: "button.clicked", clientSessionId: "s2", occurredAtMs: 2_002, attributes: {} },
        { eventName: "button.clicked", clientSessionId: "s3", occurredAtMs: 2_003, attributes: {} },
        { eventName: "button.clicked", clientSessionId: "s4", occurredAtMs: 2_004, attributes: {} },
      ],
    });

    expect(result.processedCount).toBe(2);
    expect(result.throttledCount).toBe(2);
    expect(result.triggeredPrompts).toHaveLength(2);
    expect(result.droppedEvents.filter((d) => d.reason === "flood_dropped")).toHaveLength(2);
    expect(service.getMetrics(TENANT_A_EDITOR).totalThrottledEvents).toBe(2);
  });

  test("enforces tenant isolation and ReBAC role checks", () => {
    const service = createR07EventBridgeService({ now: () => 3_000 });
    const sub = service.registerSubscription(TENANT_A_EDITOR, {
      eventName: "onboarding.completed",
      surveyId: "survey-onboard",
      cooldownMs: 5_000,
      maxPromptsPerWindow: 1,
    });

    expect(() =>
      service.registerSubscription(TENANT_A_VIEWER, {
        eventName: "onboarding.completed",
        surveyId: "survey-onboard",
        cooldownMs: 5_000,
        maxPromptsPerWindow: 1,
      })
    ).toThrowError(BridgeAccessError);

    expect(service.listSubscriptions(TENANT_B_ADMIN)).toHaveLength(0);
    expect(() => service.deleteSubscription(TENANT_B_ADMIN, sub.subscriptionId)).toThrowError(
      BridgeAccessError
    );

    expect(service.deleteSubscription(TENANT_A_EDITOR, sub.subscriptionId)).toBe(true);
    expect(service.listSubscriptions(TENANT_A_EDITOR)).toHaveLength(0);
  });

  test("tracks latency budget breaches when batch evaluation exceeds 20ms", () => {
    const timestamps = [1_000, 1_025];
    let index = 0;
    const service = createR07EventBridgeService({
      latencyBudgetMs: 20,
      now: () => {
        const value = timestamps[index] ?? 1_025;
        index += 1;
        return value;
      },
    });

    const result = service.evaluateBatch(TENANT_A_VIEWER, {
      events: [
        {
          eventName: "unknown.event",
          clientSessionId: "sess-slow",
          occurredAtMs: 1_000,
          attributes: {},
        },
      ],
    });

    expect(result.latencyMs).toBe(25);
    expect(result.withinLatencyBudget).toBe(false);
    expect(service.getMetrics(TENANT_A_VIEWER).totalLatencyBudgetBreaches).toBe(1);
  });
});
