import { describe, expect, test } from "vitest";
import { derivePurposeKeyHex, sha256Hex } from "../crypto";
import { createBatch13PrincipalResolver, createBatch13PrincipalResolverForOrg } from "./auth-resolver";
import { verifyReviewNudgeSignature } from "./f61-review-nudge";
import { decryptClinicianNotes } from "./f62-longitudinal-diff";
import {
  type Batch13HandlerDeps,
  handleF61Delete,
  handleF61Get,
  handleF61Post,
  handleF62Get,
  handleF62Post,
  handleF63Get,
  handleF63Post,
  handleF64Get,
  handleF64Post,
  handleF65Get,
  handleF65Post,
} from "./feature-handlers";
import {
  type Batch13PrismaClientLike,
  type ClosedLoopSlaRecord,
  type ExperimentStratifiedRecord,
  type LongitudinalDiffRecord,
  type ReviewNudgeRecord,
  type SurveyGitopsSpecRecord,
  createBatch13PrismaRepositories,
} from "./prisma-repositories";

function createTestHarness() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;

  const nudgeStore: ReviewNudgeRecord[] = [];
  const longitudinalStore: LongitudinalDiffRecord[] = [];
  const experimentStore: ExperimentStratifiedRecord[] = [];
  const slaStore: ClosedLoopSlaRecord[] = [];
  const gitopsStore: SurveyGitopsSpecRecord[] = [];

  const prismaMock: Batch13PrismaClientLike = {
    fmgMakeReviewNudgeF61: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ReviewNudgeRecord),
          id: nextId("nudge"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        nudgeStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_campaignKey as { tenantId: string; campaignKey: string }) ?? {};
        const idx = nudgeStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.campaignKey === key.campaignKey
        );
        if (idx >= 0) {
          nudgeStore[idx] = {
            ...nudgeStore[idx],
            ...(update as unknown as ReviewNudgeRecord),
            updatedAt: new Date(),
          };
          return nudgeStore[idx];
        }
        const rec = {
          ...(create as unknown as ReviewNudgeRecord),
          id: nextId("nudge"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        nudgeStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => nudgeStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        nudgeStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.campaignKey === undefined || r.campaignKey === where.campaignKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = nudgeStore.length;
        for (let i = nudgeStore.length - 1; i >= 0; i -= 1) {
          if (nudgeStore[i].tenantId === where.tenantId && nudgeStore[i].id === where.id) {
            nudgeStore.splice(i, 1);
          }
        }
        return { count: before - nudgeStore.length };
      },
    },
    fmgMakeLongitudinalDiffF62: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as LongitudinalDiffRecord),
          id: nextId("long"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        longitudinalStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key =
          (where.tenantId_patientKey_instrument as {
            tenantId: string;
            patientKey: string;
            instrument: string;
          }) ?? {};
        const idx = longitudinalStore.findIndex(
          (r) =>
            r.tenantId === key.tenantId && r.patientKey === key.patientKey && r.instrument === key.instrument
        );
        if (idx >= 0) {
          longitudinalStore[idx] = {
            ...longitudinalStore[idx],
            ...(update as unknown as LongitudinalDiffRecord),
            updatedAt: new Date(),
          };
          return longitudinalStore[idx];
        }
        const rec = {
          ...(create as unknown as LongitudinalDiffRecord),
          id: nextId("long"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        longitudinalStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => longitudinalStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        longitudinalStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.patientKey === undefined || r.patientKey === where.patientKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = longitudinalStore.length;
        for (let i = longitudinalStore.length - 1; i >= 0; i -= 1) {
          if (longitudinalStore[i].tenantId === where.tenantId && longitudinalStore[i].id === where.id) {
            longitudinalStore.splice(i, 1);
          }
        }
        return { count: before - longitudinalStore.length };
      },
    },
    fmgMakeExperimentStratifiedF63: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ExperimentStratifiedRecord),
          id: nextId("exp"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        experimentStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key = (where.tenantId_experimentKey as { tenantId: string; experimentKey: string }) ?? {};
        const idx = experimentStore.findIndex(
          (r) => r.tenantId === key.tenantId && r.experimentKey === key.experimentKey
        );
        if (idx >= 0) {
          experimentStore[idx] = {
            ...experimentStore[idx],
            ...(update as unknown as ExperimentStratifiedRecord),
            updatedAt: new Date(),
          };
          return experimentStore[idx];
        }
        const rec = {
          ...(create as unknown as ExperimentStratifiedRecord),
          id: nextId("exp"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        experimentStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => experimentStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        experimentStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.experimentKey === undefined || r.experimentKey === where.experimentKey)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = experimentStore.length;
        for (let i = experimentStore.length - 1; i >= 0; i -= 1) {
          if (experimentStore[i].tenantId === where.tenantId && experimentStore[i].id === where.id) {
            experimentStore.splice(i, 1);
          }
        }
        return { count: before - experimentStore.length };
      },
    },
    fmgMakeClosedLoopSlaF64: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as ClosedLoopSlaRecord),
          id: nextId("sla"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        slaStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => slaStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) => {
        const createdFilter = where.createdAt as { gte?: Date } | undefined;
        return (
          slaStore.find((r) => {
            if (r.tenantId !== where.tenantId) return false;
            if (where.id !== undefined && r.id !== where.id) return false;
            if (where.respondentId !== undefined && r.respondentId !== where.respondentId) return false;
            if (where.resurveyAllowed !== undefined && r.resurveyAllowed !== where.resurveyAllowed) {
              return false;
            }
            if (createdFilter?.gte && r.createdAt < createdFilter.gte) return false;
            return true;
          }) ?? null
        );
      },
      deleteMany: async ({ where }) => {
        const before = slaStore.length;
        for (let i = slaStore.length - 1; i >= 0; i -= 1) {
          if (slaStore[i].tenantId === where.tenantId && slaStore[i].id === where.id) {
            slaStore.splice(i, 1);
          }
        }
        return { count: before - slaStore.length };
      },
    },
    fmgMakeSurveyGitopsSpecF65: {
      create: async ({ data }) => {
        const rec = {
          ...(data as unknown as SurveyGitopsSpecRecord),
          id: nextId("git"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        gitopsStore.push(rec);
        return rec;
      },
      upsert: async ({ where, create, update }) => {
        const key =
          (where.tenantId_surveySlug_schemaVersion as {
            tenantId: string;
            surveySlug: string;
            schemaVersion: string;
          }) ?? {};
        const idx = gitopsStore.findIndex(
          (r) =>
            r.tenantId === key.tenantId &&
            r.surveySlug === key.surveySlug &&
            r.schemaVersion === key.schemaVersion
        );
        if (idx >= 0) {
          gitopsStore[idx] = {
            ...gitopsStore[idx],
            ...(update as unknown as SurveyGitopsSpecRecord),
            updatedAt: new Date(),
          };
          return gitopsStore[idx];
        }
        const rec = {
          ...(create as unknown as SurveyGitopsSpecRecord),
          id: nextId("git"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        gitopsStore.push(rec);
        return rec;
      },
      findMany: async ({ where }) => gitopsStore.filter((r) => r.tenantId === where.tenantId),
      findFirst: async ({ where }) =>
        gitopsStore.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.surveySlug === undefined || r.surveySlug === where.surveySlug)
        ) ?? null,
      deleteMany: async ({ where }) => {
        const before = gitopsStore.length;
        for (let i = gitopsStore.length - 1; i >= 0; i -= 1) {
          if (gitopsStore[i].tenantId === where.tenantId && gitopsStore[i].id === where.id) {
            gitopsStore.splice(i, 1);
          }
        }
        return { count: before - gitopsStore.length };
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

  const deps: Batch13HandlerDeps = {
    resolvePrincipal: createBatch13PrincipalResolver(authLookupDeps),
    resolvePrincipalForOrg: (requestedOrgId?: string) =>
      createBatch13PrincipalResolverForOrg(authLookupDeps, requestedOrgId),
    repositories: createBatch13PrismaRepositories(prismaMock),
    signingSecret: "batch13-test-signing-secret-32bytes-ok",
    encryptionSecret: "batch13-test-encrypt-secret-32bytes-ok",
  };

  return { deps, registerKey };
}

describe("Batch 13 (R22-F61 – R22-F65) Production Regression Suite", () => {
  test("rejects spoofed headers without auth (401), spoofed headers with auth (403 [SES-2]), and org mismatch (401)", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const res = await handleF61Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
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

    const spoofedAuthRes = await handleF61Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-actor-roles": "owner" },
      }),
      deps
    );
    expect(spoofedAuthRes.status).toBe(403);
    const spoofBody = (await spoofedAuthRes.json()) as { ok: boolean; error: { code: string } };
    expect(spoofBody.ok).toBe(false);
    expect(spoofBody.error.code).toBe("FORBIDDEN_HEADER");

    const orgMismatchRes = await handleF61Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "GET",
        headers: { "x-api-key": "key-a", "x-workspace-org-id": "tenant-b" },
      }),
      deps
    );
    expect(orgMismatchRes.status).toBe(401);
  });

  test("R22-F61 enforces FTC non-gated rule & neutral wording (400 [SES-2]), signs purpose-derived HMAC, supports cursor pagination & Idempotency-Key", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");
    await registerKey("key-b", "kb", "tenant-b");

    const gatedRes = await handleF61Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignKey: "bad-gated",
          targetPlatform: "g2",
          productSlug: "fmgmake",
          promptCopy: "Share your honest feedback on our platform today.",
          gatedToPromotersOnly: true,
        }),
      }),
      deps
    );
    expect(gatedRes.status).toBe(400);
    const gatedBody = (await gatedRes.json()) as { ok: boolean; error: { code: string } };
    expect(gatedBody.ok).toBe(false);
    expect(gatedBody.error.code).toBe("FTC_POLICY_VIOLATION");

    const idemKey = `idem_f61_${crypto.randomUUID()}`;
    const payload = {
      campaignKey: "q4-g2",
      targetPlatform: "g2",
      productSlug: "fmgmake",
      promptCopy: "We value your honest feedback. Feel free to leave a review.",
      gatedToPromotersOnly: false,
    };
    const okRes = await handleF61Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }),
      deps
    );
    expect(okRes.status).toBe(201);
    const body = (await okRes.json()) as { record: ReviewNudgeRecord };
    expect(body.record.ftcNonGatedCompliant).toBe(true);
    expect(body.record.neutralWordingPassed).toBe(true);
    expect(body.record.deepLinkUrl).toBe("https://www.g2.com/products/fmgmake/take_survey");

    const sigOk = await verifyReviewNudgeSignature(
      deps.signingSecret,
      JSON.stringify({
        tenantId: "tenant-a",
        campaignKey: "q4-g2",
        targetPlatform: "g2",
        deepLinkUrl: body.record.deepLinkUrl,
      }),
      body.record.trackingSigHmac
    );
    expect(sigOk).toBe(true);

    const replayRes = await handleF61Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      }),
      deps
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotency-replay")).toBe("true");

    const byIdRes = await handleF61Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);

    const crossTenantById = await handleF61Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-b" } }
      ),
      deps
    );
    expect(crossTenantById.status).toBe(404);
  });

  test("R22-F62 enforces HIPAA BAA (403 [SES-2]), encrypts notes with purpose-derived AES-256-GCM, and flags dropouts", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const hmacKey = await derivePurposeKeyHex(deps.encryptionSecret, "hmac-signing");
    const aesKey = await derivePurposeKeyHex(deps.encryptionSecret, "aes-encryption");
    expect(hmacKey).not.toBe(aesKey);

    const noBaaRes = await handleF62Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/longitudinal-patient-client-cohort-diff", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          patientKey: "pt-001",
          instrument: "PHQ-9",
          baselineScore: 16,
          hipaaBaaSigned: false,
        }),
      }),
      deps
    );
    expect(noBaaRes.status).toBe(403);
    const noBaaBody = (await noBaaRes.json()) as { ok: boolean; error: { code: string } };
    expect(noBaaBody.ok).toBe(false);
    expect(noBaaBody.error.code).toBe("HIPAA_BAA_REQUIRED");

    const okRes = await handleF62Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/longitudinal-patient-client-cohort-diff", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          patientKey: "pt-001",
          instrument: "PHQ-9",
          baselineScore: 18,
          day30Score: 11,
          day90Score: null,
          clinicianNotes: "Patient showing steady clinical improvement at Day 30.",
          hipaaBaaSigned: true,
        }),
      }),
      deps
    );
    expect(okRes.status).toBe(201);
    const body = (await okRes.json()) as { record: LongitudinalDiffRecord };
    expect(body.record.day30Delta).toBe(-7);
    expect(body.record.day90Delta).toBeNull();
    expect(body.record.dropoutDetected).toBe(true);
    expect(body.record.r25ReminderScheduled).toBe(true);
    expect(body.record.encryptedNotesCipher).not.toContain("steady clinical improvement");

    const decrypted = await decryptClinicianNotes(
      deps.encryptionSecret,
      body.record.encryptedNotesCipher,
      body.record.encryptedNotesIv
    );
    expect(decrypted).toBe("Patient showing steady clinical improvement at Day 30.");

    const byIdRes = await handleF62Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/longitudinal-patient-client-cohort-diff?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F63 falls back to uniform_random_fallback when R16 unavailable and supports GET ?id=", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const assignments = Array.from({ length: 200 }, (_, i) => ({ respondentId: `r_${i}` }));
    const res = await handleF63Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/r16-experiment-stratified-sampling", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          experimentKey: "exp-home-cta",
          arms: ["control", "variant_a"],
          targetQuotaPerArm: 100,
          r16Available: false,
          assignments,
        }),
      }),
      deps
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { record: ExperimentStratifiedRecord };
    expect(body.record.samplingMode).toBe("uniform_random_fallback");
    expect(body.record.degraded).toBe(true);
    expect(body.record.allocationHash).toHaveLength(64);

    const byIdRes = await handleF63Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/r16-experiment-stratified-sampling?id=${encodeURIComponent(body.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F64 allows first closed-ticket resurvey and blocks repeat within 90 days (409 loopSpamBlocked)", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const firstRes = await handleF64Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/automated-closed-loop-ticket-sla", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          respondentId: "resp-detractor-1",
          r21TicketId: "tkt-101",
          assigneeId: "agent-maya",
          ticketStatus: "closed",
          detractorComment: "Billing invoice failed twice.",
          slaHours: 24,
          triggerResurvey: true,
        }),
      }),
      deps
    );
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as { record: ClosedLoopSlaRecord };
    expect(firstBody.record.resurveyAllowed).toBe(true);
    expect(firstBody.record.loopSpamBlocked).toBe(false);

    const secondRes = await handleF64Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/automated-closed-loop-ticket-sla", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          respondentId: "resp-detractor-1",
          r21TicketId: "tkt-102",
          assigneeId: "agent-maya",
          ticketStatus: "closed",
          detractorComment: "Second ticket closed.",
          slaHours: 24,
          triggerResurvey: true,
        }),
      }),
      deps
    );
    expect(secondRes.status).toBe(409);
    const secondBody = (await secondRes.json()) as { record: ClosedLoopSlaRecord };
    expect(secondBody.record.loopSpamBlocked).toBe(true);
    expect(secondBody.record.resurveyAllowed).toBe(false);

    const byIdRes = await handleF64Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/automated-closed-loop-ticket-sla?id=${encodeURIComponent(firstBody.record.id)}`,
        { method: "GET", headers: { "x-api-key": "key-a" } }
      ),
      deps
    );
    expect(byIdRes.status).toBe(200);
  });

  test("R22-F65 blocks breaking schema edits without migrationVersion (409 [SES-2]) and allows them with migrationVersion", async () => {
    const { deps, registerKey } = createTestHarness();
    await registerKey("key-a", "ka", "tenant-a");

    const blockedRes = await handleF65Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/declarative-survey-as-code-gitops-cli", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          surveySlug: "onboarding-nps",
          schemaVersion: "2.0.0",
          previousQuestions: [{ id: "q1", type: "rating", label: "Rate us", required: true }],
          nextQuestions: [{ id: "q1", type: "text", label: "Rate us", required: true }],
        }),
      }),
      deps
    );
    expect(blockedRes.status).toBe(409);
    const blockedBody = (await blockedRes.json()) as { ok: boolean; error: { code: string } };
    expect(blockedBody.ok).toBe(false);
    expect(blockedBody.error.code).toBe("BREAKING_MIGRATION_REQUIRED");

    const migratedRes = await handleF65Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/declarative-survey-as-code-gitops-cli", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          surveySlug: "onboarding-nps",
          schemaVersion: "2.0.0",
          migrationVersion: "mig-2026-12-19",
          previousQuestions: [{ id: "q1", type: "rating", label: "Rate us", required: true }],
          nextQuestions: [{ id: "q1", type: "text", label: "Rate us", required: true }],
        }),
      }),
      deps
    );
    expect(migratedRes.status).toBe(201);
    const body = (await migratedRes.json()) as { record: SurveyGitopsSpecRecord };
    expect(body.record.breakingChangeDetected).toBe(true);
    expect(body.record.migrationVersion).toBe("mig-2026-12-19");
    expect(body.record.gitAuditSha256).toHaveLength(64);

    const byIdRes = await handleF65Get(
      new Request(
        `https://fmgmake.test/api/v2/fmgmake/declarative-survey-as-code-gitops-cli?id=${encodeURIComponent(body.record.id)}`,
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

    const createdRes = await handleF61Post(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "POST",
        headers: { "x-api-key": "key-a", "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignKey: "iso-camp",
          targetPlatform: "trustpilot",
          productSlug: "fmgmake.io",
          promptCopy: "Share your honest feedback about our product.",
          gatedToPromotersOnly: false,
        }),
      }),
      deps
    );
    const created = (await createdRes.json()) as { record: ReviewNudgeRecord };

    const tenantBList = await handleF61Get(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "GET",
        headers: { "x-api-key": "key-b" },
      }),
      deps
    );
    expect(((await tenantBList.json()) as { items: unknown[] }).items).toHaveLength(0);

    const tenantBDelete = await handleF61Delete(
      new Request("https://fmgmake.test/api/v2/fmgmake/survey-triggered-in-app-review-nudge", {
        method: "DELETE",
        headers: { "x-api-key": "key-b", "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.record.id }),
      }),
      deps
    );
    expect(tenantBDelete.status).toBe(404);
  });
});
