import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  ConditionalGovernanceAdapter,
  type ConditionalPoolClientLike,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_adapter";
import {
  F05_CLOUDEVENT_TYPE,
  F05_CONTRACT_VERSION,
  F05_ENTITY_NAME,
  F05_FALLBACK_BUDGET_MS,
  F05_FEATURE_ID,
  F05_REUSE_ENTITY,
  F05_VERIFICATION_CACHED_P99_BUDGET_MS,
  F05_VERIFICATION_COLD_P99_BUDGET_MS,
  OWN19_CONTRACT_ID,
  sha256Hex,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_schema";
import { ConditionalBranchingHiddenFieldsService } from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_service";
import { setConditionalServiceForTesting } from "../handlers";
import { GET, POST } from "../route";

vi.mock("@/lib/authzed", () => ({
  isAuthzedEnabled: () => true,
  checkAuthzedHealth: async () => ({ status: "healthy" as const, latencyMs: 2 }),
}));

const BASE_URL = "http://localhost:3000/api/v2/fmgmake/conditional-branching-hidden-fields";

function makeValidBody(ruleSetId = "rs_route_01", score = 10) {
  return {
    schemaVersion: F05_CONTRACT_VERSION,
    ruleSetId,
    surveyId: "surv_route_01",
    currentNodeId: "q_entry",
    answers: { score, plan: "enterprise" },
    incomingHiddenFields: { utm_campaign: "q1_launch" },
    hiddenFieldPolicy: {
      allowedKeys: ["utm_campaign", "routing_tier"],
      denyKeys: ["raw_secret"],
      scrubPiiOnExternalRoute: true,
      strictBoundaryEnforcement: true,
    },
    rules: [
      {
        nodeId: "r_vip_branch",
        priority: 10,
        dependsOn: [] as string[],
        predicates: [{ field: "score", operator: "gte", value: 9 }],
        matchMode: "all",
        targetQuestionId: "q_vip_thanks",
        hiddenFieldActions: [
          { key: "routing_tier", mode: "inject", value: "vip", classification: "internal" },
        ],
        failClosed: true,
      },
    ],
    openMls: {
      groupId: "grp_f05_route",
      epoch: 1,
      ciphersuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
      keyPackageThumbprint: "abcdef0123456789abcdef0123456789",
    },
  };
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].toSorted((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

describe("R22-F05 Route Security (OWN-19, IDOR, OpenMLS), Streaming, gRPC/Admin APIs & SLA Benchmarks", () => {
  beforeEach(() => {
    const fastPool: ConditionalPoolClientLike = {
      async checkRebacGrpc() {
        return true;
      },
      async attestPolicyEvaluation(input) {
        return {
          approved: true,
          attestationDigest: sha256Hex(`attest:${input.outcome.evaluationDigest}`),
        };
      },
    };
    setConditionalServiceForTesting(
      new ConditionalBranchingHiddenFieldsService({
        adapter: new ConditionalGovernanceAdapter({ poolClient: fastPool }),
      })
    );
  });

  test("returns OWN-19 metadata and SLA budgets on GET ?mode=health", async () => {
    const res = await GET(new NextRequest(`${BASE_URL}?mode=health`, { method: "GET" }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.featureId).toBe(F05_FEATURE_ID);
    expect(data.entityName).toBe(F05_ENTITY_NAME);
    expect(data.cloudEventType).toBe(F05_CLOUDEVENT_TYPE);
    expect(data.own19.contractId).toBe(OWN19_CONTRACT_ID);
    expect(data.own19.reuseEntity).toBe(F05_REUSE_ENTITY);
    expect(data.authzed.status).toBe("healthy");
    expect(data.slaBudgetsMs.verificationCachedP99).toBe(F05_VERIFICATION_CACHED_P99_BUDGET_MS);
    expect(data.slaBudgetsMs.verificationColdP99).toBe(F05_VERIFICATION_COLD_P99_BUDGET_MS);
    expect(data.slaBudgetsMs.ses2Fallback).toBe(F05_FALLBACK_BUDGET_MS);
  });

  test("enforces auth (401), IDOR mismatch (403), control-char header (400), and OpenMLS downgrade (403)", async () => {
    // 1. Missing auth -> 401
    const unauth = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { "idempotency-key": "idem_unauth", "content-type": "application/json" },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(unauth.status).toBe(401);

    // 2. IDOR cross-tenant header mismatch -> 403
    const idor = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_alpha",
          "x-tenant-id": "tenant_victim",
          "idempotency-key": "idem_idor",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(idor.status).toBe(403);

    // 3. Control character header injection -> 400
    const ctrl = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_alpha",
          "idempotency-key": "idem_ctrl",
          "x-correlation-id": "bad\x07header",
          "content-type": "application/json",
        },
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(ctrl.status).toBe(400);

    // 4. OpenMLS ciphersuite downgrade -> 403
    const downgraded = makeValidBody();
    downgraded.openMls.ciphersuite = "MLS_WEAK_EXPORT_NULL_SHA1";
    const mlsRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_alpha",
          "idempotency-key": "idem_mls",
          "content-type": "application/json",
        },
        body: JSON.stringify(downgraded),
      })
    );
    expect(mlsRes.status).toBe(403);
    const mlsErr = await mlsRes.json();
    expect(mlsErr.error.code).toBe("OPENMLS_DOWNGRADE_REJECTED");
  });

  test("rejects missing Idempotency-Key (400), invalid JSON (400), schema errors (422), DAG cycles (422), and boundary violations (403)", async () => {
    const authHeaders = {
      authorization: "Bearer tenant:tenant_alpha",
      "content-type": "application/json",
    };

    const noIdem = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(makeValidBody()),
      })
    );
    expect(noIdem.status).toBe(400);

    const badJson = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "idempotency-key": "idem_bad_json" },
        body: "{not-json",
      })
    );
    expect(badJson.status).toBe(400);

    const badSchema = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "idempotency-key": "idem_bad_schema" },
        body: JSON.stringify({ schemaVersion: "1.0.0" }),
      })
    );
    expect(badSchema.status).toBe(422);

    // DAG cycle -> 422
    const cycleBody = makeValidBody("rs_cycle");
    cycleBody.rules = [
      {
        nodeId: "n1",
        priority: 1,
        dependsOn: ["n2"],
        predicates: [],
        matchMode: "all",
        targetQuestionId: "q2",
        hiddenFieldActions: [],
        failClosed: true,
      },
      {
        nodeId: "n2",
        priority: 2,
        dependsOn: ["n1"],
        predicates: [],
        matchMode: "all",
        targetQuestionId: "q3",
        hiddenFieldActions: [],
        failClosed: true,
      },
    ];
    const cycleRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "idempotency-key": "idem_cycle" },
        body: JSON.stringify(cycleBody),
      })
    );
    expect(cycleRes.status).toBe(422);

    // Fail-closed boundary violation -> 403
    const boundaryBody = makeValidBody("rs_boundary");
    boundaryBody.rules[0].hiddenFieldActions = [
      { key: "raw_secret", mode: "inject", value: "forbidden", classification: "restricted" },
    ];
    const boundaryRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: { ...authHeaders, "idempotency-key": "idem_boundary" },
        body: JSON.stringify(boundaryBody),
      })
    );
    expect(boundaryRes.status).toBe(403);
  });

  test("supports JSON, SSE, and NDJSON streaming with CloudEvent emission and idempotency replay", async () => {
    const body = makeValidBody("rs_stream_01");

    // 1. JSON fresh (201)
    const jsonRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_json",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(jsonRes.status).toBe(201);
    const jsonData = await jsonRes.json();
    expect(jsonData.cloudEvent.type).toBe(F05_CLOUDEVENT_TYPE);
    expect(jsonData.outcome.nextQuestionId).toBe("q_vip_thanks");
    expect(jsonData.outcome.resolvedHiddenFields.routing_tier).toBe("vip");
    expect(jsonData.progressFrames).toHaveLength(5);

    // 2. JSON idempotent replay (200)
    const replayRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_json",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");

    // 3. SSE stream
    const sseRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_sse",
          accept: "text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: validating_dag");
    expect(sseText).toContain("event: signing_audit_chain");
    expect(sseText).toContain("event: result");

    // 4. NDJSON stream
    const ndjsonRes = await POST(
      new NextRequest(BASE_URL, {
        method: "POST",
        headers: {
          authorization: "Bearer tenant:tenant_stream",
          "idempotency-key": "idem_stream_ndjson",
          accept: "application/x-ndjson",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      })
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
    const ndjsonLines = (await ndjsonRes.text()).trim().split("\n");
    expect(ndjsonLines).toHaveLength(6);
  });

  test("serves gRPC Low-Latency Check and Admin REST API with 100% audit chain verification", async () => {
    // Seed 2 evaluations
    for (let i = 1; i <= 2; i += 1) {
      const res = await POST(
        new NextRequest(BASE_URL, {
          method: "POST",
          headers: {
            authorization: "Bearer tenant:tenant_admin",
            "idempotency-key": `idem_admin_${i}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(makeValidBody(`rs_admin_${i}`)),
        })
      );
      expect(res.status).toBe(201);
    }

    // gRPC Low-Latency Check
    const grpcRes = await GET(
      new NextRequest(`${BASE_URL}?mode=grpc_check&ruleSetId=rs_admin_1&action=conditional:evaluate`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_admin" },
      })
    );
    expect(grpcRes.status).toBe(200);
    const grpcData = await grpcRes.json();
    expect(grpcData.allowed).toBe(true);
    expect(grpcData.own19ContractId).toBe(OWN19_CONTRACT_ID);

    // Admin REST audit report
    const adminRes = await GET(
      new NextRequest(`${BASE_URL}?mode=admin`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_admin" },
      })
    );
    expect(adminRes.status).toBe(200);
    const adminData = await adminRes.json();
    expect(adminData.stateRecordCount).toBe(2);
    expect(adminData.auditChain.valid).toBe(true);
    expect(adminData.auditChain.verifiedCount).toBe(2);
    expect(adminData.latestEntry.sequence).toBe(2);
  });

  test("meets SLA budgets: P99 cold <45ms, P99 cached <12ms, and 100% audit chain integrity", async () => {
    const coldLatencies: number[] = [];
    const cachedLatencies: number[] = [];

    for (let i = 0; i < 25; i += 1) {
      const startCold = performance.now();
      const res = await POST(
        new NextRequest(BASE_URL, {
          method: "POST",
          headers: {
            authorization: "Bearer tenant:tenant_sla",
            "idempotency-key": `idem_sla_${i}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(makeValidBody(`rs_sla_${i}`)),
        })
      );
      coldLatencies.push(performance.now() - startCold);
      expect(res.status).toBe(201);

      const startCached = performance.now();
      const cachedRes = await GET(
        new NextRequest(`${BASE_URL}?mode=grpc_check&ruleSetId=rs_sla_0&action=conditional:evaluate`, {
          method: "GET",
          headers: { authorization: "Bearer tenant:tenant_sla" },
        })
      );
      cachedLatencies.push(performance.now() - startCached);
      expect(cachedRes.status).toBe(200);
    }

    const coldP99 = percentile(coldLatencies, 99);
    const cachedP99 = percentile(cachedLatencies, 99);
    expect(coldP99).toBeLessThan(F05_VERIFICATION_COLD_P99_BUDGET_MS);
    expect(cachedP99).toBeLessThan(F05_VERIFICATION_CACHED_P99_BUDGET_MS);

    const adminRes = await GET(
      new NextRequest(`${BASE_URL}?mode=admin`, {
        method: "GET",
        headers: { authorization: "Bearer tenant:tenant_sla" },
      })
    );
    const adminData = await adminRes.json();
    expect(adminData.auditChain.valid).toBe(true);
    expect(adminData.auditChain.verifiedCount).toBe(25);
  });
});
