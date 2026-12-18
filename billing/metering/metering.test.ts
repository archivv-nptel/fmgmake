import { beforeEach, describe, expect, test } from "vitest";
import {
  BILLING_ENTITLEMENTS_TABLE,
  BillingMeteringError,
  BillingMeteringService,
  METERING_ADAPTER_MODE,
  METERING_CLOUDEVENT_TYPE,
  METERING_CONTRACT,
  METERING_OWNERSHIP,
  type MeteringCloudEvent,
} from "./index";

describe("BillingMeteringService (R22-F20)", () => {
  let currentTimeMs: number;
  let sinkEvents: MeteringCloudEvent[];
  let service: BillingMeteringService;

  beforeEach(() => {
    currentTimeMs = Date.parse("2026-12-17T10:00:00.000Z");
    sinkEvents = [];
    service = new BillingMeteringService({
      cacheTtlMs: 5_000,
      clock: () => new Date(currentTimeMs),
      eventSink: (event) => {
        sinkEvents.push(event);
      },
    });
  });

  test("upserts and retrieves self-serve plan entitlements backed by fmgmake_billing_entitlements_f20", () => {
    const entitlement = service.upsertEntitlement({
      organizationId: "org_alpha",
      planTier: "pro",
      metricKey: "api_requests",
      stripeCustomerId: "cus_alpha_001",
      stripeSubscriptionId: "sub_alpha_001",
      hardLimit: 10_000,
      softLimitRatio: 0.8,
      aggregationMode: "sum",
      allowOverage: false,
    });

    expect(entitlement.table).toBe(BILLING_ENTITLEMENTS_TABLE);
    expect(entitlement.organizationId).toBe("org_alpha");
    expect(entitlement.hardLimit).toBe(10_000);

    const list = service.listEntitlements("org_alpha");
    expect(list).toHaveLength(1);
    expect(list[0]?.stripeCustomerId).toBe("cus_alpha_001");
  });

  test("deduplicates meter events by idempotencyKey without double-counting", () => {
    service.upsertEntitlement({
      organizationId: "org_alpha",
      planTier: "starter",
      metricKey: "workflow_runs",
      hardLimit: 100,
    });

    const first = service.ingestUsageEvent({
      organizationId: "org_alpha",
      idempotencyKey: "evt_idem_001",
      metricKey: "workflow_runs",
      quantity: 25,
      timestampIso: "2026-12-17T10:05:00.000Z",
    });

    const duplicate = service.ingestUsageEvent({
      organizationId: "org_alpha",
      idempotencyKey: "evt_idem_001",
      metricKey: "workflow_runs",
      quantity: 25,
      timestampIso: "2026-12-17T10:05:00.000Z",
    });

    expect(first.deduplicated).toBe(false);
    expect(duplicate.deduplicated).toBe(true);
    expect(duplicate.event.id).toBe(first.event.id);
    expect(duplicate.rollup.totalQuantity).toBe(25);
    expect(duplicate.rollup.eventCount).toBe(1);
  });

  test("maintains exact decimal usage accounting without floating-point drift", () => {
    service.upsertEntitlement({
      organizationId: "org_decimal",
      planTier: "pro",
      metricKey: "compute_hours",
      hardLimit: 10,
    });

    service.ingestUsageEvent({
      organizationId: "org_decimal",
      idempotencyKey: "dec_1",
      metricKey: "compute_hours",
      quantity: 0.1,
    });
    service.ingestUsageEvent({
      organizationId: "org_decimal",
      idempotencyKey: "dec_2",
      metricKey: "compute_hours",
      quantity: 0.2,
    });
    const third = service.ingestUsageEvent({
      organizationId: "org_decimal",
      idempotencyKey: "dec_3",
      metricKey: "compute_hours",
      quantity: 0.3,
    });

    expect(third.rollup.totalQuantity).toBe(0.6);
    expect(third.rollup.totalMicros).toBe(600_000);
    expect(third.evaluation?.remainingQuantity).toBe(9.4);
  });

  test("rolls up usage separately by billing period window and metric key", () => {
    service.ingestUsageEvent({
      organizationId: "org_win",
      idempotencyKey: "nov_1",
      metricKey: "tokens",
      quantity: 400,
      timestampIso: "2026-11-30T23:59:59.000Z",
    });
    service.ingestUsageEvent({
      organizationId: "org_win",
      idempotencyKey: "dec_1",
      metricKey: "tokens",
      quantity: 150,
      timestampIso: "2026-12-01T00:00:00.000Z",
    });
    service.ingestUsageEvent({
      organizationId: "org_win",
      idempotencyKey: "dec_2",
      metricKey: "storage_gb",
      quantity: 12.5,
      timestampIso: "2026-12-10T12:00:00.000Z",
    });

    const novRollups = service.getRollups("org_win", "2026-11");
    const decRollups = service.getRollups("org_win", "2026-12");

    expect(novRollups).toHaveLength(1);
    expect(novRollups[0]?.totalQuantity).toBe(400);
    expect(decRollups).toHaveLength(2);
    expect(decRollups.find((r) => r.metricKey === "tokens")?.totalQuantity).toBe(150);
    expect(decRollups.find((r) => r.metricKey === "storage_gb")?.totalQuantity).toBe(12.5);
  });

  test("supports max and last_during_period aggregation modes", () => {
    service.upsertEntitlement({
      organizationId: "org_agg",
      planTier: "enterprise",
      metricKey: "peak_seats",
      hardLimit: 500,
      aggregationMode: "max",
    });
    service.upsertEntitlement({
      organizationId: "org_agg",
      planTier: "enterprise",
      metricKey: "active_workspaces",
      hardLimit: 50,
      aggregationMode: "last_during_period",
    });

    service.ingestUsageEvent({
      organizationId: "org_agg",
      idempotencyKey: "max_1",
      metricKey: "peak_seats",
      quantity: 42,
      timestampIso: "2026-12-10T10:00:00.000Z",
    });
    const maxResult = service.ingestUsageEvent({
      organizationId: "org_agg",
      idempotencyKey: "max_2",
      metricKey: "peak_seats",
      quantity: 18,
      timestampIso: "2026-12-11T10:00:00.000Z",
    });
    expect(maxResult.rollup.totalQuantity).toBe(42);

    service.ingestUsageEvent({
      organizationId: "org_agg",
      idempotencyKey: "last_1",
      metricKey: "active_workspaces",
      quantity: 9,
      timestampIso: "2026-12-12T10:00:00.000Z",
    });
    const outOfOrder = service.ingestUsageEvent({
      organizationId: "org_agg",
      idempotencyKey: "last_2",
      metricKey: "active_workspaces",
      quantity: 3,
      timestampIso: "2026-12-11T10:00:00.000Z",
    });
    expect(outOfOrder.rollup.totalQuantity).toBe(9);

    const newer = service.ingestUsageEvent({
      organizationId: "org_agg",
      idempotencyKey: "last_3",
      metricKey: "active_workspaces",
      quantity: 14,
      timestampIso: "2026-12-13T10:00:00.000Z",
    });
    expect(newer.rollup.totalQuantity).toBe(14);
  });

  test("enforces strict organizationId tenant isolation across all reads and writes", () => {
    service.upsertEntitlement({
      organizationId: "org_one",
      planTier: "pro",
      metricKey: "api_calls",
      hardLimit: 100,
    });
    service.upsertEntitlement({
      organizationId: "org_two",
      planTier: "free",
      metricKey: "api_calls",
      hardLimit: 10,
    });

    service.ingestUsageEvent({
      organizationId: "org_one",
      idempotencyKey: "shared_key",
      metricKey: "api_calls",
      quantity: 85,
    });
    service.ingestUsageEvent({
      organizationId: "org_two",
      idempotencyKey: "shared_key",
      metricKey: "api_calls",
      quantity: 2,
    });

    const evalOne = service.evaluateEntitlement({
      organizationId: "org_one",
      metricKey: "api_calls",
    });
    const evalTwo = service.evaluateEntitlement({
      organizationId: "org_two",
      metricKey: "api_calls",
    });

    expect(evalOne.usedQuantity).toBe(85);
    expect(evalOne.thresholdState).toBe("soft_limit_reached");
    expect(evalTwo.usedQuantity).toBe(2);
    expect(evalTwo.thresholdState).toBe("ok");

    expect(service.listAlerts("org_one")).toHaveLength(1);
    expect(service.listAlerts("org_two")).toHaveLength(0);
    expect(
      service.getEmittedCloudEvents("org_two").every((event) => event.data.organizationId === "org_two")
    ).toBe(true);
  });

  test("serves cached entitlement evaluations under 10ms SLA and expires after TTL", () => {
    service.upsertEntitlement({
      organizationId: "org_cache",
      planTier: "pro",
      metricKey: "jobs",
      hardLimit: 500,
    });

    const warmHit = service.evaluateEntitlement({
      organizationId: "org_cache",
      metricKey: "jobs",
    });
    expect(warmHit.cacheHit).toBe(true);
    expect(warmHit.evaluationDurationMs).toBeLessThan(10);

    currentTimeMs += 6_000;
    const afterExpiry = service.evaluateEntitlement({
      organizationId: "org_cache",
      metricKey: "jobs",
    });
    expect(afterExpiry.cacheHit).toBe(false);

    const recached = service.evaluateEntitlement({
      organizationId: "org_cache",
      metricKey: "jobs",
    });
    expect(recached.cacheHit).toBe(true);
    expect(recached.evaluationDurationMs).toBeLessThan(10);
  });

  test("supports explicit cache invalidation by organization and metric", () => {
    service.upsertEntitlement({
      organizationId: "org_inv",
      planTier: "starter",
      metricKey: "emails",
      hardLimit: 200,
    });

    expect(service.getEntitlement("org_inv", "emails")?.cacheHit).toBe(true);
    service.invalidateEntitlementCache("org_inv", "emails");
    expect(service.getEntitlement("org_inv", "emails")?.cacheHit).toBe(false);
    expect(service.getEntitlement("org_inv", "emails")?.cacheHit).toBe(true);
  });

  test("emits soft limit alert once per period when crossing softLimitRatio", () => {
    service.upsertEntitlement({
      organizationId: "org_soft",
      planTier: "starter",
      metricKey: "renders",
      hardLimit: 100,
      softLimitRatio: 0.8,
    });

    const below = service.ingestUsageEvent({
      organizationId: "org_soft",
      idempotencyKey: "r1",
      metricKey: "renders",
      quantity: 70,
    });
    expect(below.alert).toBeUndefined();

    const crossed = service.ingestUsageEvent({
      organizationId: "org_soft",
      idempotencyKey: "r2",
      metricKey: "renders",
      quantity: 15,
    });
    expect(crossed.alert?.state).toBe("soft_limit_reached");
    expect(crossed.alert?.severity).toBe("warning");

    const secondInBand = service.ingestUsageEvent({
      organizationId: "org_soft",
      idempotencyKey: "r3",
      metricKey: "renders",
      quantity: 5,
    });
    expect(secondInBand.alert).toBeUndefined();
    expect(service.listAlerts("org_soft", "2026-12")).toHaveLength(1);
  });

  test("triggers hard limit alert, blocks when allowOverage is false, and permits when true", () => {
    service.upsertEntitlement({
      organizationId: "org_hard",
      planTier: "free",
      metricKey: "exports",
      hardLimit: 10,
      allowOverage: false,
    });

    const hitHard = service.ingestUsageEvent({
      organizationId: "org_hard",
      idempotencyKey: "e1",
      metricKey: "exports",
      quantity: 10,
    });
    expect(hitHard.alert?.state).toBe("hard_limit_exceeded");
    expect(hitHard.alert?.severity).toBe("critical");

    const blocked = service.evaluateEntitlement({
      organizationId: "org_hard",
      metricKey: "exports",
      requestedQuantity: 1,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.thresholdState).toBe("hard_limit_exceeded");

    service.upsertEntitlement({
      organizationId: "org_hard",
      planTier: "pro",
      metricKey: "exports",
      hardLimit: 10,
      allowOverage: true,
    });
    const overageAllowed = service.evaluateEntitlement({
      organizationId: "org_hard",
      metricKey: "exports",
      requestedQuantity: 5,
    });
    expect(overageAllowed.allowed).toBe(true);
    expect(overageAllowed.projectedQuantity).toBe(15);
  });

  test("projects requested quantity in evaluateEntitlement without mutating rollups", () => {
    service.upsertEntitlement({
      organizationId: "org_proj",
      planTier: "starter",
      metricKey: "seats",
      hardLimit: 20,
      softLimitRatio: 0.75,
    });
    service.ingestUsageEvent({
      organizationId: "org_proj",
      idempotencyKey: "s1",
      metricKey: "seats",
      quantity: 10,
    });

    const evaluation = service.evaluateEntitlement({
      organizationId: "org_proj",
      metricKey: "seats",
      requestedQuantity: 6,
    });

    expect(evaluation.usedQuantity).toBe(10);
    expect(evaluation.projectedQuantity).toBe(16);
    expect(evaluation.remainingQuantity).toBe(4);
    expect(evaluation.thresholdState).toBe("soft_limit_reached");
    expect(service.getRollups("org_proj", "2026-12")[0]?.totalQuantity).toBe(10);
  });

  test("builds Stripe meter rollup payloads and emits stripe.rollup_flushed CloudEvents", () => {
    service.upsertEntitlement({
      organizationId: "org_stripe",
      planTier: "enterprise",
      metricKey: "ai_credits",
      stripeCustomerId: "cus_stripe_999",
      hardLimit: 1000,
    });
    service.ingestUsageEvent({
      organizationId: "org_stripe",
      idempotencyKey: "ai_1",
      metricKey: "ai_credits",
      quantity: 120.25,
    });
    service.ingestUsageEvent({
      organizationId: "org_stripe",
      idempotencyKey: "ai_2",
      metricKey: "ai_credits",
      quantity: 79.75,
    });

    const payloads = service.buildStripeMeterRollups("org_stripe", "2026-12");
    expect(payloads).toHaveLength(1);
    expect(payloads[0]?.stripeCustomerId).toBe("cus_stripe_999");
    expect(payloads[0]?.value).toBe(200);
    expect(payloads[0]?.eventCount).toBe(2);
    expect(payloads[0]?.idempotencyKey).toBe("stripe_rollup_org_stripe_2026-12_ai_credits_2");

    const flushEvents = sinkEvents.filter((event) => event.data.action === "stripe.rollup_flushed");
    expect(flushEvents).toHaveLength(1);
    expect(flushEvents[0]?.type).toBe(METERING_CLOUDEVENT_TYPE);
  });

  test("emits CloudEvents v1.0 with OWN-14 telemetry contract metadata", () => {
    service.upsertEntitlement({
      organizationId: "org_ce",
      planTier: "pro",
      metricKey: "webhooks",
      hardLimit: 50,
    });

    expect(sinkEvents).toHaveLength(1);
    const event = sinkEvents[0];
    expect(event?.specversion).toBe("1.0");
    expect(event?.type).toBe(METERING_CLOUDEVENT_TYPE);
    expect(event?.data.ownership).toBe(METERING_OWNERSHIP);
    expect(event?.data.contract).toBe(METERING_CONTRACT);
    expect(event?.data.adapterMode).toBe(METERING_ADAPTER_MODE);
    expect(event?.data.table).toBe(BILLING_ENTITLEMENTS_TABLE);
  });

  test("throws structured BillingMeteringError on invalid inputs or missing entitlements", () => {
    expect(() =>
      service.ingestUsageEvent({
        organizationId: "   ",
        idempotencyKey: "k1",
        metricKey: "m1",
        quantity: 1,
      })
    ).toThrow(BillingMeteringError);

    expect(() =>
      service.ingestUsageEvent({
        organizationId: "org_err",
        idempotencyKey: "k2",
        metricKey: "m1",
        quantity: -5,
      })
    ).toThrow(BillingMeteringError);

    expect(() =>
      service.upsertEntitlement({
        organizationId: "org_err",
        planTier: "pro",
        metricKey: "m1",
        hardLimit: 100,
        softLimitRatio: 1.5,
      })
    ).toThrow(BillingMeteringError);

    expect(() =>
      service.evaluateEntitlement({
        organizationId: "org_err",
        metricKey: "missing_metric",
      })
    ).toThrow(BillingMeteringError);
  });
});
