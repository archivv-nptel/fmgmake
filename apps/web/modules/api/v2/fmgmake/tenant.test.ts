import { beforeEach, describe, expect, test, vi } from "vitest";
import { OrganizationAccessType } from "@formbricks/types/api-key";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { DEFAULT_REQUEST_BODY_LIMIT_BYTES } from "@/app/lib/api/request-body";
import { authenticateApiKeyFromHeaders } from "@/modules/api/lib/api-key-auth";
import { hasOrganizationIdAndAccess } from "@/modules/api/v2/organizations/[organizationId]/lib/utils";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { authorizeTenant, readTenantBody } from "./tenant";

vi.mock("@/modules/api/lib/api-key-auth", () => ({ authenticateApiKeyFromHeaders: vi.fn() }));
vi.mock("@/modules/api/v2/organizations/[organizationId]/lib/utils", () => ({
  hasOrganizationIdAndAccess: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));

const makeRequest = (headers: Record<string, string>, method = "POST", body?: string) =>
  new Request("http://localhost/api/v2/fmgmake", { headers, method, body });
const organization = {
  type: "apiKey" as const,
  apiKeyId: "key1",
  organizationId: "alpha",
  workspacePermissions: [],
  organizationAccess: { accessControl: { read: true, write: true } },
};

describe("organization API credentials", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValue(organization);
    vi.mocked(hasOrganizationIdAndAccess).mockResolvedValue(true);
  });
  test.each(["x-tenant-id", "x-authenticated-tenant-id", "x-meridian-tenant-id", "x-resource-tenant-id"])(
    "treats %s as a constraint only",
    async (name) => {
      vi.mocked(authenticateApiKeyFromHeaders).mockResolvedValueOnce(null);
      expect(await authorizeTenant(makeRequest({ [name]: "alpha" }))).toMatchObject({ status: 401 });
      expect(await authorizeTenant(makeRequest({ [name]: "beta", "x-api-key": "token" }))).toMatchObject({
        status: 403,
      });
      expect(hasOrganizationIdAndAccess).not.toHaveBeenCalled();
    }
  );
  test.each([
    ["POST", OrganizationAccessType.Write],
    ["GET", OrganizationAccessType.Read],
  ] as const)("requires the key's organization permission on %s", async (method, access) => {
    const req = makeRequest({ "x-api-key": "token" }, method);
    expect(await authorizeTenant(req)).toMatchObject({ ok: true, tenantId: "alpha" });
    expect(authenticateApiKeyFromHeaders).toHaveBeenCalledWith(req.headers, {
      allowOrganizationOnlyApiKey: true,
    });
    expect(hasOrganizationIdAndAccess).toHaveBeenCalledWith("alpha", organization, access);
    vi.mocked(hasOrganizationIdAndAccess)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("offline"));
    expect(await authorizeTenant(req)).toMatchObject({ status: 403 });
    expect(await authorizeTenant(req)).toMatchObject({ status: 503 });
  });
  test("rejects ambiguous credentials, control characters and exhausted limits", async () => {
    expect(
      await authorizeTenant(makeRequest({ "x-api-key": "token", authorization: "Bearer other" }))
    ).toMatchObject({ status: 400 });
    expect(await authorizeTenant(makeRequest({ "x-tenant-id": "invalid\u0007" }))).toMatchObject({
      status: 400,
    });
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new TooManyRequestsError("limited"));
    expect(await authorizeTenant(makeRequest({ "x-api-key": "token" }))).toMatchObject({ status: 429 });
    expect(hasOrganizationIdAndAccess).not.toHaveBeenCalled();
  });
  test("caps bytes even without Content-Length and bounds nested objects", async () => {
    for (const [body, status] of [
      ["x".repeat(DEFAULT_REQUEST_BODY_LIMIT_BYTES + 1), 413],
      ["[".repeat(40) + "0" + "]".repeat(40), 422],
      [JSON.stringify("a\u0000b"), 422],
      ["{", 400],
    ] as const) {
      expect(await readTenantBody(makeRequest({}, "POST", body), "corr")).toMatchObject({ status });
    }
    expect(await readTenantBody(makeRequest({}, "POST", "{}"), "corr")).toEqual({ ok: true, body: {} });
  });
});
