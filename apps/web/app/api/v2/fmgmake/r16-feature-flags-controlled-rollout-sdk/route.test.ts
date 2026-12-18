import { beforeEach, describe, expect, test } from "vitest";
import { resetFlagService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk";

function makeHeaders(role: string, tenantId = "tenant-alpha"): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": "actor-1",
    "x-actor-role": role,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    throw new Error("Expected JSON object response.");
  }
  return payload;
}

describe("API route /api/v2/fmgmake/r16-feature-flags-controlled-rollout-sdk", () => {
  beforeEach(() => {
    resetFlagService();
  });

  test("POST upsert_flag creates a flag and GET lists it with ownership metadata", async () => {
    const createReq = new Request(BASE_URL, {
      method: "POST",
      headers: makeHeaders("flag_admin"),
      body: JSON.stringify({
        action: "upsert_flag",
        flagKey: "smart-routing",
        description: "Gradual rollout for smart routing",
        defaultValue: false,
        onValue: true,
        rolloutPercentage: 100,
      }),
    });

    const createRes = await POST(createReq);
    expect(createRes.status).toBe(201);
    const created = await readJsonRecord(createRes);
    expect(created["metadata"]).toMatchObject({
      ownership: "OWN-14",
      contract: "contracts.telemetry.otel.v1",
      adapterTier: "THIN-ADAPTER",
      owner: "R16",
      table: "fmgmake_experiment_assignments_f25",
      cloudEventType: "com.meridian.r22.r16_feature_flags_controlled_rollout_sdk.v1",
    });

    const listRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: makeHeaders("flag_reader"),
      })
    );
    expect(listRes.status).toBe(200);
    const listed = await readJsonRecord(listRes);
    const flags = listed["flags"];
    expect(Array.isArray(flags)).toBe(true);
    if (Array.isArray(flags)) {
      expect(flags).toHaveLength(1);
    }
  });

  test("POST evaluate performs sticky experiment bucketing and records assignment", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({
          action: "upsert_flag",
          flagKey: "checkout-layout",
          defaultValue: "classic",
          rolloutPercentage: 100,
          experimentKey: "exp-layout-v1",
          variations: [
            { key: "control", value: "classic", weight: 50 },
            { key: "variant_b", value: "streamlined", weight: 50 },
          ],
        }),
      })
    );

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "evaluate",
          flagKey: "checkout-layout",
          subjectKey: "buyer-42",
        }),
      })
    );
    expect(evalRes.status).toBe(200);
    const evalBody = await readJsonRecord(evalRes);
    expect(evalBody["evaluation"]).toMatchObject({
      flagKey: "checkout-layout",
      reason: "experiment_bucket",
      experimentKey: "exp-layout-v1",
      degraded: false,
    });

    const assignmentsRes = await GET(
      new Request(`${BASE_URL}?view=assignments&experimentKey=exp-layout-v1`, {
        method: "GET",
        headers: makeHeaders("flag_reader"),
      })
    );
    expect(assignmentsRes.status).toBe(200);
    const assignmentsBody = await readJsonRecord(assignmentsRes);
    const assignments = assignmentsBody["assignments"];
    expect(Array.isArray(assignments)).toBe(true);
    if (Array.isArray(assignments)) {
      expect(assignments).toHaveLength(1);
    }
  });

  test("POST set_override and set_kill_switch control evaluated values", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({
          action: "upsert_flag",
          flagKey: "realtime-sync",
          defaultValue: "off",
          onValue: "on",
          rolloutPercentage: 0,
        }),
      })
    );

    const overrideRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_editor"),
        body: JSON.stringify({
          action: "set_override",
          flagKey: "realtime-sync",
          subjectKey: "user-qa",
          value: "qa_enabled",
        }),
      })
    );
    expect(overrideRes.status).toBe(200);

    const evalForcedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "evaluate",
          flagKey: "realtime-sync",
          subjectKey: "user-qa",
        }),
      })
    );
    const evalForced = await readJsonRecord(evalForcedRes);
    expect(evalForced["evaluation"]).toMatchObject({
      value: "qa_enabled",
      reason: "forced_override",
    });

    const killRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({
          action: "set_kill_switch",
          flagKey: "realtime-sync",
          active: true,
          killSwitchValue: "killed",
        }),
      })
    );
    expect(killRes.status).toBe(200);

    const evalKilledRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "evaluate",
          flagKey: "realtime-sync",
          subjectKey: "user-qa",
        }),
      })
    );
    const evalKilled = await readJsonRecord(evalKilledRes);
    expect(evalKilled["evaluation"]).toMatchObject({
      value: "killed",
      reason: "kill_switch",
    });
  });

  test("POST set_degraded triggers [SES-2] fail-safe fallback on evaluate", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({
          action: "set_degraded",
          degraded: true,
        }),
      })
    );

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "evaluate",
          flagKey: "any-flag",
          subjectKey: "user-1",
          defaultValue: "safe-fallback",
        }),
      })
    );
    expect(evalRes.status).toBe(200);
    const body = await readJsonRecord(evalRes);
    expect(body["evaluation"]).toMatchObject({
      value: "safe-fallback",
      reason: "store_degraded_fallback",
      degraded: true,
    });
  });

  test("[SES-1] rejects missing tenant header with 400 and unauthorized role with 403", async () => {
    const missingTenantRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(missingTenantRes.status).toBe(400);

    const forbiddenRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "upsert_flag",
          flagKey: "blocked",
          defaultValue: false,
        }),
      })
    );
    expect(forbiddenRes.status).toBe(403);
  });

  test("GET supports sla and events views", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({
          action: "upsert_flag",
          flagKey: "sla-check",
          defaultValue: false,
          onValue: true,
          rolloutPercentage: 100,
        }),
      })
    );
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("sdk_evaluator"),
        body: JSON.stringify({
          action: "evaluate",
          flagKey: "sla-check",
          subjectKey: "user-sla",
        }),
      })
    );

    const slaRes = await GET(
      new Request(`${BASE_URL}?view=sla`, {
        method: "GET",
        headers: makeHeaders("flag_reader"),
      })
    );
    expect(slaRes.status).toBe(200);
    const slaBody = await readJsonRecord(slaRes);
    expect(slaBody["sla"]).toMatchObject({
      thresholdMs: 2,
      totalEvaluations: 1,
    });

    const eventsRes = await GET(
      new Request(`${BASE_URL}?view=events`, {
        method: "GET",
        headers: makeHeaders("flag_reader"),
      })
    );
    expect(eventsRes.status).toBe(200);
    const eventsBody = await readJsonRecord(eventsRes);
    const events = eventsBody["events"];
    expect(Array.isArray(events)).toBe(true);
    if (Array.isArray(events)) {
      expect(events).toHaveLength(2);
    }
  });

  test("POST rejects invalid JSON and unsupported action with 400", async () => {
    const invalidJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: "{bad-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const badActionRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("flag_admin"),
        body: JSON.stringify({ action: "unknown_action" }),
      })
    );
    expect(badActionRes.status).toBe(400);
  });
});
