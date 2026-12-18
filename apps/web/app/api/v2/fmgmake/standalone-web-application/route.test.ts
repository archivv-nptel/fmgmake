import { beforeEach, describe, expect, test } from "vitest";
import {
  CLOUDEVENT_TYPE,
  DEFAULT_DTCG_TOKENS,
  FEATURE_ID,
} from "../../../../../../../core/standalone-web/index";
import type {
  StandaloneWebCloudEvent,
  StandaloneWebShellManifest,
  VitalsGateResult,
} from "../../../../../../../core/standalone-web/index";
import { defaultStandaloneWebService } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://standalone.fmgmake.local/api/v2/fmgmake/standalone-web-application";

function authHeaders(tenantId = "tenant-alpha", actorId = "actor-1", roles = "admin,editor"): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("API /api/v2/fmgmake/standalone-web-application (R22-F38)", () => {
  beforeEach(() => {
    defaultStandaloneWebService.clearStore();
  });

  test("returns 401 when required [SES-1] actor auth headers are missing", async () => {
    const getRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "x-actor-id": "actor-1" },
        body: JSON.stringify({ action: "configure_shell", appTitle: "Test" }),
      })
    );
    expect(postRes.status).toBe(401);

    const deleteRes = await DELETE(new Request(`${BASE_URL}?reset=tokens`, { method: "DELETE" }));
    expect(deleteRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts across GET, POST, and DELETE", async () => {
    const getIdor = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-victim`, {
        method: "GET",
        headers: authHeaders("tenant-attacker"),
      })
    );
    expect(getIdor.status).toBe(403);

    const postIdor = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-attacker"),
        body: JSON.stringify({
          action: "upgrade_tier",
          tenantId: "tenant-victim",
          targetTier: "xm_pro_49",
        }),
      })
    );
    expect(postIdor.status).toBe(403);

    const deleteIdor = await DELETE(
      new Request(`${BASE_URL}?reset=tokens&tenantId=tenant-victim`, {
        method: "DELETE",
        headers: authHeaders("tenant-attacker"),
      })
    );
    expect(deleteIdor.status).toBe(403);
  });

  test("returns 400 on malformed JSON, invalid POST action payload, or missing ?reset=tokens", async () => {
    const badJson = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: "{not-valid-json",
      })
    );
    expect(badJson.status).toBe(400);

    const badAction = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ action: "unknown_action" }),
      })
    );
    expect(badAction.status).toBe(400);

    const badDelete = await DELETE(
      new Request(`${BASE_URL}?reset=invalid`, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(badDelete.status).toBe(400);
  });

  test("serves standalone shell manifest and evaluates Core Web Vitals SLA gate", async () => {
    const getRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders(),
      })
    );
    expect(getRes.status).toBe(200);

    const getBody = await readJson<{
      manifest: StandaloneWebShellManifest;
      routeRegistry: StandaloneWebShellManifest["routes"];
      vitalsBudgetStatus: StandaloneWebShellManifest["vitalsBudget"];
    }>(getRes);

    expect(getBody.manifest.featureId).toBe(FEATURE_ID);
    expect(getBody.routeRegistry).toHaveLength(5);
    expect(getBody.vitalsBudgetStatus.thresholds.lcpMaxMs).toBe(1200);

    const passRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "evaluate_vitals",
          lcpMs: 850,
          cls: 0.01,
          inpMs: 55,
          wcagCriticalViolations: 0,
        }),
      })
    );
    expect(passRes.status).toBe(200);
    const passBody = await readJson<{
      evaluation: VitalsGateResult;
      event: StandaloneWebCloudEvent;
    }>(passRes);
    expect(passBody.evaluation.passed).toBe(true);
    expect(passBody.event.type).toBe(CLOUDEVENT_TYPE);

    const failRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "evaluate_vitals",
          lcpMs: 1450,
          cls: 0.09,
          inpMs: 140,
          wcagCriticalViolations: 1,
        }),
      })
    );
    expect(failRes.status).toBe(200);
    const failBody = await readJson<{ evaluation: VitalsGateResult }>(failRes);
    expect(failBody.evaluation.passed).toBe(false);
    expect(failBody.evaluation.violations).toHaveLength(4);
  });

  test("executes [SES-2] degraded fallback drill and supports token customization + DELETE reset", async () => {
    const configRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "configure_shell",
          appTitle: "Custom Standalone App",
          customTokens: {
            "color.brand.accent": {
              $value: "#16A34A",
              $type: "color",
            },
          },
        }),
      })
    );
    expect(configRes.status).toBe(200);

    const degradeRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "set_degraded_mode",
          active: true,
          reason: "Regional outage drill",
        }),
      })
    );
    expect(degradeRes.status).toBe(200);
    const degradeBody = await readJson<{
      manifest: StandaloneWebShellManifest;
    }>(degradeRes);
    expect(degradeBody.manifest.mode).toBe("degraded_static");
    expect(degradeBody.manifest.routes.map((route) => route.path)).toEqual(["/surveys", "/settings"]);
    expect(degradeBody.manifest.tokens["color.brand.accent"]?.$value).toBe(
      DEFAULT_DTCG_TOKENS["color.brand.accent"]?.$value
    );

    const recoverRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "set_degraded_mode",
          active: false,
        }),
      })
    );
    expect(recoverRes.status).toBe(200);

    const resetRes = await DELETE(
      new Request(`${BASE_URL}?reset=tokens`, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(resetRes.status).toBe(200);
    const resetBody = await readJson<{
      manifest: StandaloneWebShellManifest;
      resetCount: number;
    }>(resetRes);
    expect(resetBody.resetCount).toBe(1);
    expect(resetBody.manifest.tokens["color.brand.accent"]?.$value).toBe(
      DEFAULT_DTCG_TOKENS["color.brand.accent"]?.$value
    );
  });
});
