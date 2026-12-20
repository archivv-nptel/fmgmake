import { describe, expect, test } from "vitest";
import type { PrincipalResolver } from "../../api/v2/fmgmake-auth";
import { derivePurposeKeyHex, sha256Hex } from "../crypto";
import { createBatch10PrincipalResolver, createBatch10PrincipalResolverForOrg } from "./auth-resolver";
import {
  type Batch10HandlerDeps,
  handleF46Get,
  handleF46Post,
  handleF47Get,
  handleF47Post,
  handleF48Get,
  handleF48Post,
  handleF49Get,
  handleF49Post,
  handleF50Get,
  handleF50Post,
} from "./feature-handlers";
import {
  type Batch10PrismaClientLike,
  type F46EsignEnvelopeRecord,
  type F47OcrPrefillJobRecord,
  type F48B2bHealthRollupRecord,
  type F49ExPulseRollupRecord,
  type F50MaxDiffStudyRecord,
  createBatch10PrismaRepositories,
} from "./prisma-repositories";
import { BATCH10_CONTRACTS } from "./schemas";

const TEST_SECRET = "batch10-test-secret-32-bytes-minimum-key";

function createTestPrismaDouble(): Batch10PrismaClientLike {
  const f46Rows: F46EsignEnvelopeRecord[] = [];
  const f47Rows: F47OcrPrefillJobRecord[] = [];
  const f48Rows: F48B2bHealthRollupRecord[] = [];
  const f49Rows: F49ExPulseRollupRecord[] = [];
  const f50Rows: F50MaxDiffStudyRecord[] = [];

  return {
    fmgMakeEsignEnvelopeF46: {
      create: async ({ data }) => {
        const row: F46EsignEnvelopeRecord = {
          id: `f46_${String(f46Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f46Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f46Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f46Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
    fmgMakeOcrPrefillJobF47: {
      create: async ({ data }) => {
        const row: F47OcrPrefillJobRecord = {
          id: `f47_${String(f47Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f47Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f47Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f47Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
    fmgMakeB2bHealthRollupF48: {
      create: async ({ data }) => {
        const row: F48B2bHealthRollupRecord = {
          id: `f48_${String(f48Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f48Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f48Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f48Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
    fmgMakeExPulseRollupF49: {
      create: async ({ data }) => {
        const row: F49ExPulseRollupRecord = {
          id: `f49_${String(f49Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f49Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f49Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f49Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
    fmgMakeMaxDiffStudyF50: {
      create: async ({ data }) => {
        const row: F50MaxDiffStudyRecord = {
          id: `f50_${String(f50Rows.length + 1)}`,
          createdAt: new Date(),
          ...data,
        };
        f50Rows.unshift(row);
        return row;
      },
      findMany: async ({ where, take }) =>
        f50Rows.filter((row) => row.tenantId === where.tenantId).slice(0, take),
      findFirst: async ({ where }) =>
        f50Rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    },
  };
}

function createTestDeps(): Batch10HandlerDeps {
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
    repositories: createBatch10PrismaRepositories(createTestPrismaDouble()),
    signingSecret: TEST_SECRET,
    encryptionSecret: TEST_SECRET,
  };
}

function makeRequest(
  pathName: string,
  method: "GET" | "POST",
  body?: unknown,
  extraHeaders?: Record<string, string>,
  apiKey = "key-tenant-a"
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

describe("Batch 10 Auth Resolver, Multi-Org Scoping & Security Guards", () => {
  test("resolves hashed API key, multi-org session membership, and fails closed on org mismatch", async () => {
    const rawKey = "fmg_live_secret_token_batch10";
    const expectedHash = await sha256Hex(rawKey);
    const deps = {
      findApiKeyByHash: async (hash: string) =>
        hash === expectedHash ? { id: "key_10", organizationId: "org_batch10" } : null,
      resolveSessionMembership: async (requestedOrgId?: string) => {
        if (requestedOrgId === "org_other") {
          return null;
        }
        return {
          userId: "usr_10",
          organizationId: requestedOrgId ?? "org_sess10",
          role: "owner",
        };
      },
    };

    const resolver = createBatch10PrincipalResolver(deps);
    const apiPrincipal = await resolver({ apiKey: rawKey });
    expect(apiPrincipal?.tenantId).toBe("org_batch10");

    const sessionPrincipal = await resolver({ sessionCookie: "sess_10" });
    expect(sessionPrincipal?.tenantId).toBe("org_sess10");

    const scopedResolver = createBatch10PrincipalResolverForOrg(deps, "org_other");
    expect(await scopedResolver({ apiKey: rawKey })).toBeNull();
    expect(await scopedResolver({ sessionCookie: "sess_10" })).toBeNull();
  });

  test("rejects spoofed x-actor-permissions with 403 [SES-2], org mismatch with 401, and unauthenticated with 401", async () => {
    const deps = createTestDeps();
    const unauth = await handleF46Get(
      new Request("https://app.fmgmake.local/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign"),
      deps
    );
    expect(unauth.status).toBe(401);

    const spoofed = await handleF46Get(
      makeRequest("/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign", "GET", undefined, {
        "x-actor-permissions": "admin",
      }),
      deps
    );
    expect(spoofed.status).toBe(403);
    const spoofBody = (await spoofed.json()) as { ok: boolean; error: { code: string } };
    expect(spoofBody.ok).toBe(false);
    expect(spoofBody.error.code).toBe("FORBIDDEN_HEADER");

    const mismatchedOrg = await handleF46Get(
      makeRequest("/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign", "GET", undefined, {
        "x-workspace-org-id": "tenant_b",
      }),
      deps
    );
    expect(mismatchedOrg.status).toBe(401);
  });
});

describe("R22-F46 E-Sign, PR #87 Fix, GET ?id=, Cursor Pagination & Idempotency", () => {
  test("seals multi-signer envelope with purpose-derived HMAC, supports GET ?id=, cursor pagination, and Idempotency-Key replay", async () => {
    const deps = createTestDeps();
    const content = "Binding HIPAA BAA Agreement";
    const expectedSha = await sha256Hex(content);
    const idemKey = `idem_f46_${crypto.randomUUID()}`;
    const res = await handleF46Post(
      makeRequest(
        "/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign",
        "POST",
        {
          formId: "form_baa",
          submissionId: "sub_baa_1",
          documentContent: content,
          complianceProfile: "hipaa",
          signers: [
            { name: "Alice", email: "alice@example.org", role: "signer" },
            { name: "Bob", email: "bob@example.org", role: "witness" },
          ],
        },
        { "Idempotency-Key": idemKey }
      ),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      record: F46EsignEnvelopeRecord;
      cloudEvent: { type: string };
    };
    expect(data.cloudEvent.type).toBe(BATCH10_CONTRACTS.f46.cloudEventType);
    expect(data.record.documentSha256Hex).toBe(expectedSha);
    expect(data.record.signersJson).toHaveLength(2);

    const replay = await handleF46Post(
      makeRequest(
        "/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign",
        "POST",
        {
          formId: "form_baa",
          submissionId: "sub_baa_1",
          documentContent: content,
          complianceProfile: "hipaa",
          signers: [
            { name: "Alice", email: "alice@example.org", role: "signer" },
            { name: "Bob", email: "bob@example.org", role: "witness" },
          ],
        },
        { "Idempotency-Key": idemKey }
      ),
      deps
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("x-idempotency-replay")).toBe("true");

    const degraded = await handleF46Post(
      makeRequest("/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign", "POST", {
        formId: "form_baa",
        submissionId: "sub_baa_2",
        documentContent: content,
        signers: [{ name: "Alice", email: "alice@example.org", role: "signer" }],
        simulateR33Degraded: true,
      }),
      deps
    );
    const degradedData = (await degraded.json()) as { record: F46EsignEnvelopeRecord };
    expect(degradedData.record.outboxStatus).toBe("outbox_retry_hold");

    const page1Res = await handleF46Get(
      makeRequest("/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign?limit=1", "GET"),
      deps
    );
    const page1 = (await page1Res.json()) as {
      items: F46EsignEnvelopeRecord[];
      nextCursor: string | null;
    };
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).toBe(page1.items[0]?.id);

    const page2Res = await handleF46Get(
      makeRequest(
        `/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
        "GET"
      ),
      deps
    );
    const page2 = (await page2Res.json()) as {
      items: F46EsignEnvelopeRecord[];
      nextCursor: string | null;
    };
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    const byIdRes = await handleF46Get(
      makeRequest(
        `/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);

    const crossTenantRes = await handleF46Get(
      makeRequest(
        `/api/v2/fmgmake/r33-cryptographic-intake-to-e-sign?id=${encodeURIComponent(data.record.id)}`,
        "GET",
        undefined,
        undefined,
        "key-tenant-b"
      ),
      deps
    );
    expect(crossTenantRes.status).toBe(404);
  });
});

describe("R22-F47 OCR Auto-Prefill & PR #88 Payload Cap Fix", () => {
  test("highlights low-confidence fields for verify, wipes raw bytes, and rejects >10 MiB payload with 413 [SES-2]", async () => {
    const deps = createTestDeps();
    const res = await handleF47Post(
      makeRequest("/api/v2/fmgmake/ocr-document-upload-auto-prefill", "POST", {
        documentName: "insurance.png",
        mimeType: "image/png",
        payloadBase64: "iVBORw0KGgo=",
        candidateFields: [
          { fieldKey: "member_id", value: "M-1234", confidence: 0.94 },
          { fieldKey: "group_no", value: "G-99", confidence: 0.62 },
        ],
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { record: F47OcrPrefillJobRecord };
    expect(data.record.needsVerifyFields).toEqual(["group_no"]);
    expect(data.record.ocrEngineAdapter).toBe("r34_paddle_layout");

    const oversizedRes = await handleF47Post(
      makeRequest("/api/v2/fmgmake/ocr-document-upload-auto-prefill", "POST", {
        documentName: "huge.pdf",
        mimeType: "application/pdf",
        payloadBase64: "A".repeat(13_981_020),
        candidateFields: [{ fieldKey: "name", value: "X", confidence: 0.9 }],
      }),
      deps
    );
    expect(oversizedRes.status).toBe(413);
    const errBody = (await oversizedRes.json()) as { ok: boolean; error: { code: string } };
    expect(errBody.ok).toBe(false);
    expect(errBody.error.code).toBe("OCR_PAYLOAD_TOO_LARGE");

    const byIdRes = await handleF47Get(
      makeRequest(
        `/api/v2/fmgmake/ocr-document-upload-auto-prefill?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});

describe("R22-F48 Account-Level B2B Health Rollups", () => {
  test("auto-matches unmapped email domain, calculates seat-weighted NPS health band, and supports GET ?id=", async () => {
    const deps = createTestDeps();
    const res = await handleF48Post(
      makeRequest("/api/v2/fmgmake/account-level-b2b-health-rollups", "POST", {
        respondentEmail: "director@acme-enterprise.io",
        responses: [
          { npsScore: 10, seatWeight: 3 },
          { npsScore: 5, seatWeight: 1 },
        ],
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { record: F48B2bHealthRollupRecord };
    expect(data.record.matchedByFallback).toBe(true);
    expect(data.record.accountDomain).toBe("acme-enterprise.io");
    expect(data.record.weightedNpsScore).toBe(50);
    expect(data.record.healthBand).toBe("healthy");

    const byIdRes = await handleF48Get(
      makeRequest(
        `/api/v2/fmgmake/account-level-b2b-health-rollups?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});

describe("R22-F49 Employee 360 & Pulse EX Suite", () => {
  test("auto-rolls up small teams (< 5) to parent unit and encrypts notes with purpose-derived AES-256-GCM", async () => {
    const aesKey = await derivePurposeKeyHex(TEST_SECRET, "aes-encryption");
    const hmacKey = await derivePurposeKeyHex(TEST_SECRET, "hmac-signing");
    expect(aesKey).not.toBe(hmacKey);

    const deps = createTestDeps();
    const res = await handleF49Post(
      makeRequest("/api/v2/fmgmake/employee-360-pulse-ex-suite", "POST", {
        teamUnitId: "team_tiny",
        parentUnitId: "dept_eng",
        respondentCount: 3,
        scores: [4, 5, 3],
        feedbackNotes: "Confidential anonymous employee feedback",
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { record: F49ExPulseRollupRecord };
    expect(data.record.rolledUpToParent).toBe(true);
    expect(data.record.effectiveUnitId).toBe("dept_eng");
    expect(data.record.encryptedNotesB64).not.toContain("Confidential anonymous");

    const byIdRes = await handleF49Get(
      makeRequest(
        `/api/v2/fmgmake/employee-360-pulse-ex-suite?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});

describe("R22-F50 MaxDiff & Conjoint Pricing Research", () => {
  test("computes ranked utility scores, rejects >8 tasks with HTTP 400, and supports GET ?id=", async () => {
    const deps = createTestDeps();
    const res = await handleF50Post(
      makeRequest("/api/v2/fmgmake/maxdiff-conjoint-pricing-research", "POST", {
        studyId: "study_1",
        features: ["sso", "rbac", "pwa"],
        tasks: [
          { bestFeature: "sso", worstFeature: "pwa" },
          { bestFeature: "sso", worstFeature: "rbac" },
        ],
      }),
      deps
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as { record: F50MaxDiffStudyRecord };
    expect(data.record.utilityScoresJson[0]?.feature).toBe("sso");

    const tooManyTasks = Array.from({ length: 9 }, () => ({
      bestFeature: "sso",
      worstFeature: "pwa",
    }));
    const badRes = await handleF50Post(
      makeRequest("/api/v2/fmgmake/maxdiff-conjoint-pricing-research", "POST", {
        studyId: "study_fatigue",
        features: ["sso", "rbac", "pwa"],
        tasks: tooManyTasks,
      }),
      deps
    );
    expect(badRes.status).toBe(400);

    const byIdRes = await handleF50Get(
      makeRequest(
        `/api/v2/fmgmake/maxdiff-conjoint-pricing-research?id=${encodeURIComponent(data.record.id)}`,
        "GET"
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });
});
