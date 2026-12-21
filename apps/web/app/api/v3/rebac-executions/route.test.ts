import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import { zRebacExecution } from "@formbricks/api-v3-schemas";
import { OrganizationAccessType } from "@formbricks/types/api-key";
import { authenticateRequest } from "@/app/api/v1/auth";
import { hasOrganizationIdAndAccess } from "@/modules/api/v2/organizations/[organizationId]/lib/utils";
import { getRebacRuntime } from "@/modules/rebac/runtime";
import { SharedAuthzedRebacAdapter } from "../../../../../../core/shared/shared_authzed_spicedb_rebac_service_adapter";
import { SharedAuthzedRebacService } from "../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";
import { createExecution } from "./operations";
import { GET, POST } from "./route";

vi.unmock("node:crypto");
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/api/v2/organizations/[organizationId]/lib/utils", () => ({
  hasOrganizationIdAndAccess: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/modules/rebac/runtime", () => ({ getRebacRuntime: vi.fn() }));
vi.mock("@/app/api/v3/lib/audit", () => ({ buildV3AuditLog: vi.fn(), queueV3AuditLog: vi.fn() }));

const key = {
  type: "apiKey" as const,
  apiKeyId: "key",
  organizationId: "org-a",
  workspacePermissions: [],
  organizationAccess: { accessControl: { read: true, write: true } },
};
const url = "http://localhost/api/v3/rebac-executions";
const body = {
  schemaVersion: "v1",
  payload: {
    operation: "compile_policy_dag",
    dag: { nodes: [{ kind: "check", label: "example", id: "a", dependsOn: [] }] },
  },
};
const post = (data: unknown = body, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "test",
        "idempotency-key": "key",
        ...headers,
      },
      body: JSON.stringify(data),
    }),
    {}
  );
const get = (id: string) => GET(new NextRequest(url + "?id=" + id, { headers: { "x-api-key": "test" } }), {});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authenticateRequest).mockResolvedValue(key);
  vi.mocked(hasOrganizationIdAndAccess).mockResolvedValue(true);
  const adapter = new SharedAuthzedRebacAdapter({ standaloneLocalOnly: true });
  vi.mocked(getRebacRuntime).mockReturnValue({
    adapter,
    service: new SharedAuthzedRebacService({ adapter }),
  });
});

test("authenticates before reading data and refuses conflicting credentials or tenant hints", async () => {
  vi.mocked(authenticateRequest).mockResolvedValueOnce(null);
  expect((await post()).status).toBe(401);
  expect(authenticateRequest).toHaveBeenCalledWith(expect.anything(), { allowOrganizationOnlyApiKey: true });
  expect((await post(body, { "x-tenant-id": "org-b" })).status).toBe(403);
  expect((await post(body, { authorization: "Bearer alternate" })).status).toBe(403);
  vi.mocked(hasOrganizationIdAndAccess).mockResolvedValue(false);
  expect((await post()).status).toBe(403);
  expect((await get("missing")).status).toBe(403);
  expect(getRebacRuntime).not.toHaveBeenCalled();
});

test("only accepts the strict, versioned contract and a bounded key", async () => {
  for (const bad of [
    { ...body, tenant_id: "org-b" },
    { ...body, schemaVersion: "v2" },
    { ...body, payload: { ...body.payload, typo: 1 } },
  ]) {
    expect((await post(bad)).status).toBe(400);
  }
  for (const invalid of ["", "a,b", "x".repeat(257)])
    expect((await post(body, { "idempotency-key": invalid })).status).toBe(400);
  expect(getRebacRuntime).not.toHaveBeenCalled();
});

test("the REST and MCP operation share replay, scope and conflict handling", async () => {
  const first = await post();
  expect(first.status).toBe(200);
  expect(hasOrganizationIdAndAccess).toHaveBeenCalledWith("org-a", key, OrganizationAccessType.Write);
  const result = zRebacExecution.parse((await first.json()).data);
  expect(result).toMatchObject({ status: "COMPLETED", replayed: false });
  const read = await get(result.id);
  expect(read.status).toBe(200);
  expect(hasOrganizationIdAndAccess).toHaveBeenCalledWith("org-a", key, OrganizationAccessType.Read);
  expect((await read.json()).data).toEqual(result);
  const context = {
    authentication: key,
    instance: "/api/mcp",
    requestId: "mcp",
    body,
    idempotencyKey: "key",
  };
  const replay = await createExecution(context);
  expect((await replay.json()).data).toEqual({ ...result, replayed: true });
  expect((await createExecution({ ...context, authentication: null })).status).toBe(403);
  expect((await post({ ...body, payload: { operation: "health_probe" } })).status).toBe(409);
  vi.mocked(authenticateRequest).mockResolvedValue({ ...key, organizationId: "org-b" });
  expect((await get(result.id)).status).toBe(404);
  expect((await get("nonexistent")).status).toBe(404);
});

test("streams progress with no caching", async () => {
  const response = await post(body, { accept: "text/event-stream" });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("cache-control")).toContain("no-store");
  const wire = await response.text();
  expect(wire).toContain("event: state_transition");
  expect(wire).toContain("event: cloudevent");
  expect(wire).toContain("event: done");
  expect(wire).toContain('"status":"COMPLETED"');
});
