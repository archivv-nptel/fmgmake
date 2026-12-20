import { describe, expect, test } from "vitest";
import { sha256Hex } from "../crypto";
import { createBatch14PrincipalResolverForOrg } from "./auth-resolver";
import { decryptConsentRecord } from "./f67-media-consent";
import { verifyLegalSignoffHmac } from "./f68-legal-form-lock";
import { verifyAgencySwitchToken } from "./f69-agency-sub-org";
import {
  type Batch14HandlerDeps,
  handleF66Delete,
  handleF66Get,
  handleF66Post,
  handleF67Get,
  handleF67Post,
  handleF68Post,
  handleF69Post,
  handleF70Post,
} from "./feature-handlers";
import {
  type AgencySubOrgRecord,
  type Batch14PrismaClientLike,
  type LegalFormLockRecord,
  type MediaConsentClipRecord,
  type PipingMathEvalRecord,
  type ResponseQuotaRecord,
  createBatch14PrismaRepositories,
} from "./prisma-repositories";

function createTestHarness() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;

  const mathStore: PipingMathEvalRecord[] = [];
  const mediaStore: MediaConsentClipRecord[] = [];
  const lockStore: LegalFormLockRecord[] = [];
  const subOrgStore: AgencySubOrgRecord[] = [];
  const quotaStore: ResponseQuotaRecord[] = [];

  const matchFindFirst = <T extends { tenantId: string; id: string }>(
    store: T[],
    where: Record<string, unknown>,
    keyField?: keyof T
  ): T | null =>
    store.find((r) => {
      if (r.tenantId !== where.tenantId) return false;
      if (where.id !== undefined && r.id !== where.id) return false;
      if (keyField && where[keyField as string] !== undefined && r[keyField] !== where[keyField as string]) {
        return false;
      }
      return true;
    }) ?? null;

  const prismaMock: Batch14PrismaClientLike = {
    fmgMakePipingMathEvalF66: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as PipingMathEvalRecord),
          id: nextId("math"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mathStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_formulaKey as { tenantId: string; formulaKey: string }) ?? {};
        const idx = mathStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.formulaKey === key.formulaKey
        );
        if (idx >= 0) {
          mathStore[idx] = {
            ...mathStore[idx],
            ...(update as unknown as PipingMathEvalRecord),
            updatedAt: new Date(),
          };
          return mathStore[idx];
        }
        const rec = {
          ...(create as unknown as PipingMathEvalRecord),
          id: nextId("math"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mathStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => mathStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => matchFindFirst(mathStore, where, "formulaKey"),
      deleteMany: async ({ where }) => {
        const before = mathStore.length;
        for (let i = mathStore.length - 1; i >= 0; i -= 1) {
          if (mathStore[i].tenantId === where.tenantId && mathStore[i].id === where.id) {
            mathStore.splice(i, 1);
          }
        }
        return { count: before - mathStore.length };
      },
    },
    fmgMakeMediaConsentClipF67: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as MediaConsentClipRecord),
          id: nextId("clip"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mediaStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_clipKey as { tenantId: string; clipKey: string }) ?? {};
        const idx = mediaStore.findIndex((r) => r.tenantId === key.tenantId && r.clipKey === key.clipKey);
        if (idx >= 0) {
          mediaStore[idx] = {
            ...mediaStore[idx],
            ...(update as unknown as MediaConsentClipRecord),
            updatedAt: new Date(),
          };
          return mediaStore[idx];
        }
        const rec = {
          ...(create as unknown as MediaConsentClipRecord),
          id: nextId("clip"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mediaStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => mediaStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => matchFindFirst(mediaStore, where, "clipKey"),
      deleteMany: async ({ where }) => {
        const before = mediaStore.length;
        for (let i = mediaStore.length - 1; i >= 0; i -= 1) {
          if (mediaStore[i].tenantId === where.tenantId && mediaStore[i].id === where.id) {
            mediaStore.splice(i, 1);
          }
        }
        return { count: before - mediaStore.length };
      },
    },
    fmgMakeLegalFormLockF68: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as LegalFormLockRecord),
          id: nextId("lock"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        lockStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_formKey as { tenantId: string; formKey: string }) ?? {};
        const idx = lockStore.findIndex((r) => r.tenantId === key.tenantId && r.formKey === key.formKey);
        if (idx >= 0) {
          lockStore[idx] = {
            ...lockStore[idx],
            ...(update as unknown as LegalFormLockRecord),
            updatedAt: new Date(),
          };
          return lockStore[idx];
        }
        const rec = {
          ...(create as unknown as LegalFormLockRecord),
          id: nextId("lock"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        lockStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => lockStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => matchFindFirst(lockStore, where, "formKey"),
      deleteMany: async ({ where }) => {
        const before = lockStore.length;
        for (let i = lockStore.length - 1; i >= 0; i -= 1) {
          if (lockStore[i].tenantId === where.tenantId && lockStore[i].id === where.id) {
            lockStore.splice(i, 1);
          }
        }
        return { count: before - lockStore.length };
      },
    },
    fmgMakeAgencySubOrgF69: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as AgencySubOrgRecord),
          id: nextId("suborg"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        subOrgStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_subOrgSlug as { tenantId: string; subOrgSlug: string }) ?? {};
        const idx = subOrgStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.subOrgSlug === key.subOrgSlug
        );
        if (idx >= 0) {
          subOrgStore[idx] = {
            ...subOrgStore[idx],
            ...(update as unknown as AgencySubOrgRecord),
            updatedAt: new Date(),
          };
          return subOrgStore[idx];
        }
        const rec = {
          ...(create as unknown as AgencySubOrgRecord),
          id: nextId("suborg"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        subOrgStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => subOrgStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => matchFindFirst(subOrgStore, where, "subOrgSlug"),
      deleteMany: async ({ where }) => {
        const before = subOrgStore.length;
        for (let i = subOrgStore.length - 1; i >= 0; i -= 1) {
          if (subOrgStore[i].tenantId === where.tenantId && subOrgStore[i].id === where.id) {
            subOrgStore.splice(i, 1);
          }
        }
        return { count: before - subOrgStore.length };
      },
    },
    fmgMakeResponseQuotaF70: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ResponseQuotaRecord),
          id: nextId("qta"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        quotaStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_quotaKey as { tenantId: string; quotaKey: string }) ?? {};
        const idx = quotaStore.findIndex((r) => r.tenantId === key.tenantId && r.quotaKey === key.quotaKey);
        if (idx >= 0) {
          quotaStore[idx] = {
            ...quotaStore[idx],
            ...(update as unknown as ResponseQuotaRecord),
            updatedAt: new Date(),
          };
          return quotaStore[idx];
        }
        const rec = {
          ...(create as unknown as ResponseQuotaRecord),
          id: nextId("qta"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        quotaStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => quotaStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => matchFindFirst(quotaStore, where, "quotaKey"),
      deleteMany: async ({ where }) => {
        const before = quotaStore.length;
        for (let i = quotaStore.length - 1; i >= 0; i -= 1) {
          if (quotaStore[i].tenantId === where.tenantId && quotaStore[i].id === where.id) {
            quotaStore.splice(i, 1);
          }
        }
        return { count: before - quotaStore.length };
      },
    },
  };

  const keys = new Map<string, { id: string; organizationId: string }>();
  const registerKey = async (rawKey: string, id: string, organizationId: string) => {
    keys.set(await sha256Hex(rawKey), { id, organizationId });
  };

  const lookupDeps = {
    findApiKeyByHash: async (hashedKey: string) => keys.get(hashedKey) ?? null,
    resolveSessionMembership: async () => null,
  };

  const deps: Batch14HandlerDeps = {
    resolvePrincipal: createBatch14PrincipalResolverForOrg(lookupDeps),
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch14PrincipalResolverForOrg(lookupDeps, requestedOrgId),
    repositories: createBatch14PrismaRepositories(prismaMock),
    signingSecret: "batch14-test-signing-secret-32bytes-ok",
    encryptionSecret: "batch14-test-encrypt-secret-32bytes-ok",
  };

  return { deps, registerKey };
}

describe("Batch 14 (R22-F66 – R22-F70) Production Regression Suite", () => {
  test("rejects spoofed headers without verified auth and blocks authenticated role override headers", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const unauth = await handleF66Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "GET",
        headers: { "x-tenant-id": "tenant-a", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("no-store");
    const unauthBody = (await unauth.json()) as { ok: boolean; error: { code: string } };
    expect(unauthBody.ok).toBe(false);
    expect(typeof unauthBody.error.code).toBe("string");

    const spoofed = await handleF66Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofed.status).toBe(403);

    const wrongOrg = await handleF66Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-workspace-org-id": "tenant-b" },
      }),
      deps
    );
    expect(wrongOrg.status).toBe(401);
  });

  test("R22-F66 blocks eval/unsafe syntax (400), escapes XSS piping, guards div-by-zero, and replays Idempotency-Key", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const unsafeRes = await handleF66Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formulaKey: "xss-test",
          expression: "eval(1+1)",
          pipedTemplate: "{{result}}",
        }),
      }),
      deps
    );
    expect(unsafeRes.status).toBe(400);
    const unsafeBody = (await unsafeRes.json()) as { ok: boolean; error: { code: string } };
    expect(unsafeBody.ok).toBe(false);
    expect(unsafeBody.error.code).toBe("unsafe_expression");

    const reqInit: RequestInit = {
      method: "POST",
      headers: {
        "x-api-key": "key-a",
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-f66-001",
      },
      body: JSON.stringify({
        formulaKey: "div-zero",
        expression: "total / count",
        pipedTemplate: "Hello {{name}}, avg={{result}}",
        numericVars: { total: 100, count: 0 },
        textVars: { name: "<script>alert(1)</script>" },
      }),
    };

    const divZeroRes = await handleF66Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", reqInit),
      deps
    );
    expect(divZeroRes.status).toBe(201);
    const body = (await divZeroRes.json()) as { record: PipingMathEvalRecord };
    expect(body.record.numericResult).toBeNull();
    expect(body.record.safeFallbackApplied).toBe(true);
    expect(body.record.renderedText).toContain("&lt;script&gt;");
    expect(body.record.renderedText).toContain("avg=N/A");

    const replayRes = await handleF66Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", reqInit),
      deps
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotency-replay")).toBe("true");
  });

  test("R22-F67 enforces explicit consent (403), compresses large videos, and round-trips purpose-derived AES-256-GCM", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const noConsent = await handleF67Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/audio-video-consent-gate-transcript", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          clipKey: "clip-no",
          mediaType: "audio",
          fileSizeBytes: 50000,
          consentGranted: false,
        }),
      }),
      deps
    );
    expect(noConsent.status).toBe(403);

    const largeVid = await handleF67Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/audio-video-consent-gate-transcript", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          clipKey: "clip-4k",
          mediaType: "video",
          fileSizeBytes: 40_000_000,
          resolutionHeight: 1080,
          consentGranted: true,
        }),
      }),
      deps
    );
    expect(largeVid.status).toBe(201);
    const body = (await largeVid.json()) as { record: MediaConsentClipRecord };
    expect(body.record.compressionProfile).toBe("client_720p_h264");
    expect(body.record.compressedApplied).toBe(true);

    const decrypted = await decryptConsentRecord(
      deps.encryptionSecret,
      body.record.encryptedConsentCipher,
      body.record.encryptedConsentIv
    );
    expect(decrypted).toContain("clip-4k");

    const inspectRes = await handleF67Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/audio-video-consent-gate-transcript?id=${encodeURIComponent(body.record.id)}`,
        {
          method: "GET",
          headers: { "x-api-key": "key-a" },
        }
      ),
      deps
    );
    expect(inspectRes.status).toBe(200);
    const inspected = (await inspectRes.json()) as { record: MediaConsentClipRecord };
    expect(inspected.record.id).toBe(body.record.id);
  });

  test("R22-F68 seals locked form with purpose-derived HMAC, blocks normal edits (409), allows admin hotfix", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const lockRes = await handleF68Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-step-approval-legal-form-lock", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formKey: "reg-form-1",
          targetState: "locked",
          schemaPayload: { version: "1", clause: "GDPR Art 6" },
        }),
      }),
      deps
    );
    expect(lockRes.status).toBe(201);
    const lockBody = (await lockRes.json()) as { record: LegalFormLockRecord };
    expect(lockBody.record.immutableVersionSha256).toHaveLength(64);

    const sigValid = await verifyLegalSignoffHmac(
      deps.signingSecret,
      "tenant-a",
      "reg-form-1",
      1,
      "locked",
      lockBody.record.immutableVersionSha256,
      lockBody.record.legalSignoffHmac
    );
    expect(sigValid).toBe(true);

    const rogueRes = await handleF68Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-step-approval-legal-form-lock", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formKey: "reg-form-1",
          targetState: "draft",
          hotfixFastTrack: false,
          schemaPayload: { version: "2", clause: "unapproved" },
        }),
      }),
      deps
    );
    expect(rogueRes.status).toBe(409);

    const hotfixRes = await handleF68Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/multi-step-approval-legal-form-lock", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formKey: "reg-form-1",
          targetState: "locked",
          hotfixFastTrack: true,
          schemaPayload: { version: "2", clause: "urgent typo fix" },
        }),
      }),
      deps
    );
    expect(hotfixRes.status).toBe(201);
    const hotfixBody = (await hotfixRes.json()) as { record: LegalFormLockRecord };
    expect(hotfixBody.record.hotfixFastTrackUsed).toBe(true);
    expect(hotfixBody.record.versionNumber).toBe(2);
  });

  test("R22-F69 provisions white-label agency sub-org with RLS policy key and verifiable purpose-derived HMAC switch token", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const res = await handleF69Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/white-label-agency-sub-org-console", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          subOrgSlug: "client-alpha",
          clientBrandName: "Client Alpha",
          delegatedAdminEmail: "admin@client-alpha.io",
          whiteLabelDomain: "cx.client-alpha.io",
        }),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: AgencySubOrgRecord };
    expect(body.record.rlsPolicyKey.startsWith("rls_suborg_")).toBe(true);
    expect(body.record.switchTokenHmac).toHaveLength(64);

    const tokenValid = await verifyAgencySwitchToken(
      deps.signingSecret,
      "tenant-a",
      "client-alpha",
      "admin@client-alpha.io",
      body.record.rlsPolicyKey,
      body.record.switchTokenHmac
    );
    expect(tokenValid).toBe(true);
  });

  test("R22-F70 enforces exact quota stop (0 over-quota) and redirects overflow to waitlist", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const payload = {
      quotaKey: "wave-1",
      maxQuota: 2,
      redirectUrl: "https://research.fmgmake.app/waitlist",
      incrementBy: 1,
    };

    const r1 = (await (
      await handleF70Post(
        new Request("https://fmgmake.test/api/v2/fmgmake/live-response-quota-waitlist-redirect", {
          method: "POST",
          headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        deps
      )
    ).json()) as { record: ResponseQuotaRecord };
    expect(r1.record.currentCount).toBe(1);
    expect(r1.record.lastActionStatus).toBe("accepted_within_quota");

    const r2 = (await (
      await handleF70Post(
        new Request("https://fmgmake.test/api/v2/fmgmake/live-response-quota-waitlist-redirect", {
          method: "POST",
          headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        deps
      )
    ).json()) as { record: ResponseQuotaRecord };
    expect(r2.record.currentCount).toBe(2);
    expect(r2.record.quotaReached).toBe(true);

    const r3 = (await (
      await handleF70Post(
        new Request("https://fmgmake.test/api/v2/fmgmake/live-response-quota-waitlist-redirect", {
          method: "POST",
          headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        deps
      )
    ).json()) as { record: ResponseQuotaRecord };
    expect(r3.record.currentCount).toBe(2);
    expect(r3.record.waitlistCount).toBe(1);
    expect(r3.record.lastActionStatus).toBe("waitlisted_redirect");
  });

  test("enforces strict cross-tenant isolation and cursor pagination on list/get/delete", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");
    await registerKey("key-b", "kb", "tenant-b");

    const createdRes = await handleF66Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formulaKey: "tenant-a-calc",
          expression: "a + b",
          pipedTemplate: "Sum={{result}}",
          numericVars: { a: 4, b: 6 },
        }),
      }),
      deps
    );
    const created = (await createdRes.json()) as { record: PipingMathEvalRecord };
    expect(created.record.numericResult).toBe(10);

    await handleF66Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          formulaKey: "tenant-a-calc-2",
          expression: "a * b",
          pipedTemplate: "Prod={{result}}",
          numericVars: { a: 3, b: 5 },
        }),
      }),
      deps
    );

    const page1 = (await (
      await handleF66Get(
        new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine?limit=1", {
          method: "GET",
          headers: { "x-api-key": "key-a" },
        }),
        deps
      )
    ).json()) as { items: PipingMathEvalRecord[]; nextCursor: string | null };
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.items[0].id);

    const page2 = (await (
      await handleF66Get(
        new Request(
          `https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
          {
            method: "GET",
            headers: { "x-api-key": "key-a" },
          }
        ),
        deps
      )
    ).json()) as { items: PipingMathEvalRecord[]; nextCursor: string | null };
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const tenantBList = await handleF66Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "GET",
        headers: { "x-api-key": "key-b" },
      }),
      deps
    );
    expect(((await tenantBList.json()) as { items: unknown[] }).items).toHaveLength(0);

    const tenantBGet = await handleF66Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine?id=${encodeURIComponent(created.record.id)}`,
        {
          method: "GET",
          headers: { "x-api-key": "key-b" },
        }
      ),
      deps
    );
    expect(tenantBGet.status).toBe(404);

    const tenantBDelete = await handleF66Delete(
      new Request("https://fmgmake.test/api/v2/fmgmake/dynamic-answer-piping-math-engine", {
        method: "DELETE",
        headers: { "x-api-key": "key-b", "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.record.id }),
      }),
      deps
    );
    expect(tenantBDelete.status).toBe(404);
  });
});
