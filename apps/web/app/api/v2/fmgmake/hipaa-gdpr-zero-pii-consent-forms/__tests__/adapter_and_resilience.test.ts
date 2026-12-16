import { describe, expect, test } from "vitest";
import {
  type ConsentDeliveryTargetClientLike,
  HipaaGdprConsentDeliveryAdapter,
} from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_adapter";
import { F07_CONTRACT_VERSION } from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_schema";
import {
  AuditChecksumTamperError,
  HipaaGdprZeroPiiConsentFormsService,
  IdempotencyConflictError,
  InMemoryF07StateStore,
  RebacDeniedError,
  verifyStateRecordChecksum,
} from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_service";

describe("R22-F07 adapter circuit-breaker isolation, exponential backoff, and service state machine", () => {
  test("retries transient target errors with exponential jitter and guarantees 0 duplicate side effects", async () => {
    let attemptsForTarget = 0;
    const sleepCalls: number[] = [];
    const targetClient: ConsentDeliveryTargetClientLike = {
      async deliverTrigger() {
        attemptsForTarget += 1;
        if (attemptsForTarget < 3) {
          throw new Error("transient_503");
        }
      },
    };

    const adapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient,
      failureThreshold: 5,
      baseBackoffMs: 8,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const first = await adapter.dispatchTriggerResilient({
      tenantId: "tenant_clinic_a",
      formId: "form_hipaa_01",
      regime: "HIPAA",
      maxRetries: 3,
      correlationId: "corr_retry_01",
      trigger: {
        triggerId: "trig_retry_01",
        subjectPseudonym: "subj_alpha_01",
        consentPurpose: "lab_result_sharing",
        granted: true,
        jurisdiction: "US-NY",
        targetId: "target_ehr_primary",
      },
    });

    expect(first.deliveryStatus).toBe("DELIVERED");
    expect(first.attempts).toBe(3);
    expect(first.backoffAppliedMs).toBeGreaterThan(0);
    expect(sleepCalls).toHaveLength(2);

    const duplicate = await adapter.dispatchTriggerResilient({
      tenantId: "tenant_clinic_a",
      formId: "form_hipaa_01",
      regime: "HIPAA",
      maxRetries: 3,
      correlationId: "corr_retry_02",
      trigger: {
        triggerId: "trig_retry_01",
        subjectPseudonym: "subj_alpha_01",
        consentPurpose: "lab_result_sharing",
        granted: true,
        jurisdiction: "US-NY",
        targetId: "target_ehr_primary",
      },
    });

    expect(duplicate.deliveryStatus).toBe("DEDUPED");
    expect(duplicate.attempts).toBe(0);
    expect(attemptsForTarget).toBe(3);
  });

  test("isolates circuit breakers per downstream target and recovers via HALF_OPEN after openWindowMs", async () => {
    let clockMs = 1_000_000;
    let healthyAfterRecovery = false;
    const targetClient: ConsentDeliveryTargetClientLike = {
      async deliverTrigger(req) {
        if (req.trigger.targetId === "target_bad" && !healthyAfterRecovery) {
          throw new Error("downstream_down");
        }
      },
    };

    const adapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient,
      failureThreshold: 2,
      openWindowMs: 5_000,
      now: () => clockMs,
    });

    const badReceipt = await adapter.dispatchTriggerResilient({
      tenantId: "tenant_iso",
      formId: "form_gdpr_01",
      regime: "GDPR",
      maxRetries: 2,
      correlationId: "corr_iso_1",
      trigger: {
        triggerId: "trig_bad_1",
        subjectPseudonym: "subj_iso_1",
        consentPurpose: "gdpr_data_portability",
        granted: true,
        jurisdiction: "EU-FR",
        targetId: "target_bad",
      },
    });

    expect(badReceipt.deliveryStatus).toBe("QUEUED_FALLBACK");
    expect(adapter.getTargetCircuitState("target_bad")).toBe("OPEN");
    expect(adapter.getTargetCircuitState("target_good")).toBe("CLOSED");
    expect(adapter.countOpenTargetCircuits()).toBe(1);

    const goodReceipt = await adapter.dispatchTriggerResilient({
      tenantId: "tenant_iso",
      formId: "form_gdpr_01",
      regime: "GDPR",
      maxRetries: 1,
      correlationId: "corr_iso_2",
      trigger: {
        triggerId: "trig_good_1",
        subjectPseudonym: "subj_iso_2",
        consentPurpose: "gdpr_data_portability",
        granted: true,
        jurisdiction: "EU-FR",
        targetId: "target_good",
      },
    });

    expect(goodReceipt.deliveryStatus).toBe("DELIVERED");
    expect(adapter.getDurableFallbackQueue("tenant_iso")).toHaveLength(1);

    clockMs += 5_500;
    expect(adapter.getTargetCircuitState("target_bad")).toBe("HALF_OPEN");
    healthyAfterRecovery = true;

    const recoveredReceipt = await adapter.dispatchTriggerResilient({
      tenantId: "tenant_iso",
      formId: "form_gdpr_01",
      regime: "GDPR",
      maxRetries: 1,
      correlationId: "corr_iso_3",
      trigger: {
        triggerId: "trig_bad_2",
        subjectPseudonym: "subj_iso_3",
        consentPurpose: "gdpr_data_portability",
        granted: true,
        jurisdiction: "EU-FR",
        targetId: "target_bad",
      },
    });

    expect(recoveredReceipt.deliveryStatus).toBe("DELIVERED");
    expect(adapter.getTargetCircuitState("target_bad")).toBe("CLOSED");
  });

  test("enforces idempotency replay, conflict detection, ReBAC denial, and checksum tamper detection", async () => {
    const store = new InMemoryF07StateStore();
    const adapter = new HipaaGdprConsentDeliveryAdapter({
      targetClient: {
        async deliverTrigger() {
          return;
        },
        async checkRebacPermission(p) {
          return p.formId !== "form_forbidden";
        },
      },
    });
    const service = new HipaaGdprZeroPiiConsentFormsService({ adapter, stateStore: store });

    const payload = {
      schemaVersion: F07_CONTRACT_VERSION,
      formId: "form_hipaa_consent",
      regime: "HIPAA",
      triggers: [
        {
          triggerId: "trig_01",
          subjectPseudonym: "subj_01",
          consentPurpose: "telehealth_consent",
          granted: true,
          jurisdiction: "US-TX",
          targetId: "ehr_main",
        },
      ],
    };

    const first = await service.dispatchConsentForms({
      tenantId: "tenant_med_1",
      idempotencyKey: "idem_key_001",
      correlationId: "corr_001",
      rawPayload: payload,
    });
    expect(first.replayed).toBe(false);
    expect(first.stateRecord.status).toBe("COMPLETED");
    expect(verifyStateRecordChecksum(first.stateRecord)).toBe(true);
    expect(first.cloudEvent.type).toBe("com.meridian.r22.hipaa_gdpr_zero_pii_consent_forms.v1");

    const replay = await service.dispatchConsentForms({
      tenantId: "tenant_med_1",
      idempotencyKey: "idem_key_001",
      correlationId: "corr_002",
      rawPayload: payload,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.stateRecord.audit_checksum).toBe(first.stateRecord.audit_checksum);

    await expect(
      service.dispatchConsentForms({
        tenantId: "tenant_med_1",
        idempotencyKey: "idem_key_001",
        correlationId: "corr_003",
        rawPayload: { ...payload, retentionDays: 90 },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    await expect(
      service.dispatchConsentForms({
        tenantId: "tenant_med_1",
        idempotencyKey: "idem_key_002",
        correlationId: "corr_004",
        rawPayload: { ...payload, formId: "form_forbidden" },
      })
    ).rejects.toThrow(RebacDeniedError);

    store.upsert({
      ...first.stateRecord,
      status: "FAILED",
    });

    expect(() => service.listTenantStateRecords("tenant_med_1")).toThrow(AuditChecksumTamperError);
  });
});
