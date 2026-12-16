import { describe, expect, test } from "vitest";
import {
  ALLOWED_OPENMLS_CIPHERSUITES,
  ConsentFormDispatchRequestSchema,
  F07_CONTRACT_VERSION,
  OpenMlsDowngradeError,
  ZeroPiiViolationError,
  assertValidOpenMlsContext,
  assertZeroPiiTrigger,
  canonicalJsonStringify,
  computeAuditChecksum,
  computeExponentialJitterDelayMs,
  deriveZeroPiiConsentToken,
  detectPiiKinds,
  sha256Hex,
} from "../../../../../../../../core/hipaa-gdpr/hipaa_gdpr_zero_pii_consent_forms_schema";

describe("R22-F07 schema, pure-TS SHA-256, OpenMLS guard, and Zero-PII enforcement", () => {
  test("computes exact FIPS 180-4 SHA-256 digests without relying on mocked node:crypto", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("canonicalJsonStringify is deterministic regardless of key insertion order", () => {
    const a = canonicalJsonStringify({ z: 1, a: { d: 4, b: 2 }, arr: [3, 2, 1] });
    const b = canonicalJsonStringify({ arr: [3, 2, 1], a: { b: 2, d: 4 }, z: 1 });
    expect(a).toBe(b);
  });

  test("validates version 2.0.0 schema and rejects mismatched schema versions or non-HTTPS webhooks", () => {
    const valid = ConsentFormDispatchRequestSchema.safeParse({
      schemaVersion: F07_CONTRACT_VERSION,
      formId: "consent_hipaa_intake_v2",
      regime: "HIPAA_AND_GDPR",
      triggers: [
        {
          triggerId: "trig_01",
          subjectPseudonym: "subj_pseudo_9911",
          consentPurpose: "clinical_trial_anonymized_intake",
          granted: true,
          jurisdiction: "US-CA",
          targetId: "webhook_ehr_01",
          webhookUrl: "https://ehr.meridian.example/hooks/consent",
        },
      ],
    });
    expect(valid.success).toBe(true);

    const badVersion = ConsentFormDispatchRequestSchema.safeParse({
      schemaVersion: "1.0.0",
      formId: "consent_hipaa_intake_v2",
      regime: "HIPAA",
      triggers: [
        {
          triggerId: "trig_01",
          subjectPseudonym: "subj_pseudo_9911",
          consentPurpose: "intake",
          granted: true,
          jurisdiction: "US",
          targetId: "webhook_01",
        },
      ],
    });
    expect(badVersion.success).toBe(false);

    const insecureUrl = ConsentFormDispatchRequestSchema.safeParse({
      schemaVersion: F07_CONTRACT_VERSION,
      formId: "consent_hipaa_intake_v2",
      regime: "GDPR",
      triggers: [
        {
          triggerId: "trig_02",
          subjectPseudonym: "subj_pseudo_9912",
          consentPurpose: "analytics_opt_in",
          granted: true,
          jurisdiction: "EU-DE",
          targetId: "webhook_02",
          webhookUrl: "http://insecure.example/hook",
        },
      ],
    });
    expect(insecureUrl.success).toBe(false);
  });

  test("detects raw PII (email, SSN, phone, IPv4) and throws ZeroPiiViolationError", () => {
    expect(detectPiiKinds("contact jane.doe@hospital.org or 123-45-6789")).toEqual(["email", "ssn"]);
    expect(detectPiiKinds("call 555-867-5309 from 192.168.1.42")).toEqual(["phone", "ipv4"]);
    expect(detectPiiKinds("clinical_trial_cohort_b")).toHaveLength(0);

    expect(() =>
      assertZeroPiiTrigger({
        triggerId: "trig_pii",
        subjectPseudonym: "subj_001",
        consentPurpose: "patient_intake",
        granted: true,
        jurisdiction: "US",
        targetId: "ehr_target",
        metadata: { notes: "alice@clinic.example" },
      })
    ).toThrow(ZeroPiiViolationError);
  });

  test("derives deterministic Zero-PII consent tokens isolated by tenant and regime", () => {
    const tokA = deriveZeroPiiConsentToken({
      tenantId: "tenant_alpha",
      formId: "form_01",
      subjectPseudonym: "subj_88",
      regime: "HIPAA",
    });
    const tokB = deriveZeroPiiConsentToken({
      tenantId: "tenant_beta",
      formId: "form_01",
      subjectPseudonym: "subj_88",
      regime: "HIPAA",
    });
    expect(tokA).toMatch(/^consent_tok_[a-f0-9]{24}$/);
    expect(tokA).not.toBe(tokB);
  });

  test("enforces OpenMLS ciphersuite allowlist and rejects downgraded suites", () => {
    for (const suite of ALLOWED_OPENMLS_CIPHERSUITES) {
      expect(() =>
        assertValidOpenMlsContext({
          groupId: "grp_hipaa_01",
          epoch: 4,
          ciphersuite: suite,
          keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
        })
      ).not.toThrow();
    }

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_hipaa_01",
        epoch: 4,
        ciphersuite: "MLS_128_LEGACY_RC4_MD5",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);
  });

  test("computes bounded deterministic exponential jitter backoff and audit checksums", () => {
    const d0 = computeExponentialJitterDelayMs({
      attempt: 0,
      seedKey: "seed_1",
      baseDelayMs: 10,
      maxDelayMs: 200,
    });
    const d1 = computeExponentialJitterDelayMs({
      attempt: 1,
      seedKey: "seed_1",
      baseDelayMs: 10,
      maxDelayMs: 200,
    });
    const d5 = computeExponentialJitterDelayMs({
      attempt: 5,
      seedKey: "seed_1",
      baseDelayMs: 10,
      maxDelayMs: 200,
    });
    expect(d0).toBeGreaterThanOrEqual(5);
    expect(d0).toBeLessThanOrEqual(10);
    expect(d1).toBeGreaterThanOrEqual(10);
    expect(d1).toBeLessThanOrEqual(20);
    expect(d5).toBeLessThanOrEqual(200);

    const c1 = computeAuditChecksum({
      id: "rec_1",
      tenant_id: "t1",
      idempotency_key: "key_1",
      status: "COMPLETED",
      payload_json: '{"ok":true}',
    });
    const c2 = computeAuditChecksum({
      id: "rec_1",
      tenant_id: "t1",
      idempotency_key: "key_1",
      status: "FAILED",
      payload_json: '{"ok":true}',
    });
    expect(c1).toMatch(/^[a-f0-9]{64}$/);
    expect(c1).not.toBe(c2);
  });
});
