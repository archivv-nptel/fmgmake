import { describe, expect, test } from "vitest";
import { sha256Hex } from "../crypto";
import { type AuthLookupPrisma, createBatch4ProductionDeps } from "./auth-resolver";
import { type ApiKeyGrantRecord } from "./f16-sdk-grants";
import { type StoragePartitionRecord } from "./f17-storage-partition";
import { type SecurityAuditLedgerRecord } from "./f18-e2ee-vault";
import { type OnboardingProgressRecord } from "./f19-onboarding";
import { type BillingEntitlementRecord } from "./f20-billing-metering";
import {
  handleBillingMeteringRequest,
  handleE2eeVaultRequest,
  handleOnboardingRequest,
  handleSdkGrantsRequest,
  handleStoragePartitionRequest,
} from "./feature-handlers";
import { type Batch4PrismaClient } from "./prisma-repositories";

function createTestPrismaHarness() {
  let seq = 1;
  const grantRows = new Map<string, ApiKeyGrantRecord>();
  const partitionRows = new Map<string, StoragePartitionRecord>();
  const auditRows: SecurityAuditLedgerRecord[] = [];
  const onboardingRows = new Map<string, OnboardingProgressRecord>();
  const billingRows = new Map<string, BillingEntitlementRecord>();

  const db: Batch4PrismaClient = {
    fmgMakeApiKeyGrantF16: {
      async create({ data }) {
        const now = new Date();
        const row: ApiKeyGrantRecord = { ...data, id: `grt_${seq++}`, createdAt: now, updatedAt: now };
        grantRows.set(row.id, row);
        return row;
      },
      async findFirst({ where }) {
        const row = grantRows.get(where.id);
        return row && row.tenantId === where.tenantId ? row : null;
      },
      async findMany({ where, take }) {
        return [...grantRows.values()]
          .filter(
            (r) =>
              r.tenantId === where.tenantId && (where.revoked === undefined || r.revoked === where.revoked)
          )
          .slice(0, take);
      },
      async update({ where, data }) {
        const existing = grantRows.get(where.id);
        if (!existing) {
          throw new Error("Not found");
        }
        const updated: ApiKeyGrantRecord = { ...existing, ...data, updatedAt: new Date() };
        grantRows.set(where.id, updated);
        return updated;
      },
      async deleteMany({ where }) {
        const existing = grantRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          grantRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeStoragePartitionCatalogF17: {
      async upsert({ where, create, update }) {
        const { tenantId, tableName, partitionKey } = where.tenantId_tableName_partitionKey;
        const composite = `${tenantId}:${tableName}:${partitionKey}`;
        const existing = [...partitionRows.values()].find(
          (r) => `${r.tenantId}:${r.tableName}:${r.partitionKey}` === composite
        );
        const now = new Date();
        const row: StoragePartitionRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `prt_${seq++}`, createdAt: now, updatedAt: now };
        partitionRows.set(row.id, row);
        return row;
      },
      async findFirst({ where }) {
        const row = partitionRows.get(where.id);
        return row && row.tenantId === where.tenantId ? row : null;
      },
      async findMany({ where, take }) {
        return [...partitionRows.values()]
          .filter((r) => r.tenantId === where.tenantId && (!where.status || r.status === where.status))
          .slice(0, take);
      },
      async update({ where, data }) {
        const existing = partitionRows.get(where.id);
        if (!existing) {
          throw new Error("Not found");
        }
        const updated: StoragePartitionRecord = { ...existing, ...data, updatedAt: new Date() };
        partitionRows.set(where.id, updated);
        return updated;
      },
      async deleteMany({ where }) {
        const existing = partitionRows.get(where.id);
        if (existing && existing.tenantId === where.tenantId) {
          partitionRows.delete(where.id);
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    fmgMakeSecurityAuditLedgerF18: {
      async create({ data }) {
        const row: SecurityAuditLedgerRecord = { ...data, id: `aud_${seq++}`, createdAt: new Date() };
        auditRows.unshift(row);
        return row;
      },
      async findMany({ where, take }) {
        return auditRows
          .filter(
            (r) =>
              r.tenantId === where.tenantId && (!where.vaultItemKey || r.vaultItemKey === where.vaultItemKey)
          )
          .slice(0, take);
      },
    },
    fmgMakeOnboardingProgressF19: {
      async findUnique({ where }) {
        return (
          onboardingRows.get(`${where.tenantId_userId.tenantId}:${where.tenantId_userId.userId}`) ?? null
        );
      },
      async upsert({ where, create, update }) {
        const key = `${where.tenantId_userId.tenantId}:${where.tenantId_userId.userId}`;
        const existing = onboardingRows.get(key);
        const now = new Date();
        const row: OnboardingProgressRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `onb_${seq++}`, createdAt: now, updatedAt: now };
        onboardingRows.set(key, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...onboardingRows.values()].filter((r) => r.tenantId === where.tenantId).slice(0, take);
      },
      async deleteMany({ where }) {
        const key = `${where.tenantId}:${where.userId}`;
        return { count: onboardingRows.delete(key) ? 1 : 0 };
      },
    },
    fmgMakeBillingEntitlementF20: {
      async findUnique({ where }) {
        return (
          billingRows.get(
            `${where.tenantId_billingWindow.tenantId}:${where.tenantId_billingWindow.billingWindow}`
          ) ?? null
        );
      },
      async upsert({ where, create, update }) {
        const key = `${where.tenantId_billingWindow.tenantId}:${where.tenantId_billingWindow.billingWindow}`;
        const existing = billingRows.get(key);
        const now = new Date();
        const row: BillingEntitlementRecord = existing
          ? { ...existing, ...update, updatedAt: now }
          : { ...create, id: `bil_${seq++}`, createdAt: now, updatedAt: now };
        billingRows.set(key, row);
        return row;
      },
      async findMany({ where, take }) {
        return [...billingRows.values()].filter((r) => r.tenantId === where.tenantId).slice(0, take);
      },
    },
  };

  return { db };
}

async function createBatch4TestDeps() {
  const { db } = createTestPrismaHarness();
  const alphaAdminKey = "fmk_b4_alpha_admin_key_001";
  const betaAdminKey = "fmk_b4_beta_admin_key_002";
  const alphaViewerKey = "fmk_b4_alpha_viewer_key_003";

  const keysByHash = new Map([
    [
      await sha256Hex(alphaAdminKey),
      {
        id: "key_alpha_admin",
        organizationId: "org_alpha",
        organizationAccess: { accessControl: { read: true, write: true } },
        apiKeyWorkspaces: [{ permission: "manage" }],
      },
    ],
    [
      await sha256Hex(betaAdminKey),
      {
        id: "key_beta_admin",
        organizationId: "org_beta",
        organizationAccess: { accessControl: { read: true, write: true } },
        apiKeyWorkspaces: [{ permission: "manage" }],
      },
    ],
    [
      await sha256Hex(alphaViewerKey),
      {
        id: "key_alpha_viewer",
        organizationId: "org_alpha",
        organizationAccess: {},
        apiKeyWorkspaces: [{ permission: "read" }],
      },
    ],
  ]);

  const authDb: AuthLookupPrisma = {
    apiKey: {
      async findUnique({ where }) {
        return keysByHash.get(where.lookupHash) ?? null;
      },
    },
    membership: {
      async findFirst({ where }) {
        if (where.userId === "usr_session_owner") {
          return { organizationId: "org_alpha", role: "owner" };
        }
        return null;
      },
    },
  };

  const deps = createBatch4ProductionDeps({
    db,
    authDb,
    loadSession: async () => ({ user: { id: "usr_session_owner" } }),
    masterSecret: "batch4-test-master-secret-32-bytes-minimum",
  });

  return { deps, alphaAdminKey, betaAdminKey, alphaViewerKey };
}

describe("FmgMake Batch 4 Production Suite (R22-F16..R22-F20)", () => {
  test("enforces fail-closed auth: rejects spoofed headers (401), cross-tenant IDOR (403), and viewer writes (403)", async () => {
    const { deps, alphaAdminKey, alphaViewerKey } = await createBatch4TestDeps();

    const spoofed = await handleSdkGrantsRequest(
      new Request("https://app.test/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks", {
        method: "GET",
        headers: { "x-tenant-id": "org_alpha", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofed.status).toBe(401);
    expect(spoofed.headers.get("cache-control")).toBe("no-store");

    const idor = await handleSdkGrantsRequest(
      new Request(
        "https://app.test/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks?tenantId=org_beta",
        {
          method: "GET",
          headers: { "x-api-key": alphaAdminKey },
        }
      ),
      deps
    );
    expect(idor.status).toBe(403);

    const viewerWrite = await handleSdkGrantsRequest(
      new Request("https://app.test/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks", {
        method: "POST",
        headers: { "x-api-key": alphaViewerKey, "content-type": "application/json" },
        body: JSON.stringify({ grantName: "ci-bot", scopes: ["surveys:read"] }),
      }),
      deps
    );
    expect(viewerWrite.status).toBe(403);
  });

  test("R22-F16 issues SHA-256 hashed API key grants, returns frozen v1.0 manifest, and revokes cleanly", async () => {
    const { deps, alphaAdminKey } = await createBatch4TestDeps();

    const createRes = await handleSdkGrantsRequest(
      new Request("https://app.test/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          grantName: "prod-sdk",
          scopes: ["surveys:read", "responses:write"],
          sdkTarget: "go",
        }),
      }),
      deps
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: {
        record: ApiKeyGrantRecord;
        oneTimePlaintextKey: string;
        sdkManifest: { contractVersion: string };
      };
    };
    expect(created.data.record.keyHash).not.toBe(created.data.oneTimePlaintextKey);
    expect(created.data.sdkManifest.contractVersion).toBe("v1.0.0");

    const revokeRes = await handleSdkGrantsRequest(
      new Request("https://app.test/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ grantId: created.data.record.id, revoked: true }),
      }),
      deps
    );
    expect(revokeRes.status).toBe(200);
    const revoked = (await revokeRes.json()) as { data: ApiKeyGrantRecord };
    expect(revoked.data.revoked).toBe(true);
  });

  test("R22-F17 plans deterministic tenant-hash partitions with HMAC backup checksums and blocks writes when degraded", async () => {
    const { deps, alphaAdminKey, betaAdminKey } = await createBatch4TestDeps();

    const planRes = await handleStoragePartitionRequest(
      new Request("https://app.test/api/v2/fmgmake/postgres-object-store-partitioning-backup", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          tableName: "responses",
          rangeWindow: "2026-12",
          bucketCount: 16,
          estimatedRows: 120000,
        }),
      }),
      deps
    );
    expect(planRes.status).toBe(201);
    const planned = (await planRes.json()) as { data: { record: StoragePartitionRecord } };
    expect(planned.data.record.partitionKey).toMatch(/^p_2026_12_b\d{3}$/);
    expect(planned.data.record.backupChecksum).toHaveLength(64);

    await handleStoragePartitionRequest(
      new Request("https://app.test/api/v2/fmgmake/postgres-object-store-partitioning-backup", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ degraded: true }),
      }),
      deps
    );

    const blockedRes = await handleStoragePartitionRequest(
      new Request("https://app.test/api/v2/fmgmake/postgres-object-store-partitioning-backup", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ tableName: "responses", rangeWindow: "2027-01" }),
      }),
      deps
    );
    expect(blockedRes.status).toBe(503);

    const betaOk = await handleStoragePartitionRequest(
      new Request("https://app.test/api/v2/fmgmake/postgres-object-store-partitioning-backup", {
        method: "POST",
        headers: { "x-api-key": betaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ tableName: "responses", rangeWindow: "2027-01" }),
      }),
      deps
    );
    expect(betaOk.status).toBe(201);
  });

  test("R22-F18 encrypts with AES-256-GCM, enforces Zanzibar ReBAC relation on unseal, and chains audit HMACs", async () => {
    const { deps, alphaAdminKey } = await createBatch4TestDeps();

    const sealRes = await handleE2eeVaultRequest(
      new Request("https://app.test/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          action: "seal",
          vaultItemKey: "hipaa-ssn-record",
          relation: "owner",
          sensitivePayload: "SSN-999-00-1234",
        }),
      }),
      deps
    );
    expect(sealRes.status).toBe(201);
    const sealed = (await sealRes.json()) as { data: { ledgerEntry: SecurityAuditLedgerRecord } };
    expect(sealed.data.ledgerEntry.cipherHex).not.toContain("SSN-999");

    const auditorDenied = await handleE2eeVaultRequest(
      new Request("https://app.test/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ action: "unseal", vaultItemKey: "hipaa-ssn-record", relation: "auditor" }),
      }),
      deps
    );
    expect(auditorDenied.status).toBe(403);

    const unsealRes = await handleE2eeVaultRequest(
      new Request("https://app.test/api/v2/fmgmake/r08-zero-knowledge-e2ee-sensitive-vault-mode", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ action: "unseal", vaultItemKey: "hipaa-ssn-record", relation: "decryptor" }),
      }),
      deps
    );
    expect(unsealRes.status).toBe(200);
    const unsealed = (await unsealRes.json()) as {
      data: { plaintext: string; auditEntry: SecurityAuditLedgerRecord };
    };
    expect(unsealed.data.plaintext).toBe("SSN-999-00-1234");
    expect(unsealed.data.auditEntry.previousChain).not.toBe("GENESIS");
  });

  test("R22-F19 enforces progressive onboarding state machine and prevents backward step regression (409)", async () => {
    const { deps, alphaAdminKey } = await createBatch4TestDeps();

    const step1 = await handleOnboardingRequest(
      new Request("https://app.test/api/v2/fmgmake/zero-friction-importer-interactive-templates", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          userId: "usr_1",
          targetStep: "source_imported",
          selectedTemplateId: "tpl-nps-pulse",
          importSource: "typeform",
          importItems: [{ question: "How likely are you to recommend us?", type: "nps" }],
        }),
      }),
      deps
    );
    expect(step1.status).toBe(201);
    const step1Body = (await step1.json()) as { data: { record: OnboardingProgressRecord } };
    expect(step1Body.data.record.importedItemsCount).toBe(1);

    const regress = await handleOnboardingRequest(
      new Request("https://app.test/api/v2/fmgmake/zero-friction-importer-interactive-templates", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ userId: "usr_1", targetStep: "welcome" }),
      }),
      deps
    );
    expect(regress.status).toBe(409);
  });

  test("R22-F20 verifies Stripe HMAC signatures, tracks immutable windowed usage overages, and supports plan upgrades", async () => {
    const { deps, alphaAdminKey } = await createBatch4TestDeps();

    const badSig = await handleBillingMeteringRequest(
      new Request("https://app.test/api/v2/fmgmake/stripe-usage-metering-self-serve-billing", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          billingWindow: "2026-12",
          planTier: "free",
          unitsDelta: 500,
          stripeWebhookSignature: "forged-stripe-signature-00000000",
        }),
      }),
      deps
    );
    expect(badSig.status).toBe(403);

    const validSig = await deps.services.billingMetering.signStripeWebhookPayload(
      "org_alpha",
      "2026-12",
      1200
    );
    const overageRes = await handleBillingMeteringRequest(
      new Request("https://app.test/api/v2/fmgmake/stripe-usage-metering-self-serve-billing", {
        method: "POST",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({
          billingWindow: "2026-12",
          planTier: "free",
          unitsDelta: 1200,
          stripeWebhookSignature: validSig,
        }),
      }),
      deps
    );
    expect(overageRes.status).toBe(201);
    const overageBody = (await overageRes.json()) as {
      data: { record: BillingEntitlementRecord; allowed: boolean };
    };
    expect(overageBody.data.record.overageUnits).toBe(200);
    expect(overageBody.data.allowed).toBe(false);

    const upgradeRes = await handleBillingMeteringRequest(
      new Request("https://app.test/api/v2/fmgmake/stripe-usage-metering-self-serve-billing", {
        method: "PATCH",
        headers: { "x-api-key": alphaAdminKey, "content-type": "application/json" },
        body: JSON.stringify({ billingWindow: "2026-12", planTier: "pro" }),
      }),
      deps
    );
    expect(upgradeRes.status).toBe(200);
    const upgraded = (await upgradeRes.json()) as { data: BillingEntitlementRecord };
    expect(upgraded.data.monthlyQuota).toBe(25_000);
    expect(upgraded.data.overageUnits).toBe(0);
    expect(upgraded.data.status).toBe("active");
  });
});
