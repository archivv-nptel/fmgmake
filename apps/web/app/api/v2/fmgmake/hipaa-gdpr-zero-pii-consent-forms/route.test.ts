import { beforeEach, describe, expect, test } from "vitest";
import type {
  ConsentLedgerSummary,
  ConsentReceipt,
  ConsentVerificationResult,
  RecordConsentResult,
} from "../../../../../../../core/hipaa-gdpr/index";
import { defaultConsentLedgerService } from "../../../../../../../core/hipaa-gdpr/index";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/hipaa-gdpr-zero-pii-consent-forms";

function authHeaders(tenantId: string, actorId = "actor-1", extra: Record<string, string> = {}): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "privacy_officer",
    ...extra,
  };
}

describe("R22-F07 HIPAA/GDPR Zero-PII Consent Forms API", () => {
  beforeEach(() => {
    defaultConsentLedgerService.reset();
  });

  test("returns 401 when ReBAC authentication headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_degraded_mode", degraded: true }),
      })
    );
    expect(postRes.status).toBe(401);

    const deleteRes = await DELETE(new Request(`${BASE_URL}?receiptId=rcpt_missing`, { method: "DELETE" }));
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-idor-1",
        }),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "opaque-subj-100",
          regime: "HIPAA_BAA",
          policyVersion: "2026.1",
          purposeCode: "CLINICAL_CARE",
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as RecordConsentResult;

    const idorGet = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-alpha`, {
        method: "GET",
        headers: authHeaders("tenant-beta", "actor-b"),
      })
    );
    expect(idorGet.status).toBe(403);

    const idorPost = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-beta", "actor-b", {
          "idempotency-key": "idem-idor-2",
        }),
        body: JSON.stringify({
          action: "record_consent",
          tenantId: "tenant-alpha",
          subjectToken: "opaque-subj-200",
          regime: "GDPR_ART6",
          policyVersion: "2026.1",
          purposeCode: "ANALYTICS",
        }),
      })
    );
    expect(idorPost.status).toBe(403);

    const idorDelete = await DELETE(
      new Request(`${BASE_URL}?receiptId=${created.receipt.receiptId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-beta", "actor-b"),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  test("returns 400 when raw PII or invalid validation payloads are submitted", async () => {
    const piiRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-pii-1",
        }),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "alice@hospital.org",
          regime: "HIPAA_BAA",
          policyVersion: "2026.1",
          purposeCode: "INTAKE",
        }),
      })
    );
    expect(piiRes.status).toBe(400);

    const missingIdemRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "opaque-subj-no-idem",
          regime: "GDPR_ART6",
          policyVersion: "2026.1",
          purposeCode: "INTAKE",
        }),
      })
    );
    expect(missingIdemRes.status).toBe(400);

    const missingReceiptIdRes = await DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(missingReceiptIdRes.status).toBe(400);
  });

  test("records zero-PII consent with idempotency replay, verifies consent, and returns ledger summary", async () => {
    const body = JSON.stringify({
      action: "record_consent",
      subjectToken: "opaque-subj-3030",
      regime: "GDPR_ART9",
      policyVersion: "2026.3",
      purposeCode: "BIOMETRIC_AUTH",
      retentionDays: 90,
    });

    const firstRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-replay-1",
        }),
        body,
      })
    );
    expect(firstRes.status).toBe(201);
    const firstData = (await firstRes.json()) as RecordConsentResult;
    expect(firstData.deduplicated).toBe(false);

    const replayRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-replay-1",
        }),
        body,
      })
    );
    expect(replayRes.status).toBe(200);
    const replayData = (await replayRes.json()) as RecordConsentResult;
    expect(replayData.deduplicated).toBe(true);
    expect(replayData.receipt.receiptId).toBe(firstData.receipt.receiptId);

    const verifyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "verify_consent",
          subjectToken: "opaque-subj-3030",
          regime: "GDPR_ART9",
        }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as ConsentVerificationResult;
    expect(verified.valid).toBe(true);

    const summaryRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as ConsentLedgerSummary;
    expect(summary.recentReceipts).toHaveLength(1);
    expect(summary.regimeCounts.GDPR_ART9).toBe(1);
  });

  test("revokes consent via DELETE right-to-erasure tombstone and invalidates verification", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-del-1",
        }),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "opaque-subj-4040",
          regime: "GDPR_ART6",
          policyVersion: "2026.1",
          purposeCode: "MARKETING_OPT_IN",
        }),
      })
    );
    const created = (await createRes.json()) as RecordConsentResult;

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?receiptId=${created.receipt.receiptId}&reason=USER_ERASURE`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const erasedPayload = (await deleteRes.json()) as {
      receipt: ConsentReceipt;
    };
    expect(erasedPayload.receipt.status).toBe("ERASED");
    expect(erasedPayload.receipt.tombstoneHash).toMatch(/^tmb_[0-9a-f]{16}$/);

    const verifyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "verify_consent",
          subjectToken: "opaque-subj-4040",
          regime: "GDPR_ART6",
        }),
      })
    );
    const verified = (await verifyRes.json()) as ConsentVerificationResult;
    expect(verified.valid).toBe(false);
  });

  test("executes SES-2 degraded fail-closed drill blocking collection while preserving erasure", async () => {
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-ses2-pre",
        }),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "opaque-subj-9090",
          regime: "HIPAA_BAA",
          policyVersion: "2026.1",
          purposeCode: "CARE_COORDINATION",
        }),
      })
    );
    const created = (await createRes.json()) as RecordConsentResult;

    const toggleRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          degraded: true,
          reason: "KMS failover drill",
        }),
      })
    );
    expect(toggleRes.status).toBe(200);

    const blockedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "actor-a", {
          "idempotency-key": "idem-ses2-blocked",
        }),
        body: JSON.stringify({
          action: "record_consent",
          subjectToken: "opaque-subj-9091",
          regime: "HIPAA_BAA",
          policyVersion: "2026.1",
          purposeCode: "CARE_COORDINATION",
        }),
      })
    );
    expect(blockedRes.status).toBe(503);

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?receiptId=${created.receipt.receiptId}`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "actor-a"),
      })
    );
    expect(deleteRes.status).toBe(200);
    const erasedPayload = (await deleteRes.json()) as {
      receipt: ConsentReceipt;
    };
    expect(erasedPayload.receipt.status).toBe("ERASED");
  });
});
