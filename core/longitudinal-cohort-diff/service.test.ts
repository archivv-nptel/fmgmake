import { describe, expect, test } from "vitest";
import { CohortDiffError, createCohortDiffService, pseudonymizeSubjectRef } from "./index";
import type { ComplianceEnvelope, R38ClinicalSummaryMetadata } from "./index";

const VALID_COMPLIANCE: ComplianceEnvelope = {
  hipaaBaaActive: true,
  r08E2eeEnabled: true,
  encryptionKeyRef: "kms://tenant-alpha/r08/key-2026-v1",
  pseudonymizationScheme: "fnv1a_salted_token",
  rawPiiStripped: true,
};

const VALID_R38_NOTE: R38ClinicalSummaryMetadata = {
  enabled: true,
  noteId: "r38-note-001",
  cipherTextHash: "a1b2c3d4e5f60708",
  encryptionKeyRef: "kms://tenant-alpha/r38/key-v1",
  authorRole: "clinician",
  updatedAt: "2026-12-01T10:00:00.000Z",
  tags: ["phq9-review", "day30-checkin"],
};

describe("LongitudinalCohortDiffService", () => {
  test("computes exact paired PHQ-9 deltas, cohort mean delta, and clinically significant improvement rate", () => {
    const service = createCohortDiffService();
    const tenantId = "tenant-clinic-a";

    const cohort = service.createCohort(tenantId, {
      cohortId: "coh-phq9-q4",
      name: "Behavioral Health PHQ-9 Q4",
      instrument: "PHQ-9",
      compliance: VALID_COMPLIANCE,
      r38ClinicalSummary: VALID_R38_NOTE,
    });

    const subj1 = pseudonymizeSubjectRef(tenantId, "MRN-1001");
    const subj2 = pseudonymizeSubjectRef(tenantId, "MRN-1002");
    const subj3 = pseudonymizeSubjectRef(tenantId, "MRN-1003");

    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj1,
      milestone: "BASELINE",
      score: 18,
      recordedAt: "2026-10-01T09:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj1,
      milestone: "DAY_30",
      score: 10,
      recordedAt: "2026-10-31T09:00:00.000Z",
      r38ClinicalSummary: VALID_R38_NOTE,
    });

    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj2,
      milestone: "BASELINE",
      score: 12,
      recordedAt: "2026-10-01T09:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj2,
      milestone: "DAY_30",
      score: 10,
      recordedAt: "2026-10-31T09:00:00.000Z",
    });

    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj3,
      milestone: "BASELINE",
      score: 9,
      recordedAt: "2026-10-01T09:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subj3,
      milestone: "DAY_30",
      score: 11,
      recordedAt: "2026-10-31T09:00:00.000Z",
    });

    const summary = service.computeCohortDiff(tenantId, {
      cohortId: cohort.cohortId,
      targetMilestone: "DAY_30",
      asOf: "2026-11-05T00:00:00.000Z",
    });

    expect(summary.enrolledCount).toBe(3);
    expect(summary.pairedCount).toBe(3);
    expect(summary.dropoutCount).toBe(0);
    expect(summary.meanBaselineScore).toBe(13);
    expect(summary.meanFollowUpScore).toBe(10.3333);
    expect(summary.meanRawDelta).toBe(-2.6667);
    expect(summary.meanImprovementDelta).toBe(2.6667);
    expect(summary.clinicallySignificantImprovementCount).toBe(1);
    expect(summary.clinicallySignificantImprovementRate).toBe(0.3333);
    expect(summary.r38ClinicalSummary?.noteId).toBe("r38-note-001");

    const diff1 = summary.pairedDiffs.find((item) => item.pseudonymousSubjectId === subj1);
    expect(diff1).toBeDefined();
    expect(diff1?.rawDelta).toBe(-8);
    expect(diff1?.improvementDelta).toBe(8);
    expect(diff1?.clinicallySignificantImprovement).toBe(true);
    expect(diff1?.outcomeStatus).toBe("clinically_improved");
  });

  test("detects dropouts at Day-90 and creates + dispatches R25 automated reminder triggers", () => {
    const service = createCohortDiffService();
    const tenantId = "tenant-clinic-b";

    const cohort = service.createCohort(tenantId, {
      cohortId: "coh-gad7-90",
      name: "GAD-7 90-Day Outcomes",
      instrument: "GAD-7",
      compliance: VALID_COMPLIANCE,
    });

    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: "subj_alpha_001",
      milestone: "BASELINE",
      score: 15,
      recordedAt: "2026-08-01T00:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: "subj_alpha_001",
      milestone: "DAY_90",
      score: 8,
      recordedAt: "2026-10-30T00:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: "subj_alpha_002",
      milestone: "BASELINE",
      score: 14,
      recordedAt: "2026-08-01T00:00:00.000Z",
    });

    const summary = service.computeCohortDiff(tenantId, {
      cohortId: cohort.cohortId,
      targetMilestone: "DAY_90",
      asOf: "2026-11-10T00:00:00.000Z",
      reminderChannel: "clinician_queue",
    });

    expect(summary.enrolledCount).toBe(2);
    expect(summary.pairedCount).toBe(1);
    expect(summary.dropoutCount).toBe(1);
    expect(summary.dropoutRate).toBe(0.5);
    expect(summary.dropouts).toHaveLength(1);
    expect(summary.dropouts[0]?.pseudonymousSubjectId).toBe("subj_alpha_002");
    expect(summary.dropouts[0]?.daysSinceBaseline).toBe(101);

    expect(summary.r25ReminderTriggers).toHaveLength(1);
    expect(summary.r25ReminderTriggers[0]?.ruleCode).toBe("R25_LONGITUDINAL_DROPOUT_REMINDER");
    expect(summary.r25ReminderTriggers[0]?.priority).toBe("high");
    expect(summary.r25ReminderTriggers[0]?.channel).toBe("clinician_queue");
    expect(summary.r25ReminderTriggers[0]?.status).toBe("queued");

    const dispatchResult = service.dispatchR25Reminders(tenantId, {
      cohortId: cohort.cohortId,
      targetMilestone: "DAY_90",
      dispatchedAt: "2026-11-10T12:00:00.000Z",
    });

    expect(dispatchResult.dispatchedCount).toBe(1);
    expect(dispatchResult.triggers[0]?.status).toBe("dispatched");
    expect(dispatchResult.triggers[0]?.dispatchedAt).toBe("2026-11-10T12:00:00.000Z");
  });

  test("supports higher-is-better client assessments (NPS) and custom milestones", () => {
    const service = createCohortDiffService();
    const tenantId = "tenant-enterprise-c";

    const cohort = service.createCohort(tenantId, {
      cohortId: "coh-nps-qbr",
      name: "Enterprise NPS Longitudinal",
      instrument: "NPS",
      clinicalImprovementThreshold: 15,
      expectedMilestones: ["BASELINE", "QBR_2"],
      compliance: VALID_COMPLIANCE,
    });

    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: "client_acct_01",
      milestone: "BASELINE",
      score: 20,
      recordedAt: "2026-07-01T00:00:00.000Z",
    });
    service.recordAssessment(tenantId, {
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: "client_acct_01",
      milestone: "qbr-2",
      score: 45,
      recordedAt: "2026-10-01T00:00:00.000Z",
    });

    const summary = service.computeCohortDiff(tenantId, {
      cohortId: cohort.cohortId,
      targetMilestone: "QBR_2",
      asOf: "2026-10-05T00:00:00.000Z",
    });

    expect(summary.pairedCount).toBe(1);
    expect(summary.meanRawDelta).toBe(25);
    expect(summary.meanImprovementDelta).toBe(25);
    expect(summary.clinicallySignificantImprovementRate).toBe(1);
    expect(summary.pairedDiffs[0]?.outcomeStatus).toBe("clinically_improved");
  });

  test("enforces HIPAA BAA, R08 E2EE envelope flags, and rejects raw PII subject identifiers", () => {
    const service = createCohortDiffService();
    const tenantId = "tenant-compliance";

    expect(() =>
      service.createCohort(tenantId, {
        name: "No BAA Cohort",
        instrument: "PHQ-9",
        compliance: {
          ...VALID_COMPLIANCE,
          hipaaBaaActive: false,
        },
      })
    ).toThrowError(CohortDiffError);

    expect(() =>
      service.createCohort(tenantId, {
        name: "No E2EE Cohort",
        instrument: "GAD-7",
        compliance: {
          ...VALID_COMPLIANCE,
          r08E2eeEnabled: false,
        },
      })
    ).toThrowError(CohortDiffError);

    const cohort = service.createCohort(tenantId, {
      cohortId: "coh-pii-guard",
      name: "PII Guarded Cohort",
      instrument: "CSAT",
      compliance: VALID_COMPLIANCE,
    });

    expect(() =>
      service.recordAssessment(tenantId, {
        cohortId: cohort.cohortId,
        pseudonymousSubjectId: "patient@example.com",
        milestone: "BASELINE",
        score: 80,
      })
    ).toThrowError(CohortDiffError);

    expect(() =>
      service.recordAssessment(tenantId, {
        cohortId: cohort.cohortId,
        pseudonymousSubjectId: "Jane Doe",
        milestone: "BASELINE",
        score: 80,
      })
    ).toThrowError(CohortDiffError);
  });

  test("enforces strict multi-tenant isolation (401 missing tenant, 403 cross-tenant access)", () => {
    const service = createCohortDiffService();

    expect(() => service.listCohorts("")).toThrowError(CohortDiffError);
    try {
      service.listCohorts("   ");
    } catch (error) {
      expect(error).toBeInstanceOf(CohortDiffError);
      if (error instanceof CohortDiffError) {
        expect(error.statusCode).toBe(401);
        expect(error.code).toBe("UNAUTHORIZED_TENANT");
      }
    }

    const cohort = service.createCohort("tenant-one", {
      cohortId: "coh-isolated-01",
      name: "Tenant One Cohort",
      instrument: "PHQ-9",
      compliance: VALID_COMPLIANCE,
    });

    let caughtCrossTenant: CohortDiffError | undefined;
    try {
      service.computeCohortDiff("tenant-two", {
        cohortId: cohort.cohortId,
        targetMilestone: "DAY_30",
      });
    } catch (error) {
      if (error instanceof CohortDiffError) {
        caughtCrossTenant = error;
      }
    }

    expect(caughtCrossTenant).toBeDefined();
    expect(caughtCrossTenant?.statusCode).toBe(403);
    expect(caughtCrossTenant?.code).toBe("CROSS_TENANT_ACCESS");
  });
});
