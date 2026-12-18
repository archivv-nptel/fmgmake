import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { CLOUDEVENT_TYPE, computeHiddenFieldSignature } from "../../../../../../../core/conditional";
import { resetDefaultConditionalService } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/conditional-branching-hidden-fields";

const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

const ListBodySchema = z.object({
  featureId: z.string(),
  contractTier: z.string(),
  tenantId: z.string(),
  degradedMode: z.boolean(),
  dags: z.array(
    z.object({
      policyDigest: z.string(),
      definition: z.object({
        dagId: z.string(),
      }),
    })
  ),
  telemetry: z.object({
    sampleCount: z.number(),
    cachedP99Ms: z.number(),
    coldP99Ms: z.number(),
    withinSlo: z.boolean(),
  }),
});

const EvaluateBodySchema = z.object({
  dagId: z.string(),
  nextNodeId: z.string().nullable(),
  matchedEdgeId: z.string().nullable(),
  degradedMode: z.boolean(),
  deduplicated: z.boolean(),
  resolvedHiddenFields: z.record(z.string(), z.string()),
  cloudEvent: z.object({
    type: z.string(),
  }),
});

const DeleteBodySchema = z.object({
  dagId: z.string(),
  deleted: z.boolean(),
});

function authHeaders(
  tenantId: string = "tenant-a",
  actorId: string = "actor-1",
  idempotencyKey?: string
): HeadersInit {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "form:admin,form:evaluator",
  };
  if (idempotencyKey !== undefined) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  return headers;
}

function buildValidDagPayload(dagId: string = "intake-v1", tenantId: string = "tenant-a"): unknown {
  return {
    action: "register_dag",
    dag: {
      dagId,
      tenantId,
      version: "1.0.0",
      entryNodeId: "step-1",
      nodes: [
        { id: "step-1", label: "Budget", order: 0, defaultNextNodeId: "step-2" },
        { id: "step-2", label: "Self-Serve", order: 1, defaultNextNodeId: "step-4" },
        { id: "step-3", label: "Concierge", order: 2, defaultNextNodeId: "step-4" },
        { id: "step-4", label: "Done", order: 3 },
      ],
      edges: [
        {
          id: "edge-concierge",
          fromNodeId: "step-1",
          toNodeId: "step-3",
          priority: 1,
          predicates: [
            { field: "budget", operator: "gt", value: 10000 },
            { field: "partner_tier", operator: "eq", value: "gold" },
          ],
        },
      ],
      hiddenFields: [{ key: "partner_tier", defaultValue: "standard", requiredSignature: true }],
    },
  };
}

describe("R22-F05 HTTP Route (conditional-branching-hidden-fields)", () => {
  beforeEach(() => {
    resetDefaultConditionalService();
  });

  test("returns 401 when ReBAC auth headers are missing", async () => {
    const response = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(response.status).toBe(401);

    const parsed = ErrorBodySchema.parse(await response.json());
    expect(parsed.error.code).toBe("UNAUTHORIZED");
  });

  test("returns 400 when registering a cyclic DAG or omitting Idempotency-Key", async () => {
    const noKeyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1"),
        body: JSON.stringify(buildValidDagPayload()),
      })
    );
    expect(noKeyRes.status).toBe(400);

    const cyclicRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "key-cycle-1"),
        body: JSON.stringify({
          action: "register_dag",
          dag: {
            dagId: "bad-cycle",
            tenantId: "tenant-a",
            version: "1.0.0",
            entryNodeId: "a",
            nodes: [
              { id: "a", label: "A", order: 0 },
              { id: "b", label: "B", order: 1 },
            ],
            edges: [
              {
                id: "ab",
                fromNodeId: "a",
                toNodeId: "b",
                priority: 1,
                predicates: [{ field: "x", operator: "eq", value: 1 }],
              },
              {
                id: "ba",
                fromNodeId: "b",
                toNodeId: "a",
                priority: 1,
                predicates: [{ field: "x", operator: "eq", value: 1 }],
              },
            ],
            hiddenFields: [],
          },
        }),
      })
    );
    expect(cyclicRes.status).toBe(400);
    const parsedError = ErrorBodySchema.parse(await cyclicRes.json());
    expect(parsedError.error.code).toBe("CYCLE_DETECTED");
  });

  test("registers DAG, evaluates branch with signed hidden fields, deduplicates, and reports telemetry on GET", async () => {
    const registerRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "reg-key-1"),
        body: JSON.stringify(buildValidDagPayload()),
      })
    );
    expect(registerRes.status).toBe(201);

    const sig = computeHiddenFieldSignature("tenant-a", "intake-v1", "partner_tier", "gold");

    const evalPayload = {
      action: "evaluate_branch",
      evaluation: {
        dagId: "intake-v1",
        currentNodeId: "step-1",
        answers: { budget: 25000 },
        hiddenFields: [{ key: "partner_tier", value: "gold", signature: sig }],
      },
    };

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "eval-key-1"),
        body: JSON.stringify(evalPayload),
      })
    );
    expect(evalRes.status).toBe(200);
    const evalBody = EvaluateBodySchema.parse(await evalRes.json());
    expect(evalBody.nextNodeId).toBe("step-3");
    expect(evalBody.matchedEdgeId).toBe("edge-concierge");
    expect(evalBody.resolvedHiddenFields["partner_tier"]).toBe("gold");
    expect(evalBody.deduplicated).toBe(false);
    expect(evalBody.cloudEvent.type).toBe(CLOUDEVENT_TYPE);

    const replayRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "eval-key-1"),
        body: JSON.stringify(evalPayload),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = EvaluateBodySchema.parse(await replayRes.json());
    expect(replayBody.deduplicated).toBe(true);

    const listRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-a", "actor-1"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = ListBodySchema.parse(await listRes.json());
    expect(listBody.dags).toHaveLength(1);
    expect(listBody.telemetry.sampleCount).toBe(1);
    expect(listBody.telemetry.withinSlo).toBe(true);
  });

  test("returns 403 on cross-tenant IDOR evaluate and DELETE attempts", async () => {
    const regRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "reg-idor-1"),
        body: JSON.stringify(buildValidDagPayload("secret-dag", "tenant-a")),
      })
    );
    expect(regRes.status).toBe(201);

    const evalIdorRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-b", "actor-2", "eval-idor-1"),
        body: JSON.stringify({
          action: "evaluate_branch",
          evaluation: {
            dagId: "secret-dag",
            currentNodeId: "step-1",
            answers: {},
            hiddenFields: [],
          },
        }),
      })
    );
    expect(evalIdorRes.status).toBe(403);
    const evalErr = ErrorBodySchema.parse(await evalIdorRes.json());
    expect(evalErr.error.code).toBe("FORBIDDEN");

    const delIdorRes = await DELETE(
      new Request(`${BASE_URL}?dagId=secret-dag`, {
        method: "DELETE",
        headers: authHeaders("tenant-b", "actor-2"),
      })
    );
    expect(delIdorRes.status).toBe(403);
    const delErr = ErrorBodySchema.parse(await delIdorRes.json());
    expect(delErr.error.code).toBe("FORBIDDEN");
  });

  test("executes SES-2 degraded fallback drill via POST and skips dynamic jumps", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "reg-deg-1"),
        body: JSON.stringify(buildValidDagPayload("drill-dag", "tenant-a")),
      })
    );

    const toggleRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "deg-toggle-1"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          enabled: true,
        }),
      })
    );
    expect(toggleRes.status).toBe(200);

    const sig = computeHiddenFieldSignature("tenant-a", "drill-dag", "partner_tier", "gold");

    const evalRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "deg-eval-1"),
        body: JSON.stringify({
          action: "evaluate_branch",
          evaluation: {
            dagId: "drill-dag",
            currentNodeId: "step-1",
            answers: { budget: 50000 },
            hiddenFields: [{ key: "partner_tier", value: "gold", signature: sig }],
          },
        }),
      })
    );
    expect(evalRes.status).toBe(200);
    const evalBody = EvaluateBodySchema.parse(await evalRes.json());
    expect(evalBody.degradedMode).toBe(true);
    expect(evalBody.matchedEdgeId).toBeNull();
    expect(evalBody.nextNodeId).toBe("step-2");
  });

  test("deletes an owned DAG via DELETE ?dagId= and removes it from GET", async () => {
    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-a", "actor-1", "reg-del-1"),
        body: JSON.stringify(buildValidDagPayload("temp-dag", "tenant-a")),
      })
    );

    const delRes = await DELETE(
      new Request(`${BASE_URL}?dagId=temp-dag`, {
        method: "DELETE",
        headers: authHeaders("tenant-a", "actor-1"),
      })
    );
    expect(delRes.status).toBe(200);
    const delBody = DeleteBodySchema.parse(await delRes.json());
    expect(delBody.deleted).toBe(true);
    expect(delBody.dagId).toBe("temp-dag");

    const listRes = await GET(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-a", "actor-1"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = ListBodySchema.parse(await listRes.json());
    expect(listBody.dags).toHaveLength(0);
  });
});
