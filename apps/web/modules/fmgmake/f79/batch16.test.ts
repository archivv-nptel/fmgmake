import { describe, expect, test } from "vitest";
import type { ExtractedCredentials, VerifiedPrincipal } from "../../api/v2/fmgmake-auth";
import { createBatch16Handlers } from "./feature-handlers";
import {
  type AutonomousNlRunRecord,
  type Batch16PrismaClientLike,
  type FatigueWindowRecord,
  type MobileSdkReleaseRecord,
  type OpenWeightModelRecord,
  type UnifiedXmSyncRecord,
  createBatch16PrismaRepositories,
} from "./prisma-repositories";
import type { Batch16Runtime } from "./runtime";

const SIGNING_KEY = "batch16-test-signing-key-32-bytes-min";

function createFakeDelegate<TRecord extends { readonly id: string; readonly tenantId: string }>(
  keyField: string
) {
  const rows: TRecord[] = [];
  let seq = 1;

  return {
    create: async ({ data }: { data: Record<string, unknown> }): Promise<TRecord> => {
      const now = new Date();
      const record = { ...data, id: `rec-${seq++}`, createdAt: now, updatedAt: now } as unknown as TRecord;
      rows.push(record);
      return record;
    },
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: Record<string, unknown>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<TRecord> => {
      const compound = Object.values(where)[0] as Record<string, unknown>;
      const existingIndex = rows.findIndex(
        (row) =>
          row.tenantId === compound.tenantId &&
          (row as unknown as Record<string, unknown>)[keyField] === compound[keyField]
      );
      const now = new Date();
      if (existingIndex >= 0) {
        const updated = { ...rows[existingIndex], ...update, updatedAt: now };
        rows[existingIndex] = updated;
        return updated;
      }
      const created = { ...create, id: `rec-${seq++}`, createdAt: now, updatedAt: now } as unknown as TRecord;
      rows.push(created);
      return created;
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      let count = 0;
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].tenantId === where.tenantId && rows[i].id === where.id) {
          rows[i] = { ...rows[i], ...data, updatedAt: new Date() };
          count += 1;
        }
      }
      return { count };
    },
    findMany: async ({
      where,
      take,
      skip,
      cursor,
    }: {
      where: Record<string, unknown>;
      take?: number;
      skip?: number;
      cursor?: { id: string };
    }): Promise<TRecord[]> => {
      const filtered = rows.filter((row) => row.tenantId === where.tenantId);
      let start = 0;
      if (cursor) {
        const idx = filtered.findIndex((row) => row.id === cursor.id);
        start = idx >= 0 ? idx + (skip ?? 0) : filtered.length;
      }
      return take ? filtered.slice(start, start + take) : filtered.slice(start);
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }): Promise<TRecord | null> =>
      rows.find((row) => row.tenantId === where.tenantId && row.id === where.id) ?? null,
    deleteMany: async ({ where }: { where: Record<string, unknown> }): Promise<{ count: number }> => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && rows[i].id === where.id) {
          rows.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    },
  };
}

function createTestRuntime(): Batch16Runtime {
  const prismaFake: Batch16PrismaClientLike = {
    fmgMakeFatigueWindowF76: createFakeDelegate<FatigueWindowRecord>("respondentKey"),
    fmgMakeMobileSdkReleaseF77: createFakeDelegate<MobileSdkReleaseRecord>("releaseKey"),
    fmgMakeUnifiedXmSyncF78: createFakeDelegate<UnifiedXmSyncRecord>("syncKey"),
    fmgMakeOpenWeightModelF79: createFakeDelegate<OpenWeightModelRecord>("profileKey"),
    fmgMakeAutonomousNlRunF80: createFakeDelegate<AutonomousNlRunRecord>("runKey"),
  };

  const resolvePrincipal = async (credentials: ExtractedCredentials): Promise<VerifiedPrincipal | null> => {
    const token = credentials.apiKey ?? credentials.bearerToken;
    if (token === "key-tenant-a-admin") {
      return {
        actorId: "user-a",
        tenantId: "tenant-a",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    if (token === "key-tenant-b-admin") {
      return {
        actorId: "user-b",
        tenantId: "tenant-b",
        roles: ["admin", "editor", "viewer"],
        authMethod: "api_key",
      };
    }
    if (token === "key-tenant-a-viewer") {
      return { actorId: "viewer-a", tenantId: "tenant-a", roles: ["viewer"], authMethod: "api_key" };
    }
    return null;
  };

  return {
    repositories: createBatch16PrismaRepositories(prismaFake),
    resolvePrincipal,
    signingKey: SIGNING_KEY,
  };
}

function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  apiKey?: string,
  extraHeaders?: Record<string, string>
): Request {
  const headers = new Headers(extraHeaders);
  if (body !== undefined) headers.set("content-type", "application/json");
  if (apiKey) headers.set("x-api-key", apiKey);
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe("FmgMake Batch 16 (R22-F76..R22-F80) full production suite", () => {
  test("rejects spoofed x-tenant-id / x-actor-roles headers with SES-2 error envelope", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);

    const res = await handlers.f76FatigueWindow.GET(
      new Request("https://app.fmgmake.local/api/v2/fmgmake/predictive-survey-fatigue-send-window", {
        method: "GET",
        headers: { "x-tenant-id": "tenant-a", "x-actor-roles": "owner" },
      })
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("R22-F76 enforces opt-out hard block, cold-start 7d cooldown, and Idempotency-Key replay", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/predictive-survey-fatigue-send-window";

    const coldStartRes = await handlers.f76FatigueWindow.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          respondentKey: "cold-user-1",
          optedOut: false,
          surveysSentLast30d: 1,
          hoursSinceLastSurvey: 48,
          r07ActiveHoursUtc: [],
          historicalResponseRate: null,
        },
        "key-tenant-a-admin",
        { "Idempotency-Key": "idem-f76-1" }
      )
    );
    expect(coldStartRes.status).toBe(201);
    const coldBody = (await coldStartRes.json()) as { record: FatigueWindowRecord };
    expect(coldBody.record.coldStartApplied).toBe(true);
    expect(coldBody.record.cooldownHours).toBe(168);
    expect(coldBody.record.eligibleToSend).toBe(false);

    const replay = await handlers.f76FatigueWindow.POST(
      makeJsonRequest(url, "POST", { respondentKey: "cold-user-1" }, "key-tenant-a-admin", {
        "Idempotency-Key": "idem-f76-1",
      })
    );
    expect(replay.headers.get("x-idempotency-replay")).toBe("true");

    const optOutPatch = await handlers.f76FatigueWindow.PATCH(
      makeJsonRequest(url, "PATCH", { id: coldBody.record.id, optedOut: true }, "key-tenant-a-admin")
    );
    expect(optOutPatch.status).toBe(200);
    const optOutBody = (await optOutPatch.json()) as { record: FatigueWindowRecord };
    expect(optOutBody.record.decisionReason).toBe("user_opted_out");
  });

  test("R22-F77 verifies <80KB bundle and >=99.95% crash-free budget for Swift/Kotlin SDKs", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/native-mobile-in-app-sdks-swift-kotlin";

    const passRes = await handlers.f77MobileSdk.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          releaseKey: "ios-2-1-0",
          platform: "ios_swift",
          sdkVersion: "2.1.0",
          bundleSizeKb: 64,
          crashFreeRate: 99.98,
          offlineQueueEnabled: true,
        },
        "key-tenant-a-admin"
      )
    );
    expect(passRes.status).toBe(201);
    const passBody = (await passRes.json()) as { record: MobileSdkReleaseRecord; sdkPackagePath: string };
    expect(passBody.record.budgetPassed).toBe(true);
    expect(passBody.sdkPackagePath).toBe("packages/mobile-sdks/ios-swift/Package.swift");

    const bloatedRes = await handlers.f77MobileSdk.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          releaseKey: "android-2-1-0",
          platform: "android_kotlin",
          sdkVersion: "2.1.0",
          bundleSizeKb: 112,
          crashFreeRate: 99.97,
          offlineQueueEnabled: true,
        },
        "key-tenant-a-admin"
      )
    );
    const bloatedBody = (await bloatedRes.json()) as { record: MobileSdkReleaseRecord };
    expect(bloatedBody.record.budgetPassed).toBe(false);
    expect(bloatedBody.record.degraded).toBe(true);
  });

  test("R22-F78 enforces fail-closed HIPAA on P7 clinical pillar and local queue fallback on partner outage", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/p1-p6-p7-unified-xm-rebac-blueprint";

    const hipaaBlocked = await handlers.f78UnifiedXm.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          syncKey: "clinical-no-hipaa",
          pillar: "P7_CLINICAL",
          eventType: "r22.clinical.outcome",
          targets: ["R07", "R37"],
          partnerAvailable: true,
          hipaaEnforced: false,
          rebacVerified: true,
        },
        "key-tenant-a-admin"
      )
    );
    expect(hipaaBlocked.status).toBe(403);

    const fallbackRes = await handlers.f78UnifiedXm.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          syncKey: "clinical-offline",
          pillar: "P7_CLINICAL",
          eventType: "r22.clinical.outcome",
          targets: ["R07", "R26"],
          partnerAvailable: false,
          hipaaEnforced: true,
          rebacVerified: true,
        },
        "key-tenant-a-admin"
      )
    );
    expect(fallbackRes.status).toBe(201);
    const fallbackBody = (await fallbackRes.json()) as { record: UnifiedXmSyncRecord };
    expect(fallbackBody.record.syncMode).toBe("local_queue_l1_cache");
    expect(fallbackBody.record.degraded).toBe(true);
  });

  test("R22-F79 quarantines non-commercial models (403) and audits Apache-2.0/MIT unit economics", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/open-weight-ai-model-research";

    const quarantined = await handlers.f79OpenWeightModel.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          profileKey: "bad-jina",
          tier: "budget_a40",
          modelId: "Jina Embeddings v3 NC",
          monthlyResponses: 100_000,
        },
        "key-tenant-a-admin"
      )
    );
    expect(quarantined.status).toBe(403);

    const okRes = await handlers.f79OpenWeightModel.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          profileKey: "voc-embed-prod",
          tier: "budget_a40",
          modelId: "Qwen3-Embedding-0.6B",
          monthlyResponses: 100_000,
        },
        "key-tenant-a-admin"
      )
    );
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as { record: OpenWeightModelRecord; projectedMonthlyCostUsd: number };
    expect(okBody.record.weightLicense).toBe("Apache-2.0");
    expect(okBody.record.licenseAudited).toBe(true);
    expect(okBody.projectedMonthlyCostUsd).toBe(0.25);
  });

  test("R22-F80 enforces R38 guardrails, HITL approval & rollback transitions, and tenant isolation", async () => {
    const runtime = createTestRuntime();
    const handlers = createBatch16Handlers(() => runtime);
    const url = "https://app.fmgmake.local/api/v2/fmgmake/autonomous-natural-language-ai-execution";

    const guardrailFail = await handlers.f80AutonomousNl.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          runKey: "unsafe-run",
          nlBrief: "Launch unredacted survey every 90 days without ReBAC",
          requestedTools: ["compile_survey_schema"],
          authzedRebacStrict: false,
          piiScrubVerbatims: true,
          maxSurveyFrequencyDays: 30,
        },
        "key-tenant-a-admin"
      )
    );
    expect(guardrailFail.status).toBe(400);

    const staged = await handlers.f80AutonomousNl.POST(
      makeJsonRequest(
        url,
        "POST",
        {
          runKey: "q4-migration",
          nlBrief: "Import 45-question Qualtrics QSF, translate into 8 locales, lock PII via Authzed ReBAC.",
          requestedTools: ["import_qsf_qualtrics", "localize_survey_multilang", "enforce_rebac_visibility"],
          authzedRebacStrict: true,
          piiScrubVerbatims: true,
          maxSurveyFrequencyDays: 30,
        },
        "key-tenant-a-admin"
      )
    );
    expect(staged.status).toBe(201);
    const stagedBody = (await staged.json()) as { record: AutonomousNlRunRecord };
    expect(stagedBody.record.status).toBe("pending_hitl_approval");
    expect(stagedBody.record.hitlApproved).toBe(false);

    const approved = await handlers.f80AutonomousNl.PATCH(
      makeJsonRequest(
        url,
        "PATCH",
        { id: stagedBody.record.id, action: "approve_hitl" },
        "key-tenant-a-admin"
      )
    );
    expect(approved.status).toBe(200);
    const approvedBody = (await approved.json()) as { record: AutonomousNlRunRecord };
    expect(approvedBody.record.status).toBe("executed");
    expect(approvedBody.record.hitlApproved).toBe(true);

    const crossTenantGet = await handlers.f80AutonomousNl.GET(
      makeJsonRequest(`${url}?id=${stagedBody.record.id}`, "GET", undefined, "key-tenant-b-admin")
    );
    expect(crossTenantGet.status).toBe(404);

    const viewerDelete = await handlers.f80AutonomousNl.DELETE(
      makeJsonRequest(`${url}?id=${stagedBody.record.id}`, "DELETE", undefined, "key-tenant-a-viewer")
    );
    expect(viewerDelete.status).toBe(403);
  });
});
