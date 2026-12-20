import { describe, expect, test } from "vitest";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { derivePurposeKeyHex, sha256Hex } from "../crypto";
import { createBatch9PrincipalResolver, createBatch9PrincipalResolverForOrg } from "./auth-resolver";
import {
  type Batch9HandlerDeps,
  handleF41Get,
  handleF41Post,
  handleF42Get,
  handleF42Post,
  handleF43Get,
  handleF43Post,
  handleF44Get,
  handleF44Post,
  handleF45Get,
  handleF45Post,
} from "./feature-handlers";
import {
  type Batch9PrismaClientLike,
  type F41NpsDriverRunRecord,
  type F42PartialSubmissionRecord,
  type F43BehavioralTriggerRecord,
  type F44FairVolumeLedgerRecord,
  type F45ConversationalSessionRecord,
  createBatch9PrismaRepositories,
} from "./prisma-repositories";
import { BATCH9_CONTRACTS } from "./schemas";

const TEST_SECRET = "batch9-test-secret-32-bytes-minimum-key";

function createTestPrismaDouble(): Batch9PrismaClientLike {
  const f41Rows: F41NpsDriverRunRecord[] = [];
  const f42Rows: F42PartialSubmissionRecord[] = [];
  const f43Rows: F43BehavioralTriggerRecord[] = [];
  const f44Rows: F44FairVolumeLedgerRecord[] = [];
  const f45Rows: F45ConversationalSessionRecord[] = [];

  return {
    fmgMakeNpsDriverRunF41: {
      create: async ({ data }) => {
        const row: F41NpsDriverRunRecord = {
          id: `f41_${String(f41Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f41Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f41Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f41Rows.find(
          (row) =>
            row.tenantId === where.tenantId &&
            (where.id === undefined || row.id === where.id) &&
            (where.runId === undefined || row.runId === where.runId)
        ) ?? null,
    },
    fmgMakePartialSubmissionF42: {
      create: async ({ data }) => {
        const row: F42PartialSubmissionRecord = {
          id: `f42_${String(f42Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f42Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f42Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f42Rows.find(
          (row) =>
            row.tenantId === where.tenantId &&
            (where.id === undefined || row.id === where.id) &&
            (where.resumeTokenHashHex === undefined || row.resumeTokenHashHex === where.resumeTokenHashHex)
        ) ?? null,
    },
    fmgMakeBehavioralEventTriggerF43: {
      create: async ({ data }) => {
        const row: F43BehavioralTriggerRecord = {
          id: `f43_${String(f43Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f43Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f43Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f43Rows.find(
          (row) =>
            row.tenantId === where.tenantId &&
            (where.id === undefined || row.id === where.id) &&
            (where.sessionKey === undefined || row.sessionKey === where.sessionKey) &&
            (where.promptTriggered === undefined || row.promptTriggered === where.promptTriggered)
        ) ?? null,
    },
    fmgMakeFairVolumeLedgerF44: {
      create: async ({ data }) => {
        const row: F44FairVolumeLedgerRecord = {
          id: `f44_${String(f44Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f44Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f44Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f44Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
    fmgMakeConversationalSessionF45: {
      create: async ({ data }) => {
        const row: F45ConversationalSessionRecord = {
          id: `f45_${String(f45Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f45Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f45Rows
          .filter(
            (row) =>
              row.tenantId === where.tenantId &&
              (where.respondentId === undefined || row.respondentId === where.respondentId)
          )
          .slice(0, take),
      findFirst: async ({ where }) =>
        f45Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
      count: async ({ where }) =>
        f45Rows.filter(
          (row) =>
            row.tenantId === where.tenantId &&
            row.respondentId === where.respondentId &&
            row.formId === where.formId &&
            row.slotKey === where.slotKey
        ).length,
    },
  };
}

function createTestDeps(): Batch9HandlerDeps {
  const buildResolver = (requestedOrgId?: string): PrincipalResolver => {
    return async (creds) => {
      if (creds.apiKey === "key-tenant-a") {
        if (requestedOrgId && requestedOrgId !== "tenant_a") {
          return null;
        }
        return {
          actorId: "actor_a",
          tenantId: "tenant_a",
          roles: ["admin", "editor", "viewer"],
          authMethod: "api_key",
        };
      }
      if (creds.apiKey === "key-tenant-b") {
        if (requestedOrgId && requestedOrgId !== "tenant_b") {
          return null;
        }
        return {
          actorId: "actor_b",
          tenantId: "tenant_b",
          roles: ["admin", "editor", "viewer"],
          authMethod: "api_key",
        };
      }
      return null;
    };
  };

  return {
    resolvePrincipal: buildResolver(),
    resolvePrincipalForOrg: buildResolver,
    repositories: createBatch9PrismaRepositories(createTestPrismaDouble()),
    signingSecret: TEST_SECRET,
    encryptionSecret: TEST_SECRET,
  };
}

function makeRequest(
  pathName: string,
  method: "GET" | "POST",
  body?: unknown,
  apiKey = "key-tenant-a",
  extraHeaders?: Record<string, string>
): Request {
  const headers: Record<string, string> = { "x-api-key": apiKey, ...extraHeaders };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return new Request(`https://app.fmgmake.local${pathName}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("Batch 9 Auth Resolver, Multi-Org Scoping & PR #85 Regression", () => {
  test("resolves hashed API key, multi-org session membership, and fails closed on org mismatch", async () => {
    const rawKey = "fmg_live_secret_token_batch9";
    const expectedHash = await sha256Hex(rawKey);
    const deps = {
      findApiKeyByHash: async (hash: string) =>
        hash === expectedHash ? { id: "key_9", organizationId: "org_batch9" } : null,
      resolveSessionMembership: async (requestedOrgId?: string) => {
        if (requestedOrgId === "org_other") {
          return null;
        }
        return {
          userId: "usr_9",
          organizationId: requestedOrgId ?? "org_sess9",
          role: "owner",
        };
      },
    };

    const resolver = createBatch9PrincipalResolver(deps);
    const apiPrincipal = await resolver({ apiKey: rawKey });
    expect(apiPrincipal?.tenantId).toBe("org_batch9");

    const sessionPrincipal = await resolver({ sessionCookie: "sess_9" });
    expect(sessionPrincipal?.tenantId).toBe("org_sess9");
    expect(sessionPrincipal?.roles).toContain("owner");

    const scopedResolver = createBatch9PrincipalResolverForOrg(deps, "org_other");
    expect(await scopedResolver({ apiKey: rawKey })).toBeNull();
    expect(await scopedResolver({ sessionCookie: "sess_9" })).toBeNull();
  });

  test("fixes PR #85 by rejecting spoofable x-actor-permissions headers with 403 [SES-2] envelope", async () => {
    const deps = createTestDeps();
    const spoofedRes = await handleF44Post(
      makeRequest(
        "/api/v2/fmgmake/zero-mtu-fair-volume-metering-core",
        "POST",
        { billingPeriod: "2026-12", submittedResponses: 100, botFilteredResponses: 10 },
        "key-tenant-a",
        { "x-actor-permissions": "billing:admin" }
      ),
      deps
    );
    expect(spoofedRes.status).toBe(403);
    const body = (await spoofedRes.json()) as { ok: boolean; error: { code: string } };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("FORBIDDEN_HEADER");
  });

  test("enforces x-workspace-org-id fail-closed scoping on handlers", async () => {
    const deps = createTestDeps();
    const mismatched = await handleF41Get(
      makeRequest("/api/v2/fmgmake/key-driver-econometric-nps-regression", "GET", undefined, "key-tenant-a", {
        "x-workspace-org-id": "tenant_b",
      }),
      deps
    );
    expect(mismatched.status).toBe(401);
  });
});

describe("R22-F41 NPS Regression, PR #82 Fix, GET ?id=, Cursor Pagination & Idempotency", () => {
  test("computes driver weights, rejects duplicate runId with 409, supports GET ?id=, cursor pagination, and Idempotency-Key replay", async () => {
    const deps = createTestDeps();
    const idemKey = `idem_f41_${crypto.randomUUID()}`;
    const first = await handleF41Post(
      makeRequest(
        "/api/v2/fmgmake/key-driver-econometric-nps-regression",
        "POST",
        {
          runId: "run_unique_01",
          surveyId: "srv_1",
          sampleSize: 18,
          drivers: [{ factor: "onboarding", correlation: 0.78, varianceShare: 0.8 }],
        },
        "key-tenant-a",
        { "Idempotency-Key": idemKey }
      ),
      deps
    );
    expect(first.status).toBe(201);
    const data1 = (await first.json()) as {
      record: F41NpsDriverRunRecord;
      cloudEvent: { type: string };
    };
    expect(data1.record.smallSampleWarning).toBe(true);
    expect(data1.cloudEvent.type).toBe(BATCH9_CONTRACTS.f41.cloudEventType);

    // Idempotency replay returns identical record with replay header
    const replayed = await handleF41Post(
      makeRequest(
        "/api/v2/fmgmake/key-driver-econometric-nps-regression",
        "POST",
        {
          runId: "run_unique_01",
          surveyId: "srv_1",
          sampleSize: 18,
          drivers: [{ factor: "onboarding", correlation: 0.78, varianceShare: 0.8 }],
        },
        "key-tenant-a",
        { "Idempotency-Key": idemKey }
      ),
      deps
    );
    expect(replayed.status).toBe(201);
    expect(replayed.headers.get("x-idempotency-replay")).toBe("true");
    const replayData = (await replayed.json()) as { record: F41NpsDriverRunRecord };
    expect(replayData.record.id).toBe(data1.record.id);

    // Without Idempotency-Key, duplicate runId is rejected with 409 [SES-2] envelope
    const duplicate = await handleF41Post(
      makeRequest("/api/v2/fmgmake/key-driver-econometric-nps-regression", "POST", {
        runId: "run_unique_01",
        surveyId: "srv_1",
        sampleSize: 50,
        drivers: [{ factor: "overwrite_attempt", correlation: 0.2, varianceShare: 0.5 }],
      }),
      deps
    );
    expect(duplicate.status).toBe(409);
    const dupBody = (await duplicate.json()) as { ok: boolean; error: { code: string } };
    expect(dupBody.ok).toBe(false);
    expect(dupBody.error.code).toBe("DUPLICATE_RUN_ID");

    // Second run for cursor pagination
    await handleF41Post(
      makeRequest("/api/v2/fmgmake/key-driver-econometric-nps-regression", "POST", {
        runId: "run_unique_02",
        surveyId: "srv_2",
        sampleSize: 120,
        drivers: [{ factor: "pricing", correlation: 0.65, varianceShare: 0.72 }],
      }),
      deps
    );

    const page1Res = await handleF41Get(
      makeRequest("/api/v2/fmgmake/key-driver-econometric-nps-regression?limit=1", "GET"),
      deps
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      items: F41NpsDriverRunRecord[];
      nextCursor: string | null;
    };
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.items[0]?.id);

    const page2Res = await handleF41Get(
      makeRequest(
        `/api/v2/fmgmake/key-driver-econometric-nps-regression?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
        "GET"
      ),
      deps
    );
    const page2 = (await page2Res.json()) as {
      items: F41NpsDriverRunRecord[];
      nextCursor: string | null;
    };
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id);
    expect(page2.nextCursor).toBeNull();

    // GET ?id= single-record lookup + cross-tenant 404 isolation
    const byIdRes = await handleF41Get(
      makeRequest(
        `/api/v2/fmgmake/key-driver-econometric-nps-regression?id=${encodeURIComponent(data1.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
    const byIdCrossTenant = await handleF41Get(
      makeRequest(
        `/api/v2/fmgmake/key-driver-econometric-nps-regression?id=${encodeURIComponent(data1.record.id)}`,
        "GET",
        undefined,
        "key-tenant-b"
      ),
      deps
    );
    expect(byIdCrossTenant.status).toBe(404);
  });
});

describe("R22-F42 Partial-Submission Recovery & PR #83 Purpose-Derived AES-256-GCM Fix", () => {
  test("encrypts draft PII with purpose-derived AES-256-GCM and resumes via signed token", async () => {
    const aesKey = await derivePurposeKeyHex(TEST_SECRET, "aes-encryption");
    const hmacKey = await derivePurposeKeyHex(TEST_SECRET, "hmac-signing");
    expect(aesKey).not.toBe(hmacKey);

    const deps = createTestDeps();
    const saveRes = await handleF42Post(
      makeRequest("/api/v2/fmgmake/partial-submission-recovery-resume", "POST", {
        action: "save",
        formId: "form_hipaa_1",
        draftPayloadJson: '{"ssnLast4":"9999","email":"patient@example.org"}',
        currentPage: 2,
        totalPages: 4,
      }),
      deps
    );
    expect(saveRes.status).toBe(201);
    const saveData = (await saveRes.json()) as {
      record: F42PartialSubmissionRecord;
      resumeToken: string;
    };
    expect(saveData.record.encryptionAlg).toBe("aes-256-gcm");
    expect(saveData.record.encryptedDraftB64).not.toContain("patient@example.org");

    const resumeRes = await handleF42Post(
      makeRequest("/api/v2/fmgmake/partial-submission-recovery-resume", "POST", {
        action: "resume",
        formId: "form_hipaa_1",
        resumeToken: saveData.resumeToken,
      }),
      deps
    );
    expect(resumeRes.status).toBe(201);
    const resumeData = (await resumeRes.json()) as { decryptedDraftJson: string };
    expect(resumeData.decryptedDraftJson).toContain("patient@example.org");

    const byIdRes = await handleF42Get(
      makeRequest(
        `/api/v2/fmgmake/partial-submission-recovery-resume?id=${encodeURIComponent(saveData.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});

describe("R22-F43 Behavioral Trigger & PR #84 promptHistory Isolation Fix", () => {
  test("enforces client cooldown cap and isolates promptHistory across tenants", async () => {
    const deps = createTestDeps();
    const first = await handleF43Post(
      makeRequest(
        "/api/v2/fmgmake/r07-behavioral-event-trigger-bridge",
        "POST",
        {
          eventName: "feature.used",
          sessionKey: "sess_1",
          surveyId: "srv_a",
          cooldownSeconds: 600,
          promptSummary: "Tenant A prompt",
        },
        "key-tenant-a"
      ),
      deps
    );
    expect(first.status).toBe(201);
    const firstData = (await first.json()) as { record: F43BehavioralTriggerRecord };
    expect(firstData.record.promptTriggered).toBe(true);

    const second = await handleF43Post(
      makeRequest(
        "/api/v2/fmgmake/r07-behavioral-event-trigger-bridge",
        "POST",
        {
          eventName: "feature.used",
          sessionKey: "sess_1",
          surveyId: "srv_a",
          cooldownSeconds: 600,
          promptSummary: "Tenant A flood",
        },
        "key-tenant-a"
      ),
      deps
    );
    const secondData = (await second.json()) as { record: F43BehavioralTriggerRecord };
    expect(secondData.record.promptTriggered).toBe(false);
    expect(secondData.record.suppressionReason).toBe("cooldown_active");

    await handleF43Post(
      makeRequest(
        "/api/v2/fmgmake/r07-behavioral-event-trigger-bridge",
        "POST",
        {
          eventName: "secret.event",
          sessionKey: "sess_b",
          surveyId: "srv_b",
          promptSummary: "Tenant B confidential prompt",
        },
        "key-tenant-b"
      ),
      deps
    );

    const historyA = await handleF43Get(
      makeRequest("/api/v2/fmgmake/r07-behavioral-event-trigger-bridge", "GET", undefined, "key-tenant-a"),
      deps
    );
    expect(historyA.status).toBe(200);
    const bodyA = (await historyA.json()) as { promptHistory: { tenantId: string }[] };
    expect(bodyA.promptHistory.every((item) => item.tenantId === "tenant_a")).toBe(true);
    expect(JSON.stringify(bodyA)).not.toContain("Tenant B confidential");
  });
});

describe("R22-F44 Zero-MTU Fair-Volume Metering Core", () => {
  test("deducts bot-filtered responses before billing with zero MTU tax and supports GET ?id=", async () => {
    const deps = createTestDeps();
    const res = await handleF44Post(
      makeRequest("/api/v2/fmgmake/zero-mtu-fair-volume-metering-core", "POST", {
        billingPeriod: "2026-12",
        submittedResponses: 500,
        botFilteredResponses: 75,
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { record: F44FairVolumeLedgerRecord };
    expect(data.record.billableResponses).toBe(425);
    expect(data.record.mtuTaxCharged).toBe(0);

    const byIdRes = await handleF44Get(
      makeRequest(
        `/api/v2/fmgmake/zero-mtu-fair-volume-metering-core?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});

describe("R22-F45 Adaptive Conversational Form & PR #86 Respondent Isolation Fix", () => {
  test("caps slot clarification at max 2 turns and isolates respondent sessions across tenants", async () => {
    const deps = createTestDeps();
    const turn1 = await handleF45Post(
      makeRequest(
        "/api/v2/fmgmake/adaptive-conversational-form-mode",
        "POST",
        {
          respondentId: "resp_shared_id",
          formId: "form_1",
          slotKey: "email",
          userUtterance: "not an email",
          expectedPattern: "email",
        },
        "key-tenant-a"
      ),
      deps
    );
    const d1 = (await turn1.json()) as { record: F45ConversationalSessionRecord };
    expect(d1.record.fsmState).toBe("awaiting_clarification");

    const turn2 = await handleF45Post(
      makeRequest(
        "/api/v2/fmgmake/adaptive-conversational-form-mode",
        "POST",
        {
          respondentId: "resp_shared_id",
          formId: "form_1",
          slotKey: "email",
          userUtterance: "still invalid",
          expectedPattern: "email",
        },
        "key-tenant-a"
      ),
      deps
    );
    const d2 = (await turn2.json()) as { record: F45ConversationalSessionRecord };
    expect(d2.record.fsmState).toBe("fallback_structured_input");
    expect(d2.record.fallbackStructured).toBe(true);

    await handleF45Post(
      makeRequest(
        "/api/v2/fmgmake/adaptive-conversational-form-mode",
        "POST",
        {
          respondentId: "resp_shared_id",
          formId: "form_b",
          slotKey: "email",
          userUtterance: "secret-b@tenantb.org",
          expectedPattern: "email",
        },
        "key-tenant-b"
      ),
      deps
    );

    const getA = await handleF45Get(
      makeRequest(
        "/api/v2/fmgmake/adaptive-conversational-form-mode?respondentId=resp_shared_id",
        "GET",
        undefined,
        "key-tenant-a"
      ),
      deps
    );
    expect(getA.status).toBe(200);
    const bodyA = (await getA.json()) as { items: F45ConversationalSessionRecord[] };
    expect(bodyA.items.every((row) => row.tenantId === "tenant_a")).toBe(true);
    expect(JSON.stringify(bodyA)).not.toContain("secret-b@tenantb.org");

    const byIdRes = await handleF45Get(
      makeRequest(
        `/api/v2/fmgmake/adaptive-conversational-form-mode?id=${encodeURIComponent(d1.record.id)}`,
        "GET",
        undefined,
        "key-tenant-a"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});
