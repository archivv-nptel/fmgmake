import { beforeEach, describe, expect, test } from "vitest";
import { verifyErasureCertificate } from "../../../../../../../core/dsar-erasure-sweep";
import { resetDsarErasureSweepService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/automated-dsar-right-to-erasure-sweep";

function makePostRequest(body: unknown): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("automated-dsar-right-to-erasure-sweep route", () => {
  beforeEach(() => {
    resetDsarErasureSweepService();
  });

  test("POST ingest_response ingests a survey response and returns respondentHash", async () => {
    const res = await POST(
      makePostRequest({
        action: "ingest_response",
        tenantId: "tenant-http-1",
        responseId: "resp-1",
        surveyId: "survey-nps",
        cohortKey: "apac-pro",
        respondentIdentifier: "dev@company.io",
        npsScore: 9,
        csatScore: 5,
        payload: { email: "dev@company.io", comment: "Fast support!" },
      })
    );

    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.response.responseId).toBe("resp-1");
    expect(data.response.respondentHash).toMatch(/^[0-9a-f]{16}$/);
    expect(data.response.erased).toBe(false);
  });

  test("POST execute_erasure_sweep purges records and issues a verifiable erasure certificate", async () => {
    await POST(
      makePostRequest({
        action: "ingest_response",
        tenantId: "tenant-http-2",
        responseId: "resp-sweep-1",
        surveyId: "survey-csat",
        cohortKey: "us-enterprise",
        respondentIdentifier: "maria@enterprise.io",
        npsScore: 10,
        csatScore: 5,
        payload: {
          profile: { name: "Maria", email: "maria@enterprise.io" },
          verbatim: "Great product",
        },
        attachments: [
          {
            attachmentId: "att-99",
            fileName: "invoice.pdf",
            contentType: "application/pdf",
            storageKey: "s3://docs/att-99.pdf",
          },
        ],
        downstreamSyncLogs: [
          {
            logId: "crm-log-99",
            target: "r26_crm",
            externalRecordId: "crm-99",
            syncedAtIso: "2026-12-12T08:00:00.000Z",
            payloadSnapshot: { email: "maria@enterprise.io" },
          },
        ],
      })
    );

    const sweepRes = await POST(
      makePostRequest({
        action: "execute_erasure_sweep",
        tenantId: "tenant-http-2",
        respondentIdentifier: "maria@enterprise.io",
        regulation: "gdpr_art17",
        requestedBy: "privacy@tenant-http-2.io",
      })
    );

    expect(sweepRes.status).toBe(200);
    const sweepData = await sweepRes.json();
    expect(sweepData.ok).toBe(true);
    expect(sweepData.certificate.purgedRecordCount).toBe(1);
    expect(sweepData.certificate.purgedAttachmentCount).toBe(1);
    expect(sweepData.certificate.downstreamDispatches).toHaveLength(1);
    expect(sweepData.certificate.slaMet).toBe(true);
    expect(sweepData.certificate.elapsedMs).toBeLessThan(60_000);
    expect(verifyErasureCertificate(sweepData.certificate)).toBe(true);
  });

  test("POST get_cohort_stats enforces k-anonymity threshold k >= 5", async () => {
    const scores = [10, 9, 8, 7, 6] as const;
    for (let idx = 0; idx < scores.length; idx += 1) {
      await POST(
        makePostRequest({
          action: "ingest_response",
          tenantId: "tenant-cohort",
          responseId: `r-${String(idx)}`,
          surveyId: "s-1",
          cohortKey: "cohort-five",
          respondentIdentifier: `member${String(idx)}@example.com`,
          npsScore: scores[idx],
          csatScore: 4,
          payload: { comment: "Solid experience" },
        })
      );
    }

    await POST(
      makePostRequest({
        action: "execute_erasure_sweep",
        tenantId: "tenant-cohort",
        respondentIdentifier: "member0@example.com",
        regulation: "ccpa",
        requestedBy: "dpo@tenant-cohort.io",
      })
    );

    const statsRes = await POST(
      makePostRequest({
        action: "get_cohort_stats",
        tenantId: "tenant-cohort",
        cohortKey: "cohort-five",
      })
    );

    expect(statsRes.status).toBe(200);
    const statsData = await statsRes.json();
    expect(statsData.ok).toBe(true);
    expect(statsData.cohorts).toHaveLength(1);
    expect(statsData.cohorts[0].kAnonymitySatisfied).toBe(true);
    expect(statsData.cohorts[0].npsMean).toBe(8);
    expect(statsData.cohorts[0].erasedContributorCount).toBe(1);
  });

  test("GET returns tenant compliance status and supports single certificateId lookup", async () => {
    await POST(
      makePostRequest({
        action: "ingest_response",
        tenantId: "tenant-get",
        responseId: "resp-get-1",
        surveyId: "s-get",
        cohortKey: "c-get",
        respondentIdentifier: "getuser@example.com",
        payload: { email: "getuser@example.com" },
      })
    );

    const sweepRes = await POST(
      makePostRequest({
        action: "execute_erasure_sweep",
        tenantId: "tenant-get",
        respondentIdentifier: "getuser@example.com",
        regulation: "gdpr_art17",
        requestedBy: "dpo@tenant-get.io",
      })
    );
    const sweepData = await sweepRes.json();
    const certId: string = sweepData.certificate.certificateId;

    const statusRes = await GET(new Request(`${BASE_URL}?tenantId=tenant-get`));
    expect(statusRes.status).toBe(200);
    const statusData = await statusRes.json();
    expect(statusData.status.totalResponses).toBe(1);
    expect(statusData.status.erasedResponses).toBe(1);
    expect(statusData.status.certificateCount).toBe(1);
    expect(statusData.status.allSlasMet).toBe(true);

    const singleRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-get&certificateId=${encodeURIComponent(certId)}`)
    );
    expect(singleRes.status).toBe(200);
    const singleData = await singleRes.json();
    expect(singleData.certificate.certificateId).toBe(certId);
  });

  test("enforces strict tenant isolation on GET certificate lookups", async () => {
    await POST(
      makePostRequest({
        action: "ingest_response",
        tenantId: "tenant-iso-a",
        responseId: "resp-iso-a",
        surveyId: "s-iso",
        cohortKey: "c-iso",
        respondentIdentifier: "iso@example.com",
        payload: { email: "iso@example.com" },
      })
    );

    const sweepRes = await POST(
      makePostRequest({
        action: "execute_erasure_sweep",
        tenantId: "tenant-iso-a",
        respondentIdentifier: "iso@example.com",
        regulation: "ccpa",
        requestedBy: "admin@iso-a.io",
      })
    );
    const sweepData = await sweepRes.json();
    const certId: string = sweepData.certificate.certificateId;

    const crossTenantRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-iso-b&certificateId=${encodeURIComponent(certId)}`)
    );
    expect(crossTenantRes.status).toBe(404);
  });

  test("returns 400 on missing tenantId, invalid JSON, or unsupported POST action", async () => {
    const missingTenantRes = await GET(new Request(BASE_URL));
    expect(missingTenantRes.status).toBe(400);

    const invalidJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const unknownActionRes = await POST(
      makePostRequest({
        action: "delete_everything",
        tenantId: "tenant-x",
      })
    );
    expect(unknownActionRes.status).toBe(400);
  });
});
