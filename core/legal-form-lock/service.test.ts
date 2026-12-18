import { describe, expect, test } from "vitest";
import { LegalFormLockError, LegalFormLockService, computeCanonicalFnv1aHash } from "./index";
import type { FormFieldDefinition } from "./index";

const BASE_FIELDS: readonly FormFieldDefinition[] = [
  {
    key: "consent_gdpr",
    label: "GDPR Processing Consent",
    fieldType: "boolean",
    required: true,
    legalClauseRef: "EU-GDPR-ART-6",
  },
  {
    key: "signer_signature",
    label: "Authorized Signatory",
    fieldType: "signature",
    required: true,
    legalClauseRef: "ESIGN-2026-SEC-4",
  },
];

function createClock(): () => string {
  let tick = 0;
  return () => {
    tick += 1;
    return `2026-12-18T10:00:${String(tick).padStart(2, "0")}.000Z`;
  };
}

function createLockedForm(service: LegalFormLockService, tenantId: string, formId: string) {
  service.createForm({
    tenantId,
    formId,
    title: "Regulated Onboarding Disclosure",
    fields: BASE_FIELDS,
    actorId: "author-1",
    actorRole: "form_author",
  });
  service.submitForReview({
    tenantId,
    formId,
    actorId: "author-1",
    actorRole: "form_author",
  });
  service.approveStep({
    tenantId,
    formId,
    stepRole: "compliance",
    actorId: "comp-1",
    actorRole: "compliance",
    comment: "Compliance clauses verified",
  });
  service.approveStep({
    tenantId,
    formId,
    stepRole: "legal",
    actorId: "legal-1",
    actorRole: "legal",
    comment: "Legal counsel approved",
  });
  return service.approveStep({
    tenantId,
    formId,
    stepRole: "security",
    actorId: "sec-1",
    actorRole: "security",
    comment: "Security posture validated",
  });
}

describe("LegalFormLockService (R22-F68)", () => {
  test("completes draft -> in_review -> locked sequential workflow with deterministic FNV-1a hash and R03 webhooks", () => {
    const serviceA = new LegalFormLockService(createClock());
    const serviceB = new LegalFormLockService(createClock());

    const lockedA = createLockedForm(serviceA, "tenant-alpha", "form-kyc-001");
    const lockedB = createLockedForm(serviceB, "tenant-alpha", "form-kyc-001");

    expect(lockedA.form.status).toBe("locked");
    expect(lockedA.form.currentVersionNumber).toBe(1);
    expect(lockedA.form.currentVersionHash).toMatch(/^fnv1a-[0-9a-f]{16}$/);
    expect(lockedA.form.currentVersionHash).toBe(lockedB.form.currentVersionHash);
    expect(lockedA.form.versions).toHaveLength(1);
    expect(lockedA.form.versions[0]?.parentVersionHash).toBeNull();
    expect(lockedA.emittedWebhooks.map((event) => event.eventType)).toEqual([
      "legal_form.step_approved",
      "legal_form.locked",
    ]);
    expect(lockedA.emittedWebhooks[1]?.specVersion).toBe("R03");
    expect(lockedA.emittedWebhooks[1]?.featureCode).toBe("R22-F68");
  });

  test("computes deterministic canonical FNV-1a hash independent of object key order", () => {
    const hashOne = computeCanonicalFnv1aHash({
      b: 2,
      a: "clause-1",
      nested: { z: true, m: "ok" },
    });
    const hashTwo = computeCanonicalFnv1aHash({
      nested: { m: "ok", z: true },
      a: "clause-1",
      b: 2,
    });
    expect(hashOne).toBe(hashTwo);
    expect(hashOne).toMatch(/^fnv1a-[0-9a-f]{16}$/);
  });

  test("enforces sequential signoff order (409) and R22 role authorization (403)", () => {
    const service = new LegalFormLockService(createClock());
    service.createForm({
      tenantId: "tenant-alpha",
      formId: "form-seq-01",
      title: "HIPAA Release",
      fields: BASE_FIELDS,
      actorId: "author-1",
      actorRole: "form_author",
    });
    service.submitForReview({
      tenantId: "tenant-alpha",
      formId: "form-seq-01",
      actorId: "author-1",
      actorRole: "form_author",
    });

    let outOfOrderError: unknown;
    try {
      service.approveStep({
        tenantId: "tenant-alpha",
        formId: "form-seq-01",
        stepRole: "legal",
        actorId: "legal-1",
        actorRole: "legal",
      });
    } catch (error) {
      outOfOrderError = error;
    }
    expect(outOfOrderError).toBeInstanceOf(LegalFormLockError);
    if (outOfOrderError instanceof LegalFormLockError) {
      expect(outOfOrderError.code).toBe("OUT_OF_ORDER_SIGNOFF");
      expect(outOfOrderError.statusCode).toBe(409);
    }

    let wrongRoleError: unknown;
    try {
      service.approveStep({
        tenantId: "tenant-alpha",
        formId: "form-seq-01",
        stepRole: "compliance",
        actorId: "author-1",
        actorRole: "form_author",
      });
    } catch (error) {
      wrongRoleError = error;
    }
    expect(wrongRoleError).toBeInstanceOf(LegalFormLockError);
    if (wrongRoleError instanceof LegalFormLockError) {
      expect(wrongRoleError.code).toBe("UNAUTHORIZED_ROLE");
      expect(wrongRoleError.statusCode).toBe(403);
    }
  });

  test("rejects rogue live edits on locked forms with 409 Conflict and records immutable audit + R03 webhook", () => {
    const service = new LegalFormLockService(createClock());
    const locked = createLockedForm(service, "tenant-alpha", "form-locked-01");
    const originalHash = locked.form.currentVersionHash;

    let caughtError: unknown;
    try {
      service.editForm({
        tenantId: "tenant-alpha",
        formId: "form-locked-01",
        title: "Tampered Live Title",
        actorId: "rogue-user",
        actorRole: "form_author",
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(LegalFormLockError);
    if (caughtError instanceof LegalFormLockError) {
      expect(caughtError.code).toBe("FORM_LOCKED_CONFLICT");
      expect(caughtError.statusCode).toBe(409);
      expect(caughtError.emittedWebhook?.eventType).toBe("legal_form.edit_rejected_locked");
    }

    const fetched = service.getForm("tenant-alpha", "form-locked-01");
    expect(fetched.title).toBe("Regulated Onboarding Disclosure");
    expect(fetched.currentVersionHash).toBe(originalHash);
    expect(fetched.auditTrail[fetched.auditTrail.length - 1]?.action).toBe("ROGUE_EDIT_REJECTED");
  });

  test("allows audited hotfix fast-track only for hotfix_approver and chains parentVersionHash", () => {
    const service = new LegalFormLockService(createClock());
    const locked = createLockedForm(service, "tenant-alpha", "form-hotfix-01");
    const v1Hash = locked.form.currentVersionHash;

    let unauthorizedError: unknown;
    try {
      service.applyHotfix({
        tenantId: "tenant-alpha",
        formId: "form-hotfix-01",
        fields: BASE_FIELDS,
        incidentId: "INC-9001",
        justification: "Urgent statutory wording update",
        actorId: "legal-1",
        actorRole: "legal",
      });
    } catch (error) {
      unauthorizedError = error;
    }
    expect(unauthorizedError).toBeInstanceOf(LegalFormLockError);
    if (unauthorizedError instanceof LegalFormLockError) {
      expect(unauthorizedError.statusCode).toBe(403);
    }

    const updatedFields: readonly FormFieldDefinition[] = [
      ...BASE_FIELDS,
      {
        key: "statutory_addendum",
        label: "Emergency Statutory Addendum",
        fieldType: "text",
        required: true,
        legalClauseRef: "REG-HOTFIX-2026",
      },
    ];
    const hotfixed = service.applyHotfix({
      tenantId: "tenant-alpha",
      formId: "form-hotfix-01",
      fields: updatedFields,
      incidentId: "INC-9001",
      justification: "Urgent statutory wording update",
      actorId: "hotfix-lead-1",
      actorRole: "hotfix_approver",
    });

    expect(hotfixed.form.status).toBe("locked");
    expect(hotfixed.form.currentVersionNumber).toBe(2);
    expect(hotfixed.form.versions).toHaveLength(2);
    expect(hotfixed.form.versions[1]?.parentVersionHash).toBe(v1Hash);
    expect(hotfixed.form.versions[1]?.versionHash).not.toBe(v1Hash);
    expect(hotfixed.form.versions[1]?.hotfix?.incidentId).toBe("INC-9001");
    expect(hotfixed.emittedWebhooks[0]?.eventType).toBe("legal_form.hotfix_applied");
  });

  test("enforces cross-tenant isolation (403), supports step rejection to draft, and maintains chained audit hashes", () => {
    const service = new LegalFormLockService(createClock());
    service.createForm({
      tenantId: "tenant-alpha",
      formId: "form-tenant-01",
      title: "Tenant Alpha Exclusive Form",
      fields: BASE_FIELDS,
      actorId: "author-1",
      actorRole: "form_author",
    });
    service.submitForReview({
      tenantId: "tenant-alpha",
      formId: "form-tenant-01",
      actorId: "author-1",
      actorRole: "form_author",
    });

    const rejected = service.rejectStep({
      tenantId: "tenant-alpha",
      formId: "form-tenant-01",
      stepRole: "compliance",
      actorId: "comp-1",
      actorRole: "compliance",
      reason: "Missing retention period clause",
    });
    expect(rejected.form.status).toBe("draft");
    expect(rejected.emittedWebhooks[0]?.eventType).toBe("legal_form.step_rejected");

    const trail = rejected.form.auditTrail;
    expect(trail).toHaveLength(3);
    expect(trail[0]?.previousEntryHash).toBeNull();
    expect(trail[1]?.previousEntryHash).toBe(trail[0]?.entryHash);
    expect(trail[2]?.previousEntryHash).toBe(trail[1]?.entryHash);

    let crossTenantError: unknown;
    try {
      service.getForm("tenant-beta", "form-tenant-01");
    } catch (error) {
      crossTenantError = error;
    }
    expect(crossTenantError).toBeInstanceOf(LegalFormLockError);
    if (crossTenantError instanceof LegalFormLockError) {
      expect(crossTenantError.code).toBe("CROSS_TENANT_FORBIDDEN");
      expect(crossTenantError.statusCode).toBe(403);
    }
  });
});
