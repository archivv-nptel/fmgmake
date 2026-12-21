import { afterEach, expect, test, vi } from "vitest";
import { POST as writeTuple } from "@/app/api/v2/fmgmake/rebac/route";
import { GET as readV2Execution } from "@/app/api/v2/fmgmake/shared-authzed-spicedb-rebac-service/route";
import {
  DELETE as deleteTuple,
  GET as readTuple,
} from "@/app/api/v2/fmgmake/shared-authzed-spicedb-rebac/route";
import { GET } from "@/app/api/v3/rebac-executions/route";
import { flushAfter } from "@/integration/after";
import { callRoute, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { resetDb } from "@/integration/reset-db";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";

// Route tests run outside a Next request. Drain the real audit callbacks after the response.
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
afterEach(flushAfter);
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

test("exchanges a real MCP receipt with v3 and checks the organization grant on every surface", async () => {
  await resetDb();
  const owner = await seedOwner("policy-owner");
  const other = await seedOwner("different-owner");
  const apiKey = await createOwnerApiKey(owner);
  const foreignKey = await createOwnerApiKey(other);
  const restricted = await createApiKey(owner.organizationId, owner.userId, {
    label: "No organization access",
    workspacePermissions: [{ workspaceId: owner.workspaceId, permission: "manage" }],
    organizationAccess: { accessControl: { read: false, write: false } },
  });
  await synchronizeAuthzedIntegrationFixture();
  const input = {
    idempotencyKey: "v3-mcp-interop",
    data: {
      schemaVersion: "v1",
      payload: {
        operation: "compile_policy_dag",
        dag: { nodes: [{ id: "check", kind: "check", label: "check", dependsOn: [] }] },
      },
    },
  };
  const refused = await callMcpTool({ apiKey: restricted.actualKey }, "create_rebac_execution", input);
  expect(refused.result?.isError).toBe(true);
  expect(refused.result?.structuredContent).toMatchObject({ error: { status: 403 } });
  const created = await callMcpTool({ apiKey }, "create_rebac_execution", input);
  expect(succeeded(created), toolText(created)).toBe(true);
  expect(created.result?.structuredContent).toMatchObject({ data: { status: "COMPLETED", replayed: false } });
  const receipt = created.result?.structuredContent?.data as { id: string; auditChecksum: string };
  const query = { id: receipt.id };
  const path = "/api/v3/rebac-executions";
  const read = await callRoute(GET, { apiKey, path, query });
  expect(read.status).toBe(200);
  expect(read.body.data.auditChecksum).toEqual(receipt.auditChecksum);
  const compatPath = "/api/v2/fmgmake/shared-authzed-spicedb-rebac-service";
  const compat = await callRoute(readV2Execution, { apiKey, path: compatPath, query });
  expect(compat.status).toBe(200);
  expect(compat.body.state).toMatchObject({
    tenant_id: owner.organizationId,
    id: receipt.id,
    audit_checksum: receipt.auditChecksum,
  });
  expect((await callRoute(readV2Execution, { apiKey: foreignKey, path: compatPath, query })).status).toBe(
    404
  );
  const replay = await callMcpTool({ apiKey }, "create_rebac_execution", input);
  expect(replay.result?.structuredContent).toMatchObject({
    data: { id: query.id, replayed: true, auditChecksum: receipt.auditChecksum },
  });
  const cross = await callRoute(GET, { apiKey: foreignKey, path, query });
  expect(cross.status).toBe(404);
  const foreign = await callMcpTool({ apiKey: foreignKey }, "get_rebac_execution", query);
  expect(foreign.result?.structuredContent).toMatchObject({ error: { status: 404 } });
  expect(toolText(foreign)).not.toContain(receipt.auditChecksum);
  const own = await callMcpTool({ apiKey }, "get_rebac_execution", query);
  expect(own.result?.structuredContent).toMatchObject({
    data: { id: receipt.id, auditChecksum: receipt.auditChecksum },
  });
});

test("keeps the original v2 CRUD aliases interoperable without permitting tenant substitution", async () => {
  await resetDb();
  const owner = await seedOwner("tuple-owner");
  const foreign = await seedOwner("tuple-foreign");
  const apiKey = await createOwnerApiKey(owner);
  const foreignKey = await createOwnerApiKey(foreign);
  const body = {
    objectType: "survey",
    objectId: "example",
    relation: "viewer",
    subjectType: "user",
    subjectId: owner.userId,
  };
  const original = "/api/v2/fmgmake/rebac";
  const alias = "/api/v2/fmgmake/shared-authzed-spicedb-rebac";
  const created = await callRoute(writeTuple, { apiKey, path: original, method: "POST", body });
  expect(created.status).toBe(201);
  const id = created.body.tuple.id;
  expect(id).toBeTruthy();
  const same = await callRoute(readTuple, { apiKey, path: alias, query: { id } });
  expect(same.body.item).toEqual(created.body.tuple);
  const impersonate = await callRoute(writeTuple, {
    apiKey: foreignKey,
    path: original,
    method: "POST",
    body: { ...body, tenantId: owner.organizationId },
  });
  expect(impersonate.status).toBe(403);
  expect((await callRoute(readTuple, { apiKey: foreignKey, path: alias, query: { id } })).status).toBe(404);
  const revoked = await callRoute(deleteTuple, { apiKey, path: alias, method: "DELETE", query: { id } });
  expect(revoked.body.revoked).toBe(true);
  expect((await callRoute(readTuple, { apiKey, path: alias, query: { id } })).status).toBe(404);
});
