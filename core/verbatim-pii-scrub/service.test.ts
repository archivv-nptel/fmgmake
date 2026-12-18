import { describe, expect, test } from "vitest";
import { PiiScrubError, createVerbatimPiiScrubService, fnv1aHex, isValidIpv4, isValidLuhn } from "./index";

describe("VerbatimPiiScrubService (R22-F55)", () => {
  test("scrubs email, phone, SSN, Luhn credit card, IPv4, and MRN with deterministic R08 tokens", () => {
    const service = createVerbatimPiiScrubService();
    const verbatim = [
      "Contact jane.doe@example.com or (415) 555-0199.",
      "SSN 123-45-6789, Card 4532-0151-1283-0366, IP 192.168.1.42, MRN-984321.",
    ].join(" ");

    const result = service.scrubVerbatim({
      tenantId: "tenant-alpha",
      verbatim,
      sourceId: "survey-101",
    });

    expect(result.redactions).toHaveLength(6);
    expect(result.scrubbedText).not.toContain("jane.doe@example.com");
    expect(result.scrubbedText).not.toContain("(415) 555-0199");
    expect(result.scrubbedText).not.toContain("123-45-6789");
    expect(result.scrubbedText).not.toContain("4532-0151-1283-0366");
    expect(result.scrubbedText).not.toContain("192.168.1.42");
    expect(result.scrubbedText).not.toContain("MRN-984321");

    const expectedEmailHash = fnv1aHex("tenant-alpha:EMAIL:jane.doe@example.com");
    expect(result.scrubbedText).toContain(`[[PII:EMAIL:${expectedEmailHash}]]`);
    expect(result.auditRecord.status).toBe("SCRUBBED");
    expect(result.auditRecord.complianceFrameworks).toEqual(["GDPR", "HIPAA", "PCI_DSS"]);
  });

  test("uses Luhn validation to avoid over-redacting 16-digit order IDs and invalid IPs", () => {
    const service = createVerbatimPiiScrubService();
    const orderId = "4532-0151-1283-0367";
    const invalidIp = "999.168.1.1";

    expect(isValidLuhn(orderId)).toBe(false);
    expect(isValidLuhn("4532-0151-1283-0366")).toBe(true);
    expect(isValidIpv4(invalidIp)).toBe(false);
    expect(isValidIpv4("10.0.0.254")).toBe(true);

    const result = service.scrubVerbatim({
      tenantId: "tenant-alpha",
      verbatim: `Order ${orderId} shipped via gateway ${invalidIp} with no PII.`,
    });

    expect(result.redactions).toHaveLength(0);
    expect(result.scrubbedText).toContain(orderId);
    expect(result.scrubbedText).toContain(invalidIp);
    expect(result.auditRecord.status).toBe("CLEAN");
  });

  test("redacts optional R38 NER entity spans and filters below confidence threshold", () => {
    const service = createVerbatimPiiScrubService();
    const verbatim = "Patient Priya Sharma visited Apollo Clinic in Ludhiana.";
    const personStart = verbatim.indexOf("Priya Sharma");
    const orgStart = verbatim.indexOf("Apollo Clinic");
    const locStart = verbatim.indexOf("Ludhiana");

    const result = service.scrubVerbatim({
      tenantId: "tenant-med",
      verbatim,
      minNerConfidence: 0.75,
      nerSpans: [
        {
          start: personStart,
          end: personStart + "Priya Sharma".length,
          type: "PERSON",
          confidence: 0.96,
        },
        {
          start: orgStart,
          end: orgStart + "Apollo Clinic".length,
          type: "MEDICAL_ENTITY",
          confidence: 0.88,
        },
        {
          start: locStart,
          end: locStart + "Ludhiana".length,
          type: "LOCATION",
          confidence: 0.4,
        },
      ],
    });

    expect(result.redactions).toHaveLength(2);
    expect(result.auditRecord.nerSpansApplied).toBe(2);
    expect(result.scrubbedText).not.toContain("Priya Sharma");
    expect(result.scrubbedText).not.toContain("Apollo Clinic");
    expect(result.scrubbedText).toContain("Ludhiana");
    expect(result.auditRecord.complianceFrameworks).toEqual(["GDPR", "HIPAA"]);
  });

  test("produces deterministic tokens within a tenant and distinct tokens across tenants", () => {
    const service = createVerbatimPiiScrubService();
    const verbatim = "Reply to alice@corp.io and cc alice@corp.io.";

    const alpha = service.scrubVerbatim({
      tenantId: "tenant-a",
      verbatim,
    });
    const beta = service.scrubVerbatim({
      tenantId: "tenant-b",
      verbatim,
    });

    const alphaToken0 = alpha.redactions[0]?.token;
    const alphaToken1 = alpha.redactions[1]?.token;
    const betaToken0 = beta.redactions[0]?.token;

    expect(alphaToken0).toBeDefined();
    expect(alphaToken0).toBe(alphaToken1);
    expect(alphaToken0).not.toBe(betaToken0);
  });

  test("supports reversible R08 vault detokenization for authorized admins and records audit event", () => {
    const service = createVerbatimPiiScrubService();
    const original = "Escalate MRN: A992817 for bob@health.org urgently.";

    const scrubbed = service.scrubVerbatim({
      tenantId: "tenant-health",
      verbatim: original,
      sourceId: "ticket-42",
    });

    const restored = service.detokenizeVerbatim({
      tenantId: "tenant-health",
      scrubbedText: scrubbed.scrubbedText,
      actorId: "admin-01",
      actorRole: "ADMIN",
      reason: "Over-redaction review requested by patient advocate",
      auditId: scrubbed.auditRecord.auditId,
    });

    expect(restored.restoredText).toBe(original);
    expect(restored.restoredCount).toBe(2);
    expect(restored.unresolvedTokens).toEqual([]);
    expect(restored.auditRecord?.detokenizationEvents).toHaveLength(1);
    expect(restored.auditRecord?.detokenizationEvents[0]?.actorId).toBe("admin-01");
  });

  test("blocks unauthorized non-admin detokenization with 403", () => {
    const service = createVerbatimPiiScrubService();
    const scrubbed = service.scrubVerbatim({
      tenantId: "tenant-sec",
      verbatim: "Email ops@sec.io immediately.",
    });

    let caughtError: unknown = null;
    try {
      service.detokenizeVerbatim({
        tenantId: "tenant-sec",
        scrubbedText: scrubbed.scrubbedText,
        actorId: "analyst-7",
        actorRole: "ANALYST",
        reason: "Trying to view raw email",
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(PiiScrubError);
    if (caughtError instanceof PiiScrubError) {
      expect(caughtError.code).toBe("UNAUTHORIZED_ROLE");
      expect(caughtError.statusCode).toBe(403);
    }
  });

  test("enforces tenant isolation on getAuditRecord and detokenizeVerbatim", () => {
    const service = createVerbatimPiiScrubService();
    const scrubbed = service.scrubVerbatim({
      tenantId: "tenant-one",
      verbatim: "Patient SSN 123-45-6789.",
    });

    expect(() => service.getAuditRecord("tenant-two", scrubbed.auditRecord.auditId)).toThrow(PiiScrubError);

    let crossTenantTokenError: unknown = null;
    try {
      service.detokenizeVerbatim({
        tenantId: "tenant-two",
        scrubbedText: scrubbed.scrubbedText,
        actorId: "admin-two",
        actorRole: "ADMIN",
        reason: "Cross-tenant probe",
      });
    } catch (error) {
      crossTenantTokenError = error;
    }

    expect(crossTenantTokenError).toBeInstanceOf(PiiScrubError);
    if (crossTenantTokenError instanceof PiiScrubError) {
      expect(crossTenantTokenError.code).toBe("FORBIDDEN_CROSS_TENANT");
      expect(crossTenantTokenError.statusCode).toBe(403);
    }
  });

  test("lists and filters compliance audit records per tenant", () => {
    const service = createVerbatimPiiScrubService();

    service.scrubVerbatim({
      tenantId: "tenant-list",
      verbatim: "Reach me at dev@example.org",
      sourceId: "gdpr-only",
    });
    service.scrubVerbatim({
      tenantId: "tenant-list",
      verbatim: "Card 4532-0151-1283-0366 charged twice",
      sourceId: "pci-case",
    });
    service.scrubVerbatim({
      tenantId: "tenant-other",
      verbatim: "Card 4532-0151-1283-0366 on other tenant",
      sourceId: "other-case",
    });

    const allTenantRecords = service.listAuditRecords("tenant-list");
    expect(allTenantRecords).toHaveLength(2);

    const pciRecords = service.listAuditRecords("tenant-list", {
      framework: "PCI_DSS",
    });
    expect(pciRecords).toHaveLength(1);
    expect(pciRecords[0]?.sourceId).toBe("pci-case");
  });
});
