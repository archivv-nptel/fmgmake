import { describe, expect, test } from "vitest";
import {
  type PrincipalResolver,
  authenticateFmgMakeRequest,
  buildAuthErrorResponse,
  rejectSpoofedIdentityOnly,
} from "./fmgmake-auth";

const stubResolver: PrincipalResolver = async ({ apiKey, bearerToken, sessionCookie }) => {
  if (apiKey === "valid-admin-key") {
    return { actorId: "usr_admin", tenantId: "ten_alpha", roles: ["admin"], authMethod: "api_key" };
  }
  if (apiKey === "empty-roles-key") {
    return { actorId: "usr_empty", tenantId: "ten_alpha", roles: [], authMethod: "api_key" };
  }
  if (bearerToken === "valid-viewer-jwt") {
    return { actorId: "usr_view", tenantId: "ten_alpha", roles: ["viewer"], authMethod: "api_key" };
  }
  if (sessionCookie === "valid-session-tok") {
    return { actorId: "usr_sess", tenantId: "ten_beta", roles: ["editor"], authMethod: "session" };
  }
  return null;
};

describe("FmgMake v2 Auth & RBAC Guard (Security Regression Suite)", () => {
  test("rejects anonymous request with 401 UNAUTHENTICATED", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo");
    const res = await authenticateFmgMakeRequest(req, { resolvePrincipal: stubResolver });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(401);
      expect(res.code).toBe("UNAUTHENTICATED");
    }
  });

  test("rejects spoofed x-tenant-id/x-actor-roles/x-actor-permissions headers without credentials", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: {
        "x-tenant-id": "ten_alpha",
        "x-actor-id": "usr_admin",
        "x-actor-roles": "admin,owner",
        "x-actor-permissions": "*",
      },
    });
    expect(rejectSpoofedIdentityOnly(req)).toBe(true);
    const res = await authenticateFmgMakeRequest(req, {
      requiredRoles: ["admin"],
      resolvePrincipal: stubResolver,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(401);
      expect(res.code).toBe("UNAUTHENTICATED");
    }
  });

  test("accepts valid x-api-key and returns verified principal", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { "x-api-key": "valid-admin-key" },
    });
    const res = await authenticateFmgMakeRequest(req, {
      requiredRoles: ["admin"],
      requestedTenantId: "ten_alpha",
      resolvePrincipal: stubResolver,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.principal.actorId).toBe("usr_admin");
      expect(res.principal.tenantId).toBe("ten_alpha");
    }
  });

  test("rejects cross-tenant requestedTenantId and mismatched x-tenant-id header with 403", async () => {
    const req1 = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { "x-api-key": "valid-admin-key" },
    });
    const res1 = await authenticateFmgMakeRequest(req1, {
      requestedTenantId: "ten_victim",
      resolvePrincipal: stubResolver,
    });
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.status).toBe(403);
      expect(res1.code).toBe("TENANT_MISMATCH");
    }

    const req2 = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { "x-api-key": "valid-admin-key", "x-tenant-id": "ten_victim" },
    });
    const res2 = await authenticateFmgMakeRequest(req2, { resolvePrincipal: stubResolver });
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.status).toBe(403);
      expect(res2.code).toBe("TENANT_HEADER_MISMATCH");
    }
  });

  test("regression (PR #76): fails closed with 403 FORBIDDEN_ROLE when principal has empty roles", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { "x-api-key": "empty-roles-key" },
    });
    const res = await authenticateFmgMakeRequest(req, {
      requiredRoles: ["admin"],
      resolvePrincipal: stubResolver,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(403);
      expect(res.code).toBe("FORBIDDEN_ROLE");
    }
  });

  test("regression (role downgrade): rejects viewer attempting editor/admin action", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { authorization: "Bearer valid-viewer-jwt" },
    });
    const res = await authenticateFmgMakeRequest(req, {
      requiredRoles: ["editor", "admin"],
      resolvePrincipal: stubResolver,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(403);
      expect(res.code).toBe("FORBIDDEN_ROLE");
      const httpRes = buildAuthErrorResponse(res);
      expect(httpRes.status).toBe(403);
      expect(httpRes.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("accepts valid __Secure-next-auth.session-token cookie with matching role", async () => {
    const req = new Request("https://app.fmgmake.test/api/v2/fmgmake/demo", {
      headers: { cookie: "theme=dark; __Secure-next-auth.session-token=valid-session-tok" },
    });
    const res = await authenticateFmgMakeRequest(req, {
      requiredRoles: ["editor"],
      requestedTenantId: "ten_beta",
      resolvePrincipal: stubResolver,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.principal.authMethod).toBe("session");
      expect(res.principal.actorId).toBe("usr_sess");
    }
  });
});
