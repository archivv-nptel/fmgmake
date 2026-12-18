import { beforeEach, describe, expect, test } from "vitest";
import { defaultAnswerPipingMathService } from "../../../../../../../core/answer-piping-math";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/dynamic-answer-piping-math-engine";

function buildPostRequest(body: unknown, tenantId?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function buildGetRequest(query: string, tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(`${BASE_URL}${query}`, {
    method: "GET",
    headers,
  });
}

describe("api/v2/fmgmake/dynamic-answer-piping-math-engine", () => {
  beforeEach(() => {
    defaultAnswerPipingMathService.reset();
  });

  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = await GET(buildGetRequest(""));
    expect(getRes.status).toBe(401);

    const postRes = await POST(buildPostRequest({ action: "evaluate", expression: "2 + 2" }));
    expect(postRes.status).toBe(401);
  });

  test("evaluates expressions and handles division-by-zero guards via POST", async () => {
    const okRes = await POST(
      buildPostRequest(
        {
          action: "evaluate",
          expression: "clamp(round(price * qty / divisor, 2), 10, 500)",
          variables: { price: 33.335, qty: 3, divisor: 1 },
        },
        "tenant-1"
      )
    );
    expect(okRes.status).toBe(200);
    const okPayload: unknown = await okRes.json();
    expect(okPayload).toEqual({
      result: { ok: true, value: 100.01, usedFallback: false },
    });

    const fallbackRes = await POST(
      buildPostRequest(
        {
          action: "evaluate",
          expression: "100 / 0",
          fallbackValue: 0,
        },
        "tenant-1"
      )
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackPayload: unknown = await fallbackRes.json();
    expect(fallbackPayload).toEqual({
      result: { ok: true, value: 0, usedFallback: true },
    });

    const errRes = await POST(
      buildPostRequest(
        {
          action: "evaluate",
          expression: "100 / 0",
        },
        "tenant-1"
      )
    );
    expect(errRes.status).toBe(422);
  });

  test("renders piped templates with XSS sanitization and fallback defaults", async () => {
    const res = await POST(
      buildPostRequest(
        {
          action: "render",
          template: "Hello {{first_name}}, {{company|your team}} owes ${{total}}",
          answers: {
            first_name: '<img src=x onerror="alert(1)">',
            base: 250,
            taxRate: 0.1,
          },
          formulas: {
            total: "round(base * (1 + taxRate), 2)",
          },
        },
        "tenant-1"
      )
    );

    expect(res.status).toBe(200);
    const payload: unknown = await res.json();
    expect(payload).toEqual({
      result: {
        rendered: "Hello &lt;img src=x onerror=&quot;alert(1)&quot;&gt;, your team owes $275",
        computedValues: { total: 275 },
        missingVariables: [],
        formulaErrors: {},
      },
    });
  });

  test("creates, lists, and executes tenant-scoped formula rules", async () => {
    const createRes = await POST(
      buildPostRequest(
        {
          action: "create_rule",
          name: "quote",
          expression: "max(seats * 20, 100)",
          template: "Estimate for {{company|your team}}: ${{quote}}",
          fallbackValue: 100,
        },
        "tenant-alpha"
      )
    );
    expect(createRes.status).toBe(201);

    const listRes = await GET(buildGetRequest("", "tenant-alpha"));
    expect(listRes.status).toBe(200);
    const listData: unknown = await listRes.json();
    expect(listData).toMatchObject({
      tenantId: "tenant-alpha",
      rules: [{ id: "rule-1", name: "quote" }],
    });

    const execRes = await POST(
      buildPostRequest(
        {
          action: "execute_rule",
          ruleId: "rule-1",
          answers: { company: "Acme <Corp>", seats: 8 },
        },
        "tenant-alpha"
      )
    );
    expect(execRes.status).toBe(200);
    const execData: unknown = await execRes.json();
    expect(execData).toMatchObject({
      evaluation: { ok: true, value: 160, usedFallback: false },
      render: { rendered: "Estimate for Acme &lt;Corp&gt;: $160" },
    });
  });

  test("enforces 403 cross-tenant isolation on GET and POST", async () => {
    await POST(
      buildPostRequest(
        {
          action: "create_rule",
          name: "quote",
          expression: "seats * 15",
          template: "Total: ${{quote}}",
        },
        "tenant-owner"
      )
    );

    const crossGet = await GET(buildGetRequest("?ruleId=rule-1", "tenant-other"));
    expect(crossGet.status).toBe(403);

    const crossQueryTenant = await GET(buildGetRequest("?tenantId=tenant-owner", "tenant-other"));
    expect(crossQueryTenant.status).toBe(403);

    const crossExec = await POST(
      buildPostRequest(
        {
          action: "execute_rule",
          ruleId: "rule-1",
          answers: { seats: 4 },
        },
        "tenant-other"
      )
    );
    expect(crossExec.status).toBe(403);

    const crossBodyTenant = await POST(
      buildPostRequest(
        {
          action: "evaluate",
          tenantId: "tenant-owner",
          expression: "1 + 1",
        },
        "tenant-other"
      )
    );
    expect(crossBodyTenant.status).toBe(403);
  });

  test("returns 400 for unsupported actions and invalid request bodies", async () => {
    const unsupported = await POST(buildPostRequest({ action: "unknown_op" }, "tenant-1"));
    expect(unsupported.status).toBe(400);

    const invalidJson = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-1",
        },
        body: "not-json",
      })
    );
    expect(invalidJson.status).toBe(400);
  });
});
