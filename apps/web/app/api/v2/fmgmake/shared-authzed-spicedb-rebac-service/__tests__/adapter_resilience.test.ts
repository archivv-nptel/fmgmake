import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  OWN19_PROVIDER_UNAVAILABLE_CODE,
  SES1_READ_CACHE_TTL_MS,
  SES2_CIRCUIT_BREAKER,
  SES2_RETRY_MAX_ATTEMPTS,
  SES2_TIMEOUTS_MS,
} from "../../../../../../../../core/shared/contracts/own19_rebac_openmls_v1";
import {
  type AuthzedClientLike,
  CircuitBreaker,
  LruReadCache,
  Own19ProviderUnavailableError,
  SharedAuthzedRebacAdapter,
  StandaloneLocalRbacEvaluator,
} from "../../../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";

vi.unmock("crypto");
vi.unmock("node:crypto");

describe("R22-F01 Adapter Resilience, Caching, ZedToken Consistency & Local RBAC Fallback", () => {
  describe("[SES-1] 60s LRU read cache", () => {
    test("enforces 60s TTL (SES1_READ_CACHE_TTL_MS = 60000), hits within TTL, expires after 60s, and supports prefix invalidation", () => {
      expect(SES1_READ_CACHE_TTL_MS).toBe(60_000);

      let now = 1_000_000;
      const cache = new LruReadCache<boolean>({
        maxEntries: 10,
        ttlMs: SES1_READ_CACHE_TTL_MS,
        now: () => now,
      });

      cache.set("tenant_a:workspace:ws_1:read:user:u1", true);
      cache.set("tenant_b:workspace:ws_1:read:user:u1", false);
      expect(cache.size()).toBe(2);
      expect(cache.get("tenant_a:workspace:ws_1:read:user:u1")).toBe(true);

      // Still valid at 59.999s
      now += 59_999;
      expect(cache.get("tenant_a:workspace:ws_1:read:user:u1")).toBe(true);

      // Prefix invalidation removes only tenant_b
      expect(cache.invalidatePrefix("tenant_b:")).toBe(1);
      expect(cache.size()).toBe(1);

      // Expired past 60s
      now += 2;
      expect(cache.get("tenant_a:workspace:ws_1:read:user:u1")).toBeUndefined();

      cache.clear();
      expect(cache.size()).toBe(0);
    });

    test("evicts the least-recently-used entry when capacity is exceeded", () => {
      const cache = new LruReadCache<string>({
        maxEntries: 3,
        ttlMs: SES1_READ_CACHE_TTL_MS,
      });

      cache.set("k1", "v1");
      cache.set("k2", "v2");
      cache.set("k3", "v3");

      // Promote k1 to MRU so k2 is LRU
      expect(cache.get("k1")).toBe("v1");

      cache.set("k4", "v4");
      expect(cache.get("k2")).toBeUndefined();
      expect(cache.get("k1")).toBe("v1");
      expect(cache.get("k3")).toBe("v3");
      expect(cache.get("k4")).toBe("v4");
    });
  });

  describe("ZedToken consistency tracking & cache invalidation", () => {
    test("tracks ZedToken across writes and reads, bypasses cache on fully_consistent, and invalidates cache after writes", async () => {
      let remoteCheckCount = 0;
      let tokenSeq = 1;

      const authzedClient: AuthzedClientLike = {
        checkPermission: vi.fn(async () => {
          remoteCheckCount += 1;
          return { allowed: true, zedToken: `zt_${tokenSeq}` };
        }),
        writeRelationships: vi.fn(async () => {
          tokenSeq += 1;
          return { writtenAt: `zt_${tokenSeq}` };
        }),
      };

      const adapter = new SharedAuthzedRebacAdapter({
        authzedClient,
        readCacheTtlMs: SES1_READ_CACHE_TTL_MS,
      });

      const baseCheck = {
        resource: { objectType: "workspace", objectId: "ws_1" },
        permission: "read",
        subject: { objectType: "user", objectId: "user_1" },
      };

      // First check populates cache
      const r1 = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: { ...baseCheck, consistency: "minimize_latency" },
        correlationId: "corr-zt-1",
      });
      expect(r1.allowed).toBe(true);
      expect(r1.cached).toBe(false);
      expect(remoteCheckCount).toBe(1);

      // Second check hits cache
      const r2 = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: { ...baseCheck, consistency: "minimize_latency" },
        correlationId: "corr-zt-2",
      });
      expect(r2.allowed).toBe(true);
      expect(r2.cached).toBe(true);
      expect(remoteCheckCount).toBe(1);

      // fully_consistent bypasses cache
      const r3 = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: { ...baseCheck, consistency: "fully_consistent" },
        correlationId: "corr-zt-3",
      });
      expect(r3.allowed).toBe(true);
      expect(r3.cached).toBe(false);
      expect(remoteCheckCount).toBe(2);

      // Write updates ZedToken and invalidates cached reads for tenant_alpha
      const writeRes = await adapter.writeRelationships({
        tenantId: "tenant_alpha",
        correlationId: "corr-zt-write",
        updates: [
          {
            operation: "touch",
            relationship: {
              resource: { objectType: "organization", objectId: "org_1" },
              relation: "owner",
              subject: { objectType: "user", objectId: "user_1" },
            },
          },
        ],
      });
      expect(writeRes.zedToken).toBe("zt_2");
      expect(writeRes.writtenCount).toBe(1);
      expect(writeRes.degradedFallbackUsed).toBe(false);
      expect(adapter.getLatestZedToken("tenant_alpha")).toBe("zt_2");

      // Post-write read misses cache and hits remote again
      const r4 = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: { ...baseCheck, consistency: "minimize_latency" },
        correlationId: "corr-zt-4",
      });
      expect(r4.cached).toBe(false);
      expect(remoteCheckCount).toBe(3);
    });
  });

  describe("Fail-closed writes (Own19ProviderUnavailableError)", () => {
    test("fails closed with OWN19_PROVIDER_UNAVAILABLE envelope when remote SpiceDB write fails", async () => {
      const failingClient: AuthzedClientLike = {
        checkPermission: vi.fn(async () => {
          throw Object.assign(new Error("gRPC UNAVAILABLE"), { grpcStatus: 14 });
        }),
        writeRelationships: vi.fn(async () => {
          throw Object.assign(new Error("gRPC UNAVAILABLE"), { grpcStatus: 14 });
        }),
      };

      const adapter = new SharedAuthzedRebacAdapter({
        authzedClient: failingClient,
        baseBackoffMs: 0,
        sleep: async () => undefined,
      });

      try {
        await adapter.writeRelationships({
          tenantId: "tenant_alpha",
          correlationId: "corr-fail-closed-1",
          updates: [
            {
              operation: "touch",
              relationship: {
                resource: { objectType: "organization", objectId: "org_1" },
                relation: "owner",
                subject: { objectType: "user", objectId: "user_1" },
              },
            },
          ],
        });
        expect.unreachable("writeRelationships must fail closed when SpiceDB fails");
      } catch (err) {
        expect(err).toBeInstanceOf(Own19ProviderUnavailableError);
        const providerErr = err as Own19ProviderUnavailableError;
        expect(providerErr.httpStatus).toBe(503);
        expect(providerErr.envelope).toMatchObject({
          code: OWN19_PROVIDER_UNAVAILABLE_CODE,
          retryable: true,
          degraded_fallback_used: false,
          correlation_id: "corr-fail-closed-1",
        });
      }
    });

    test("fails closed immediately on writeRelationships when circuit breaker is OPEN or client is unconfigured", async () => {
      const breaker = new CircuitBreaker({
        failureThreshold: SES2_CIRCUIT_BREAKER.failureThreshold,
        windowMs: SES2_CIRCUIT_BREAKER.windowMs,
        healthProbeIntervalMs: SES2_CIRCUIT_BREAKER.healthProbeIntervalMs,
      });

      for (let i = 0; i < SES2_CIRCUIT_BREAKER.failureThreshold; i++) {
        breaker.recordFailure();
      }
      expect(breaker.getState()).toBe("OPEN");

      const writeSpy = vi.fn(async () => ({ writtenAt: "zt_never" }));
      const adapter = new SharedAuthzedRebacAdapter({
        circuitBreaker: breaker,
        authzedClient: {
          checkPermission: vi.fn(async () => ({ allowed: false })),
          writeRelationships: writeSpy,
        },
      });

      try {
        await adapter.writeRelationships({
          tenantId: "tenant_alpha",
          correlationId: "corr-open-write",
          updates: [
            {
              operation: "touch",
              relationship: {
                resource: { objectType: "organization", objectId: "org_1" },
                relation: "member",
                subject: { objectType: "user", objectId: "user_2" },
              },
            },
          ],
        });
        expect.unreachable("OPEN circuit must fail closed on write");
      } catch (err) {
        expect(err).toBeInstanceOf(Own19ProviderUnavailableError);
        expect((err as Own19ProviderUnavailableError).envelope).toMatchObject({
          code: "OWN19_PROVIDER_UNAVAILABLE",
          retryable: true,
          degraded_fallback_used: false,
          correlation_id: "corr-open-write",
        });
      }
      expect(writeSpy).not.toHaveBeenCalled();

      // Unconfigured (neither remote client nor standaloneLocalOnly) also fails closed on write
      const unconfigured = new SharedAuthzedRebacAdapter({ standaloneLocalOnly: false });
      await expect(
        unconfigured.writeRelationships({
          tenantId: "tenant_alpha",
          correlationId: "corr-unconf",
          updates: [],
        })
      ).rejects.toThrow(Own19ProviderUnavailableError);
    });
  });

  describe("Standalone local RBAC fallback (authzed/schema.zed semantics)", () => {
    let evaluator: StandaloneLocalRbacEvaluator;

    beforeEach(() => {
      evaluator = new StandaloneLocalRbacEvaluator();
      // Organization roles
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "owner", "user", "u_owner");
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "manager", "user", "u_manager");
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "member", "user", "u_member");
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "billing", "user", "u_billing");
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "dashboard_viewer", "user", "u_dash");
      evaluator.grantRole("tenant_alpha", "organization", "org_1", "api_key_writer", "api_key", "key_1");

      // Team in org_1
      evaluator.grantRole("tenant_alpha", "team", "team_1", "organization", "organization", "org_1");
      evaluator.grantRole("tenant_alpha", "team", "team_1", "admin", "user", "u_member");
      evaluator.grantRole("tenant_alpha", "team", "team_1", "contributor", "user", "u_billing");
      evaluator.grantRole("tenant_alpha", "team", "team_1", "contributor", "user", "u_dash");

      // Workspaces
      evaluator.grantRole("tenant_alpha", "workspace", "ws_1", "organization", "organization", "org_1");
      evaluator.grantRole("tenant_alpha", "workspace", "ws_1", "reader_team", "team", "team_1", "member");

      evaluator.grantRole("tenant_alpha", "workspace", "ws_2", "organization", "organization", "org_1");
      evaluator.grantRole("tenant_alpha", "workspace", "ws_2", "writer_team", "team", "team_1", "member");

      // Surveys, dashboard, response, api_key
      evaluator.grantRole("tenant_alpha", "survey", "sv_shared", "workspace", "workspace", "ws_2");
      evaluator.grantRole("tenant_alpha", "survey", "sv_shared", "shared_workspace", "workspace", "ws_2");
      evaluator.grantRole("tenant_alpha", "survey", "sv_shared", "owner", "user", "u_member");

      evaluator.grantRole("tenant_alpha", "survey", "sv_private", "workspace", "workspace", "ws_2");
      evaluator.grantRole("tenant_alpha", "survey", "sv_private", "private_owner", "user", "u_member");

      evaluator.grantRole("tenant_alpha", "dashboard", "dash_1", "workspace", "workspace", "ws_1");
      evaluator.grantRole("tenant_alpha", "response", "resp_1", "survey", "survey", "sv_shared");
      evaluator.grantRole("tenant_alpha", "api_key", "key_1", "organization", "organization", "org_1");
    });

    const check = (
      tenantId: string,
      objectType: string,
      objectId: string,
      permission: string,
      subjectType: string,
      subjectId: string
    ) =>
      evaluator.checkPermission(tenantId, {
        resource: { objectType, objectId },
        permission,
        subject: { objectType: subjectType, objectId: subjectId },
      });

    test("enforces organization owner, manager, member, billing, dashboard_viewer, and team permissions", () => {
      expect(check("tenant_alpha", "organization", "org_1", "read", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "write", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "manage", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "manage_billing", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "manage_access", "api_key", "key_1")).toBe(true);

      // Manager: manage + billing, NOT org write
      expect(check("tenant_alpha", "organization", "org_1", "manage", "user", "u_manager")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "write", "user", "u_manager")).toBe(false);

      // Member: org read + team admin manage, NOT org manage or team delete
      expect(check("tenant_alpha", "organization", "org_1", "read", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "organization", "org_1", "manage", "user", "u_member")).toBe(false);
      expect(check("tenant_alpha", "team", "team_1", "read", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "team", "team_1", "manage", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "team", "team_1", "delete", "user", "u_member")).toBe(false);
      expect(check("tenant_alpha", "team", "team_1", "delete", "user", "u_owner")).toBe(true);

      // Billing: manage_billing only, NEVER workspace read even if in team
      expect(check("tenant_alpha", "organization", "org_1", "manage_billing", "user", "u_billing")).toBe(
        true
      );
      expect(check("tenant_alpha", "workspace", "ws_1", "read", "user", "u_billing")).toBe(false);

      // Dashboard viewer: NO org read, NO workspace read, YES workspace dashboard_read + dashboard read
      expect(check("tenant_alpha", "organization", "org_1", "read", "user", "u_dash")).toBe(false);
      expect(check("tenant_alpha", "workspace", "ws_1", "read", "user", "u_dash")).toBe(false);
      expect(check("tenant_alpha", "workspace", "ws_1", "dashboard_read", "user", "u_dash")).toBe(true);
      expect(check("tenant_alpha", "dashboard", "dash_1", "read", "user", "u_dash")).toBe(true);
      expect(check("tenant_alpha", "dashboard", "dash_1", "write", "user", "u_dash")).toBe(false);
    });

    test("enforces workspace, survey read_v2/write_v2, response, api_key, mutations, and strict tenant isolation", () => {
      expect(check("tenant_alpha", "workspace", "ws_1", "manage", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "workspace", "ws_1", "share", "user", "u_manager")).toBe(true);
      expect(check("tenant_alpha", "workspace", "ws_1", "read", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "workspace", "ws_1", "write", "user", "u_member")).toBe(false);
      expect(check("tenant_alpha", "workspace", "ws_2", "write", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "workspace", "ws_2", "manage", "user", "u_member")).toBe(false);

      // Survey read_v2 / write_v2 / change_visibility
      expect(check("tenant_alpha", "survey", "sv_shared", "read_v2", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "survey", "sv_shared", "write_v2", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "survey", "sv_shared", "change_visibility", "user", "u_member")).toBe(
        true
      );
      expect(check("tenant_alpha", "survey", "sv_private", "read_v2", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "survey", "sv_private", "write_v2", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "survey", "sv_private", "read_v2", "user", "u_billing")).toBe(false);

      // Response & api_key
      expect(check("tenant_alpha", "response", "resp_1", "read_v2", "user", "u_member")).toBe(true);
      expect(check("tenant_alpha", "response", "resp_1", "export_v2", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "api_key", "key_1", "manage", "user", "u_owner")).toBe(true);
      expect(check("tenant_alpha", "api_key", "key_1", "manage", "user", "u_member")).toBe(false);

      // Strict tenant isolation
      expect(check("tenant_beta", "organization", "org_1", "manage", "user", "u_owner")).toBe(false);
      expect(check("tenant_beta", "workspace", "ws_1", "read", "user", "u_owner")).toBe(false);

      // Mutations & revoke
      expect(evaluator.listTuples("tenant_alpha").length).toBeGreaterThan(0);
      expect(evaluator.revokeRole("tenant_alpha", "organization", "org_1", "owner", "user", "u_owner")).toBe(
        true
      );
      expect(check("tenant_alpha", "organization", "org_1", "write", "user", "u_owner")).toBe(false);

      const applied = evaluator.applyMutations("tenant_alpha", [
        {
          operation: "touch",
          relationship: {
            resource: { objectType: "custom_doc", objectId: "doc_1" },
            relation: "viewer",
            subject: { objectType: "user", objectId: "u_member" },
          },
        },
        {
          operation: "delete",
          relationship: {
            resource: { objectType: "custom_doc", objectId: "doc_1" },
            relation: "viewer",
            subject: { objectType: "user", objectId: "u_member" },
          },
        },
      ]);
      expect(applied).toBe(2);
      evaluator.clearTenant("tenant_alpha");
      expect(evaluator.listTuples("tenant_alpha")).toHaveLength(0);
    });
  });

  describe("[SES-2] Timeouts, jittered retries, circuit breaker & degraded fallback", () => {
    test("verifies [SES-2] resilience constants (1500ms/5000ms/30000ms, 3 retries, 5 failures / 30s / 15s)", () => {
      expect(SES2_TIMEOUTS_MS).toEqual({
        connect: 1500,
        sync: 5000,
        mediaPdf: 30_000,
      });
      expect(SES2_RETRY_MAX_ATTEMPTS).toBe(3);
      expect(SES2_CIRCUIT_BREAKER).toEqual({
        failureThreshold: 5,
        windowMs: 30_000,
        healthProbeIntervalMs: 15_000,
      });
    });

    test("retries up to 3 times on 429/5xx/transient gRPC errors and succeeds if 3rd attempt recovers", async () => {
      let attempts = 0;
      const sleepSpy = vi.fn(async () => undefined);

      const adapter = new SharedAuthzedRebacAdapter({
        baseBackoffMs: 10,
        sleep: sleepSpy,
        random: () => 0.5,
        authzedClient: {
          checkPermission: vi.fn(async () => {
            attempts += 1;
            if (attempts === 1) {
              throw Object.assign(new Error("429 Too Many Requests"), { status: 429 });
            }
            if (attempts === 2) {
              throw Object.assign(new Error("503 Unavailable"), { httpStatus: 503 });
            }
            return { allowed: true, zedToken: "zt_recovered" };
          }),
          writeRelationships: vi.fn(async () => ({ writtenAt: "zt_w" })),
        },
      });

      const res = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: {
          resource: { objectType: "workspace", objectId: "ws_1" },
          permission: "read",
          subject: { objectType: "user", objectId: "u_1" },
          consistency: "fully_consistent",
        },
        correlationId: "corr-retry-ok",
      });

      expect(attempts).toBe(3);
      expect(sleepSpy).toHaveBeenCalledTimes(2);
      expect(res.allowed).toBe(true);
      expect(res.degradedFallbackUsed).toBe(false);
    });

    test("opens circuit after 5 failures within 30s, probes /healthz after 15s in HALF_OPEN, and closes on healthy probe", async () => {
      let now = 100_000;
      const breaker = new CircuitBreaker({
        failureThreshold: 5,
        windowMs: 30_000,
        healthProbeIntervalMs: 15_000,
        now: () => now,
      });

      expect(breaker.getState()).toBe("CLOSED");
      expect(breaker.getOpenedAt()).toBeNull();

      for (let i = 0; i < 4; i++) {
        breaker.recordFailure();
        expect(breaker.getState()).toBe("CLOSED");
      }
      expect(breaker.getFailureCount()).toBe(4);

      // 5th failure opens circuit
      breaker.recordFailure();
      expect(breaker.getState()).toBe("OPEN");
      expect(breaker.canExecute()).toBe(false);
      expect(breaker.getOpenedAt()).toBe(now);

      // Before 15s, remains OPEN
      now += 14_000;
      expect(breaker.getState()).toBe("OPEN");
      expect(breaker.canExecute()).toBe(false);

      // After 15s, transitions to HALF_OPEN
      now += 1_500;
      expect(breaker.getState()).toBe("HALF_OPEN");
      expect(breaker.canExecute()).toBe(true);

      // Healthy /healthz probe closes circuit
      const healthProbe = vi.fn(async () => true);
      const adapter = new SharedAuthzedRebacAdapter({
        circuitBreaker: breaker,
        healthProbe,
        now: () => now,
      });

      const probeResult = await adapter.probeHealth("corr-probe-ok");
      expect(probeResult.healthy).toBe(true);
      expect(probeResult.circuitState).toBe("CLOSED");
      expect(healthProbe).toHaveBeenCalledTimes(1);
      expect(breaker.getState()).toBe("CLOSED");

      // Unhealthy probe records failure
      const failingAdapter = new SharedAuthzedRebacAdapter({
        healthProbe: async () => false,
      });
      const failProbe = await failingAdapter.probeHealth("corr-probe-fail");
      expect(failProbe.healthy).toBe(false);
      expect(failProbe.degradedFallbackUsed).toBe(true);

      breaker.reset();
      expect(breaker.getState()).toBe("CLOSED");
    });

    test("falls back deterministically in < 500ms with degradedFallbackUsed: true under OWN19_PROVIDER_UNAVAILABLE fault injection", async () => {
      const localEvaluator = new StandaloneLocalRbacEvaluator();
      localEvaluator.grantRole("tenant_alpha", "organization", "org_1", "owner", "user", "u_owner");

      const adapter = new SharedAuthzedRebacAdapter({
        localEvaluator,
        baseBackoffMs: 0,
        sleep: async () => undefined,
        authzedClient: {
          checkPermission: vi.fn(async () => {
            throw new Own19ProviderUnavailableError({
              correlationId: "corr-fault-1",
              message: "Injected OWN19_PROVIDER_UNAVAILABLE fault",
            });
          }),
          writeRelationships: vi.fn(async () => {
            throw new Own19ProviderUnavailableError({
              correlationId: "corr-fault-1",
            });
          }),
        },
      });

      const start = performance.now();
      const result = await adapter.checkPermission({
        tenantId: "tenant_alpha",
        check: {
          resource: { objectType: "organization", objectId: "org_1" },
          permission: "manage",
          subject: { objectType: "user", objectId: "u_owner" },
          consistency: "minimize_latency",
        },
        correlationId: "corr-fault-1",
      });
      const elapsedMs = performance.now() - start;

      expect(result.allowed).toBe(false);
      expect(result.degradedFallbackUsed).toBe(true);
      expect(result.providerCode).toBe(OWN19_PROVIDER_UNAVAILABLE_CODE);
      expect(elapsedMs).toBeLessThan(500);
    });
  });
});
