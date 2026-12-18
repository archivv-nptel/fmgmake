import { beforeEach, describe, expect, test } from "vitest";
import { defaultCohortDiffService } from "../../../../../../../core/longitudinal-cohort-diff";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/longitudinal-patient-client-cohort-diff";

const VALID_COMPLIANCE = {
  hipaaBaaActive: true,
  r08E2eeEnabled: true,
  encryptionKeyRef: "kms://tenant-route/r08/key-v1",
  pseudonymizationScheme: "fnv1a_salted_token",
  rawPiiStripped: true,
};

function makePostRequest(body: Record<string, unknown>, tenantId?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function makeGetRequest(query: string, tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  const url = query.length > 0 ? `${BASE_URL}?${query}` : BASE_URL;
  return new Request(url, { method: "GET", headers });
}

describe("R22-F62 longitudinal-patient-client-cohort-diff API route", () => {
  beforeEach(() => {
    defaultCohortDiffService.reset();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(makeGetRequest(""));
    expect(getRes.status).toBe(401);
    const getJson: unknown = await getRes.json();
    expect(getJson).toMatchObject({ code: "UNAUTHORIZED_TENANT" });

    const postRes = await POST(makePostRequest({ action: "create_cohort", name: "Test" }));
    expect(postRes.status).toBe(401);
    const postJson: unknown = await postRes.json();
    expect(postJson).toMatchObject({ code: "UNAUTHORIZED_TENANT" });
  });

  test("creates cohort, records paired PHQ-9 assessments + dropout, and computes diff via POST and GET", async () => {
    const tenantId = "tenant-route-alpha";

    const createRes = await POST(
      makePostRequest(
        {
          action: "create_cohort",
          cohortId: "coh-route-phq9",
          name: "Outpatient PHQ-9",
          instrument: "PHQ-9",
          compliance: VALID_COMPLIANCE,
          r38ClinicalSummary: {
            enabled: true,
            noteId: "r38-route-1",
            cipherTextHash: "0123456789abcdef",
            encryptionKeyRef: "kms://tenant-route/r38/key-v1",
            authorRole: "clinician",
            updatedAt: "2026-12-01T00:00:00.000Z",
            tags: ["phq9"],
          },
        },
        tenantId
      )
    );
    expect(createRes.status).toBe(201);

    const rec1 = await POST(
      makePostRequest(
        {
          action: "record_assessment",
          cohortId: "coh-route-phq9",
          pseudonymousSubjectId: "subj_route_01",
          milestone: "BASELINE",
          score: 16,
          recordedAt: "2026-10-01T00:00:00.000Z",
        },
        tenantId
      )
    );
    expect(rec1.status).toBe(201);

    const rec2 = await POST(
      makePostRequest(
        {
          action: "record_assessment",
          cohortId: "coh-route-phq9",
          pseudonymousSubjectId: "subj_route_01",
          milestone: "DAY_30",
          score: 9,
          recordedAt: "2026-10-31T00:00:00.000Z",
        },
        tenantId
      )
    );
    expect(rec2.status).toBe(201);

    const rec3 = await POST(
      makePostRequest(
        {
          action: "record_assessment",
          cohortId: "coh-route-phq9",
          pseudonymousSubjectId: "subj_route_02",
          milestone: "BASELINE",
          score: 14,
          recordedAt: "2026-10-01T00:00:00.000Z",
        },
        tenantId
      )
    );
    expect(rec3.status).toBe(201);

    const diffRes = await GET(
      makeGetRequest("cohortId=coh-route-phq9&targetMilestone=DAY_30&asOf=2026-11-05T00:00:00.000Z", tenantId)
    );
    expect(diffRes.status).toBe(200);
    const diffBody: unknown = await diffRes.json();
    expect(diffBody).toMatchObject({
      summary: {
        cohortId: "coh-route-phq9",
        enrolledCount: 2,
        pairedCount: 1,
        dropoutCount: 1,
        meanRawDelta: -7,
        meanImprovementDelta: 7,
        clinicallySignificantImprovementRate: 1,
      },
    });
  });

  test("returns 403 on cross-tenant access to cohort diff and tenantId mismatch", async () => {
    const createRes = await POST(
      makePostRequest(
        {
          action: "create_cohort",
          cohortId: "coh-secret-tenant",
          name: "Tenant A Only",
          instrument: "GAD-7",
          compliance: VALID_COMPLIANCE,
        },
        "tenant-a"
      )
    );
    expect(createRes.status).toBe(201);

    const crossGet = await GET(makeGetRequest("cohortId=coh-secret-tenant", "tenant-b"));
    expect(crossGet.status).toBe(403);
    const crossGetBody: unknown = await crossGet.json();
    expect(crossGetBody).toMatchObject({ code: "CROSS_TENANT_ACCESS" });

    const mismatchPost = await POST(
      makePostRequest(
        {
          action: "compute_diff",
          tenantId: "tenant-a",
          cohortId: "coh-secret-tenant",
          targetMilestone: "DAY_30",
        },
        "tenant-b"
      )
    );
    expect(mismatchPost.status).toBe(403);
    const mismatchBody: unknown = await mismatchPost.json();
    expect(mismatchBody).toMatchObject({ code: "CROSS_TENANT_ACCESS" });
  });

  test("rejects missing HIPAA BAA / R08 E2EE compliance flags with 422", async () => {
    const res = await POST(
      makePostRequest(
        {
          action: "create_cohort",
          name: "Non-Compliant Cohort",
          instrument: "PHQ-9",
          compliance: {
            ...VALID_COMPLIANCE,
            hipaaBaaActive: false,
          },
        },
        "tenant-compliance-route"
      )
    );
    expect(res.status).toBe(422);
    const body: unknown = await res.json();
    expect(body).toMatchObject({ code: "HIPAA_BAA_REQUIRED" });
  });

  test("supports pseudonymize_subject, dispatch_r25_reminders, and rejects unsupported actions with 400", async () => {
    const tenantId = "tenant-r25-route";

    const pseudoRes = await POST(
      makePostRequest(
        {
          action: "pseudonymize_subject",
          rawSubjectRef: "patient-mrn-9988",
        },
        tenantId
      )
    );
    expect(pseudoRes.status).toBe(200);
    const pseudoBody: unknown = await pseudoRes.json();
    expect(pseudoBody).toMatchObject({
      tenantId,
      pseudonymizationScheme: "fnv1a_salted_token",
    });

    await POST(
      makePostRequest(
        {
          action: "create_cohort",
          cohortId: "coh-r25-dispatch",
          name: "CSAT Follow-up",
          instrument: "CSAT",
          compliance: VALID_COMPLIANCE,
        },
        tenantId
      )
    );

    await POST(
      makePostRequest(
        {
          action: "record_assessment",
          cohortId: "coh-r25-dispatch",
          pseudonymousSubjectId: "subj_csat_001",
          milestone: "BASELINE",
          score: 72,
          recordedAt: "2026-09-01T00:00:00.000Z",
        },
        tenantId
      )
    );

    const diffPost = await POST(
      makePostRequest(
        {
          action: "compute_diff",
          cohortId: "coh-r25-dispatch",
          targetMilestone: "DAY_30",
          asOf: "2026-10-15T00:00:00.000Z",
        },
        tenantId
      )
    );
    expect(diffPost.status).toBe(200);

    const dispatchRes = await POST(
      makePostRequest(
        {
          action: "dispatch_r25_reminders",
          cohortId: "coh-r25-dispatch",
          targetMilestone: "DAY_30",
          dispatchedAt: "2026-10-15T12:00:00.000Z",
        },
        tenantId
      )
    );
    expect(dispatchRes.status).toBe(200);
    const dispatchBody: unknown = await dispatchRes.json();
    expect(dispatchBody).toMatchObject({
      dispatch: {
        cohortId: "coh-r25-dispatch",
        dispatchedCount: 1,
      },
    });

    const badActionRes = await POST(makePostRequest({ action: "unknown_op" }, tenantId));
    expect(badActionRes.status).toBe(400);
    const badActionBody: unknown = await badActionRes.json();
    expect(badActionBody).toMatchObject({ code: "INVALID_ACTION" });
  });
});
