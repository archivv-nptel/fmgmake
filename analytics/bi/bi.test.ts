import { describe, expect, test } from "vitest";
import {
  ADAPTER_TIER,
  type ActorContext,
  BiAnalyticsRepository,
  BiEmbedError,
  BiEmbeddedAnalyticsService,
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  MAX_EMBED_JWT_TTL_SECONDS,
  MIN_EMBED_JWT_TTL_SECONDS,
  OWNERSHIP_ID,
  OWNER_ID,
  SLA_P95_RENDER_MS,
  TABLE_MODEL_NAME,
  deterministicHexDigest,
} from "./index";

const ADMIN_TENANT_A: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-admin-a",
  roles: ["bi_admin", "dashboard_scheduler"],
  allowedDashboardIds: ["exec-rev-01", "exec-ops-02"],
};

const VIEWER_TENANT_A: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-exec-a",
  roles: ["executive_viewer"],
  allowedDashboardIds: ["exec-rev-01"],
};

const ADMIN_TENANT_B: ActorContext = {
  tenantId: "tenant-beta",
  actorId: "user-admin-b",
  roles: ["bi_admin"],
  allowedDashboardIds: ["exec-rev-01"],
};

describe("BiEmbeddedAnalyticsService (R22-F23)", () => {
  test("exposes OWN-15 thin-adapter metadata and contract identifiers", () => {
    const service = new BiEmbeddedAnalyticsService();
    const metadata = service.getMetadata();

    expect(metadata.ownership).toBe(OWNERSHIP_ID);
    expect(metadata.contract).toBe(CONTRACT_ID);
    expect(metadata.tier).toBe(ADAPTER_TIER);
    expect(metadata.owner).toBe(OWNER_ID);
    expect(metadata.tableModel).toBe(TABLE_MODEL_NAME);
    expect(metadata.cloudEventType).toBe(CLOUDEVENT_TYPE);
    expect(metadata.engineHealth).toBe("healthy");
    expect(metadata.maxJwtTtlSeconds).toBe(MAX_EMBED_JWT_TTL_SECONDS);
    expect(metadata.slaTargetP95Ms).toBe(SLA_P95_RENDER_MS);
  });

  test("mints and verifies RS256 embed JWT with tenant-scoped RLS claims", () => {
    const service = new BiEmbeddedAnalyticsService();
    const nowSeconds = 1_765_000_000;

    const minted = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      ttlSeconds: 300,
      rowFilters: { region: "APAC" },
      nowSeconds,
    });

    expect(minted.header.alg).toBe("RS256");
    expect(minted.header.typ).toBe("JWT");
    expect(minted.payload.tenant_id).toBe("tenant-alpha");
    expect(minted.payload.rls.tenant_id).toBe("tenant-alpha");
    expect(minted.payload.rls.row_filters["region"]).toBe("APAC");
    expect(minted.payload.rls.row_filters["tenant_id"]).toBe("tenant-alpha");
    expect(minted.token.split(".")).toHaveLength(3);

    const verified = service.verifyEmbedJwt({
      token: minted.token,
      expectedTenantId: "tenant-alpha",
      expectedDashboardId: "exec-rev-01",
      nowSeconds: nowSeconds + 60,
    });

    expect(verified.valid).toBe(true);
    if (verified.valid) {
      expect(verified.payload.sub).toBe("user-exec-a");
      expect(verified.payload.contract).toBe(CONTRACT_ID);
    }
  });

  test("clamps embed JWT TTL within allowed short-lived bounds", () => {
    const service = new BiEmbeddedAnalyticsService();
    const nowSeconds = 1_765_000_000;

    const overCap = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      ttlSeconds: 7200,
      nowSeconds,
    });
    expect(overCap.clampedTtlSeconds).toBe(MAX_EMBED_JWT_TTL_SECONDS);
    expect(overCap.payload.exp - overCap.payload.iat).toBe(MAX_EMBED_JWT_TTL_SECONDS);

    const underMin = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      ttlSeconds: 5,
      nowSeconds,
    });
    expect(underMin.clampedTtlSeconds).toBe(MIN_EMBED_JWT_TTL_SECONDS);
  });

  test("rejects expired embed JWT during verification", () => {
    const service = new BiEmbeddedAnalyticsService();
    const nowSeconds = 1_765_000_000;
    const minted = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      ttlSeconds: 60,
      nowSeconds,
    });

    const verified = service.verifyEmbedJwt({
      token: minted.token,
      expectedTenantId: "tenant-alpha",
      nowSeconds: nowSeconds + 61,
    });

    expect(verified.valid).toBe(false);
    if (!verified.valid) {
      expect(verified.reason).toContain("expired");
    }
  });

  test("rejects tampered JWT signature", () => {
    const service = new BiEmbeddedAnalyticsService();
    const nowSeconds = 1_765_000_000;
    const minted = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      nowSeconds,
    });

    const parts = minted.token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.tampered_signature_segment`;
    const verified = service.verifyEmbedJwt({
      token: tampered,
      expectedTenantId: "tenant-alpha",
      nowSeconds,
    });

    expect(verified.valid).toBe(false);
    if (!verified.valid) {
      expect(verified.reason).toContain("Signature");
    }
  });

  test("enforces tenant RLS isolation and issuer/audience checks on JWT verification", () => {
    const service = new BiEmbeddedAnalyticsService();
    const nowSeconds = 1_765_000_000;
    const minted = service.mintEmbedJwt({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      nowSeconds,
    });

    const crossTenant = service.verifyEmbedJwt({
      token: minted.token,
      expectedTenantId: "tenant-beta",
      nowSeconds,
    });
    expect(crossTenant.valid).toBe(false);

    const wrongIssuer = service.verifyEmbedJwt({
      token: minted.token,
      expectedTenantId: "tenant-alpha",
      expectedIssuer: "urn:evil:issuer",
      nowSeconds,
    });
    expect(wrongIssuer.valid).toBe(false);

    const wrongDashboard = service.verifyEmbedJwt({
      token: minted.token,
      expectedTenantId: "tenant-alpha",
      expectedDashboardId: "exec-ops-02",
      nowSeconds,
    });
    expect(wrongDashboard.valid).toBe(false);
  });

  test("[SES-1] enforces ReBAC tenant, role, and dashboard authorization", () => {
    const service = new BiEmbeddedAnalyticsService();

    expect(() =>
      service.mintEmbedJwt({
        actor: { tenantId: "", actorId: "u1", roles: ["executive_viewer"] },
        dashboardId: "exec-rev-01",
      })
    ).toThrow(BiEmbedError);

    expect(() =>
      service.mintEmbedJwt({
        actor: VIEWER_TENANT_A,
        dashboardId: "exec-ops-02",
      })
    ).toThrow(/not authorized for dashboard/);

    expect(() =>
      service.createReportSchedule({
        actor: VIEWER_TENANT_A,
        dashboardId: "exec-rev-01",
        name: "Unauthorized Schedule",
        cronExpression: "0 8 * * 1",
        format: "pdf",
        recipients: ["cfo@alpha.example"],
      })
    ).toThrow(/lacks required ReBAC role/);
  });

  test("renders live embed when BI engine is healthy", () => {
    const service = new BiEmbeddedAnalyticsService();
    const result = service.renderExecutiveDashboard({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      simulatedRenderMs: 115,
    });

    expect(result.mode).toBe("live_embed");
    expect(result.degraded).toBe(false);
    expect(result.embedJwt).not.toBeNull();
    expect(result.snapshot).toBeNull();
    expect(result.withinSla).toBe(true);
    expect(result.cloudEventId.startsWith("ce-")).toBe(true);
  });

  test("[SES-2] falls back to tenant-scoped cached snapshot when BI engine is degraded", () => {
    const service = new BiEmbeddedAnalyticsService();
    const cached = service.cacheDashboardSnapshot({
      actor: ADMIN_TENANT_A,
      dashboardId: "exec-rev-01",
      kpis: [
        { key: "arr", label: "Annual Recurring Revenue", value: 14200000, unit: "USD" },
        { key: "nrr", label: "Net Revenue Retention", value: 118.4, unit: "%" },
      ],
    });

    service.setEngineHealth("degraded");
    const result = service.renderExecutiveDashboard({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      simulatedRenderMs: 48,
    });

    expect(result.mode).toBe("cached_snapshot_fallback");
    expect(result.degraded).toBe(true);
    expect(result.embedJwt).toBeNull();
    expect(result.snapshot?.snapshotId).toBe(cached.snapshotId);
    expect(result.snapshot?.kpis).toHaveLength(2);
  });

  test("[SES-2] throws 503 NO_CACHED_SNAPSHOT when degraded with no tenant snapshot", () => {
    const service = new BiEmbeddedAnalyticsService();
    service.cacheDashboardSnapshot({
      actor: ADMIN_TENANT_A,
      dashboardId: "exec-rev-01",
      kpis: [{ key: "arr", label: "ARR", value: 1000, unit: "USD" }],
    });
    service.setEngineHealth("degraded");

    expect(() =>
      service.renderExecutiveDashboard({
        actor: ADMIN_TENANT_B,
        dashboardId: "exec-rev-01",
      })
    ).toThrow(/no cached snapshot exists/);
  });

  test("manages tenant-isolated report schedules in fmgmake_report_schedules_f23", () => {
    const service = new BiEmbeddedAnalyticsService();
    const schedA = service.createReportSchedule({
      actor: ADMIN_TENANT_A,
      dashboardId: "exec-rev-01",
      name: "Monday Executive Brief",
      cronExpression: "0 8 * * 1",
      timezone: "America/New_York",
      format: "pdf",
      recipients: ["ceo@alpha.example", "cfo@alpha.example"],
    });
    service.createReportSchedule({
      actor: ADMIN_TENANT_B,
      dashboardId: "exec-rev-01",
      name: "Beta Weekly Digest",
      cronExpression: "0 9 * * 5",
      format: "xlsx",
      recipients: ["ops@beta.example"],
    });

    expect(schedA.tableModel).toBe(TABLE_MODEL_NAME);
    expect(schedA.status).toBe("active");

    const alphaSchedules = service.listReportSchedules(VIEWER_TENANT_A);
    expect(alphaSchedules).toHaveLength(1);
    expect(alphaSchedules[0]?.id).toBe(schedA.id);

    const paused = service.updateReportScheduleStatus({
      actor: ADMIN_TENANT_A,
      scheduleId: schedA.id,
      status: "paused",
    });
    expect(paused.status).toBe("paused");

    expect(() =>
      service.updateReportScheduleStatus({
        actor: ADMIN_TENANT_B,
        scheduleId: schedA.id,
        status: "archived",
      })
    ).toThrow(/not found for tenant/);
  });

  test("rejects invalid cron expressions and empty recipients for report schedules", () => {
    const service = new BiEmbeddedAnalyticsService();

    expect(() =>
      service.createReportSchedule({
        actor: ADMIN_TENANT_A,
        dashboardId: "exec-rev-01",
        name: "Bad Cron",
        cronExpression: "invalid-cron",
        format: "csv",
        recipients: ["a@alpha.example"],
      })
    ).toThrow(/5-field cronExpression/);

    expect(() =>
      service.createReportSchedule({
        actor: ADMIN_TENANT_A,
        dashboardId: "exec-rev-01",
        name: "No Recipients",
        cronExpression: "0 7 * * *",
        format: "csv",
        recipients: [],
      })
    ).toThrow(/at least one recipient/);
  });

  test("[SES-3] emits tenant-scoped CloudEvents with canonical R22-F23 type", () => {
    const service = new BiEmbeddedAnalyticsService();
    service.renderExecutiveDashboard({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
    });
    service.createReportSchedule({
      actor: ADMIN_TENANT_B,
      dashboardId: "exec-rev-01",
      name: "Beta Report",
      cronExpression: "0 6 * * 1",
      format: "snapshot_json",
      recipients: ["exec@beta.example"],
    });

    const alphaEvents = service.listCloudEvents("tenant-alpha");
    const betaEvents = service.listCloudEvents("tenant-beta");

    expect(alphaEvents).toHaveLength(2);
    expect(betaEvents).toHaveLength(1);
    expect(alphaEvents[0]?.type).toBe(CLOUDEVENT_TYPE);
    expect(betaEvents[0]?.type).toBe(CLOUDEVENT_TYPE);
  });

  test("tracks P95 render SLA (< 250ms) and detects breaches", () => {
    const repo = new BiAnalyticsRepository();
    const service = new BiEmbeddedAnalyticsService(repo);
    const fastSamples = [45, 60, 80, 95, 110, 120, 140, 160, 180, 210];

    for (const ms of fastSamples) {
      service.renderExecutiveDashboard({
        actor: VIEWER_TENANT_A,
        dashboardId: "exec-rev-01",
        simulatedRenderMs: ms,
      });
    }

    const healthySla = service.getSlaSummary();
    expect(healthySla.sampleCount).toBe(10);
    expect(healthySla.withinSla).toBe(true);
    expect(healthySla.p95Ms).toBeLessThan(SLA_P95_RENDER_MS);
    expect(healthySla.breachCount).toBe(0);

    service.renderExecutiveDashboard({
      actor: VIEWER_TENANT_A,
      dashboardId: "exec-rev-01",
      simulatedRenderMs: 320,
    });
    const breachedSla = service.getSlaSummary();
    expect(breachedSla.breachCount).toBe(1);
    expect(breachedSla.withinSla).toBe(false);
    expect(deterministicHexDigest("alpha")).not.toBe(deterministicHexDigest("beta"));
  });
});
