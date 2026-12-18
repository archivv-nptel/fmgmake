import { describe, expect, test } from "vitest";
import { createVerbatimPiiScrubService } from "../../../../../../../core/verbatim-pii-scrub";
import { createRouteHandlers } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.local/api/v2/fmgmake/verbatim-pii-auto-scrub-before-ai-bi";

describe("verbatim-pii-auto-scrub-before-ai-bi route (R22-F55)", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ verbatim: "test@example.com" }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("POST scrubs verbatim PII and returns tokens plus compliance audit record", async () => {
    const { handlePost } = createRouteHandlers(createVerbatimPiiScrubService());

    const res = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route-1",
        },
        body: JSON.stringify({
          action: "scrub",
          sourceId: "bi-feedback-7",
          verbatim: "Customer email user@domain.com paid with card 4532-0151-1283-0366 from 10.24.0.9.",
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      scrubbedText: string;
      redactions: Array<{ type: string; token: string }>;
      auditRecord: {
        auditId: string;
        complianceFrameworks: string[];
        totalRedactions: number;
      };
    };

    expect(body.redactions).toHaveLength(3);
    expect(body.scrubbedText).not.toContain("user@domain.com");
    expect(body.scrubbedText).not.toContain("4532-0151-1283-0366");
    expect(body.scrubbedText).not.toContain("10.24.0.9");
    expect(body.auditRecord.totalRedactions).toBe(3);
    expect(body.auditRecord.complianceFrameworks).toEqual(["GDPR", "PCI_DSS"]);
  });

  test("POST detokenizes vaulted PII for authorized admin and logs audit event", async () => {
    const { handlePost } = createRouteHandlers(createVerbatimPiiScrubService());
    const original = "Patient MRN-778899 reached at 415-555-0144.";

    const scrubRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route-2",
        },
        body: JSON.stringify({ verbatim: original }),
      })
    );
    const scrubBody = (await scrubRes.json()) as {
      scrubbedText: string;
      auditRecord: { auditId: string };
    };

    const detokRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route-2",
        },
        body: JSON.stringify({
          action: "detokenize",
          scrubbedText: scrubBody.scrubbedText,
          actorId: "compliance-lead",
          actorRole: "COMPLIANCE_OFFICER",
          reason: "Audit verification",
          auditId: scrubBody.auditRecord.auditId,
        }),
      })
    );

    expect(detokRes.status).toBe(200);
    const detokBody = (await detokRes.json()) as {
      restoredText: string;
      restoredCount: number;
      auditRecord: { detokenizationEvents: Array<{ actorId: string }> };
    };
    expect(detokBody.restoredText).toBe(original);
    expect(detokBody.restoredCount).toBe(2);
    expect(detokBody.auditRecord.detokenizationEvents).toHaveLength(1);
  });

  test("returns 403 on cross-tenant access in POST body and GET audit lookup", async () => {
    const { handleGet, handlePost } = createRouteHandlers(createVerbatimPiiScrubService());

    const scrubRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-owner",
        },
        body: JSON.stringify({ verbatim: "SSN 123-45-6789" }),
      })
    );
    const scrubBody = (await scrubRes.json()) as {
      auditRecord: { auditId: string };
    };

    const mismatchPostRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-owner",
        },
        body: JSON.stringify({
          tenantId: "tenant-intruder",
          verbatim: "hello@example.com",
        }),
      })
    );
    expect(mismatchPostRes.status).toBe(403);

    const crossTenantGetRes = await handleGet(
      new Request(`${BASE_URL}?auditId=${encodeURIComponent(scrubBody.auditRecord.auditId)}`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-intruder" },
      })
    );
    expect(crossTenantGetRes.status).toBe(403);
  });

  test("GET fetches a single audit record and lists filtered compliance records", async () => {
    const { handleGet, handlePost } = createRouteHandlers(createVerbatimPiiScrubService());

    const firstRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-audit",
        },
        body: JSON.stringify({
          sourceId: "hipaa-note",
          verbatim: "MRN: 55443322",
        }),
      })
    );
    const firstBody = (await firstRes.json()) as {
      auditRecord: { auditId: string };
    };

    await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-audit",
        },
        body: JSON.stringify({
          sourceId: "gdpr-note",
          verbatim: "hello@tenant.io",
        }),
      })
    );

    const singleRes = await handleGet(
      new Request(`${BASE_URL}?auditId=${encodeURIComponent(firstBody.auditRecord.auditId)}`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-audit" },
      })
    );
    expect(singleRes.status).toBe(200);

    const listRes = await handleGet(
      new Request(`${BASE_URL}?framework=HIPAA`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-audit" },
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      count: number;
      auditRecords: Array<{ sourceId: string }>;
    };
    expect(listBody.count).toBe(1);
    expect(listBody.auditRecords[0]?.sourceId).toBe("hipaa-note");
  });

  test("returns 400 on malformed JSON or unsupported action", async () => {
    const { handlePost } = createRouteHandlers(createVerbatimPiiScrubService());

    const invalidJsonRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-bad-req",
        },
        body: "{not-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const badActionRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-bad-req",
        },
        body: JSON.stringify({ action: "purge" }),
      })
    );
    expect(badActionRes.status).toBe(400);
  });
});
