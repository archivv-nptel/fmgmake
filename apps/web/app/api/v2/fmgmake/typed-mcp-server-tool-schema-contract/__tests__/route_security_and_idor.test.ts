import { beforeEach, describe, expect, test } from "vitest";
import {
  R22_F12_CLOUDEVENT_TYPE,
  R22_F12_CONTRACT_ID,
  R22_F12_CONTRACT_NAME,
  R22_F12_STORAGE_MODEL,
} from "../../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_schema";
import { resetMcpGatewayServiceForTests } from "../handlers";
import * as routeModule from "../route";

const BASE_URL = "http://localhost/api/v2/fmgmake/typed-mcp-server-tool-schema-contract";

function seedTenantTokens() {
  const service = resetMcpGatewayServiceForTests();
  const now = Date.now();
  const issuedAt = new Date(now - 60_000).toISOString();
  const expiresAt = new Date(now + 3_600_000).toISOString();

  service.tokenStore.registerToken({
    tokenId: "tok_tenant_a",
    tenantId: "tenant-a",
    subjectId: "user-a",
    scopes: ["mcp:forms:read", "mcp:forms:publish"],
    issuedAt,
    expiresAt,
    revoked: false,
  });

  service.tokenStore.registerToken({
    tokenId: "tok_tenant_b",
    tenantId: "tenant-b",
    subjectId: "user-b",
    scopes: ["mcp:forms:read", "mcp:forms:publish"],
    issuedAt,
    expiresAt,
    revoked: false,
  });

  return service;
}

describe("R22-F12 Next.js App Router route security, contract exports, and [SES-1] ReBAC IDOR", () => {
  beforeEach(() => {
    seedTenantTokens();
  });

  test("exports ONLY GET and POST from route.ts (Next.js App Router compliance)", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("returns OWN-20 contract discovery metadata on GET", async () => {
    const res = await routeModule.GET(new Request(BASE_URL, { method: "GET" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-mcp-contract-id")).toBe(R22_F12_CONTRACT_ID);
    expect(res.headers.get("x-mcp-contract-name")).toBe(R22_F12_CONTRACT_NAME);

    const body = (await res.json()) as {
      ok: boolean;
      data: {
        contractId: string;
        contractName: string;
        cloudEventType: string;
        storageModel: string;
        tools: unknown[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.contractId).toBe(R22_F12_CONTRACT_ID);
    expect(body.data.contractName).toBe(R22_F12_CONTRACT_NAME);
    expect(body.data.cloudEventType).toBe(R22_F12_CLOUDEVENT_TYPE);
    expect(body.data.storageModel).toBe(R22_F12_STORAGE_MODEL);
    expect(body.data.tools.length).toBeGreaterThanOrEqual(2);
  });

  test("rejects unauthenticated POST requests with 401 and invalid schema arguments with 400", async () => {
    const unauthRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          toolName: "forms.read_schema",
          arguments: { formId: "frm_101" },
        }),
      })
    );
    expect(unauthRes.status).toBe(401);

    const badSchemaRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "user-a",
          authorization: "Bearer tok_tenant_a",
        },
        body: JSON.stringify({
          toolName: "forms.read_schema",
          arguments: { formId: "frm_101", forbiddenExtra: true },
        }),
      })
    );
    expect(badSchemaRes.status).toBe(400);
    const badSchemaBody = (await badSchemaRes.json()) as { ok: boolean; error: { code: string } };
    expect(badSchemaBody.ok).toBe(false);
    expect(badSchemaBody.error.code).toBe("SCHEMA_VALIDATION_FAILED");
  });

  test("blocks [SES-1] cross-tenant IDOR across invoke, capability tokens, HITL transitions, and GET reads", async () => {
    // 1. Cross-tenant invoke body mismatch -> 403
    const crossInvokeRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-b",
          "x-actor-id": "user-b",
          "x-capability-token": "tok_tenant_b",
        },
        body: JSON.stringify({
          tenantId: "tenant-a",
          toolName: "forms.read_schema",
          arguments: { formId: "frm_101" },
        }),
      })
    );
    expect(crossInvokeRes.status).toBe(403);

    // 2. Cross-tenant capability token theft -> 403
    const stolenTokenRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-b",
          "x-actor-id": "user-b",
          "x-capability-token": "tok_tenant_a",
        },
        body: JSON.stringify({
          tenantId: "tenant-b",
          toolName: "forms.read_schema",
          arguments: { formId: "frm_101" },
        }),
      })
    );
    expect(stolenTokenRes.status).toBe(403);

    // 3. Create legitimate tenant-a HITL invocation -> 202
    const createRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "user-a",
          "x-capability-token": "tok_tenant_a",
        },
        body: JSON.stringify({
          toolName: "forms.publish_release",
          arguments: { formId: "frm_900", channel: "production", rolloutPercent: 50 },
        }),
      })
    );
    expect(createRes.status).toBe(202);
    const createdBody = (await createRes.json()) as {
      ok: boolean;
      data: { invocation: { invocationId: string } };
    };
    const invocationId = createdBody.data.invocation.invocationId;

    // 4. Tenant-b tries to GET tenant-a's invocation -> 403 IDOR
    const idorGetRes = await routeModule.GET(
      new Request(`${BASE_URL}?invocationId=${encodeURIComponent(invocationId)}`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-b",
          "x-actor-id": "user-b",
        },
      })
    );
    expect(idorGetRes.status).toBe(403);

    // 5. Tenant-b tries to list tenant-a's invocations -> 403 IDOR
    const idorListRes = await routeModule.GET(
      new Request(`${BASE_URL}?view=invocations&tenantId=tenant-a`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-b",
          "x-actor-id": "user-b",
        },
      })
    );
    expect(idorListRes.status).toBe(403);

    // 6. Tenant-b tries to approve tenant-a's HITL invocation -> 403 IDOR
    const idorApproveRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-b",
          "x-actor-id": "user-b",
        },
        body: JSON.stringify({
          action: "approve",
          invocationId,
          reason: "Unauthorized cross-tenant approval attempt.",
        }),
      })
    );
    expect(idorApproveRes.status).toBe(403);

    // 7. Tenant-a approves with autoExecute -> 200 executed
    const validApproveRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "approver-a",
        },
        body: JSON.stringify({
          action: "approve",
          invocationId,
          autoExecute: true,
          reason: "Tenant-a approval confirmed.",
        }),
      })
    );
    expect(validApproveRes.status).toBe(200);
    const approvedBody = (await validApproveRes.json()) as {
      ok: boolean;
      data: { invocation: { status: string } };
    };
    expect(approvedBody.data.invocation.status).toBe("executed");
  });

  test("returns 503 safe-deny and 202 queued fallback when MCP gateway backend is unavailable", async () => {
    const service = seedTenantTokens();
    service.executor.setAvailable(false);

    const denyRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "user-a",
          "x-capability-token": "tok_tenant_a",
        },
        body: JSON.stringify({
          toolName: "forms.read_schema",
          arguments: { formId: "frm_503" },
          fallbackMode: "safe_deny",
        }),
      })
    );
    expect(denyRes.status).toBe(503);

    const queueRes = await routeModule.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "user-a",
          "x-capability-token": "tok_tenant_a",
        },
        body: JSON.stringify({
          toolName: "forms.read_schema",
          arguments: { formId: "frm_503" },
          fallbackMode: "queue_approval",
        }),
      })
    );
    expect(queueRes.status).toBe(202);
  });
});
