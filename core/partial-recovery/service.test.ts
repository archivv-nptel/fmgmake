import { describe, expect, test } from "vitest";
import {
  type ActorContext,
  PARTIAL_RECOVERY_TTL_MS,
  PartialRecoveryError,
  createPartialRecoveryService,
} from "./index";

const TENANT_A_EDITOR: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-editor-1",
  roles: ["editor"],
};

const TENANT_A_ADMIN: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-admin-1",
  roles: ["admin"],
};

const TENANT_B_EDITOR: ActorContext = {
  tenantId: "tenant-beta",
  actorId: "user-editor-2",
  roles: ["editor"],
};

const TENANT_A_VIEWER: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-viewer-1",
  roles: ["viewer"],
};

describe("PartialRecoveryService (R22-F42)", () => {
  test("encrypts autosaved draft fields and restores exact page index on resume", () => {
    const service = createPartialRecoveryService({
      signingSecret: "unit-test-secret",
    });
    const baseTime = 1_700_000_000_000;

    const saved = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "onboarding-v2",
      respondentEmail: "ananya@example.com",
      currentPageIndex: 2,
      totalPages: 5,
      fields: {
        fullName: "Ananya Sharma",
        phone: "+91-9876543210",
        age: 29,
        consent: true,
        referral: null,
      },
      nowMs: baseTime,
    });

    expect(saved.draft.expiresAt).toBe(baseTime + PARTIAL_RECOVERY_TTL_MS);
    expect(saved.draft.envelope.ciphertext).not.toContain("Ananya");
    expect(saved.draft.envelope.ciphertext).not.toContain("9876543210");
    expect(saved.magicLinkPath).toContain("token=");

    const resumed = service.resumeDraft(TENANT_A_VIEWER, saved.resumeToken, baseTime + 60_000);

    expect(resumed.draftId).toBe(saved.draft.draftId);
    expect(resumed.currentPageIndex).toBe(2);
    expect(resumed.totalPages).toBe(5);
    expect(resumed.status).toBe("resumed");
    expect(resumed.fields).toEqual({
      fullName: "Ananya Sharma",
      phone: "+91-9876543210",
      age: 29,
      consent: true,
      referral: null,
    });
  });

  test("rejects tampered magic-link resume tokens", () => {
    const service = createPartialRecoveryService();
    const baseTime = 1_700_000_000_000;

    const saved = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "loan-app",
      respondentEmail: "rahul@example.com",
      currentPageIndex: 1,
      totalPages: 4,
      fields: { pan: "ABCDE1234F" },
      nowMs: baseTime,
    });

    const tamperedToken = `${saved.resumeToken.slice(0, -1)}0`;
    expect(() => service.resumeDraft(TENANT_A_EDITOR, tamperedToken, baseTime + 1_000)).toThrowError(
      PartialRecoveryError
    );

    try {
      service.resumeDraft(TENANT_A_EDITOR, tamperedToken, baseTime + 1_000);
    } catch (error) {
      expect(error).toBeInstanceOf(PartialRecoveryError);
      if (error instanceof PartialRecoveryError) {
        expect(error.code).toBe("INVALID_TOKEN");
      }
    }
  });

  test("enforces 14-day TTL and purges expired unfinished PII drafts only", () => {
    const service = createPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    const expiredDraft = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "kyc-form",
      respondentEmail: "expired@example.com",
      currentPageIndex: 0,
      totalPages: 3,
      fields: { ssn: "123-45-6789" },
      nowMs: t0,
    });

    const completedDraft = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "kyc-form",
      respondentEmail: "done@example.com",
      currentPageIndex: 2,
      totalPages: 3,
      fields: { ssn: "999-99-9999" },
      nowMs: t0,
    });
    service.completeDraft(TENANT_A_EDITOR, completedDraft.draft.draftId, t0 + 5_000);

    const activeDraft = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "kyc-form",
      respondentEmail: "fresh@example.com",
      currentPageIndex: 1,
      totalPages: 3,
      fields: { city: "Ludhiana" },
      nowMs: t0 + PARTIAL_RECOVERY_TTL_MS - 1_000,
    });

    const afterTtl = t0 + PARTIAL_RECOVERY_TTL_MS + 1;

    expect(() => service.resumeDraft(TENANT_A_EDITOR, expiredDraft.resumeToken, afterTtl)).toThrowError(
      /14-day TTL/
    );

    const purge = service.purgeExpiredDrafts(TENANT_A_ADMIN, afterTtl);
    expect(purge.purgedCount).toBe(1);
    expect(purge.purgedDraftIds).toEqual([expiredDraft.draft.draftId]);
    expect(purge.remainingCount).toBe(2);

    const remainingIds = service.listDrafts(TENANT_A_ADMIN).map((item) => item.draftId);
    expect(remainingIds).toContain(completedDraft.draft.draftId);
    expect(remainingIds).toContain(activeDraft.draft.draftId);
    expect(remainingIds).not.toContain(expiredDraft.draft.draftId);
  });

  test("enforces strict tenant isolation and ReBAC role permissions", () => {
    const service = createPartialRecoveryService();
    const nowMs = 1_700_000_000_000;

    expect(() =>
      service.autosaveDraft(TENANT_A_VIEWER, {
        formId: "survey-1",
        respondentEmail: "viewer@example.com",
        currentPageIndex: 0,
        totalPages: 2,
        fields: { q1: "yes" },
        nowMs,
      })
    ).toThrowError(PartialRecoveryError);

    const saved = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "survey-1",
      respondentEmail: "tenant-a@example.com",
      currentPageIndex: 0,
      totalPages: 2,
      fields: { q1: "secret" },
      nowMs,
    });

    expect(() => service.resumeDraft(TENANT_B_EDITOR, saved.resumeToken, nowMs + 1_000)).toThrowError(
      PartialRecoveryError
    );

    expect(() => service.completeDraft(TENANT_B_EDITOR, saved.draft.draftId, nowMs + 1_000)).toThrowError(
      PartialRecoveryError
    );

    expect(service.listDrafts(TENANT_B_EDITOR)).toHaveLength(0);
  });

  test("computes completion lift stats across direct and resumed completions", () => {
    const service = createPartialRecoveryService();
    const nowMs = 1_700_000_000_000;

    const d1 = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "checkout-form",
      respondentEmail: "u1@example.com",
      currentPageIndex: 1,
      totalPages: 3,
      fields: { step: 1 },
      nowMs,
    });
    service.completeDraft(TENANT_A_EDITOR, d1.draft.draftId, nowMs + 1_000);

    const d2 = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "checkout-form",
      respondentEmail: "u2@example.com",
      currentPageIndex: 1,
      totalPages: 3,
      fields: { step: 1 },
      nowMs,
    });
    service.resumeDraft(TENANT_A_EDITOR, d2.resumeToken, nowMs + 10_000);
    service.completeDraft(TENANT_A_EDITOR, d2.draft.draftId, nowMs + 20_000);

    service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "checkout-form",
      respondentEmail: "u3@example.com",
      currentPageIndex: 0,
      totalPages: 3,
      fields: { step: 0 },
      nowMs,
    });

    service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "checkout-form",
      respondentEmail: "u4@example.com",
      currentPageIndex: 0,
      totalPages: 3,
      fields: { step: 0 },
      nowMs,
    });

    const stats = service.getCompletionLiftStats(TENANT_A_ADMIN, "checkout-form", nowMs + 30_000);

    expect(stats.totalDrafts).toBe(4);
    expect(stats.completedFromStartCount).toBe(1);
    expect(stats.completedAfterResumeCount).toBe(1);
    expect(stats.resumedCount).toBe(1);
    expect(stats.baselineCompletionRate).toBe(0.25);
    expect(stats.recoveredCompletionRate).toBe(0.5);
    expect(stats.completionLiftPoints).toBe(25);
  });

  test("generates R25_EMAIL and R03_WEBHOOK recovery reminder payloads for idle unfinished drafts", () => {
    const service = createPartialRecoveryService({
      baseResumeUrl: "https://app.fmgmake.dev/forms/resume",
    });
    const t0 = 1_700_000_000_000;

    const draft = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "grant-application",
      respondentEmail: "founder@example.com",
      currentPageIndex: 3,
      totalPages: 6,
      fields: { org: "Kalighat Labs" },
      nowMs: t0,
    });

    const tooEarly = service.generateRecoveryReminders(TENANT_A_EDITOR, {
      channel: "R25_EMAIL",
      formId: "grant-application",
      minIdleMs: 3_600_000,
      nowMs: t0 + 60_000,
    });
    expect(tooEarly).toHaveLength(0);

    const emailReminders = service.generateRecoveryReminders(TENANT_A_EDITOR, {
      channel: "R25_EMAIL",
      formId: "grant-application",
      minIdleMs: 3_600_000,
      nowMs: t0 + 7_200_000,
    });
    expect(emailReminders).toHaveLength(1);
    expect(emailReminders[0]?.channel).toBe("R25_EMAIL");
    expect(emailReminders[0]?.draftId).toBe(draft.draft.draftId);
    expect(emailReminders[0]?.resumePageIndex).toBe(3);
    expect(emailReminders[0]?.magicLinkUrl).toContain("https://app.fmgmake.dev/forms/resume?token=");

    const webhookReminders = service.generateRecoveryReminders(TENANT_A_EDITOR, {
      channel: "R03_WEBHOOK",
      formId: "grant-application",
      nowMs: t0 + 10_000_000,
    });
    expect(webhookReminders).toHaveLength(1);
    expect(webhookReminders[0]?.channel).toBe("R03_WEBHOOK");

    const listed = service.listDrafts(TENANT_A_EDITOR, "grant-application");
    expect(listed[0]?.reminderCount).toBe(2);
  });

  test("invalidates prior resume token when draft is autosaved again with newer page progress", () => {
    const service = createPartialRecoveryService();
    const t0 = 1_700_000_000_000;

    const first = service.autosaveDraft(TENANT_A_EDITOR, {
      formId: "multi-step",
      respondentEmail: "progress@example.com",
      currentPageIndex: 1,
      totalPages: 4,
      fields: { step1: "done" },
      nowMs: t0,
    });

    const second = service.autosaveDraft(TENANT_A_EDITOR, {
      draftId: first.draft.draftId,
      formId: "multi-step",
      respondentEmail: "progress@example.com",
      currentPageIndex: 2,
      totalPages: 4,
      fields: { step1: "done", step2: "done" },
      nowMs: t0 + 5_000,
    });

    expect(() => service.resumeDraft(TENANT_A_EDITOR, first.resumeToken, t0 + 6_000)).toThrowError(
      PartialRecoveryError
    );

    const resumed = service.resumeDraft(TENANT_A_EDITOR, second.resumeToken, t0 + 6_000);
    expect(resumed.currentPageIndex).toBe(2);
    expect(resumed.fields).toEqual({ step1: "done", step2: "done" });
  });
});
