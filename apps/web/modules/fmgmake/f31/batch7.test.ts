import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { sha256Hex } from "../crypto";
import { createBatch7PrincipalResolver } from "./auth-resolver";
import {
  type Batch7HandlerDeps,
  handleF31Get,
  handleF31Post,
  handleF32Get,
  handleF32Post,
  handleF33Get,
  handleF33Post,
  handleF34Get,
  handleF34Post,
  handleF35Get,
  handleF35Post,
} from "./feature-handlers";
import {
  type Batch7PrismaClientLike,
  type F31DeploymentReleaseRecord,
  type F32InstalledExtensionRecord,
  type F33I18nOverrideBundleRecord,
  type F34MobileSyncCursorRecord,
  type F35AutonomousAgentRunRecord,
  createBatch7PrismaRepositories,
} from "./prisma-repositories";
import { BATCH7_CONTRACTS } from "./schemas";

const TEST_SECRET = "batch7-test-secret-32-bytes-minimum-key";

function createTestPrismaDouble(): Batch7PrismaClientLike {
  const f31Rows: F31DeploymentReleaseRecord[] = [];
  const f32Rows: F32InstalledExtensionRecord[] = [];
  const f33Rows: F33I18nOverrideBundleRecord[] = [];
  const f34Rows: F34MobileSyncCursorRecord[] = [];
  const f35Rows: F35AutonomousAgentRunRecord[] = [];

  return {
    fmgMakeDeploymentReleaseMetaF31: {
      create: async ({ data }) => {
        const row: F31DeploymentReleaseRecord = {
          id: `f31_${String(f31Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f31Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f31Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeInstalledExtensionF32: {
      create: async ({ data }) => {
        const row: F32InstalledExtensionRecord = {
          id: `f32_${String(f32Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f32Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f32Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeI18nOverrideBundleF33: {
      create: async ({ data }) => {
        const row: F33I18nOverrideBundleRecord = {
          id: `f33_${String(f33Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f33Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f33Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
    fmgMakeMobileSyncCursorF34: {
      create: async ({ data }) => {
        const row: F34MobileSyncCursorRecord = {
          id: `f34_${String(f34Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f34Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f34Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f34Rows.find((row) => row.tenantId === where.tenantId && row.deviceId === where.deviceId) ?? null,
    },
    fmgMakeAutonomousAgentRunF35: {
      create: async ({ data }) => {
        const row: F35AutonomousAgentRunRecord = {
          id: `f35_${String(f35Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f35Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f35Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
    },
  };
}

function createTestDeps(roleMode: "admin" | "empty" = "admin"): Batch7HandlerDeps {
  const resolvePrincipal: PrincipalResolver = async (creds) => {
    if (creds.apiKey === "valid-tenant-a-key") {
      return {
        actorId: "actor_a",
        tenantId: "tenant_a",
        roles: roleMode === "admin" ? ["admin", "editor", "viewer"] : [],
        authMethod: "api_key",
      };
    }
    return null;
  };
  return {
    resolvePrincipal,
    repositories: createBatch7PrismaRepositories(createTestPrismaDouble()),
    signingSecret: TEST_SECRET,
    encryptionSecret: TEST_SECRET,
  };
}

function makeRequest(
  pathName: string,
  method: "GET" | "POST",
  body?: unknown,
  extraHeaders?: Record<string, string>
): Request {
  const headers: Record<string, string> = {
    "x-api-key": "valid-tenant-a-key",
    ...extraHeaders,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return new Request(`https://app.fmgmake.local${pathName}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Batch 7 Auth Resolver & PR #76 Empty-Roles RBAC Regression", () => {
  test("resolves hashed API key and session membership via DI resolver", async () => {
    const rawKey = "fmg_live_secret_token_batch7";
    const expectedHash = await sha256Hex(rawKey);
    const resolver = createBatch7PrincipalResolver({
      findApiKeyByHash: async (hash) =>
        hash === expectedHash ? { id: "key_7", organizationId: "org_batch7" } : null,
      resolveSessionMembership: async () => ({
        userId: "usr_7",
        organizationId: "org_sess7",
        role: "manager",
      }),
    });

    const apiPrincipal = await resolver({ apiKey: rawKey });
    expect(apiPrincipal?.tenantId).toBe("org_batch7");

    const sessionPrincipal = await resolver({ sessionCookie: "sess_7" });
    expect(sessionPrincipal?.tenantId).toBe("org_sess7");
    expect(sessionPrincipal?.roles).toContain("admin");
  });

  test("fixes PR #76 empty-roles RBAC bypass by rejecting principals with empty roles with 403", async () => {
    const emptyRoleDeps = createTestDeps("empty");
    const getRes = await handleF35Get(
      makeRequest("/api/v2/fmgmake/self-optimizing-autonomous-domain-agent-v2", "GET"),
      emptyRoleDeps
    );
    expect(getRes.status).toBe(403);

    const postRes = await handleF35Post(
      makeRequest("/api/v2/fmgmake/self-optimizing-autonomous-domain-agent-v2", "POST", {
        domainGoal: "Attempt unauthorized run",
        maxSteps: 2,
        plannedActions: ["step_a"],
      }),
      emptyRoleDeps
    );
    expect(postRes.status).toBe(403);
  });

  test("rejects unauthenticated requests with 401 and cross-tenant IDOR with 403", async () => {
    const deps = createTestDeps("admin");
    const unauth = await handleF31Get(
      new Request("https://app.fmgmake.local/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle"),
      deps
    );
    expect(unauth.status).toBe(401);

    const idor = await handleF31Post(
      makeRequest("/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle", "POST", {
        tenantId: "tenant_other",
        releaseVersion: "v1.0.0",
        helmChartName: "chart",
        targetCluster: "cluster-1",
        airGappedRegistry: "reg.internal:5000",
        imageDigests: [{ image: "web", sha256: `sha256:${"a".repeat(64)}` }],
      }),
      deps
    );
    expect(idor.status).toBe(403);
  });
});

describe("R22-F31 Air-Gapped Sovereign Docker/Helm Bundle", () => {
  test("signs air-gapped OCI manifest and supports cached-chart degraded fallback", async () => {
    const deps = createTestDeps("admin");
    const res = await handleF31Post(
      makeRequest("/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle", "POST", {
        releaseVersion: "v2.1.0",
        helmChartName: "fmgmake-sovereign",
        targetCluster: "gov-eu-1",
        airGappedRegistry: "registry.internal:5000/fmgmake",
        imageDigests: [{ image: "fmgmake-web", sha256: `sha256:${"1".repeat(64)}` }],
      }),
      deps
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const data = (await res.json()) as {
      record: F31DeploymentReleaseRecord;
      cloudEvent: { type: string };
    };
    expect(data.cloudEvent.type).toBe(BATCH7_CONTRACTS.f31.cloudEventType);
    expect(data.record.bundleSignatureHex).toHaveLength(64);
    expect(data.record.bootEstimateSec).toBeLessThan(90);

    const degradedRes = await handleF31Post(
      makeRequest("/api/v2/fmgmake/air-gapped-sovereign-docker-helm-bundle", "POST", {
        releaseVersion: "v2.1.1",
        helmChartName: "fmgmake-sovereign",
        targetCluster: "gov-eu-1",
        airGappedRegistry: "registry.internal:5000/fmgmake",
        imageDigests: [{ image: "fmgmake-web", sha256: `sha256:${"2".repeat(64)}` }],
        simulateRegistryDegraded: true,
      }),
      deps
    );
    expect(degradedRes.status).toBe(201);
    const degradedData = (await degradedRes.json()) as { record: F31DeploymentReleaseRecord };
    expect(degradedData.record.reconciliationState).toBe("degraded_cached_chart");
  });
});

describe("R22-F32 Sandboxed Plugin & Marketplace Hook Runtime", () => {
  test("executes allowed capabilities and rejects forbidden capabilities with 403", async () => {
    const deps = createTestDeps("admin");
    const okRes = await handleF32Post(
      makeRequest("/api/v2/fmgmake/sandboxed-plugin-marketplace-hook-runtime", "POST", {
        pluginId: "acme.enricher",
        pluginVersion: "1.0.0",
        hookPoint: "after_submit",
        requestedCapabilities: ["response:read", "webhook:emit"],
      }),
      deps
    );
    expect(okRes.status).toBe(201);

    const badRes = await handleF32Post(
      makeRequest("/api/v2/fmgmake/sandboxed-plugin-marketplace-hook-runtime", "POST", {
        pluginId: "evil.plugin",
        pluginVersion: "1.0.0",
        hookPoint: "before_submit",
        requestedCapabilities: ["fs:write", "env:read"],
      }),
      deps
    );
    expect(badRes.status).toBe(403);

    const getRes = await handleF32Get(
      makeRequest("/api/v2/fmgmake/sandboxed-plugin-marketplace-hook-runtime", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F33 Full i18n, RTL & Regional Compliance Pack", () => {
  test("detects RTL locales, validates ICU syntax, and enforces 15KB gzip budget", async () => {
    const deps = createTestDeps("admin");
    const rtlRes = await handleF33Post(
      makeRequest("/api/v2/fmgmake/full-i18n-rtl-regional-compliance-pack", "POST", {
        localeCode: "ar-SA",
        complianceRegime: "gdpr",
        messages: { welcome: "مرحبا {name}" },
      }),
      deps
    );
    expect(rtlRes.status).toBe(201);
    const rtlData = (await rtlRes.json()) as { record: F33I18nOverrideBundleRecord };
    expect(rtlData.record.textDirection).toBe("rtl");

    const badIcuRes = await handleF33Post(
      makeRequest("/api/v2/fmgmake/full-i18n-rtl-regional-compliance-pack", "POST", {
        localeCode: "en-US",
        complianceRegime: "ccpa",
        messages: { broken: "Hello {name" },
      }),
      deps
    );
    expect(badIcuRes.status).toBe(400);

    const hugeMessages: Record<string, string> = {};
    for (let i = 0; i < 45; i += 1) {
      hugeMessages[`key_${String(i)}`] = "X".repeat(950);
    }
    const overBudgetRes = await handleF33Post(
      makeRequest("/api/v2/fmgmake/full-i18n-rtl-regional-compliance-pack", "POST", {
        localeCode: "en-US",
        complianceRegime: "dpdp",
        messages: hugeMessages,
      }),
      deps
    );
    expect(overBudgetRes.status).toBe(413);

    const getRes = await handleF33Get(
      makeRequest("/api/v2/fmgmake/full-i18n-rtl-regional-compliance-pack", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F34 Offline-First Responsive PWA & Push Alerts", () => {
  test("ships real Service Worker + manifest, advances monotonic cursor, and encrypts push subscriptions", async () => {
    const swPath = path.resolve(process.cwd(), "apps/web/public/fmgmake-sw.js");
    const manifestPath = path.resolve(process.cwd(), "apps/web/public/fmgmake-manifest.webmanifest");
    expect(existsSync(swPath)).toBe(true);
    expect(existsSync(manifestPath)).toBe(true);

    const deps = createTestDeps("admin");
    const res1 = await handleF34Post(
      makeRequest("/api/v2/fmgmake/offline-first-responsive-pwa-push-alerts", "POST", {
        deviceId: "dev_ios_1",
        lastCursorSeq: 0,
        mutations: [
          { mutationId: "m1", entity: "response", op: "upsert" },
          { mutationId: "m2", entity: "draft", op: "upsert" },
        ],
        pushSubscriptionJson: '{"endpoint":"https://push.example.org/sub/123"}',
      }),
      deps
    );
    expect(res1.status).toBe(201);
    const data1 = (await res1.json()) as {
      record: F34MobileSyncCursorRecord;
      serviceWorkerUrl: string;
    };
    expect(data1.record.syncCursorSeq).toBe(2);
    expect(data1.serviceWorkerUrl).toBe("/fmgmake-sw.js");
    expect(data1.record.encryptedPushSubB64).toBeTruthy();
    expect(data1.record.encryptedPushSubB64).not.toContain("push.example.org");

    const getRes = await handleF34Get(
      makeRequest("/api/v2/fmgmake/offline-first-responsive-pwa-push-alerts", "GET"),
      deps
    );
    expect(getRes.status).toBe(200);
  });
});

describe("R22-F35 Self-Optimizing Autonomous Domain Agent v2", () => {
  test("enforces bounded step budget and supports deterministic rule-based degraded fallback", async () => {
    const deps = createTestDeps("admin");
    const cappedRes = await handleF35Post(
      makeRequest("/api/v2/fmgmake/self-optimizing-autonomous-domain-agent-v2", "POST", {
        domainGoal: "Audit form conversion steps",
        maxSteps: 2,
        plannedActions: ["plan_1", "exec_2", "extra_3", "extra_4"],
      }),
      deps
    );
    expect(cappedRes.status).toBe(201);
    const cappedData = (await cappedRes.json()) as { record: F35AutonomousAgentRunRecord };
    expect(cappedData.record.executedSteps).toBe(2);
    expect(cappedData.record.terminationReason).toBe("step_budget_reached");

    const degradedRes = await handleF35Post(
      makeRequest("/api/v2/fmgmake/self-optimizing-autonomous-domain-agent-v2", "POST", {
        domainGoal: "Run deterministic fallback",
        maxSteps: 3,
        plannedActions: ["plan_1", "verify_2"],
        simulateModelDegraded: true,
      }),
      deps
    );
    expect(degradedRes.status).toBe(201);
    const degradedData = (await degradedRes.json()) as { record: F35AutonomousAgentRunRecord };
    expect(degradedData.record.status).toBe("completed_deterministic_fallback");
  });
});
