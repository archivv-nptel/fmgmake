import { beforeEach, describe, expect, test } from "vitest";
import {
  FEATURE_ID,
  STORAGE_MODEL,
  isRecord,
} from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import {
  createFrozenSdkRouteRuntime,
  resetFrozenSdkServiceForTests,
  setFrozenSdkServiceForTests,
} from "../handlers";
import * as routeModule from "../route";

const ROUTE_URL =
  "https://fmgmake.meridian.internal/api/v2/fmgmake/frozen-v1-0-openapi-grpc-typed-client-sdks";

function makeHeaders(tenantId: string, principalId: string, roles: string = "admin"): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-meridian-tenant-id": tenantId,
    "x-meridian-principal-id": principalId,
    "x-meridian-roles": roles,
  });
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object response.");
  }
  return parsed;
}

describe("R22-F16 Next.js route security, export hygiene, and [SES-1] ReBAC IDOR denial", () => {
  beforeEach(() => {
    resetFrozenSdkServiceForTests();
  });

  test("exports ONLY GET and POST from Next.js App Router route.ts", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("returns 401 when ReBAC identity headers are missing", async () => {
    const getRes = await routeModule.GET(new Request(ROUTE_URL));
    expect(getRes.status).toBe(401);

    const postRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        body: JSON.stringify({ action: "verify_contract" }),
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("[SES-1] strictly returns 403 IDOR denial for cross-tenant GET, revoke, and gateway key validation", async () => {
    const runtime = createFrozenSdkRouteRuntime();
    setFrozenSdkServiceForTests(runtime.service);

    // 1. Cross-tenant GET ?tenantId=tenant-beta by tenant-alpha -> 403
    const crossGet = await routeModule.GET(
      new Request(`${ROUTE_URL}?tenantId=tenant-beta`, {
        headers: makeHeaders("tenant-alpha", "user-a", "viewer"),
      })
    );
    expect(crossGet.status).toBe(403);
    const crossGetBody = await readJsonObject(crossGet);
    expect(crossGetBody["error"]).toBe("FORBIDDEN_IDOR");

    // 2. Issue a grant for tenant-alpha -> 201
    const issueRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha", "admin-a", "admin"),
        body: JSON.stringify({
          action: "issue_api_key_grant",
          tenantId: "tenant-alpha",
          principalId: "svc-a",
          scopes: ["contracts:read"],
        }),
      })
    );
    expect(issueRes.status).toBe(201);
    const issueBody = await readJsonObject(issueRes);
    const issuedGrant = issueBody["grant"];
    const plaintextKey = issueBody["plaintextKey"];
    expect(isRecord(issuedGrant)).toBe(true);
    expect(typeof plaintextKey).toBe("string");

    const grantId =
      isRecord(issuedGrant) && typeof issuedGrant["grantId"] === "string" ? issuedGrant["grantId"] : "";
    expect(grantId.length).toBeGreaterThan(0);

    // 3. Tenant-beta attempts to revoke tenant-alpha's grantId (object-level IDOR) -> 403
    const idorRevoke = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-beta", "admin-b", "admin"),
        body: JSON.stringify({
          action: "revoke_api_key_grant",
          tenantId: "tenant-beta",
          grantId,
          reason: "malicious_cross_tenant_revoke",
        }),
      })
    );
    expect(idorRevoke.status).toBe(403);
    const idorRevokeBody = await readJsonObject(idorRevoke);
    expect(idorRevokeBody["error"]).toBe("FORBIDDEN_IDOR");

    // 4. Tenant-beta attempts to validate tenant-alpha's API key -> 403
    const idorValidate = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-beta", "user-b", "viewer"),
        body: JSON.stringify({
          action: "validate_gateway_key",
          tenantId: "tenant-beta",
          apiKey: plaintextKey,
          requiredScope: "contracts:read",
        }),
      })
    );
    expect(idorValidate.status).toBe(403);
    const idorValidateBody = await readJsonObject(idorValidate);
    expect(idorValidateBody["error"]).toBe("FORBIDDEN_IDOR");
  });

  test("serves GET overview with degraded-mode headers on [SES-2] fallback and rejects malformed JSON with 400", async () => {
    const runtime = createFrozenSdkRouteRuntime();
    runtime.registry.setBackendAvailable(false);
    setFrozenSdkServiceForTests(runtime.service);

    const getRes = await routeModule.GET(
      new Request(ROUTE_URL, {
        headers: makeHeaders("tenant-alpha", "user-a", "viewer"),
      })
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("x-r22-feature")).toBe(FEATURE_ID);
    expect(getRes.headers.get("x-degraded-mode")).toBe("true");

    const overview = await readJsonObject(getRes);
    expect(overview["storageModel"]).toBe(STORAGE_MODEL);
    expect(overview["degradedMode"]).toBe(true);
    expect(Array.isArray(overview["manifests"])).toBe(true);
    if (Array.isArray(overview["manifests"])) {
      expect(overview["manifests"]).toHaveLength(2);
    }

    const badJsonRes = await routeModule.POST(
      new Request(ROUTE_URL, {
        method: "POST",
        headers: makeHeaders("tenant-alpha", "admin-a", "admin"),
        body: "{invalid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = await readJsonObject(badJsonRes);
    expect(badJsonBody["error"]).toBe("INVALID_JSON");
  });
});
