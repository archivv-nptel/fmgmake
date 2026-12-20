import { describe, expect, test } from "vitest";
import { derivePurposeKeyHex, sha256Hex } from "../crypto";
import { createBatch12PrincipalResolver, createBatch12PrincipalResolverForOrg } from "./auth-resolver";
import { verifyPaymentHandoffSignature } from "./f60-payment-deposit";
import {
  type Batch12HandlerDeps,
  handleF56Delete,
  handleF56Get,
  handleF56Post,
  handleF57Get,
  handleF57Post,
  handleF58Get,
  handleF58Post,
  handleF59Get,
  handleF59Post,
  handleF60Get,
  handleF60Post,
} from "./feature-handlers";
import {
  type AnomalySpikeRecord,
  type Batch12PrismaClientLike,
  type CustomDomainHubRecord,
  type MatrixDragBlockRecord,
  type PaymentDepositHandoffRecord,
  type VocIngestRecord,
  createBatch12PrismaRepositories,
} from "./prisma-repositories";

function createTestHarness() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;

  const domainStore: CustomDomainHubRecord[] = [];
  const anomalyStore: AnomalySpikeRecord[] = [];
  const vocStore: VocIngestRecord[] = [];
  const matrixStore: MatrixDragBlockRecord[] = [];
  const paymentStore: PaymentDepositHandoffRecord[] = [];

  const prismaMock: Batch12PrismaClientLike = {
    fmgMakeCustomDomainHubF56: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as CustomDomainHubRecord),
          id: nextId("dom"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        domainStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_hostname as { tenantId: string; hostname: string }) ?? {};
        const idx = domainStore.findIndex((r) => r.tenantId === key.tenantId && r.hostname === key.hostname);
        if (idx >= 0) {
          domainStore[idx] = {
            ...domainStore[idx],
            ...(update as unknown as CustomDomainHubRecord),
            updatedAt: new Date(),
          };
          return domainStore[idx];
        }
        const rec = {
          ...(create as unknown as CustomDomainHubRecord),
          id: nextId("dom"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        domainStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => domainStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        domainStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.hostname === undefined || r.hostname === where.hostname)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = domainStore.length;
        for (let i = domainStore.length - 1; i >= 0; i -= 1) {
          if (domainStore[i].tenantId === where.tenantId && domainStore[i].id === where.id) {
            domainStore.splice(i, 1);
          }
        }
        return { count: before - domainStore.length };
      },
    },
    fmgMakeAnomalySpikeF57: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as AnomalySpikeRecord),
          id: nextId("anom"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        anomalyStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => anomalyStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        anomalyStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.metricKey === undefined || r.metricKey === where.metricKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = anomalyStore.length;
        for (let i = anomalyStore.length - 1; i >= 0; i -= 1) {
          if (anomalyStore[i].tenantId === where.tenantId && anomalyStore[i].id === where.id) {
            anomalyStore.splice(i, 1);
          }
        }
        return { count: before - anomalyStore.length };
      },
    },
    fmgMakeVocIngestRecordF58: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as VocIngestRecord),
          id: nextId("voc"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        vocStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key =
          (where.tenantId_sourceChannel_externalId as {
            tenantId: string;
            sourceChannel: string;
            externalId: string;
          }) ?? {};
        const idx = vocStore.findIndex(
          (r) =>
            r.tenantId === key.tenantId &&
            r.sourceChannel === key.sourceChannel &&
            r.externalId === key.externalId
        );
        if (idx >= 0) {
          vocStore[idx] = {
            ...vocStore[idx],
            ...(update as unknown as VocIngestRecord),
            updatedAt: new Date(),
          };
          return vocStore[idx];
        }
        const rec = {
          ...(create as unknown as VocIngestRecord),
          id: nextId("voc"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        vocStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => vocStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        vocStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.externalId === undefined || r.externalId === where.externalId)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = vocStore.length;
        for (let i = vocStore.length - 1; i >= 0; i -= 1) {
          if (vocStore[i].tenantId === where.tenantId && vocStore[i].id === where.id) {
            vocStore.splice(i, 1);
          }
        }
        return { count: before - vocStore.length };
      },
    },
    fmgMakeMatrixDragBlockF59: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as MatrixDragBlockRecord),
          id: nextId("mtx"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        matrixStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_blockKey as { tenantId: string; blockKey: string }) ?? {};
        const idx = matrixStore.findIndex((r) => r.tenantId === key.tenantId && r.blockKey === key.blockKey);
        if (idx >= 0) {
          matrixStore[idx] = {
            ...matrixStore[idx],
            ...(update as unknown as MatrixDragBlockRecord),
            updatedAt: new Date(),
          };
          return matrixStore[idx];
        }
        const rec = {
          ...(create as unknown as MatrixDragBlockRecord),
          id: nextId("mtx"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        matrixStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => matrixStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        matrixStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.blockKey === undefined || r.blockKey === where.blockKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = matrixStore.length;
        for (let i = matrixStore.length - 1; i >= 0; i -= 1) {
          if (matrixStore[i].tenantId === where.tenantId && matrixStore[i].id === where.id) {
            matrixStore.splice(i, 1);
          }
        }
        return { count: before - matrixStore.length };
      },
    },
    fmgMakePaymentDepositHandoffF60: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as PaymentDepositHandoffRecord),
          id: nextId("pay"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        paymentStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_submissionKey as { tenantId: string; submissionKey: string }) ?? {};
        const idx = paymentStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.submissionKey === key.submissionKey
        );
        if (idx >= 0) {
          paymentStore[idx] = {
            ...paymentStore[idx],
            ...(update as unknown as PaymentDepositHandoffRecord),
            updatedAt: new Date(),
          };
          return paymentStore[idx];
        }
        const rec = {
          ...(create as unknown as PaymentDepositHandoffRecord),
          id: nextId("pay"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        paymentStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => paymentStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        paymentStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.submissionKey === undefined || r.submissionKey === where.submissionKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = paymentStore.length;
        for (let i = paymentStore.length - 1; i >= 0; i -= 1) {
          if (paymentStore[i].tenantId === where.tenantId && paymentStore[i].id === where.id) {
            paymentStore.splice(i, 1);
          }
        }
        return { count: before - paymentStore.length };
      },
    },
  };

  const keys = new Map<string, { id: string; organizationId: string }>();
  const registerKey = async (rawKey: string, id: string, organizationId: string) => {
    keys.set(await sha256Hex(rawKey), { id, organizationId });
  };

  const authLookupDeps = {
    findApiKeyByHash: async (hashedKey: string) => keys.get(hashedKey) ?? null,
    resolveSessionMembership: async () => null,
  };

  const deps: Batch12HandlerDeps = {
    resolvePrincipal: createBatch12PrincipalResolver(authLookupDeps),
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch12PrincipalResolverForOrg(authLookupDeps, requestedOrgId),
    repositories: createBatch12PrismaRepositories(prismaMock),
    signingSecret: "batch12-test-signing-secret-32bytes-ok",
  };

  return { deps, registerKey };
}

describe("Batch 12 (R22-F56 – R22-F60) Production Regression Suite", () => {
  test("rejects spoofed headers without auth (401), spoofed headers with auth (403 [SES-2]), and org mismatch (401)", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const res = await handleF56Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-a",
          "x-actor-roles": "owner",
          "x-actor-permissions": "fmgmake:read,fmgmake:write",
        },
      }),
      deps
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const spoofedAuthRes = await handleF56Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofedAuthRes.status).toBe(403);
    const spoofBody = (await spoofedAuthRes.json()) as { ok: boolean; error: { code: string } };
    expect(spoofBody.ok).toBe(false);
    expect(spoofBody.error.code).toBe("FORBIDDEN_HEADER");

    const orgMismatchRes = await handleF56Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-workspace-org-id": "tenant-b" },
      }),
      deps
    );
    expect(orgMismatchRes.status).toBe(401);
  });

  test("R22-F56 generates isolated __Host cookie, purpose-derived HMAC TXT token, cursor pagination, GET ?id=, and Idempotency-Key replay", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");
    await registerKey("key-b", "kb", "tenant-b");

    const idemKey = `idem_f56_${crypto.randomUUID()}`;
    const payload = {
      hostname: "forms.agency-one.io",
      brandName: "Agency One",
      hidePlatformBranding: true,
      dnsCnameVerified: false,
    };
    const res = await handleF56Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: CustomDomainHubRecord };
    expect(body.record.cookieName.startsWith("__Host-fmg_")).toBe(true);
    expect(body.record.txtVerificationToken.startsWith("fmg-verify=")).toBe(true);
    expect(body.record.degraded).toBe(true);
    expect(body.record.verificationGuide).toContain("CNAME forms.agency-one.io");

    const replayRes = await handleF56Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }),
      deps
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotency-replay")).toBe("true");

    await handleF56Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          hostname: "forms.agency-two.io",
          brandName: "Agency Two",
          dnsCnameVerified: true,
        }),
      }),
      deps
    );

    const page1Res = await handleF56Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub?limit=1", {
        method: "GET",
        headers: { "x-api-key": "key-a" },
      }),
      deps
    );
    const page1 = (await page1Res.json()) as { items: CustomDomainHubRecord[]; nextCursor: string | null };
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.items[0]?.id);

    const page2Res = await handleF56Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    const page2 = (await page2Res.json()) as { items: CustomDomainHubRecord[]; nextCursor: string | null };
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const byIdRes = await handleF56Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);

    const crossTenantById = await handleF56Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-b" } }
      ),
      deps
    );
    expect(crossTenantById.status).toBe(404);
  });

  test("R22-F57 suppresses alerts below min-N=30, triggers critical alert on Z-score spike, and supports GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const lowVolRes = await handleF57Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/real-time-anomaly-sentiment-spike", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          metricKey: "checkout_csat",
          sampleCount: 12,
          baselineMean: 85,
          baselineStdDev: 3,
          currentScore: 60,
        }),
      }),
      deps
    );
    const lowVolBody = (await lowVolRes.json()) as { record: AnomalySpikeRecord };
    expect(lowVolBody.record.lowVolumeSuppressed).toBe(true);
    expect(lowVolBody.record.alertTriggered).toBe(false);
    expect(lowVolBody.record.severity).toBe("suppressed_low_volume");

    const spikeRes = await handleF57Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/real-time-anomaly-sentiment-spike", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          metricKey: "checkout_csat",
          sampleCount: 60,
          baselineMean: 85,
          baselineStdDev: 3,
          currentScore: 70,
          deployVersion: "v2.4.1",
        }),
      }),
      deps
    );
    const spikeBody = (await spikeRes.json()) as { record: AnomalySpikeRecord };
    expect(spikeBody.record.lowVolumeSuppressed).toBe(false);
    expect(spikeBody.record.alertTriggered).toBe(true);
    expect(spikeBody.record.severity).toBe("critical");
    expect(spikeBody.record.zScore).toBe(-5);

    const byIdRes = await handleF57Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/real-time-anomaly-sentiment-spike?id=${encodeURIComponent(spikeBody.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F58 adapts drifted external schemas into canonical 0-100 VoC records with GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const res = await handleF58Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/omnichannel-unify-feedback-ingest", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceChannel: "g2",
          externalId: "g2-881",
          rawPayload: {
            reviewText: "Great enterprise reporting.",
            reviewer: "vp_data",
            stars: 4,
          },
        }),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: VocIngestRecord };
    expect(body.record.normalizedScore100).toBe(80);
    expect(body.record.schemaDriftAdapted).toBe(true);
    expect(body.record.sourceAttribution).toBe("g2:g2-881");
    expect(body.record.dedupeDigestSha256).toHaveLength(64);

    const byIdRes = await handleF58Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/omnichannel-unify-feedback-ingest?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F59 switches to stack_card_mobile below 640px, rejects duplicate ranked items (400), and supports GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const dupRes = await handleF59Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/interactive-matrix-drag-rank-blocks", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          blockKey: "rank-bad",
          blockType: "drag_rank",
          viewportWidth: 390,
          items: ["a", "b"],
          submissions: [{ respondentId: "u1", orderedItemIds: ["a", "a"] }],
        }),
      }),
      deps
    );
    expect(dupRes.status).toBe(400);

    const mobileRes = await handleF59Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/interactive-matrix-drag-rank-blocks", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          blockKey: "rank-mobile",
          blockType: "drag_rank",
          viewportWidth: 390,
          items: ["speed", "security", "pricing"],
          submissions: [
            { respondentId: "u1", orderedItemIds: ["security", "speed", "pricing"] },
            { respondentId: "u2", orderedItemIds: ["security", "pricing", "speed"] },
          ],
        }),
      }),
      deps
    );
    expect(mobileRes.status).toBe(201);
    const body = (await mobileRes.json()) as { record: MatrixDragBlockRecord };
    expect(body.record.renderMode).toBe("stack_card_mobile");
    expect(body.record.wcagLevel).toBe("WCAG_2_2_AA");
    const agg = body.record.aggregateJson as { itemId: string; bordaPoints: number }[];
    expect(agg[0].itemId).toBe("security");

    const byIdRes = await handleF59Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/interactive-matrix-drag-rank-blocks?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F60 rejects top-level & nested PCI card fields (400 [SES-2]), signs purpose-derived R20 handoff HMAC, and issues abandoned partial-save link", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const hmacKey = await derivePurposeKeyHex(deps.signingSecret, "hmac-signing");
    const aesKey = await derivePurposeKeyHex(deps.signingSecret, "aes-encryption");
    expect(hmacKey).not.toBe(aesKey);

    const pciRes = await handleF60Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/conditional-payment-deposit-block", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          submissionKey: "sub-pci",
          amountCents: 10000,
          nested: { paymentMeta: { cvv: "123" } },
        }),
      }),
      deps
    );
    expect(pciRes.status).toBe(400);
    const pciBody = (await pciRes.json()) as { ok: boolean; error: { code: string } };
    expect(pciBody.ok).toBe(false);
    expect(pciBody.error.code).toBe("PCI_DATA_REJECTED");

    const abandonedRes = await handleF60Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/conditional-payment-deposit-block", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          submissionKey: "event-101",
          currency: "USD",
          amountCents: 20000,
          depositPercent: 25,
          conditionMet: true,
          paymentStatus: "abandoned",
        }),
      }),
      deps
    );
    expect(abandonedRes.status).toBe(201);
    const body = (await abandonedRes.json()) as { record: PaymentDepositHandoffRecord };
    expect(body.record.chargeCents).toBe(5000);
    expect(body.record.pciScopeZero).toBe(true);
    expect(body.record.partialSaveUrl).toContain("submission=event-101");

    const sigOk = await verifyPaymentHandoffSignature(
      deps.signingSecret,
      JSON.stringify({
        tenantId: "tenant-a",
        submissionKey: "event-101",
        r20SessionId: body.record.r20SessionId,
        chargeCents: 5000,
        currency: "USD",
        paymentStatus: "abandoned",
      }),
      body.record.handoffSignatureHmac
    );
    expect(sigOk).toBe(true);

    const byIdRes = await handleF60Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/conditional-payment-deposit-block?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("enforces strict cross-tenant isolation on list and delete operations", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");
    await registerKey("key-b", "kb", "tenant-b");

    const createdRes = await handleF56Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          hostname: "forms.tenant-a.io",
          brandName: "Tenant A",
          dnsCnameVerified: true,
        }),
      }),
      deps
    );
    const created = (await createdRes.json()) as { record: CustomDomainHubRecord };

    const tenantBList = await handleF56Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "GET",
        headers: { "x-api-key": "key-b" },
      }),
      deps
    );
    expect(((await tenantBList.json()) as { items: unknown[] }).items).toHaveLength(0);

    const tenantBDelete = await handleF56Delete(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-brand-custom-domain-form-hub", {
        method: "DELETE",
        headers: { "x-api-key": "key-b", "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.record.id }),
      }),
      deps
    );
    expect(tenantBDelete.status).toBe(404);
  });
});
