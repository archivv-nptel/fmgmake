import { describe, expect, test } from "vitest";
import { GENESIS_HASH, ZeroMtuMeteringError, computeFnv1aHash, createZeroMtuMeteringService } from "./index";
import type { RebacActorContext } from "./index";

function makeActor(
  tenantId: string,
  roles: RebacActorContext["roles"] = ["owner"],
  permissions: readonly string[] = []
): RebacActorContext {
  return {
    actorId: `actor_${tenantId}`,
    tenantId,
    roles,
    permissions,
  };
}

describe("ZeroMtuMeteringService (R22-F44)", () => {
  test("meters valid responses and guarantees mtuOverageCents is always 0 regardless of MAU count", () => {
    const service = createZeroMtuMeteringService({
      includedResponses: 5,
      overageRateCentsPerThousand: 250,
    });
    const actor = makeActor("tenant-alpha");

    const decision = service.recordResponse(actor, "tenant-alpha", {
      responseId: "resp-1",
      formId: "form-onboarding",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 500_000,
      signals: {
        botScore: 0.12,
        honeypotTripped: false,
        idempotencyKey: "idem-001",
      },
      recordedAt: "2026-12-18T10:00:00.000Z",
    });

    expect(decision.accepted).toBe(true);
    expect(decision.billable).toBe(true);
    expect(decision.entry.billableUnits).toBe(1);
    expect(decision.entry.previousHash).toBe(GENESIS_HASH);

    const summary = service.generateR20BillingExport(
      actor,
      "tenant-alpha",
      "2026-12",
      "2026-12-18T12:00:00.000Z"
    );
    expect(summary.billableResponses).toBe(1);
    expect(summary.monthlyActiveUsersObserved).toBe(500_000);
    expect(summary.mtuOverageCents).toBe(0);
    expect(summary.responseOverageCents).toBe(0);
    expect(summary.totalOverageCents).toBe(0);
  });

  test("applies F14 bot-flood shield for high bot-score submissions without billing", () => {
    const service = createZeroMtuMeteringService({ maxBotScore: 0.7 });
    const actor = makeActor("tenant-shield");

    const decision = service.recordResponse(actor, "tenant-shield", {
      responseId: "resp-bot-1",
      formId: "form-signup",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 12_000,
      signals: {
        botScore: 0.91,
        honeypotTripped: false,
        idempotencyKey: "idem-bot-1",
      },
      recordedAt: "2026-12-18T10:05:00.000Z",
    });

    expect(decision.accepted).toBe(false);
    expect(decision.billable).toBe(false);
    expect(decision.entry.status).toBe("shielded");
    expect(decision.entry.billableUnits).toBe(0);
    expect(decision.entry.shieldReasons).toEqual(["high_bot_score"]);
  });

  test("applies F14 bot-flood shield for honeypot-tripped submissions without billing", () => {
    const service = createZeroMtuMeteringService();
    const actor = makeActor("tenant-honey");

    const decision = service.recordResponse(actor, "tenant-honey", {
      responseId: "resp-honey-1",
      formId: "form-contact",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 4_500,
      signals: {
        botScore: 0.05,
        honeypotTripped: true,
        idempotencyKey: "idem-honey-1",
      },
      recordedAt: "2026-12-18T10:10:00.000Z",
    });

    expect(decision.accepted).toBe(false);
    expect(decision.billable).toBe(false);
    expect(decision.entry.shieldReasons).toEqual(["honeypot_tripped"]);
  });

  test("blocks duplicate idempotency-key replays so tenants are billed only once", () => {
    const service = createZeroMtuMeteringService();
    const actor = makeActor("tenant-dedupe");

    const first = service.recordResponse(actor, "tenant-dedupe", {
      responseId: "resp-dup-1",
      formId: "form-survey",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 25_000,
      signals: {
        botScore: 0.1,
        honeypotTripped: false,
        idempotencyKey: "idem-shared-key",
      },
      recordedAt: "2026-12-18T10:15:00.000Z",
    });

    const replay = service.recordResponse(actor, "tenant-dedupe", {
      responseId: "resp-dup-2",
      formId: "form-survey",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 25_000,
      signals: {
        botScore: 0.1,
        honeypotTripped: false,
        idempotencyKey: "idem-shared-key",
      },
      recordedAt: "2026-12-18T10:16:00.000Z",
    });

    expect(first.billable).toBe(true);
    expect(replay.billable).toBe(false);
    expect(replay.entry.shieldReasons).toEqual(["duplicate_idempotency_key"]);

    const summary = service.generateR20BillingExport(actor, "tenant-dedupe", "2026-12");
    expect(summary.totalSubmissionsReceived).toBe(2);
    expect(summary.billableResponses).toBe(1);
    expect(summary.shieldedBotFloodCount).toBe(1);
    expect(summary.mtuOverageCents).toBe(0);
  });

  test("produces deterministic pure-TS FNV-1a chain hashes and verifies ledger integrity", () => {
    const serviceA = createZeroMtuMeteringService();
    const serviceB = createZeroMtuMeteringService();
    const actor = makeActor("tenant-chain");

    const payload = {
      responseId: "resp-det-1",
      formId: "form-audit",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 1000,
      signals: {
        botScore: 0.2,
        honeypotTripped: false,
        idempotencyKey: "idem-det-1",
      },
      recordedAt: "2026-12-18T11:00:00.000Z",
    };

    const resultA = serviceA.recordResponse(actor, "tenant-chain", payload);
    const resultB = serviceB.recordResponse(actor, "tenant-chain", payload);

    expect(resultA.entry.chainHash).toBe(resultB.entry.chainHash);
    expect(resultA.entry.chainHash).toMatch(/^[0-9a-f]{16}$/);
    expect(computeFnv1aHash("sample-input")).toBe(computeFnv1aHash("sample-input"));

    const verification = serviceA.verifyLedgerChain(actor, "tenant-chain");
    expect(verification).toEqual({
      valid: true,
      checkedEntries: 1,
      brokenAtSequence: null,
    });
  });

  test("computes response-only R20 overage cents while keeping mtuOverageCents at 0", () => {
    const service = createZeroMtuMeteringService({
      planId: "fair-volume-pro",
      includedResponses: 2,
      overageRateCentsPerThousand: 500,
    });
    const actor = makeActor("tenant-overage");

    for (let i = 1; i <= 4; i += 1) {
      service.recordResponse(actor, "tenant-overage", {
        responseId: `resp-${i}`,
        formId: "form-scale",
        billingPeriod: "2026-12",
        monthlyActiveUsersObserved: 2_000_000,
        signals: {
          botScore: 0.05,
          honeypotTripped: false,
          idempotencyKey: `idem-scale-${i}`,
        },
        recordedAt: `2026-12-18T11:0${i}:00.000Z`,
      });
    }

    const summary = service.generateR20BillingExport(
      actor,
      "tenant-overage",
      "2026-12",
      "2026-12-18T12:00:00.000Z"
    );
    expect(summary.exportVersion).toBe("r20.v1");
    expect(summary.billableResponses).toBe(4);
    expect(summary.includedResponses).toBe(2);
    expect(summary.overageResponses).toBe(2);
    expect(summary.responseOverageCents).toBe(1);
    expect(summary.mtuOverageCents).toBe(0);
    expect(summary.totalOverageCents).toBe(1);
    expect(summary.exportChecksum).toMatch(/^[0-9a-f]{16}$/);
  });

  test("enforces strict ReBAC tenant isolation and role permissions", () => {
    const service = createZeroMtuMeteringService();
    const tenantAActor = makeActor("tenant-a", ["owner"]);
    const tenantBActor = makeActor("tenant-b", ["owner"]);
    const memberActor = makeActor("tenant-a", ["member"]);

    expect(() =>
      service.recordResponse(tenantBActor, "tenant-a", {
        responseId: "resp-x",
        formId: "form-x",
        billingPeriod: "2026-12",
        monthlyActiveUsersObserved: 10,
        signals: {
          botScore: 0.1,
          honeypotTripped: false,
          idempotencyKey: "idem-x",
        },
      })
    ).toThrow(ZeroMtuMeteringError);

    expect(() => service.generateR20BillingExport(memberActor, "tenant-a", "2026-12")).toThrow(
      ZeroMtuMeteringError
    );

    const entries = service.listLedgerEntries(tenantAActor, "tenant-a");
    expect(entries).toHaveLength(0);
  });

  test("purges a single billing period and rebuilds valid chain hashes for remaining entries", () => {
    const service = createZeroMtuMeteringService();
    const actor = makeActor("tenant-purge");

    service.recordResponse(actor, "tenant-purge", {
      responseId: "resp-nov",
      formId: "form-1",
      billingPeriod: "2026-11",
      monthlyActiveUsersObserved: 300,
      signals: {
        botScore: 0.1,
        honeypotTripped: false,
        idempotencyKey: "idem-nov",
      },
      recordedAt: "2026-11-20T10:00:00.000Z",
    });

    service.recordResponse(actor, "tenant-purge", {
      responseId: "resp-dec",
      formId: "form-1",
      billingPeriod: "2026-12",
      monthlyActiveUsersObserved: 400,
      signals: {
        botScore: 0.1,
        honeypotTripped: false,
        idempotencyKey: "idem-dec",
      },
      recordedAt: "2026-12-18T10:00:00.000Z",
    });

    const purged = service.purgeTenantLedger(actor, "tenant-purge", "2026-11");
    expect(purged.removedCount).toBe(1);

    const remaining = service.listLedgerEntries(actor, "tenant-purge");
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.billingPeriod).toBe("2026-12");
    expect(remaining[0]?.previousHash).toBe(GENESIS_HASH);

    const verification = service.verifyLedgerChain(actor, "tenant-purge");
    expect(verification.valid).toBe(true);
    expect(verification.checkedEntries).toBe(1);
  });
});
