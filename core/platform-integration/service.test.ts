import { describe, expect, it } from "vitest";
import {
  CLOUDEVENT_TYPE,
  CONTRACT_TIER,
  FEATURE_ID,
  PEER_REPOS,
  PlatformAdapter,
  PlatformIntegrationError,
  STORAGE_MODEL,
  computeFnv1aDigest,
} from "./index";
import type { RebacActorContext } from "./index";

const FIXED_DATE = new Date("2026-12-18T10:00:00.000Z");

const TENANT_A_ACTOR: RebacActorContext = {
  actorId: "actor-alice",
  tenantId: "tenant-alpha",
  roles: ["platform:admin"],
};

const TENANT_B_ACTOR: RebacActorContext = {
  actorId: "actor-bob",
  tenantId: "tenant-beta",
  roles: ["platform:operator"],
};

describe("PlatformAdapter (R22-F40 Final Platform Integration)", () => {
  it("computes deterministic pure-TS FNV-1a 64-bit digests", () => {
    const first = computeFnv1aDigest("R22-F40|tenant-alpha|R12");
    const second = computeFnv1aDigest("R22-F40|tenant-alpha|R12");
    const different = computeFnv1aDigest("R22-F40|tenant-alpha|R18");

    expect(first).toBe(second);
    expect(first).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(first).not.toBe(different);
  });

  it("bootstraps OIDC/ReBAC claims, binds all 7 peer repos, and records L1-to-L2 credit rollover", () => {
    const adapter = new PlatformAdapter(() => FIXED_DATE);
    const result = adapter.bootstrap(TENANT_A_ACTOR, {
      oidcToken: "meridian.oidc.tenant-alpha.actor-alice.rebac:writer",
      planTier: "meridian_scale_299",
      l1UsedCredits: 10_000,
      billingCycle: "2026-12",
    });

    expect(result.featureId).toBe(FEATURE_ID);
    expect(result.contractTier).toBe(CONTRACT_TIER);
    expect(result.storageModel).toBe(STORAGE_MODEL);
    expect(result.bindings).toHaveLength(PEER_REPOS.length);
    expect(result.claims.roles).toEqual(["platform:admin", "rebac:writer"]);
    expect(result.claims.rebacTuples).toContain("tenant:tenant-alpha#integrator@repo:R22");
    expect(result.rolloverEntry.l1AllocatedCredits).toBe(35_000);
    expect(result.rolloverEntry.l1RemainingCredits).toBe(25_000);
    // 40% cap of 35,000 = 14,000 rolled over to L2
    expect(result.rolloverEntry.l2RolledOverCredits).toBe(14_000);
    expect(result.rolloverEntry.syncStatus).toBe("synced_to_p1_l2");
  });

  it("rejects cross-tenant OIDC tokens to enforce [SES-1] tenant isolation", () => {
    const adapter = new PlatformAdapter(() => FIXED_DATE);

    expect(() =>
      adapter.bootstrap(TENANT_A_ACTOR, {
        oidcToken: "meridian.oidc.tenant-beta.actor-bob.platform:operator",
      })
    ).toThrowError(PlatformIntegrationError);

    try {
      adapter.bootstrap(TENANT_A_ACTOR, {
        oidcToken: "meridian.oidc.tenant-beta.actor-bob.platform:operator",
      });
    } catch (error) {
      expect(error).toBeInstanceOf(PlatformIntegrationError);
      if (error instanceof PlatformIntegrationError) {
        expect(error.code).toBe("TENANT_ISOLATION_VIOLATION");
        expect(error.statusCode).toBe(403);
      }
    }
  });

  it("routes CloudEvents 1.0 on com.meridian.r22.* and tracks <25ms hop-overhead SLA", () => {
    const adapter = new PlatformAdapter(() => FIXED_DATE);
    adapter.bootstrap(TENANT_A_ACTOR, {
      oidcToken: "meridian.oidc.tenant-alpha.actor-alice",
      peerRepos: ["R12", "R22", "R29"],
    });

    const fastEvent = adapter.routeCloudEvent(TENANT_A_ACTOR, {
      eventId: "evt-001",
      type: CLOUDEVENT_TYPE,
      subject: "billing/rollover",
      targetPeer: "R12",
      hopOverheadMs: 12,
      data: { credits: 500 },
    });
    const slowEvent = adapter.routeCloudEvent(TENANT_A_ACTOR, {
      eventId: "evt-002",
      type: "com.meridian.r22.peer_sync.v1",
      subject: "catalog/sync",
      targetPeer: "R29",
      hopOverheadMs: 31,
      data: { batch: 2 },
    });

    expect(fastEvent.deliveryStatus).toBe("routed_p1_bus");
    expect(fastEvent.withinSla).toBe(true);
    expect(slowEvent.withinSla).toBe(false);

    const snapshot = adapter.getSnapshot(TENANT_A_ACTOR);
    expect(snapshot.hopOverheadSla.totalEvents).toBe(2);
    expect(snapshot.hopOverheadSla.withinSlaCount).toBe(1);
    expect(snapshot.hopOverheadSla.breachCount).toBe(1);
    expect(snapshot.hopOverheadSla.maxObservedMs).toBe(31);
    expect(snapshot.hopOverheadSla.complianceRatio).toBe(0.5);
  });

  it("trips circuit breaker on peer chaos drill while keeping healthy peers unaffected", () => {
    const adapter = new PlatformAdapter(() => FIXED_DATE);
    adapter.bootstrap(TENANT_A_ACTOR, {
      oidcToken: "meridian.oidc.tenant-alpha.actor-alice",
      peerRepos: ["R12", "R18", "R22"],
    });

    const drill = adapter.runChaosDrill(TENANT_A_ACTOR, {
      targetPeer: "R18",
      faultType: "peer_unreachable",
    });

    expect(drill.circuitTripped).toBe(true);
    expect(drill.resultingCircuitState).toBe("open");
    expect(drill.unaffectedPeers).toEqual(["R12", "R22"]);

    const fallbackEvent = adapter.routeCloudEvent(TENANT_A_ACTOR, {
      eventId: "evt-circuit-001",
      type: CLOUDEVENT_TYPE,
      subject: "sync/retry",
      targetPeer: "R18",
      hopOverheadMs: 8,
      data: {},
    });
    expect(fallbackEvent.deliveryStatus).toBe("circuit_broken_fallback");
  });

  it("isolates R22 in [SES-2] standalone L1 degraded mode and supports peer unbinding", () => {
    const adapter = new PlatformAdapter(() => FIXED_DATE);
    adapter.bootstrap(TENANT_B_ACTOR, {
      oidcToken: "meridian.oidc.tenant-beta.actor-bob",
      peerRepos: ["R20", "R22", "R26"],
      planTier: "enterprise_custom",
      l1UsedCredits: 50_000,
    });

    const degradedSnapshot = adapter.setDegradedMode(TENANT_B_ACTOR, {
      enabled: true,
      reason: "P1 bus maintenance window",
    });
    expect(degradedSnapshot.mode).toBe("standalone_l1_degraded");
    expect(degradedSnapshot.degradedReason).toBe("P1 bus maintenance window");

    const buffered = adapter.routeCloudEvent(TENANT_B_ACTOR, {
      eventId: "evt-l1-only",
      type: CLOUDEVENT_TYPE,
      subject: "local/l1",
      targetPeer: "R22",
      hopOverheadMs: 4,
      data: { local: true },
    });
    expect(buffered.deliveryStatus).toBe("buffered_l1_degraded");

    const unbound = adapter.unbindPeer(TENANT_B_ACTOR, "R26");
    expect(unbound.unboundPeer).toBe("R26");
    expect(unbound.remainingBoundPeers).toEqual(["R20", "R22"]);
  });
});
