import { describe, expect, test } from "vitest";
import { ZeroPiiConsentLedgerService, computeSaltedPseudonym, redactPii } from "./service";
import type { ActorContext } from "./types";
import { CLOUD_EVENT_TYPE, CONTRACT_TIER, ConsentLedgerError, FEATURE_ID } from "./types";

const TENANT_A_ACTOR: ActorContext = {
  actorId: "actor-privacy-a",
  tenantId: "tenant-alpha",
  roles: ["privacy_officer"],
};

const TENANT_B_ACTOR: ActorContext = {
  actorId: "actor-privacy-b",
  tenantId: "tenant-beta",
  roles: ["privacy_officer"],
};

describe("ZeroPiiConsentLedgerService (R22-F07)", () => {
  test("records versioned consent with salted FNV-1a pseudonym and deduplicates by idempotency key", () => {
    const fixedNow = new Date("2026-12-18T10:00:00.000Z");
    const service = new ZeroPiiConsentLedgerService({
      salt: "unit-test-salt",
      now: () => fixedNow,
    });

    const first = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-9012",
      regime: "HIPAA_BAA",
      policyVersion: "2026.1",
      purposeCode: "CLINICAL_INTAKE",
      retentionDays: 180,
      idempotencyKey: "idem-001",
    });

    const replay = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-9012",
      regime: "HIPAA_BAA",
      policyVersion: "2026.1",
      purposeCode: "CLINICAL_INTAKE",
      retentionDays: 180,
      idempotencyKey: "idem-001",
    });

    expect(first.deduplicated).toBe(false);
    expect(replay.deduplicated).toBe(true);
    expect(replay.receipt.receiptId).toBe(first.receipt.receiptId);
    expect(first.receipt.subjectPseudonym).toBe(
      computeSaltedPseudonym("tenant-alpha", "opaque-subj-9012", "unit-test-salt")
    );
    expect(first.receipt.subjectPseudonym).not.toContain("opaque-subj-9012");
    expect(first.receipt.featureId).toBe(FEATURE_ID);
    expect(first.receipt.contractTier).toBe(CONTRACT_TIER);
    expect(first.receipt.cloudEventType).toBe(CLOUD_EVENT_TYPE);

    const summary = service.getLedgerSummary(TENANT_A_ACTOR);
    expect(summary.recentReceipts).toHaveLength(1);
    expect(summary.activeReceipts).toBe(1);
  });

  test("rejects raw PII (email, SSN, phone, MRN) before persistence and tracks blocked attempts", () => {
    const service = new ZeroPiiConsentLedgerService();

    const piiPayloads = [
      { subjectToken: "patient@example.com", key: "idem-email" },
      { subjectToken: "123-45-6789", key: "idem-ssn" },
      { subjectToken: "415-555-0199", key: "idem-phone" },
      { subjectToken: "MRN-99887766", key: "idem-mrn" },
    ];

    for (const item of piiPayloads) {
      expect(() =>
        service.recordConsent(TENANT_A_ACTOR, {
          subjectToken: item.subjectToken,
          regime: "GDPR_ART9",
          policyVersion: "2026.1",
          purposeCode: "HEALTH_ANALYTICS",
          idempotencyKey: item.key,
        })
      ).toThrowError(ConsentLedgerError);
    }

    const summary = service.getLedgerSummary(TENANT_A_ACTOR);
    expect(summary.blockedPiiAttempts).toBe(4);
    expect(summary.recentReceipts).toHaveLength(0);
    expect(redactPii("Contact jane@clinic.org or 123-45-6789")).toBe(
      "Contact [REDACTED_EMAIL] or [REDACTED_SSN]"
    );
  });

  test("enforces SES-1 cross-tenant IDOR protection on summary, record, and erasure", () => {
    const service = new ZeroPiiConsentLedgerService();
    const { receipt } = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-4411",
      regime: "GDPR_ART6",
      policyVersion: "2026.2",
      purposeCode: "PORTAL_ACCESS",
      idempotencyKey: "idem-tenant-a",
    });

    expect(() => service.getLedgerSummary(TENANT_B_ACTOR, "tenant-alpha")).toThrowError(
      "Cross-tenant access denied"
    );

    expect(() => service.eraseConsent(TENANT_B_ACTOR, { receiptId: receipt.receiptId })).toThrowError(
      "Cross-tenant consent erasure denied"
    );
  });

  test("supports right-to-erasure tombstone revocation and invalidates active verification", () => {
    const service = new ZeroPiiConsentLedgerService();
    const { receipt } = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-7733",
      regime: "GDPR_ART9",
      policyVersion: "2026.1",
      purposeCode: "GENOMIC_STUDY",
      idempotencyKey: "idem-erase-1",
    });

    const beforeErase = service.verifyConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-7733",
      regime: "GDPR_ART9",
    });
    expect(beforeErase.valid).toBe(true);
    expect(beforeErase.activeReceiptId).toBe(receipt.receiptId);

    const tombstone = service.eraseConsent(TENANT_A_ACTOR, {
      receiptId: receipt.receiptId,
      reason: "DSAR Art.17 request by user@example.com",
    });
    expect(tombstone.status).toBe("ERASED");
    expect(tombstone.tombstoneHash).toMatch(/^tmb_[0-9a-f]{16}$/);
    expect(tombstone.erasureReason).toBe("DSAR Art.17 request by [REDACTED_EMAIL]");

    const afterErase = service.verifyConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-7733",
      regime: "GDPR_ART9",
    });
    expect(afterErase.valid).toBe(false);
    expect(afterErase.activeReceiptId).toBeNull();
  });

  test("enforces SES-2 degraded fail-closed mode by blocking collection while preserving erasure", () => {
    const service = new ZeroPiiConsentLedgerService();
    const { receipt } = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-5500",
      regime: "HIPAA_BAA",
      policyVersion: "2026.1",
      purposeCode: "TELEHEALTH",
      idempotencyKey: "idem-pre-degraded",
    });

    const degradedState = service.setDegradedMode(TENANT_A_ACTOR, {
      degraded: true,
      reason: "Vault HSM latency threshold breached",
    });
    expect(degradedState.degraded).toBe(true);

    expect(() =>
      service.recordConsent(TENANT_A_ACTOR, {
        subjectToken: "opaque-subj-5501",
        regime: "HIPAA_BAA",
        policyVersion: "2026.1",
        purposeCode: "TELEHEALTH",
        idempotencyKey: "idem-during-degraded",
      })
    ).toThrowError("Degraded fail-closed mode active");

    const erased = service.eraseConsent(TENANT_A_ACTOR, {
      receiptId: receipt.receiptId,
      reason: "Emergency revocation during degraded mode",
    });
    expect(erased.status).toBe("ERASED");
  });

  test("automated retention scheduler purges expired consent receipts into tombstones", () => {
    let currentTime = new Date("2026-01-01T00:00:00.000Z");
    const service = new ZeroPiiConsentLedgerService({
      now: () => currentTime,
    });

    const { receipt } = service.recordConsent(TENANT_A_ACTOR, {
      subjectToken: "opaque-subj-expiry",
      regime: "GDPR_ART6",
      policyVersion: "2026.1",
      purposeCode: "SHORT_TERM_TRIAL",
      retentionDays: 10,
      idempotencyKey: "idem-expiry-1",
    });

    currentTime = new Date("2026-01-15T00:00:00.000Z");

    const summaryBefore = service.getLedgerSummary(TENANT_A_ACTOR);
    expect(summaryBefore.dueForErasureCount).toBe(1);

    const purge = service.purgeExpiredReceipts(TENANT_A_ACTOR);
    expect(purge.erasedCount).toBe(1);
    expect(purge.receiptIds).toHaveLength(1);
    expect(purge.receiptIds[0]).toBe(receipt.receiptId);

    const summaryAfter = service.getLedgerSummary(TENANT_A_ACTOR);
    expect(summaryAfter.activeReceipts).toBe(0);
    expect(summaryAfter.erasedReceipts).toBe(1);
  });
});
