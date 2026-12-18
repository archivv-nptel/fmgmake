import { describe, expect, test } from "vitest";
import { IntakeEsignError, IntakeEsignService, computeFnv1aSeal } from "./index";
import type { ComplianceProfile, IntakeWebhookPayload, RebacActorContext } from "./index";

const TENANT_A_ADMIN: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-admin-a",
  role: "admin",
};

const TENANT_A_VIEWER: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-viewer-a",
  role: "viewer",
};

const TENANT_B_ADMIN: RebacActorContext = {
  tenantId: "tenant-beta",
  actorId: "user-admin-b",
  role: "admin",
};

function makeWebhookPayload(
  profile: ComplianceProfile = "ESIGN",
  fields: Readonly<Record<string, unknown>> = {
    fullName: "Asha Rao",
    consent: true,
    amount: 4200,
  }
): IntakeWebhookPayload {
  return {
    submissionId: "sub_001",
    formId: "form_onboarding_v2",
    submittedAtMs: 1_760_000_000_000,
    complianceProfile: profile,
    documentTitle: "Patient & Client Engagement Agreement",
    signers: [
      {
        signerId: "signer_1",
        fullName: "Asha Rao",
        email: "asha@example.com",
        role: "client",
      },
    ],
    fields,
  };
}

describe("IntakeEsignService (R22-F46)", () => {
  test("converts intake webhooks into R33 envelopes and R01 PDF manifests with deterministic FNV-1a seals", () => {
    let clock = 1_760_000_100_000;
    const service = new IntakeEsignService({ nowMs: () => clock });

    const payloadA = makeWebhookPayload("eIDAS", { b: 2, a: 1 });
    const payloadB = makeWebhookPayload("eIDAS", { a: 1, b: 2 });

    const env = service.ingestIntakeWebhook(TENANT_A_ADMIN, payloadA);

    expect(env.state).toBe("sent_for_signature");
    expect(env.payloadSeal).toMatch(/^fnv1a128:[0-9a-f]{32}$/);
    expect(env.payloadSeal).toBe(computeFnv1aSeal(payloadB));
    expect(env.manifest.schemaVersion).toBe("r01-v1");
    expect(env.manifest.complianceProfile).toBe("eIDAS");
    expect(env.manifest.complianceControls).toContain("qualified-electronic-seal");
    expect(env.manifest.payloadSeal).toBe(env.payloadSeal);
    expect(env.auditTrail).toHaveLength(1);
    expect(env.auditTrail[0]?.action).toBe("envelope.dispatched");

    clock += 1000;
    const hipaaEnv = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload("HIPAA"));
    expect(hipaaEnv.manifest.complianceControls).toContain("phi-encryption-at-rest");
  });

  test("queues envelopes into outbox hold buffer when R33 is degraded or down", () => {
    const clock = 1_760_000_200_000;
    const service = new IntakeEsignService({
      nowMs: () => clock,
      baseRetryDelayMs: 15_000,
      maxRetries: 3,
      initialHealth: "degraded",
    });

    const env = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload("ESIGN"));

    expect(env.state).toBe("queued_outbox");
    expect(env.sentAtMs).toBeUndefined();
    expect(env.outbox).toBeDefined();
    expect(env.outbox?.retryCount).toBe(0);
    expect(env.outbox?.nextRetryAtMs).toBe(clock + 15_000);
    expect(env.auditTrail[0]?.action).toBe("envelope.queued_outbox");
  });

  test("replays and drains outbox envelopes when R33 recovers to healthy", () => {
    let clock = 1_760_000_300_000;
    const service = new IntakeEsignService({
      nowMs: () => clock,
      baseRetryDelayMs: 10_000,
      initialHealth: "down",
    });

    const queued = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload());
    expect(queued.state).toBe("queued_outbox");

    service.setR33Health(TENANT_A_ADMIN, "healthy");
    clock += 10_000;

    const drain = service.drainOutbox(TENANT_A_ADMIN);
    expect(drain.attempted).toBe(1);
    expect(drain.dispatched).toEqual([queued.envelopeId]);
    expect(drain.requeued).toEqual([]);

    const updated = service.getEnvelope(TENANT_A_ADMIN, queued.envelopeId);
    expect(updated.state).toBe("sent_for_signature");
    expect(updated.outbox).toBeUndefined();
    expect(updated.sentAtMs).toBe(clock);
    expect(updated.auditTrail).toHaveLength(2);
    expect(updated.auditTrail[1]?.action).toBe("outbox.replayed");
  });

  test("applies exponential backoff and tracks retry exhaustion while R33 stays down", () => {
    let clock = 1_760_000_400_000;
    const service = new IntakeEsignService({
      nowMs: () => clock,
      baseRetryDelayMs: 5_000,
      maxRetries: 2,
      initialHealth: "down",
    });

    const queued = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload());

    clock += 5_000;
    const firstDrain = service.drainOutbox(TENANT_A_ADMIN);
    expect(firstDrain.requeued).toEqual([queued.envelopeId]);
    const afterFirst = service.getEnvelope(TENANT_A_ADMIN, queued.envelopeId);
    expect(afterFirst.outbox?.retryCount).toBe(1);
    expect(afterFirst.outbox?.nextRetryAtMs).toBe(clock + 10_000);

    clock += 10_000;
    const secondDrain = service.drainOutbox(TENANT_A_ADMIN);
    expect(secondDrain.exhausted).toEqual([queued.envelopeId]);
    const afterSecond = service.getEnvelope(TENANT_A_ADMIN, queued.envelopeId);
    expect(afterSecond.outbox?.retryCount).toBe(2);
    expect(afterSecond.auditTrail[2]?.action).toBe("outbox.retry_exhausted");
  });

  test("tracks lifecycle transitions to signed and rejects invalid state or unknown signer", () => {
    const service = new IntakeEsignService({ nowMs: () => 1_760_000_500_000 });
    const env = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload());

    expect(() => service.markSigned(TENANT_A_ADMIN, env.envelopeId, "unknown_signer")).toThrow(
      IntakeEsignError
    );

    const signed = service.markSigned(TENANT_A_ADMIN, env.envelopeId, "signer_1");
    expect(signed.state).toBe("signed");
    expect(signed.signedAtMs).toBe(1_760_000_500_000);
    expect(signed.auditTrail).toHaveLength(2);

    expect(() => service.voidEnvelope(TENANT_A_ADMIN, env.envelopeId, "too late")).toThrow(IntakeEsignError);
  });

  test("voids queued envelopes, clears outbox buffer, and keeps audit trail immutable", () => {
    const service = new IntakeEsignService({
      nowMs: () => 1_760_000_600_000,
      initialHealth: "down",
    });

    const queued = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload());
    const voided = service.voidEnvelope(TENANT_A_ADMIN, queued.envelopeId, "duplicate intake submission");

    expect(voided.state).toBe("voided");
    expect(voided.outbox).toBeUndefined();
    expect(voided.auditTrail).toHaveLength(2);
    expect(voided.auditTrail[1]?.action).toBe("envelope.voided");
    expect(Object.isFrozen(voided.auditTrail)).toBe(true);

    service.setR33Health(TENANT_A_ADMIN, "healthy");
    const drain = service.drainOutbox(TENANT_A_ADMIN, { force: true });
    expect(drain.attempted).toBe(0);
  });

  test("enforces tenant isolation and ReBAC role permissions", () => {
    const service = new IntakeEsignService({ nowMs: () => 1_760_000_700_000 });
    const envA = service.ingestIntakeWebhook(TENANT_A_ADMIN, makeWebhookPayload());

    expect(() => service.getEnvelope(TENANT_B_ADMIN, envA.envelopeId)).toThrow(IntakeEsignError);
    expect(service.listEnvelopes(TENANT_B_ADMIN)).toEqual([]);

    expect(service.getEnvelope(TENANT_A_VIEWER, envA.envelopeId).envelopeId).toBe(envA.envelopeId);
    expect(() => service.ingestIntakeWebhook(TENANT_A_VIEWER, makeWebhookPayload())).toThrow(
      IntakeEsignError
    );
    expect(() => service.setR33Health(TENANT_A_VIEWER, "down")).toThrow(IntakeEsignError);
  });

  test("verifies cryptographic payload seals and detects tampered fields", () => {
    const service = new IntakeEsignService({ nowMs: () => 1_760_000_800_000 });
    const original = makeWebhookPayload("HIPAA", { consent: true, dob: "1990-01-01" });
    const env = service.ingestIntakeWebhook(TENANT_A_ADMIN, original);

    const validResult = service.verifyPayloadSeal(TENANT_A_VIEWER, env.envelopeId, original);
    expect(validResult.valid).toBe(true);

    const tampered = makeWebhookPayload("HIPAA", { consent: false, dob: "1990-01-01" });
    const invalidResult = service.verifyPayloadSeal(TENANT_A_VIEWER, env.envelopeId, tampered);
    expect(invalidResult.valid).toBe(false);
    expect(invalidResult.actualSeal).not.toBe(invalidResult.expectedSeal);
  });
});
