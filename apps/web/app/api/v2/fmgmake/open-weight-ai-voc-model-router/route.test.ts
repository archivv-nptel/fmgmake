import { describe, expect, test } from "vitest";
import { OpenWeightVocModelRouterService } from "../../../../../../../core/open-weight-voc-models";
import { handleGet, handlePost } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/open-weight-ai-voc-model-router";

describe("open-weight-ai-voc-model-router API", () => {
  test("GET returns approved and quarantined model matrices and deployment combos", async () => {
    const response = GET(new Request(BASE_URL, { method: "GET" }));
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      registry: {
        approved: { name: string }[];
        quarantined: { name: string }[];
        combos: { tier: string }[];
      };
      runs: unknown[];
    };
    expect(payload.registry.approved).toHaveLength(8);
    expect(payload.registry.quarantined).toHaveLength(5);
    expect(payload.registry.combos).toHaveLength(3);
    expect(payload.runs).toEqual([]);
  });

  test("POST validate_model_license approves Apache-2.0 models and blocks quarantined NC traps with 422", async () => {
    const service = new OpenWeightVocModelRouterService();

    const okRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "validate_model_license",
          modelName: "Qwen3-30B-A3B",
        }),
      }),
      service
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { result: { allowed: boolean } };
    expect(okJson.result.allowed).toBe(true);

    const blockedRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "validate_model_license",
          modelName: "TabPFN-3.5",
        }),
      }),
      service
    );
    expect(blockedRes.status).toBe(422);
    const blockedJson = (await blockedRes.json()) as {
      result: { allowed: boolean; complianceCode: string; recommendedAlternative: string };
    };
    expect(blockedJson.result.allowed).toBe(false);
    expect(blockedJson.result.complianceCode).toBe("NON_COMMERCIAL_QUARANTINED");
    expect(blockedJson.result.recommendedAlternative).toBe("LightGBM");
  });

  test("POST select_combo_economics returns unit economics within cost band and gross margin >= 97%", async () => {
    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "select_combo_economics",
          tier: "budget",
          responseCount: 200_000,
        }),
      })
    );
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      economics: {
        gpuHardware: string;
        costPer100kResponsesUsd: number;
        totalInfraCostUsd: number;
        grossMarginPercent: number;
        meetsCostTargetBand: boolean;
        meetsGrossMarginTarget: boolean;
      };
    };
    expect(payload.economics.gpuHardware).toBe("A40/L4");
    expect(payload.economics.costPer100kResponsesUsd).toBe(0.28);
    expect(payload.economics.totalInfraCostUsd).toBe(0.56);
    expect(payload.economics.grossMarginPercent).toBeGreaterThanOrEqual(97);
    expect(payload.economics.meetsCostTargetBand).toBe(true);
    expect(payload.economics.meetsGrossMarginTarget).toBe(true);
  });

  test("POST run_voc_pipeline isolates runs per tenant and GET returns only that tenant's runs", async () => {
    const service = new OpenWeightVocModelRouterService();

    const runARes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": "tenant-a" },
        body: JSON.stringify({
          action: "run_voc_pipeline",
          tier: "balanced",
          responses: [
            {
              customerId: "acct-1",
              text: "Checkout broken and slow, planning to cancel and switch competitor",
              rating: 1,
            },
          ],
        }),
      }),
      service
    );
    expect(runARes.status).toBe(200);

    const runBRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": "tenant-b" },
        body: JSON.stringify({
          action: "run_voc_pipeline",
          tier: "enterprise",
          responses: [{ customerId: "acct-2", text: "Analytics dashboards load instantaneously", rating: 5 }],
        }),
      }),
      service
    );
    expect(runBRes.status).toBe(200);

    const getA = handleGet(new Request(`${BASE_URL}?tenantId=tenant-a`), service);
    const getB = handleGet(new Request(`${BASE_URL}?tenantId=tenant-b`), service);
    const jsonA = (await getA.json()) as { runs: { tenantId: string }[] };
    const jsonB = (await getB.json()) as { runs: { tenantId: string }[] };

    expect(jsonA.runs).toHaveLength(1);
    expect(jsonA.runs[0]?.tenantId).toBe("tenant-a");
    expect(jsonB.runs).toHaveLength(1);
    expect(jsonB.runs[0]?.tenantId).toBe("tenant-b");
  });

  test("POST run_voc_pipeline blocks quarantined requestedModels with 422 compliance error", async () => {
    const service = new OpenWeightVocModelRouterService();
    const response = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "run_voc_pipeline",
          tenantId: "tenant-compliance",
          tier: "balanced",
          requestedModels: ["Jina Embeddings v3 NC"],
          responses: [{ customerId: "c-1", text: "Need better export speed" }],
        }),
      }),
      service
    );

    expect(response.status).toBe(422);
    const payload = (await response.json()) as {
      code: string;
      modelName: string;
      recommendedAlternative: string;
    };
    expect(payload.code).toBe("NON_COMMERCIAL_LICENSE_BLOCKED");
    expect(payload.modelName).toBe("Jina Embeddings v3 NC");
    expect(payload.recommendedAlternative).toBe("Qwen3-Embedding-0.6B");
  });

  test("POST rejects invalid actions and missing tenantId with 400", async () => {
    const service = new OpenWeightVocModelRouterService();

    const missingTenantRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "run_voc_pipeline",
          tier: "budget",
          responses: [{ customerId: "c-1", text: "Hello" }],
        }),
      }),
      service
    );
    expect(missingTenantRes.status).toBe(400);

    const badActionRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "unknown_action" }),
      }),
      service
    );
    expect(badActionRes.status).toBe(400);
  });
});
