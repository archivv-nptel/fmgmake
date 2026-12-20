import { describe, expect, test } from "vitest";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { createBatch8PrincipalResolver } from "./auth-resolver";
import { signHs256OidcJwt } from "./f40-platform-integration";
import {
  type Batch8HandlerDeps,
  handleF36Get,
  handleF36Post,
  handleF37Get,
  handleF37Post,
  handleF38Get,
  handleF38Post,
  handleF39Get,
  handleF39Post,
  handleF40Get,
  handleF40Post,
} from "./feature-handlers";
import {
  type Batch8PrismaClientLike,
  type F36RegionalShardRecord,
  type F37FederationLinkRecord,
  type F38StandaloneWebRecord,
  type F39DesktopVaultSyncRecord,
  type F40PlatformIntegrationRecord,
  createBatch8PrismaRepositories,
} from "./prisma-repositories";
import { BATCH8_CONTRACTS } from "./schemas";

const TEST_SECRET = "batch8-test-secret-32-bytes-minimum-key";

function createTestPrismaDouble(): Batch8PrismaClientLike {
  const f36Rows: F36RegionalShardRecord[] = [];
  const f37Rows: F37FederationLinkRecord[] = [];
  const f38Rows: F38StandaloneWebRecord[] = [];
  const f39Rows: F39DesktopVaultSyncRecord[] = [];
  const f40Rows: F40PlatformIntegrationRecord[] = [];

  return {
    fmgMakeRegionalShardDirectoryF36: {
      create: async ({ data }) => {
        const row: F36RegionalShardRecord = {
          id: `f36_${String(f36Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f36Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f36Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeEcosystemFederationLinkF37: {
      create: async ({ data }) => {
        const row: F37FederationLinkRecord = {
          id: `f37_${String(f37Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f37Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f37Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeStandaloneWebWorkspaceF38: {
      create: async ({ data }) => {
        const row: F38StandaloneWebRecord = {
          id: `f38_${String(f38Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f38Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f38Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeDesktopVaultSyncF39: {
      create: async ({ data }) => {
        const row: F39DesktopVaultSyncRecord = {
          id: `f39_${String(f39Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f39Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f39Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f39Rows.find((row) => row.tenantId === where.tenantId && row.kioskDeviceId === where.kioskDeviceId) ??
        null,
    },
    fmgMakePlatformIntegrationClaimF40: {
      create: async ({ data }) => {
        const row: F40PlatformIntegrationRecord = {
          id: `f40_${String(f40Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f40Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f40Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
  };
}

function createTestDeps(): Batch8HandlerDeps {
  const resolvePrincipal: PrincipalResolver = async (creds) => {
    if (creds.apiKey === "key-tenant-a") {
      return {
        actorId: "actor_a",
        tenantId: "tenant_a",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    if (creds.apiKey === "key-tenant-b") {
      return {
        actorId: "actor_b",
        tenantId: "tenant_b",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    return null;
  };
  return {
    resolvePrincipal,
    repositories: createBatch8PrismaRepositories(createTestPrismaDouble()),
    signingSecret: TEST_SECRET,
    encryptionSecret: TEST_SECRET,
  };
}

function makeRequest(
  pathName: string,
  method: "GET" | "POST",
  body?: unknown,
  apiKey = "key-tenant-a"
): Request {
  const headers: Record<string, string> = { "x-api-key": apiKey };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return new Request(`https://app.fmgmake.local${pathName}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Batch 8 Auth Resolver & Security Guards", () => {
  test("resolves hashed API key and session membership via DI resolver", async () => {
    const rawKey = "fmg_live_secret_token_batch8";
    const expectedHash = await sha256Hex(rawKey);
    const resolver = createBatch8PrincipalResolver({
      findApiKeyByHash: async (hash) =>
        hash === expectedHash ? { id: "key_8", organizationId: "org_batch8" } : null,
      resolveSessionMembership: async () => ({
        userId: "usr_8",
        organizationId: "org_sess8",
        role: "owner",
      }),
    });

    const apiPrincipal = await resolver({ apiKey: rawKey });
    expect(apiPrincipal?.tenantId).toBe("org_batch8");

    const sessionPrincipal = await resolver({ sessionCookie: "sess_8" });
    expect(sessionPrincipal?.tenantId).toBe("org_sess8");
    expect(sessionPrincipal?.roles).toContain("owner");
  });

  test("rejects unauthenticated requests with 401 and IDOR body mismatch with 403", async () => {
    const deps = createTestDeps();
    const unauth = await handleF36Get(
      new Request("https://app.fmgmake.local/api/v2/fmgmake/active-active-multi-region-geo-replication"),
      deps
    );
    expect(unauth.status).toBe(401);

    const idor = await handleF36Post(
      makeRequest("/api/v2/fmgmake/active-active-multi-region-geo-replication", "POST", {
        tenantId: "tenant_b",
        homeRegion: "us-east-1",
        replicaRegions: ["eu-central-1"],
      }),
      deps
    );
    expect(idor.status).toBe(403);
  });
});

describe("R22-F36 Active-Active Multi-Region Geo-Replication", () => {
  test("signs active-active shard topology and supports single-region degraded fallback", async () => {
    const deps = createTestDeps();
    const res = await handleF36Post(
      makeRequest("/api/v2/fmgmake/active-active-multi-region-geo-replication", "POST", {
        homeRegion: "eu-central-1",
        replicaRegions: ["us-east-1", "ap-south-1"],
        geoDnsPolicy: "active_active_quorum",
      }),
      deps
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const data = (await res.json()) as {
      record: F36RegionalShardRecord;
      cloudEvent: { type: string };
    };
    expect(data.cloudEvent.type).toBe(BATCH8_CONTRACTS.f36.cloudEventType);
    expect(data.record.edgeLatencyP95Ms).toBeLessThan(80);
    expect(data.record.replicaRegionsJson).toEqual(["us-east-1", "ap-south-1"]);

    const degraded = await handleF36Post(
      makeRequest("/api/v2/fmgmake/active-active-multi-region-geo-replication", "POST", {
        homeRegion: "eu-central-1",
        replicaRegions: ["us-east-1"],
        simulateReplicaDegraded: true,
      }),
      deps
    );
    expect(degraded.status).toBe(201);
    const degradedData = (await degraded.json()) as { record: F36RegionalShardRecord };
    expect(degradedData.record.status).toBe("single_region_degraded_fallback");
  });
});

describe("R22-F37 Cross-Org Federated Sharing & PR #78 recentEvents Isolation", () => {
  test("fixes PR #78 cross-tenant recentEvents leak so Tenant A never sees Tenant B events", async () => {
    const deps = createTestDeps();
    await handleF37Post(
      makeRequest(
        "/api/v2/fmgmake/cross-org-federated-sharing-data-marketplace",
        "POST",
        {
          partnerOrgId: "partner_a",
          datasetSlug: "tenant-a-dataset",
          requestedCapabilities: ["read:aggregates"],
          eventSummary: "Tenant A private federation event",
        },
        "key-tenant-a"
      ),
      deps
    );

    await handleF37Post(
      makeRequest(
        "/api/v2/fmgmake/cross-org-federated-sharing-data-marketplace",
        "POST",
        {
          partnerOrgId: "partner_b",
          datasetSlug: "tenant-b-secret-dataset",
          requestedCapabilities: ["read:aggregates"],
          eventSummary: "Tenant B confidential federation event",
        },
        "key-tenant-b"
      ),
      deps
    );

    const tenantAGet = await handleF37Get(
      makeRequest(
        "/api/v2/fmgmake/cross-org-federated-sharing-data-marketplace",
        "GET",
        undefined,
        "key-tenant-a"
      ),
      deps
    );
    expect(tenantAGet.status).toBe(200);
    const bodyA = (await tenantAGet.json()) as {
      recentEvents: { tenantId: string; eventSummary: string }[];
    };
    expect(bodyA.recentEvents).toHaveLength(1);
    expect(bodyA.recentEvents[0]?.tenantId).toBe("tenant_a");
    expect(JSON.stringify(bodyA)).not.toContain("Tenant B confidential");
  });
});

describe("R22-F38 Standalone Web Application", () => {
  test("persists standalone workspace routes and onboarding progress with zero P1 dependency", async () => {
    const deps = createTestDeps();
    const res = await handleF38Post(
      makeRequest("/api/v2/fmgmake/standalone-web-application", "POST", {
        workspaceSlug: "standalone-demo",
        enabledRoutes: ["/surveys", "/insights", "/rebac", "/panels", "/settings"],
        onboardingStepsCompleted: 5,
        commandPaletteActions: ["create-survey", "inspect-rebac"],
        standaloneModeOnly: true,
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      record: F38StandaloneWebRecord;
      zeroP1DependencyVerified: boolean;
    };
    expect(data.zeroP1DependencyVerified).toBe(true);
    expect(data.record.onboardingCompletedPct).toBe(100);

    const getRes = await handleF38Get(makeRequest("/api/v2/fmgmake/standalone-web-application", "GET"), deps);
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F39 Standalone Desktop Application", () => {
  test("encrypts SQLCipher delta vault payload and detects out-of-order conflict diffs", async () => {
    const deps = createTestDeps();
    const sync1 = await handleF39Post(
      makeRequest("/api/v2/fmgmake/standalone-desktop-application", "POST", {
        kioskDeviceId: "kiosk-01",
        osPlatform: "macos",
        kioskAutoResetSec: 60,
        vaultDeltaPayload: "sensitive-patient-survey-delta",
        clientCursorSeq: 2,
      }),
      deps
    );
    expect(sync1.status).toBe(201);
    const data1 = (await sync1.json()) as { record: F39DesktopVaultSyncRecord };
    expect(data1.record.vaultCipherB64).not.toContain("sensitive-patient");
    expect(data1.record.deltaCursorSeq).toBe(3);

    const conflictSync = await handleF39Post(
      makeRequest("/api/v2/fmgmake/standalone-desktop-application", "POST", {
        kioskDeviceId: "kiosk-01",
        osPlatform: "macos",
        kioskAutoResetSec: 60,
        vaultDeltaPayload: "stale-offline-delta",
        clientCursorSeq: 1,
      }),
      deps
    );
    expect(conflictSync.status).toBe(201);
    const data2 = (await conflictSync.json()) as {
      conflictDetected: boolean;
      record: F39DesktopVaultSyncRecord;
    };
    expect(data2.conflictDetected).toBe(true);
    expect(data2.record.status).toBe("reconciled_with_conflict_diff");

    const getRes = await handleF39Get(
      makeRequest("/api/v2/fmgmake/standalone-desktop-application", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F40 Final Platform Integration & PR #81 Unsigned OIDC JWT Fix", () => {
  test("fixes PR #81 by rejecting alg:none and tampered OIDC JWTs with 401 while accepting verified HS256 JWTs", async () => {
    const deps = createTestDeps();
    const nowSec = Math.floor(Date.now() / 1000);

    const unsignedHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const unsignedPayload = Buffer.from(
      JSON.stringify({ sub: "usr_spoof", iss: "https://auth.meridian.local", exp: nowSec + 300 })
    ).toString("base64url");
    const unsignedToken = `${unsignedHeader}.${unsignedPayload}.forged`;

    const unsignedRes = await handleF40Post(
      makeRequest("/api/v2/fmgmake/final-platform-integration", "POST", {
        targetPlatform: "meridian-revenue-os",
        oidcIdToken: unsignedToken,
        expectedIssuer: "https://auth.meridian.local",
        integratedRepos: ["R22"],
      }),
      deps
    );
    expect(unsignedRes.status).toBe(401);

    const validToken = await signHs256OidcJwt(
      {
        sub: "usr_verified_40",
        iss: "https://auth.meridian.local",
        exp: nowSec + 600,
        tenantId: "tenant_a",
      },
      TEST_SECRET
    );
    const validRes = await handleF40Post(
      makeRequest("/api/v2/fmgmake/final-platform-integration", "POST", {
        targetPlatform: "meridian-revenue-os",
        oidcIdToken: validToken,
        expectedIssuer: "https://auth.meridian.local",
        integratedRepos: ["R12", "R18", "R22"],
        standalonePreserved: true,
      }),
      deps
    );
    expect(validRes.status).toBe(201);
    const validData = (await validRes.json()) as { record: F40PlatformIntegrationRecord };
    expect(validData.record.verifiedOidcSub).toBe("usr_verified_40");
    expect(validData.record.standalonePreserved).toBe(true);

    const getRes = await handleF40Get(makeRequest("/api/v2/fmgmake/final-platform-integration", "GET"), deps);
    expect(getRes.status).toBe(200);
  });
});
