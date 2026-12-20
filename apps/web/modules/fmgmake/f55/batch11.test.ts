import { describe, expect, test } from "vitest";
import { derivePurposeKeyHex, sha256Hex } from "../crypto";
import { createBatch11PrincipalResolver, createBatch11PrincipalResolverForOrg } from "./auth-resolver";
import { verifyChurnSaveAuditSeal } from "./f54-churn-save-router";
import { detokenizeScrubbedText } from "./f55-pii-scrubber";
import {
  type Batch11HandlerDeps,
  handleF51Delete,
  handleF51Get,
  handleF51Post,
  handleF52Get,
  handleF52Post,
  handleF53Get,
  handleF53Post,
  handleF54Get,
  handleF54Post,
  handleF55Get,
  handleF55Post,
} from "./feature-handlers";
import {
  type Batch11PrismaClientLike,
  type ChurnSaveOfferRecord,
  type PiiScrubRecord,
  type PmfCohortRecord,
  type ProgressiveProfileRecord,
  type VanWestendorpRecord,
  createBatch11PrismaRepositories,
} from "./prisma-repositories";

function createTestHarness() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;

  const vwStore: VanWestendorpRecord[] = [];
  const pmfStore: PmfCohortRecord[] = [];
  const profileStore: ProgressiveProfileRecord[] = [];
  const churnStore: ChurnSaveOfferRecord[] = [];
  const piiStore: PiiScrubRecord[] = [];

  const prismaMock: Batch11PrismaClientLike = {
    fmgMakeVanWestendorpLabF51: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as VanWestendorpRecord),
          id: nextId("vw"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        vwStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_studyKey as { tenantId: string; studyKey: string }) ?? {};
        const idx = vwStore.findIndex((r) => r.tenantId === key.tenantId && r.studyKey === key.studyKey);
        if (idx >= 0) {
          vwStore[idx] = {
            ...vwStore[idx],
            ...(update as unknown as VanWestendorpRecord),
            updatedAt: new Date(),
          };
          return vwStore[idx];
        }
        const rec = {
          ...(create as unknown as VanWestendorpRecord),
          id: nextId("vw"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        vwStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => vwStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        vwStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.studyKey === undefined || r.studyKey === where.studyKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = vwStore.length;
        for (let i = vwStore.length - 1; i >= 0; i -= 1) {
          if (vwStore[i].tenantId === where.tenantId && vwStore[i].id === where.id) {
            vwStore.splice(i, 1);
          }
        }
        return { count: before - vwStore.length };
      },
    },
    fmgMakePmfCohortF52: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as PmfCohortRecord),
          id: nextId("pmf"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        pmfStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_cohortKey as { tenantId: string; cohortKey: string }) ?? {};
        const idx = pmfStore.findIndex((r) => r.tenantId === key.tenantId && r.cohortKey === key.cohortKey);
        if (idx >= 0) {
          pmfStore[idx] = {
            ...pmfStore[idx],
            ...(update as unknown as PmfCohortRecord),
            updatedAt: new Date(),
          };
          return pmfStore[idx];
        }
        const rec = {
          ...(create as unknown as PmfCohortRecord),
          id: nextId("pmf"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        pmfStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => pmfStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        pmfStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.cohortKey === undefined || r.cohortKey === where.cohortKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = pmfStore.length;
        for (let i = pmfStore.length - 1; i >= 0; i -= 1) {
          if (pmfStore[i].tenantId === where.tenantId && pmfStore[i].id === where.id) {
            pmfStore.splice(i, 1);
          }
        }
        return { count: before - pmfStore.length };
      },
    },
    fmgMakeProgressiveProfileF53: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ProgressiveProfileRecord),
          id: nextId("zpd"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        profileStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_userId as { tenantId: string; userId: string }) ?? {};
        const idx = profileStore.findIndex((r) => r.tenantId === key.tenantId && r.userId === key.userId);
        if (idx >= 0) {
          profileStore[idx] = {
            ...profileStore[idx],
            ...(update as unknown as ProgressiveProfileRecord),
            updatedAt: new Date(),
          };
          return profileStore[idx];
        }
        const rec = {
          ...(create as unknown as ProgressiveProfileRecord),
          id: nextId("zpd"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        profileStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => profileStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        profileStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.userId === undefined || r.userId === where.userId)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = profileStore.length;
        for (let i = profileStore.length - 1; i >= 0; i -= 1) {
          if (profileStore[i].tenantId === where.tenantId && profileStore[i].id === where.id) {
            profileStore.splice(i, 1);
          }
        }
        return { count: before - profileStore.length };
      },
    },
    fmgMakeChurnSaveOfferF54: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ChurnSaveOfferRecord),
          id: nextId("save"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        churnStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => churnStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => {
        if (where.id !== undefined) {
          return churnStore.find((r) => r.tenantId === where.tenantId && r.id === where.id) ?? null;
        }
        const createdAtFilter = where.createdAt as { gte?: Date } | undefined;
        return (
          churnStore.find(
            (r) =>
              r.tenantId === where.tenantId &&
              r.subscriptionId === where.subscriptionId &&
              r.offerEligible === where.offerEligible &&
              (!createdAtFilter?.gte || r.createdAt >= createdAtFilter.gte)
          ) ?? null
        );
      },
      deleteMany: async ({ where }) => {
        const before = churnStore.length;
        for (let i = churnStore.length - 1; i >= 0; i -= 1) {
          if (churnStore[i].tenantId === where.tenantId && churnStore[i].id === where.id) {
            churnStore.splice(i, 1);
          }
        }
        return { count: before - churnStore.length };
      },
    },
    fmgMakePiiScrubRecordF55: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as PiiScrubRecord),
          id: nextId("pii"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        piiStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_responseKey as { tenantId: string; responseKey: string }) ?? {};
        const idx = piiStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.responseKey === key.responseKey
        );
        if (idx >= 0) {
          piiStore[idx] = {
            ...piiStore[idx],
            ...(update as unknown as PiiScrubRecord),
            updatedAt: new Date(),
          };
          return piiStore[idx];
        }
        const rec = {
          ...(create as unknown as PiiScrubRecord),
          id: nextId("pii"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        piiStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => piiStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        piiStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.responseKey === undefined || r.responseKey === where.responseKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = piiStore.length;
        for (let i = piiStore.length - 1; i >= 0; i -= 1) {
          if (piiStore[i].tenantId === where.tenantId && piiStore[i].id === where.id) {
            piiStore.splice(i, 1);
          }
        }
        return { count: before - piiStore.length };
      },
    },
  };

  const keys = new Map<string, { id: string; organizationId: string }>();

  const registerKey = async (rawKey: string, id: string, organizationId: string) => {
    const hashed = await sha256Hex(rawKey);
    keys.set(hashed, { id, organizationId });
  };

  const authLookupDeps = {
    findApiKeyByHash: async (hashedKey: string) => keys.get(hashedKey) ?? null,
    resolveSessionMembership: async () => null,
  };

  const deps: Batch11HandlerDeps = {
    resolvePrincipal: createBatch11PrincipalResolver(authLookupDeps),
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch11PrincipalResolverForOrg(authLookupDeps, requestedOrgId),
    repositories: createBatch11PrismaRepositories(prismaMock),
    signingSecret: "batch11-test-signing-secret-32bytes-ok",
    encryptionSecret: "batch11-test-encrypt-secret-32bytes-ok",
  };

  return { deps, registerKey };
}

describe("Batch 11 (R22-F51 – R22-F55) Production Regression Suite", () => {
  test("rejects spoofed headers without auth (401), spoofed headers with auth (403 [SES-2]), and org mismatch (401)", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");

    const unauthReq = new Request(
      "https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab",
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-a",
          "x-actor-roles": "owner,admin",
          "x-actor-permissions": "fmgmake:read,fmgmake:write",
        },
      }
    );
    const unauthRes = await handleF51Get(unauthReq, deps);
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Cache-Control")).toBe("no-store");

    const spoofedAuthRes = await handleF51Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "GET",
        headers: { "x-api-key": "key-tenant-a", "x-actor-permissions": "admin" },
      }),
      deps
    );
    expect(spoofedAuthRes.status).toBe(403);
    const spoofBody = (await spoofedAuthRes.json()) as { ok: boolean; error: { code: string } };
    expect(spoofBody.ok).toBe(false);
    expect(spoofBody.error.code).toBe("FORBIDDEN_HEADER");

    const mismatchedOrgRes = await handleF51Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "GET",
        headers: { "x-api-key": "key-tenant-a", "x-workspace-org-id": "tenant-b" },
      }),
      deps
    );
    expect(mismatchedOrgRes.status).toBe(401);
  });

  test("R22-F51 rejects irrational prices (400), computes OPP/IDP band, and supports GET ?id=, cursor pagination, and Idempotency-Key", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");
    await registerKey("key-tenant-b", "k2", "tenant-b");

    const badReq = new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
      method: "POST",
      headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
      body: JSON.stringify({
        studyKey: "bad-study",
        responses: [{ respondentId: "r-bad", tooCheap: 50, bargain: 30, expensive: 60, tooExpensive: 90 }],
      }),
    });
    const badRes = await handleF51Post(badReq, deps);
    expect(badRes.status).toBe(400);

    const idemKey = `idem_f51_${crypto.randomUUID()}`;
    const goodPayload = {
      studyKey: "pro-q2",
      currency: "USD",
      responses: [
        { respondentId: "r-1", tooCheap: 10, bargain: 20, expensive: 40, tooExpensive: 60 },
        { respondentId: "r-2", tooCheap: 20, bargain: 30, expensive: 50, tooExpensive: 80 },
      ],
    };
    const goodRes = await handleF51Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "POST",
        headers: {
          "x-api-key": "key-tenant-a",
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify(goodPayload),
      }),
      deps
    );
    expect(goodRes.status).toBe(201);
    const body = (await goodRes.json()) as {
      record: VanWestendorpRecord;
      cloudEvent: { specversion: string };
    };
    expect(body.record.opp).toBe(42.5);
    expect(body.record.idp).toBe(35);
    expect(body.record.digestSha256).toHaveLength(64);
    expect(body.cloudEvent.specversion).toBe("1.0");

    const replayRes = await handleF51Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "POST",
        headers: {
          "x-api-key": "key-tenant-a",
          "Content-Type": "application/json",
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify(goodPayload),
      }),
      deps
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotency-replay")).toBe("true");

    await handleF51Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          studyKey: "enterprise-q2",
          currency: "USD",
          responses: [{ respondentId: "r-3", tooCheap: 50, bargain: 100, expensive: 200, tooExpensive: 300 }],
        }),
      }),
      deps
    );

    const page1Res = await handleF51Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab?limit=1", {
        method: "GET",
        headers: { "x-api-key": "key-tenant-a" },
      }),
      deps
    );
    const page1 = (await page1Res.json()) as { items: VanWestendorpRecord[]; nextCursor: string | null };
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.items[0]?.id);

    const page2Res = await handleF51Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    const page2 = (await page2Res.json()) as { items: VanWestendorpRecord[]; nextCursor: string | null };
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const byIdRes = await handleF51Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);

    const crossTenantById = await handleF51Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-b" } }
      ),
      deps
    );
    expect(crossTenantById.status).toBe(404);
  });

  test("R22-F52 computes live Sean Ellis PMF % and 40% benchmark status with seed hash and GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");

    const req = new Request("https://fmgmake.test/api/v2/fmgmake/continuous-pmf-sean-ellis-tracker", {
      method: "POST",
      headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
      body: JSON.stringify({
        cohortKey: "cohort-2026-q2",
        productArea: "forms",
        samplingSeed: "seed-99",
        responses: [
          { respondentId: "u1", answer: "very_disappointed", segment: "pro" },
          { respondentId: "u2", answer: "very_disappointed", segment: "pro" },
          { respondentId: "u3", answer: "somewhat_disappointed", segment: "free" },
          { respondentId: "u4", answer: "not_disappointed", segment: "free" },
        ],
      }),
    });
    const res = await handleF52Post(req, deps);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: PmfCohortRecord };
    expect(body.record.pmfPercent).toBe(50);
    expect(body.record.meetsBenchmark).toBe(true);
    expect(body.record.samplingSeedHash).toHaveLength(64);

    const byIdRes = await handleF52Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/continuous-pmf-sean-ellis-tracker?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F53 enforces explicit consent (403), drips 1 question/session, blocks repeat Qs (409), and supports GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");

    const questionBank = [
      { questionId: "q1", traitKey: "role", prompt: "Role?" },
      { questionId: "q2", traitKey: "companySize", prompt: "Size?" },
    ];

    const noConsentRes = await handleF53Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/zero-party-data-progressive-profiling", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "user-7",
          sessionId: "s1",
          consentGranted: false,
          questionBank,
        }),
      }),
      deps
    );
    expect(noConsentRes.status).toBe(403);

    const firstRes = await handleF53Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/zero-party-data-progressive-profiling", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "user-7",
          sessionId: "s1",
          consentGranted: true,
          questionBank,
          submittedAnswer: { questionId: "q1", traitKey: "role", value: "Founder" },
        }),
      }),
      deps
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as { record: ProgressiveProfileRecord };
    expect(firstBody.record.nextQuestionId).toBe("q2");
    expect(firstBody.record.profileFillPercent).toBe(50);

    const repeatRes = await handleF53Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/zero-party-data-progressive-profiling", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "user-7",
          sessionId: "s2-after-cookie-clear",
          consentGranted: true,
          questionBank,
          submittedAnswer: { questionId: "q1", traitKey: "role", value: "Founder" },
        }),
      }),
      deps
    );
    expect(repeatRes.status).toBe(409);

    const byIdRes = await handleF53Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/zero-party-data-progressive-profiling?id=${encodeURIComponent(firstBody.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F54 routes purpose-derived HMAC save-offer once and blocks repeat claim within 365 days (409)", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");

    const firstRes = await handleF54Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/churn-cancel-flow-save-offer-router", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriptionId: "sub_001",
          cancelReason: "too_expensive",
          acceptOffer: true,
        }),
      }),
      deps
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as { record: ChurnSaveOfferRecord };
    expect(firstBody.record.offerEligible).toBe(true);
    expect(firstBody.record.offerCode).toBe("R20_DISCOUNT_25PCT_3M");
    expect(firstBody.record.abuseGuardTriggered).toBe(false);

    const validHmac = await verifyChurnSaveAuditSeal(
      deps.signingSecret,
      JSON.stringify({
        tenantId: "tenant-a",
        subscriptionId: "sub_001",
        cancelReason: "too_expensive",
        offerCode: "R20_DISCOUNT_25PCT_3M",
        offerEligible: true,
        abuseGuardTriggered: false,
        accepted: true,
      }),
      firstBody.record.auditSealHmac
    );
    expect(validHmac).toBe(true);

    const secondRes = await handleF54Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/churn-cancel-flow-save-offer-router", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          subscriptionId: "sub_001",
          cancelReason: "too_expensive",
          acceptOffer: true,
        }),
      }),
      deps
    );
    expect(secondRes.status).toBe(409);
    const secondBody = (await secondRes.json()) as { record: ChurnSaveOfferRecord };
    expect(secondBody.record.abuseGuardTriggered).toBe(true);
    expect(secondBody.record.offerEligible).toBe(false);

    const byIdRes = await handleF54Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/churn-cancel-flow-save-offer-router?id=${encodeURIComponent(firstBody.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F55 scrubs PII pre-storage and supports reversible purpose-derived AES-256-GCM detokenization", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "k1", "tenant-a");

    const aesKey = await derivePurposeKeyHex(deps.encryptionSecret, "aes-encryption");
    const hmacKey = await derivePurposeKeyHex(deps.encryptionSecret, "hmac-signing");
    expect(aesKey).not.toBe(hmacKey);

    const rawText = "Email bob@acme.io, SSN 123-45-6789, phone 415-555-0144, ip 10.0.0.5.";
    const res = await handleF55Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/verbatim-pii-auto-scrub-before-ai-bi", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          responseKey: "voc-1",
          rawText,
          reversibleEnabled: true,
          detokenize: true,
        }),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: PiiScrubRecord; detokenizedPreview: string };
    expect(body.record.scrubbedText).not.toContain("bob@acme.io");
    expect(body.record.scrubbedText).not.toContain("123-45-6789");
    expect(body.record.scrubbedText).not.toContain("415-555-0144");
    expect(body.record.scrubbedText).not.toContain("10.0.0.5");
    expect(body.record.redactionCount).toBe(4);
    expect(body.detokenizedPreview).toBe(rawText);

    const restored = await detokenizeScrubbedText(
      body.record.scrubbedText,
      body.record.encryptedVaultCipher,
      body.record.encryptedVaultIv,
      deps.encryptionSecret
    );
    expect(restored).toBe(rawText);

    const byIdRes = await handleF55Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/verbatim-pii-auto-scrub-before-ai-bi?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-tenant-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("enforces strict cross-tenant isolation on list and delete operations", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-tenant-a", "ka", "tenant-a");
    await registerKey("key-tenant-b", "kb", "tenant-b");

    const createRes = await handleF51Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "POST",
        headers: { "x-api-key": "key-tenant-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          studyKey: "secret-study",
          responses: [{ respondentId: "r1", tooCheap: 5, bargain: 10, expensive: 20, tooExpensive: 30 }],
        }),
      }),
      deps
    );
    const created = (await createRes.json()) as { record: VanWestendorpRecord };

    const tenantBList = await handleF51Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "GET",
        headers: { "x-api-key": "key-tenant-b" },
      }),
      deps
    );
    const tenantBItems = ((await tenantBList.json()) as { items: VanWestendorpRecord[] }).items;
    expect(tenantBItems).toHaveLength(0);

    const tenantBDelete = await handleF51Delete(
      new Request("https://fmgmake.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab", {
        method: "DELETE",
        headers: { "x-api-key": "key-tenant-b", "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.record.id }),
      }),
      deps
    );
    expect(tenantBDelete.status).toBe(404);
  });
});
