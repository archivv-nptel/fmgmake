import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultSamplingState } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r16-experiment-stratified-sampling";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object response");
  }
  return parsed;
}

function buildPostRequest(body: Record<string, unknown>, tenantId?: string): Request {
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

function buildGetRequest(query = "", tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  const suffix = query.length > 0 ? `?${query}` : "";
  return new Request(`${BASE_URL}${suffix}`, {
    method: "GET",
    headers,
  });
}

describe("R16 Experiment-Stratified Sampling API route", () => {
  beforeEach(() => {
    resetDefaultSamplingState();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getResponse = await GET(buildGetRequest());
    expect(getResponse.status).toBe(401);

    const postResponse = await POST(
      buildPostRequest({
        action: "create_experiment",
        experimentId: "exp-unauth",
        name: "Unauthorized Experiment",
        perArmQuota: 10,
      })
    );
    expect(postResponse.status).toBe(401);
  });

  test("creates an experiment and evaluates balanced R16-assigned samples via POST and GET", async () => {
    const createRes = await POST(
      buildPostRequest(
        {
          action: "create_experiment",
          experimentId: "exp-ab-survey",
          name: "Pricing Page Qualitative Survey",
          arms: ["control", "treatment"],
          perArmQuota: 10,
          maxSkewPct: 2,
        },
        "tenant-1"
      )
    );
    expect(createRes.status).toBe(201);

    const sample1Res = await POST(
      buildPostRequest(
        {
          action: "evaluate_sample",
          experimentId: "exp-ab-survey",
          subjectId: "user-1",
          r16Arm: "control",
          r16VariantHash: "deadbeef",
          r07ExposureEventId: "r07-1",
        },
        "tenant-1"
      )
    );
    expect(sample1Res.status).toBe(200);
    const sample1Body = await readJsonObject(sample1Res);
    const result1 = sample1Body["result"];
    expect(isRecord(result1)).toBe(true);
    if (isRecord(result1)) {
      expect(result1["sampled"]).toBe(true);
      expect(result1["arm"]).toBe("control");
      expect(result1["fallbackMode"]).toBe("none");
    }

    const sample2Res = await POST(
      buildPostRequest(
        {
          action: "evaluate_sample",
          experimentId: "exp-ab-survey",
          subjectId: "user-2",
          r16Arm: "treatment",
          r16VariantHash: "cafebabe",
          r07ExposureEventId: "r07-2",
        },
        "tenant-1"
      )
    );
    expect(sample2Res.status).toBe(200);

    const telemetryRes = await GET(buildGetRequest("experimentId=exp-ab-survey", "tenant-1"));
    expect(telemetryRes.status).toBe(200);
    const telemetryBody = await readJsonObject(telemetryRes);
    const telemetry = telemetryBody["telemetry"];
    expect(isRecord(telemetry)).toBe(true);
    if (isRecord(telemetry)) {
      expect(telemetry["totalSampled"]).toBe(2);
      expect(telemetry["skewPct"]).toBe(0);
      expect(telemetry["withinSkewBudget"]).toBe(true);
      expect(telemetry["correlatedExposureCount"]).toBe(2);
    }
  });

  test("returns explicit fallbackMode uniform_random telemetry when R16 service is offline", async () => {
    await POST(
      buildPostRequest(
        {
          action: "create_experiment",
          experimentId: "exp-fallback-api",
          name: "Fallback Mode Experiment",
          perArmQuota: 20,
        },
        "tenant-1"
      )
    );

    const evalRes = await POST(
      buildPostRequest(
        {
          action: "evaluate_sample",
          experimentId: "exp-fallback-api",
          subjectId: "subject-offline-7",
          r16ServiceOffline: true,
        },
        "tenant-1"
      )
    );
    expect(evalRes.status).toBe(200);
    const evalBody = await readJsonObject(evalRes);
    const result = evalBody["result"];
    expect(isRecord(result)).toBe(true);
    if (isRecord(result)) {
      expect(result["fallbackMode"]).toBe("uniform_random");
      expect(result["assignmentSource"]).toBe("uniform_random_fallback");
      expect(result["sampled"]).toBe(true);
    }

    const telemetryRes = await GET(buildGetRequest("experimentId=exp-fallback-api", "tenant-1"));
    const telemetryBody = await readJsonObject(telemetryRes);
    const telemetry = telemetryBody["telemetry"];
    expect(isRecord(telemetry)).toBe(true);
    if (isRecord(telemetry)) {
      expect(telemetry["fallbackEvaluations"]).toBe(1);
    }
  });

  test("enforces 403 cross-tenant isolation on GET telemetry and POST actions", async () => {
    await POST(
      buildPostRequest(
        {
          action: "create_experiment",
          experimentId: "exp-private",
          name: "Tenant A Private Experiment",
          perArmQuota: 15,
        },
        "tenant-a"
      )
    );

    const crossGet = await GET(buildGetRequest("experimentId=exp-private", "tenant-b"));
    expect(crossGet.status).toBe(403);

    const crossEval = await POST(
      buildPostRequest(
        {
          action: "evaluate_sample",
          experimentId: "exp-private",
          subjectId: "intruder-1",
        },
        "tenant-b"
      )
    );
    expect(crossEval.status).toBe(403);

    const crossCorr = await POST(
      buildPostRequest(
        {
          action: "correlate_exposure",
          experimentId: "exp-private",
          subjectId: "intruder-1",
          r07ExposureEventId: "r07-bad",
        },
        "tenant-b"
      )
    );
    expect(crossCorr.status).toBe(403);
  });

  test("supports standalone R07 exposure correlation and rejects unsupported actions", async () => {
    await POST(
      buildPostRequest(
        {
          action: "create_experiment",
          experimentId: "exp-corr-api",
          name: "Correlation API Test",
          perArmQuota: 5,
        },
        "tenant-c"
      )
    );

    const corrRes = await POST(
      buildPostRequest(
        {
          action: "correlate_exposure",
          experimentId: "exp-corr-api",
          subjectId: "subj-88",
          r07ExposureEventId: "r07-exposure-88",
          arm: "control",
          r16VariantHash: "11223344",
        },
        "tenant-c"
      )
    );
    expect(corrRes.status).toBe(201);
    const corrBody = await readJsonObject(corrRes);
    const correlation = corrBody["correlation"];
    expect(isRecord(correlation)).toBe(true);
    if (isRecord(correlation)) {
      expect(correlation["r07ExposureEventId"]).toBe("r07-exposure-88");
      expect(correlation["arm"]).toBe("control");
    }

    const badActionRes = await POST(
      buildPostRequest(
        {
          action: "unknown_action",
        },
        "tenant-c"
      )
    );
    expect(badActionRes.status).toBe(400);

    const listRes = await GET(buildGetRequest("", "tenant-c"));
    expect(listRes.status).toBe(200);
    const listBody = await readJsonObject(listRes);
    expect(listBody["tenantId"]).toBe("tenant-c");
    expect(Array.isArray(listBody["experiments"])).toBe(true);
  });
});
