import { describe, expect, test } from "vitest";
import {
  type ActorContext,
  OCR_CONFIDENCE_THRESHOLD,
  OcrPrefillError,
  computeFnv1aDigest,
  createOcrPrefillService,
} from "./index";

function toBase64(text: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let i = 0; i < text.length; i += 3) {
    const b1 = text.charCodeAt(i);
    const hasB2 = i + 1 < text.length;
    const hasB3 = i + 2 < text.length;
    const b2 = hasB2 ? text.charCodeAt(i + 1) : 0;
    const b3 = hasB3 ? text.charCodeAt(i + 2) : 0;

    output += alphabet.charAt(b1 >> 2);
    output += alphabet.charAt(((b1 & 3) << 4) | (b2 >> 4));
    output += hasB2 ? alphabet.charAt(((b2 & 15) << 2) | (b3 >> 6)) : "=";
    output += hasB3 ? alphabet.charAt(b3 & 63) : "=";
  }
  return output;
}

const TENANT_A_EDITOR: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-alice",
  roles: ["editor"],
};

const TENANT_B_ADMIN: ActorContext = {
  tenantId: "tenant-beta",
  actorId: "user-bob",
  roles: ["admin"],
};

const TENANT_A_VIEWER: ActorContext = {
  tenantId: "tenant-alpha",
  actorId: "user-carol",
  roles: ["viewer"],
};

describe("OcrPrefillService (R22-F47)", () => {
  test("extracts and hydrates sharp id_card fields without verification flags", () => {
    const service = createOcrPrefillService();
    const rawDoc = [
      "Full Name: Priya Sharma",
      "Date of Birth: 1992-08-14",
      "ID Number: DL-884210",
      "Expiration Date: 2030-08-14",
      "Address: 420 MG Road, Bengaluru",
    ].join("\n");

    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "onboarding-form-1",
      template: "id_card",
      fileName: "driver-license.png",
      mimeType: "image/png",
      documentBase64: toBase64(rawDoc),
      blurScore: 0.02,
    });

    expect(record.scanQuality).toBe("sharp");
    expect(record.confidenceThreshold).toBe(OCR_CONFIDENCE_THRESHOLD);
    expect(record.hydratedFormValues).toEqual({
      applicant_full_name: "Priya Sharma",
      applicant_dob: "1992-08-14",
      government_id_number: "DL-884210",
      id_expiration_date: "2030-08-14",
      residential_address: "420 MG Road, Bengaluru",
    });
    expect(record.fieldsRequiringVerification).toEqual([]);
    expect(
      record.extractedFields.every((field) => field.confidence >= 0.95 && !field.requiresUserVerification)
    ).toBe(true);
  });

  test("flags insurance_card fields below 0.95 confidence with requiresUserVerification", () => {
    const service = createOcrPrefillService();
    const rawDoc = [
      "Member Name: Rohan Mehta",
      "Member ID: INS-99201",
      "Group Number: GRP-440",
      "Plan Name: Gold PPO",
      "Payer ID: 60054",
    ].join("\n");

    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "intake-form-2",
      template: "insurance_card",
      fileName: "insurance-front.jpg",
      mimeType: "image/jpeg",
      documentBase64: toBase64(rawDoc),
      fieldConfidences: {
        member_id: 0.91,
        group_number: 0.84,
      },
    });

    const memberIdField = record.extractedFields.find((f) => f.templateField === "member_id");
    const groupField = record.extractedFields.find((f) => f.templateField === "group_number");
    const planField = record.extractedFields.find((f) => f.templateField === "plan_name");

    expect(memberIdField?.requiresUserVerification).toBe(true);
    expect(memberIdField?.verificationReason).toBe("low_confidence");
    expect(groupField?.requiresUserVerification).toBe(true);
    expect(planField?.requiresUserVerification).toBe(false);
    expect(record.fieldsRequiringVerification).toEqual(["insurance_member_id", "insurance_group_number"]);
  });

  test("extracts w9_form fields and honors custom form fieldMappings", () => {
    const service = createOcrPrefillService();
    const rawDoc = [
      "Legal Name: Acme Logistics LLC",
      "Business Name: Acme Freight",
      "Tax Classification: LLC - S Corp",
      "TIN: 12-3456789",
      "Address: 100 Market St, Austin, TX",
    ].join("\n");

    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "vendor-w9-form",
      template: "w9_form",
      fileName: "w9-2026.pdf",
      mimeType: "application/pdf",
      documentBase64: toBase64(rawDoc),
      fieldMappings: {
        legal_name: "vendor_legal_entity",
        tin_or_ssn: "vendor_ein_field",
      },
    });

    expect(record.hydratedFormValues["vendor_legal_entity"]).toBe("Acme Logistics LLC");
    expect(record.hydratedFormValues["vendor_ein_field"]).toBe("12-3456789");
    expect(record.hydratedFormValues["taxpayer_business_name"]).toBe("Acme Freight");
  });

  test("marks all fields on blurry scans with requiresUserVerification and blurry_scan reason", () => {
    const service = createOcrPrefillService();
    const rawDoc = [
      "Full Name: Arjun Nair",
      "Date of Birth: 1988-03-21",
      "ID Number: ID-55412",
      "Expiration Date: 2029-03-21",
      "Address: 15 Park Street, Kolkata",
    ].join("\n");

    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "kyc-form-9",
      template: "id_card",
      fileName: "blurry-id.jpg",
      mimeType: "image/jpeg",
      documentBase64: toBase64(rawDoc),
      isBlurry: true,
      blurScore: 0.72,
    });

    expect(record.scanQuality).toBe("blurry");
    expect(record.fieldsRequiringVerification).toHaveLength(5);
    expect(
      record.extractedFields.every(
        (field) => field.requiresUserVerification && field.verificationReason === "blurry_scan"
      )
    ).toBe(true);
  });

  test("enforces ephemeral scan wipe and produces a verifiable pure-TS FNV-1a receipt", () => {
    const service = createOcrPrefillService();
    const rawPayload = toBase64("Legal Name: Sunrise Studio\nTIN: 98-7654321");

    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "tax-form-1",
      template: "w9_form",
      fileName: "w9.png",
      mimeType: "image/png",
      documentBase64: rawPayload,
    });

    expect(record.wipeReceipt.algorithm).toBe("fnv1a-32");
    expect(record.wipeReceipt.verified).toBe(true);
    expect(record.wipeReceipt.bytesDiscarded).toBeGreaterThan(0);
    expect(record.wipeReceipt.documentDigest).toBe(computeFnv1aDigest(rawPayload));
    expect(JSON.stringify(record)).not.toContain(rawPayload);
  });

  test("enforces tenant isolation via ReBAC across read, list, verify, and delete", () => {
    const service = createOcrPrefillService();
    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "shared-form-id",
      template: "id_card",
      fileName: "id.png",
      mimeType: "image/png",
      documentBase64: toBase64("Full Name: Neha Verma"),
    });

    expect(service.listPrefillRecords(TENANT_B_ADMIN)).toEqual([]);
    expect(() => service.getPrefillRecord(TENANT_B_ADMIN, record.prefillId)).toThrow(OcrPrefillError);
    expect(() =>
      service.verifyPrefillFields(TENANT_B_ADMIN, {
        prefillId: record.prefillId,
        confirmedFields: ["applicant_full_name"],
      })
    ).toThrow(OcrPrefillError);
    expect(() => service.deletePrefillRecord(TENANT_B_ADMIN, record.prefillId)).toThrow(OcrPrefillError);

    expect(service.listPrefillRecords(TENANT_A_VIEWER)).toHaveLength(1);
    expect(() =>
      service.processDocumentUpload(TENANT_A_VIEWER, {
        formId: "blocked-form",
        template: "id_card",
        fileName: "id.png",
        mimeType: "image/png",
        documentBase64: toBase64("Full Name: Viewer Blocked"),
      })
    ).toThrow(OcrPrefillError);
  });

  test("clears verification flags and applies user corrections via verifyPrefillFields", () => {
    const service = createOcrPrefillService();
    const record = service.processDocumentUpload(TENANT_A_EDITOR, {
      formId: "verify-form-1",
      template: "insurance_card",
      fileName: "card.png",
      mimeType: "image/png",
      documentBase64: toBase64(
        "Member Name: Kabir Das\nMember ID: INS-0001\nGroup Number: G1\nPlan Name: Silver\nPayer ID: 12345"
      ),
      fieldConfidences: {
        member_id: 0.78,
      },
    });

    expect(record.fieldsRequiringVerification).toContain("insurance_member_id");

    const verified = service.verifyPrefillFields(TENANT_A_EDITOR, {
      prefillId: record.prefillId,
      confirmedFields: ["insurance_member_id"],
      corrections: {
        insurance_member_id: "INS-0009",
      },
    });

    expect(verified.hydratedFormValues["insurance_member_id"]).toBe("INS-0009");
    expect(verified.fieldsRequiringVerification).not.toContain("insurance_member_id");
    expect(verified.verifiedBy).toBe(TENANT_A_EDITOR.actorId);
    expect(verified.verifiedAt).toBeDefined();
  });
});
