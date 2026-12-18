import { describe, expect, test } from "vitest";
import {
  ERASURE_SLA_MS,
  K_ANONYMITY_THRESHOLD,
  REDACTED_VALUE,
  computeRespondentHash,
  createDsarErasureSweepService,
  fnv1a64Hex,
  verifyErasureCertificate,
} from "./index";

describe("DsarErasureSweepService", () => {
  test("computes deterministic pure-TS FNV-1a respondentHash scoped by tenant", () => {
    const hashA1 = computeRespondentHash("tenant-alpha", "Alice@Example.com ");
    const hashA2 = computeRespondentHash("tenant-alpha", "alice@example.com");
    const hashB = computeRespondentHash("tenant-beta", "alice@example.com");

    expect(hashA1).toMatch(/^[0-9a-f]{16}$/);
    expect(hashA1).toBe(hashA2);
    expect(hashA1).not.toBe(hashB);
    expect(fnv1a64Hex("dsar-check")).toBe(fnv1a64Hex("dsar-check"));
  });

  test("cascade purges nested JSON PII, verbatim text, attachments, and R26/R21 sync logs", () => {
    const service = createDsarErasureSweepService();

    service.ingestResponse({
      tenantId: "tenant-a",
      responseId: "resp-101",
      surveyId: "survey-q4",
      cohortKey: "enterprise-emea",
      respondentIdentifier: "jane.doe@acme.io",
      npsScore: 9,
      csatScore: 5,
      payload: {
        channel: "web",
        respondent: {
          fullName: "Jane Doe",
          emailAddress: "jane.doe@acme.io",
          phone: "+1-555-010-2020",
        },
        answers: [
          {
            questionCode: "Q1",
            rating: 5,
            verbatimFeedback: "Loved the onboarding specialist John.",
          },
          {
            questionCode: "Q2",
            miscField: "backup@acme.io",
          },
        ],
      },
      attachments: [
        {
          attachmentId: "att-1",
          fileName: "screenshot-jane.png",
          contentType: "image/png",
          storageKey: "s3://bucket/tenant-a/att-1.png",
        },
      ],
      downstreamSyncLogs: [
        {
          logId: "log-crm-1",
          target: "r26_crm",
          externalRecordId: "crm-contact-88",
          syncedAtIso: "2026-12-10T10:00:00.000Z",
          payloadSnapshot: {
            contactEmail: "jane.doe@acme.io",
            crmNote: "Promoter follow-up requested",
            npsBucket: "promoter",
          },
        },
        {
          logId: "log-sup-1",
          target: "r21_support",
          externalRecordId: "ticket-441",
          syncedAtIso: "2026-12-10T10:05:00.000Z",
          payloadSnapshot: {
            customerName: "Jane Doe",
            ticketMessage: "Please call +1-555-010-2020",
          },
        },
      ],
    });

    const certificate = service.executeErasureSweep({
      tenantId: "tenant-a",
      respondentIdentifier: "jane.doe@acme.io",
      regulation: "gdpr_art17",
      requestedBy: "dpo@tenant-a.io",
      reason: "GDPR Art.17 erasure request",
    });

    expect(certificate.purgedRecordCount).toBe(1);
    expect(certificate.purgedAttachmentCount).toBe(1);
    expect(certificate.scrubbedFieldCount).toBeGreaterThanOrEqual(8);
    expect(certificate.downstreamDispatches).toHaveLength(2);
    expect(certificate.downstreamDispatches.map((d) => d.target).toSorted()).toEqual([
      "r21_support",
      "r26_crm",
    ]);
    expect(certificate.elapsedMs).toBeLessThan(ERASURE_SLA_MS);
    expect(certificate.slaMet).toBe(true);
    expect(verifyErasureCertificate(certificate)).toBe(true);

    const purged = service.getResponseById("tenant-a", "resp-101");
    expect(purged).not.toBeNull();
    if (purged) {
      expect(purged.erased).toBe(true);
      expect(purged.erasureCertificateId).toBe(certificate.certificateId);
      expect(purged.payload.channel).toBe("web");
      expect(purged.payload.respondent).toEqual({
        fullName: REDACTED_VALUE,
        emailAddress: REDACTED_VALUE,
        phone: REDACTED_VALUE,
      });
      expect(purged.payload.answers).toEqual([
        {
          questionCode: "Q1",
          rating: 5,
          verbatimFeedback: REDACTED_VALUE,
        },
        {
          questionCode: "Q2",
          miscField: REDACTED_VALUE,
        },
      ]);
      expect(purged.attachments[0]?.purged).toBe(true);
      expect(purged.attachments[0]?.storageKey).toBe(REDACTED_VALUE);
      expect(purged.downstreamSyncLogs[0]?.erasureDispatched).toBe(true);
      expect(purged.downstreamSyncLogs[0]?.payloadSnapshot).toEqual({
        contactEmail: REDACTED_VALUE,
        crmNote: REDACTED_VALUE,
        npsBucket: "promoter",
      });
    }
  });

  test("preserves k-anonymity statistical aggregates when k >= 5 and suppresses means when k < 5", () => {
    const service = createDsarErasureSweepService();

    const largeCohortScores = [10, 8, 9, 7, 6] as const;
    Array.from({ length: largeCohortScores.length }, (_, idx) => {
      service.ingestResponse({
        tenantId: "tenant-k",
        responseId: `large-${String(idx)}`,
        surveyId: "nps-2026",
        cohortKey: "cohort-large",
        respondentIdentifier: `user${String(idx)}@example.com`,
        npsScore: largeCohortScores[idx],
        csatScore: 4,
        payload: { comment: `Feedback ${String(idx)}` },
      });
      return idx;
    });

    Array.from({ length: 3 }, (_, idx) => {
      service.ingestResponse({
        tenantId: "tenant-k",
        responseId: `small-${String(idx)}`,
        surveyId: "nps-2026",
        cohortKey: "cohort-small",
        respondentIdentifier: `small${String(idx)}@example.com`,
        npsScore: 9,
        csatScore: 5,
        payload: { comment: `Small cohort note ${String(idx)}` },
      });
      return idx;
    });

    const certLarge = service.executeErasureSweep({
      tenantId: "tenant-k",
      respondentIdentifier: "user0@example.com",
      regulation: "ccpa",
      requestedBy: "privacy@tenant-k.io",
    });

    expect(certLarge.preservedAggregateCohorts).toHaveLength(1);
    expect(certLarge.preservedAggregateCohorts[0]).toEqual({
      tenantId: "tenant-k",
      cohortKey: "cohort-large",
      sampleSize: 5,
      kAnonymitySatisfied: true,
      kThreshold: K_ANONYMITY_THRESHOLD,
      npsMean: 8,
      csatMean: 4,
      erasedContributorCount: 1,
    });

    const smallStats = service.getCohortStats("tenant-k", "cohort-small");
    expect(smallStats).toHaveLength(1);
    expect(smallStats[0]?.kAnonymitySatisfied).toBe(false);
    expect(smallStats[0]?.npsMean).toBeNull();
    expect(smallStats[0]?.csatMean).toBeNull();
  });

  test("detects tampering against FNV-1a certificate attestation hash", () => {
    const service = createDsarErasureSweepService();

    service.ingestResponse({
      tenantId: "tenant-verify",
      responseId: "resp-v1",
      surveyId: "survey-1",
      cohortKey: "cohort-v",
      respondentIdentifier: "verify@example.com",
      npsScore: 10,
      payload: { email: "verify@example.com" },
    });

    const certificate = service.executeErasureSweep({
      tenantId: "tenant-verify",
      respondentIdentifier: "verify@example.com",
      regulation: "gdpr_art17",
      requestedBy: "auditor@example.com",
    });

    expect(verifyErasureCertificate(certificate)).toBe(true);
    expect(
      verifyErasureCertificate({
        ...certificate,
        purgedRecordCount: 99,
      })
    ).toBe(false);
  });

  test("enforces strict tenant isolation across erasure sweeps and compliance queries", () => {
    const service = createDsarErasureSweepService();
    const sharedEmail = "shared.person@example.com";

    service.ingestResponse({
      tenantId: "tenant-1",
      responseId: "resp-t1",
      surveyId: "s1",
      cohortKey: "c1",
      respondentIdentifier: sharedEmail,
      npsScore: 8,
      payload: { email: sharedEmail, feedback: "Tenant 1 feedback" },
    });
    service.ingestResponse({
      tenantId: "tenant-2",
      responseId: "resp-t2",
      surveyId: "s2",
      cohortKey: "c1",
      respondentIdentifier: sharedEmail,
      npsScore: 10,
      payload: { email: sharedEmail, feedback: "Tenant 2 feedback" },
    });

    const cert = service.executeErasureSweep({
      tenantId: "tenant-1",
      respondentIdentifier: sharedEmail,
      regulation: "gdpr_art17",
      requestedBy: "admin@tenant-1.io",
    });

    expect(cert.purgedRecordCount).toBe(1);

    const t1Record = service.getResponseById("tenant-1", "resp-t1");
    const t2Record = service.getResponseById("tenant-2", "resp-t2");
    expect(t1Record?.erased).toBe(true);
    expect(t2Record?.erased).toBe(false);
    expect(t2Record?.payload.email).toBe(sharedEmail);

    const t1Status = service.getComplianceStatus("tenant-1");
    const t2Status = service.getComplianceStatus("tenant-2");
    expect(t1Status.erasedResponses).toBe(1);
    expect(t1Status.certificateCount).toBe(1);
    expect(t2Status.erasedResponses).toBe(0);
    expect(t2Status.certificateCount).toBe(0);
  });

  test("handles idempotent repeat sweeps and respondentHash-based sweeps cleanly", () => {
    const service = createDsarErasureSweepService();
    const ingested = service.ingestResponse({
      tenantId: "tenant-idem",
      responseId: "resp-idem-1",
      surveyId: "s-idem",
      cohortKey: "c-idem",
      respondentIdentifier: "repeat@example.com",
      payload: { comment: "Initial verbatim" },
    });

    const firstCert = service.executeErasureSweep({
      tenantId: "tenant-idem",
      respondentHash: ingested.respondentHash,
      regulation: "ccpa",
      requestedBy: "ops@tenant-idem.io",
    });
    const secondCert = service.executeErasureSweep({
      tenantId: "tenant-idem",
      respondentHash: ingested.respondentHash,
      regulation: "ccpa",
      requestedBy: "ops@tenant-idem.io",
    });

    expect(firstCert.purgedRecordCount).toBe(1);
    expect(secondCert.purgedRecordCount).toBe(0);
    expect(secondCert.certificateId).not.toBe(firstCert.certificateId);
    expect(verifyErasureCertificate(secondCert)).toBe(true);
  });
});
