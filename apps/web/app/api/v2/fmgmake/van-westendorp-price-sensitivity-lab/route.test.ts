import { describe, expect, test } from "vitest";
import { createVanWestendorpService } from "../../../../../../../core/van-westendorp";
import { handleGetRequest, handlePostRequest } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/van-westendorp-price-sensitivity-lab";

function buildJsonRequest(method: "GET" | "POST", url: string, tenantId?: string, body?: unknown): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }

  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("van-westendorp-price-sensitivity-lab API route", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(buildJsonRequest("GET", BASE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      buildJsonRequest("POST", BASE_URL, undefined, {
        action: "create",
        name: "Unauthorized Study",
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("supports full POST create, submit, analyze and GET fetch/list workflow", async () => {
    const service = createVanWestendorpService();

    const createRes = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "create",
        name: "Enterprise Pricing Study",
        productName: "FMG Enterprise",
        currency: "USD",
      }),
      service
    );
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as {
      study: { id: string; name: string };
    };
    const studyId = createdPayload.study.id;
    expect(studyId).toMatch(/^vw_/);

    const inputs = [
      { tooCheap: 10, cheap: 20, expensive: 40, tooExpensive: 50 },
      { tooCheap: 15, cheap: 25, expensive: 45, tooExpensive: 55 },
      { tooCheap: 20, cheap: 30, expensive: 50, tooExpensive: 60 },
    ];

    for (const response of inputs) {
      const submitRes = await handlePostRequest(
        buildJsonRequest("POST", BASE_URL, "tenant-1", {
          action: "submit",
          studyId,
          response,
        }),
        service
      );
      expect(submitRes.status).toBe(200);
      const submitPayload = (await submitRes.json()) as {
        result: { accepted: boolean };
      };
      expect(submitPayload.result.accepted).toBe(true);
    }

    const analyzeRes = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "analyze",
        studyId,
      }),
      service
    );
    expect(analyzeRes.status).toBe(200);
    const analyzePayload = (await analyzeRes.json()) as {
      analysis: {
        intersections: { pmc: number; pme: number; opp: number; idp: number };
        acceptablePriceRange: { min: number; max: number };
        recommendedOptimalPrice: number;
      };
    };
    expect(analyzePayload.analysis.intersections).toEqual({
      pmc: 22.5,
      pme: 47.5,
      opp: 35,
      idp: 35,
    });
    expect(analyzePayload.analysis.acceptablePriceRange).toEqual({
      min: 22.5,
      max: 47.5,
    });
    expect(analyzePayload.analysis.recommendedOptimalPrice).toBe(35);

    const listRes = await handleGetRequest(buildJsonRequest("GET", BASE_URL, "tenant-1"), service);
    expect(listRes.status).toBe(200);
    const listPayload = (await listRes.json()) as {
      studies: Array<{ id: string }>;
    };
    expect(listPayload.studies.map((s) => s.id)).toEqual([studyId]);

    const fetchWithAnalysisRes = await handleGetRequest(
      buildJsonRequest("GET", `${BASE_URL}?studyId=${encodeURIComponent(studyId)}&view=analysis`, "tenant-1"),
      service
    );
    expect(fetchWithAnalysisRes.status).toBe(200);
    const fetchPayload = (await fetchWithAnalysisRes.json()) as {
      study: { id: string };
      analysis: { recommendedOptimalPrice: number };
    };
    expect(fetchPayload.study.id).toBe(studyId);
    expect(fetchPayload.analysis.recommendedOptimalPrice).toBe(35);
  });

  test("rejects cross-tenant access with 403 on GET and POST", async () => {
    const service = createVanWestendorpService();
    const study = service.createStudy("tenant-owner", {
      name: "Owner Only Study",
    });

    const crossGet = await handleGetRequest(
      buildJsonRequest("GET", `${BASE_URL}?studyId=${encodeURIComponent(study.id)}`, "tenant-intruder"),
      service
    );
    expect(crossGet.status).toBe(403);

    const crossSubmit = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-intruder", {
        action: "submit",
        studyId: study.id,
        response: { tooCheap: 10, cheap: 20, expensive: 30, tooExpensive: 40 },
      }),
      service
    );
    expect(crossSubmit.status).toBe(403);

    const crossAnalyze = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-intruder", {
        action: "analyze",
        studyId: study.id,
      }),
      service
    );
    expect(crossAnalyze.status).toBe(403);
  });

  test("records irrational response rejection without failing the study", async () => {
    const service = createVanWestendorpService();
    const study = service.createStudy("tenant-1", {
      name: "Validation Study",
    });

    const submitRes = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "submit",
        studyId: study.id,
        response: {
          tooCheap: 50,
          cheap: 20,
          expensive: 30,
          tooExpensive: 40,
        },
      }),
      service
    );
    expect(submitRes.status).toBe(200);
    const payload = (await submitRes.json()) as {
      result: {
        accepted: boolean;
        rejectedIrrationalCount: number;
        validResponseCount: number;
      };
    };
    expect(payload.result.accepted).toBe(false);
    expect(payload.result.rejectedIrrationalCount).toBe(1);
    expect(payload.result.validResponseCount).toBe(0);
  });

  test("returns 400 on malformed JSON, unsupported action, or invalid create/submit payloads", async () => {
    const service = createVanWestendorpService();

    const invalidJson = await handlePostRequest(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "x-tenant-id": "tenant-1",
          "content-type": "application/json",
        },
        body: "{bad-json",
      }),
      service
    );
    expect(invalidJson.status).toBe(400);

    const badAction = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "delete_all",
      }),
      service
    );
    expect(badAction.status).toBe(400);

    const missingName = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "create",
        name: "   ",
      }),
      service
    );
    expect(missingName.status).toBe(400);

    const study = service.createStudy("tenant-1", { name: "Valid Study" });
    const badNumbers = await handlePostRequest(
      buildJsonRequest("POST", BASE_URL, "tenant-1", {
        action: "submit",
        studyId: study.id,
        response: {
          tooCheap: "10",
          cheap: 20,
          expensive: 30,
          tooExpensive: 40,
        },
      }),
      service
    );
    expect(badNumbers.status).toBe(400);
  });
});
