import { describe, expect, test } from "vitest";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/ocr-document-upload-auto-prefill";

function encodeBase64(text: string): string {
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

function actorHeaders(tenantId: string, actorId: string, roles: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  };
}

interface RecordResponseBody {
  readonly record: {
    readonly prefillId: string;
    readonly scanQuality: string;
    readonly hydratedFormValues: Readonly<Record<string, string>>;
    readonly fieldsRequiringVerification: readonly string[];
    readonly wipeReceipt: {
      readonly algorithm: string;
      readonly verified: boolean;
      readonly documentDigest: string;
    };
  };
}

interface ListResponseBody {
  readonly records: readonly { readonly prefillId: string }[];
}

function isRecordResponseBody(value: unknown): value is RecordResponseBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "record" in value &&
    typeof value.record === "object" &&
    value.record !== null &&
    "prefillId" in value.record
  );
}

function isListResponseBody(value: unknown): value is ListResponseBody {
  return typeof value === "object" && value !== null && "records" in value && Array.isArray(value.records);
}

describe("ocr-document-upload-auto-prefill API route", () => {
  test("POST uploads an id_card document and returns hydrated fields with a verified FNV-1a wipe receipt", async () => {
    const base64Payload = encodeBase64(
      [
        "Full Name: Ananya Kapoor",
        "Date of Birth: 1995-04-12",
        "ID Number: DL-778899",
        "Expiration Date: 2031-04-12",
        "Address: 22 Brigade Road, Bengaluru",
      ].join("\n")
    );

    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-route-1", "actor-1", "editor"),
        body: JSON.stringify({
          formId: "form-id-101",
          template: "id_card",
          fileName: "id-front.png",
          mimeType: "image/png",
          documentBase64: base64Payload,
        }),
      })
    );

    expect(response.status).toBe(201);
    const json: unknown = await response.json();
    expect(isRecordResponseBody(json)).toBe(true);
    if (!isRecordResponseBody(json)) {
      return;
    }

    expect(json.record.hydratedFormValues["applicant_full_name"]).toBe("Ananya Kapoor");
    expect(json.record.fieldsRequiringVerification).toEqual([]);
    expect(json.record.wipeReceipt.algorithm).toBe("fnv1a-32");
    expect(json.record.wipeReceipt.verified).toBe(true);
    expect(JSON.stringify(json)).not.toContain(base64Payload);
  });

  test("POST flags fields below 0.95 confidence and blurry scans for user verification", async () => {
    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-route-1", "actor-1", "editor"),
        body: JSON.stringify({
          formId: "form-ins-202",
          template: "insurance_card",
          fileName: "blurry-insurance.jpg",
          mimeType: "image/jpeg",
          documentBase64: encodeBase64(
            "Member Name: Vikram Rao\nMember ID: MEM-4411\nGroup Number: GRP-10\nPlan Name: Platinum\nPayer ID: 99100"
          ),
          isBlurry: true,
          fieldConfidences: { member_id: 0.89 },
        }),
      })
    );

    expect(response.status).toBe(201);
    const json: unknown = await response.json();
    expect(isRecordResponseBody(json)).toBe(true);
    if (!isRecordResponseBody(json)) {
      return;
    }

    expect(json.record.scanQuality).toBe("blurry");
    expect(json.record.fieldsRequiringVerification).toContain("insurance_member_id");
  });

  test("POST rejects invalid Zod payloads with 400 and missing actor headers with 401", async () => {
    const unauthRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ formId: "f1" }),
      })
    );
    expect(unauthRes.status).toBe(401);

    const invalidRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-route-1", "actor-1", "editor"),
        body: JSON.stringify({
          formId: "form-bad",
          template: "passport",
          fileName: "pass.png",
          mimeType: "image/png",
          documentBase64: "abc",
        }),
      })
    );
    expect(invalidRes.status).toBe(400);
  });

  test("GET lists tenant records and blocks cross-tenant access with 403", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-iso-a", "actor-a", "editor"),
        body: JSON.stringify({
          formId: "form-w9-iso",
          template: "w9_form",
          fileName: "w9.pdf",
          mimeType: "application/pdf",
          documentBase64: encodeBase64(
            "Legal Name: Delta Corp\nBusiness Name: Delta\nTax Classification: C Corp\nTIN: 44-5566778\nAddress: 50 Main St"
          ),
        }),
      })
    );
    const created: unknown = await createRes.json();
    expect(isRecordResponseBody(created)).toBe(true);
    if (!isRecordResponseBody(created)) {
      return;
    }

    const listRes = await GET(
      new Request(`${BASE_URL}?formId=form-w9-iso`, {
        method: "GET",
        headers: actorHeaders("tenant-iso-a", "actor-a", "viewer"),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson: unknown = await listRes.json();
    expect(isListResponseBody(listJson)).toBe(true);
    if (isListResponseBody(listJson)) {
      expect(listJson.records.length).toBeGreaterThanOrEqual(1);
    }

    const crossTenantRes = await GET(
      new Request(`${BASE_URL}?prefillId=${created.record.prefillId}`, {
        method: "GET",
        headers: actorHeaders("tenant-iso-b", "actor-b", "admin"),
      })
    );
    expect(crossTenantRes.status).toBe(403);
  });

  test("DELETE removes a tenant prefill record and blocks cross-tenant deletion", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: actorHeaders("tenant-del-a", "actor-a", "admin"),
        body: JSON.stringify({
          formId: "form-del-1",
          template: "id_card",
          fileName: "id.png",
          mimeType: "image/png",
          documentBase64: encodeBase64("Full Name: Devika Sen"),
        }),
      })
    );
    const created: unknown = await createRes.json();
    expect(isRecordResponseBody(created)).toBe(true);
    if (!isRecordResponseBody(created)) {
      return;
    }

    const crossDeleteRes = await DELETE(
      new Request(`${BASE_URL}?prefillId=${created.record.prefillId}`, {
        method: "DELETE",
        headers: actorHeaders("tenant-del-b", "actor-b", "admin"),
      })
    );
    expect(crossDeleteRes.status).toBe(403);

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?prefillId=${created.record.prefillId}`, {
        method: "DELETE",
        headers: actorHeaders("tenant-del-a", "actor-a", "admin"),
      })
    );
    expect(deleteRes.status).toBe(200);

    const fetchDeletedRes = await GET(
      new Request(`${BASE_URL}?prefillId=${created.record.prefillId}`, {
        method: "GET",
        headers: actorHeaders("tenant-del-a", "actor-a", "admin"),
      })
    );
    expect(fetchDeletedRes.status).toBe(404);
  });
});
