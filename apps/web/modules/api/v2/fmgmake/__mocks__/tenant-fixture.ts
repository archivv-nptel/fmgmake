import { vi } from "vitest";

// Only test fixture keys resolve. Tenant headers are never a credential, even in the route tests.
vi.mock("@/modules/api/lib/api-key-auth", () => ({
  authenticateApiKeyFromHeaders: async (headers: Headers) => {
    const key = headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "");
    if (!key?.startsWith("fixture-key-")) return null;
    return {
      type: "apiKey",
      apiKeyId: key,
      organizationId: key.slice("fixture-key-".length),
      workspacePermissions: [],
    };
  },
}));
vi.mock("@/modules/api/v2/organizations/[organizationId]/lib/utils", () => ({
  hasOrganizationIdAndAccess: async () => true,
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: async () => undefined }));
