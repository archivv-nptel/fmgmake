import { describe, expect, test } from "vitest";
import { ProductionRebacService, type RebacRepository, type RebacTupleRecord } from "./f01-rebac";
import { type Batch1HandlerDeps } from "./legacy-fixtures/api-handlers";
import { createFormbricksPrincipalResolver, sha256Hex } from "./legacy-fixtures/auth-resolver";
import {
  type MicroSurveyRecord,
  type MicroSurveyRepository,
  ProductionMicroSurveyService,
  computeDeterministicSampleBucket,
} from "./legacy-fixtures/f02-micro-surveys";
import {
  ProbingConflictError,
  type ProbingRepository,
  type ProbingSessionRecord,
  ProductionProbingService,
  generateAdaptiveProbe,
} from "./legacy-fixtures/f03-probing";
import {
  ProductionSentimentService,
  type SentimentClusterRecord,
  type SentimentRepository,
  type SentimentResponseRecord,
  scoreResponseText,
} from "./legacy-fixtures/f04-sentiment";
import {
  type BranchDagRecord,
  type BranchDagRepository,
  ProductionBranchingService,
  evaluateBranchPredicate,
} from "./legacy-fixtures/f05-branching";
import {
  handleBranchingDelete,
  handleBranchingGet,
  handleBranchingPatch,
  handleBranchingPost,
  handleMicroSurveysGet,
  handleMicroSurveysPatch,
  handleMicroSurveysPost,
  handleProbingGet,
  handleProbingPatch,
  handleProbingPost,
  handleRebacDelete,
  handleRebacGet,
  handleRebacPatch,
  handleRebacPost,
  handleSentimentDelete,
  handleSentimentGet,
  handleSentimentPatch,
  handleSentimentPost,
} from "./legacy-fixtures/feature-handlers";

const TEST_SECRET = "batch1-remediation-test-secret-key-2026-hmac";

function createTestDeps(): Batch1HandlerDeps {
  const tuples = new Map<string, RebacTupleRecord & { id: string }>();
  const surveys = new Map<string, MicroSurveyRecord>();
  const exposures = new Map<string, number>();
  const sessions = new Map<string, ProbingSessionRecord>();
  const responses: SentimentResponseRecord[] = [];
  const clusters = new Map<string, SentimentClusterRecord>();
  const dags = new Map<string, BranchDagRecord>();

  const rebacRepo: RebacRepository = {
    async upsertTuple(record) {
      const key = `${record.tenantId}:${record.objectType}:${record.objectId}:${record.relation}:${record.subjectType}:${record.subjectId}`;
      const existing = tuples.get(key);
      const saved = { ...record, id: existing?.id ?? record.id ?? `tup_${tuples.size + 1}` };
      tuples.set(key, saved);
      return saved;
    },
    async findTuples(tenantId, objectType, objectId) {
      return [...tuples.values()].filter(
        (t) => t.tenantId === tenantId && t.objectType === objectType && t.objectId === objectId
      );
    },
    async listTuplesByTenant(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...tuples.values()]
        .filter((t) => t.tenantId === tenantId && (!opts?.cursor || t.id > opts.cursor))
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      const nextCursor = all.length > limit ? (items[items.length - 1]?.id ?? null) : null;
      return { items, nextCursor };
    },
    async findTupleById(tenantId, id) {
      return [...tuples.values()].find((t) => t.tenantId === tenantId && t.id === id) ?? null;
    },
    async updateTupleRelation(tenantId, id, relation, zedToken) {
      for (const [k, v] of tuples.entries()) {
        if (v.tenantId === tenantId && v.id === id) {
          const updated = { ...v, relation, zedToken };
          tuples.set(k, updated);
          return updated;
        }
      }
      return null;
    },
    async deleteTuple(tenantId, objectType, objectId, relation, subjectType, subjectId) {
      const key = `${tenantId}:${objectType}:${objectId}:${relation}:${subjectType}:${subjectId}`;
      return tuples.delete(key);
    },
    async deleteTupleById(tenantId, id) {
      for (const [k, v] of tuples.entries()) {
        if (v.tenantId === tenantId && v.id === id) {
          tuples.delete(k);
          return true;
        }
      }
      return false;
    },
  };

  const microRepo: MicroSurveyRepository = {
    async listActiveByTenant(tenantId) {
      return [...surveys.values()].filter((s) => s.tenantId === tenantId && s.active);
    },
    async listByTenant(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...surveys.values()]
        .filter((s) => s.tenantId === tenantId && (!opts?.cursor || s.id > opts.cursor))
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      const nextCursor = all.length > limit ? (items[items.length - 1]?.id ?? null) : null;
      return { items, nextCursor };
    },
    async findById(tenantId, id) {
      const s = surveys.get(id);
      return s && s.tenantId === tenantId ? s : null;
    },
    async createSurvey(input) {
      const id = input.id ?? `ms_${surveys.size + 1}`;
      const saved: MicroSurveyRecord = { ...input, id };
      surveys.set(id, saved);
      return saved;
    },
    async updateSurvey(tenantId, id, patch) {
      const existing = surveys.get(id);
      if (!existing || existing.tenantId !== tenantId) return null;
      const updated: MicroSurveyRecord = { ...existing, ...patch };
      surveys.set(id, updated);
      return updated;
    },
    async deleteSurvey(tenantId, id) {
      const existing = surveys.get(id);
      if (!existing || existing.tenantId !== tenantId) return false;
      return surveys.delete(id);
    },
    async getLastShownMs(tenantId, surveyId, userId) {
      return exposures.get(`${tenantId}:${surveyId}:${userId}`) ?? null;
    },
    async recordShownMs(tenantId, surveyId, userId, nowMs) {
      exposures.set(`${tenantId}:${surveyId}:${userId}`, nowMs);
    },
  };

  const probingRepo: ProbingRepository = {
    async getSession(tenantId, sessionId) {
      const s = sessions.get(sessionId);
      return s && s.tenantId === tenantId ? s : null;
    },
    async listSessions(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...sessions.values()]
        .filter((s) => s.tenantId === tenantId && (!opts?.cursor || s.id > opts.cursor))
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      const nextCursor = all.length > limit ? (items[items.length - 1]?.id ?? null) : null;
      return { items, nextCursor };
    },
    async saveSession(record) {
      sessions.set(record.id, record);
      return record;
    },
    async deleteSession(tenantId, sessionId) {
      const s = sessions.get(sessionId);
      if (!s || s.tenantId !== tenantId) return false;
      return sessions.delete(sessionId);
    },
  };

  const sentimentRepo: SentimentRepository = {
    async addResponse(record) {
      responses.push(record);
    },
    async listResponsesByTenant(tenantId) {
      return responses.filter((r) => r.tenantId === tenantId);
    },
    async deleteResponsesByTheme(tenantId, themeKey) {
      let count = 0;
      for (let i = responses.length - 1; i >= 0; i -= 1) {
        if (responses[i]?.tenantId === tenantId && responses[i]?.themeKey === themeKey) {
          responses.splice(i, 1);
          count += 1;
        }
      }
      return count;
    },
    async renameTheme(tenantId, fromThemeKey, toThemeKey) {
      let count = 0;
      for (let i = 0; i < responses.length; i += 1) {
        const r = responses[i];
        if (r && r.tenantId === tenantId && r.themeKey === fromThemeKey) {
          responses[i] = { ...r, themeKey: toThemeKey };
          count += 1;
        }
      }
      return count;
    },
    async upsertCluster(cluster) {
      clusters.set(`${cluster.tenantId}:${cluster.themeKey}`, cluster);
      return cluster;
    },
    async getCluster(tenantId, themeKey) {
      return clusters.get(`${tenantId}:${themeKey}`) ?? null;
    },
    async deleteCluster(tenantId, themeKey) {
      return clusters.delete(`${tenantId}:${themeKey}`);
    },
    async listClusters(tenantId) {
      return [...clusters.values()].filter((c) => c.tenantId === tenantId);
    },
    async listClustersPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...clusters.values()]
        .filter((c) => c.tenantId === tenantId && (!opts?.cursor || c.themeKey > opts.cursor))
        .sort((a, b) => a.themeKey.localeCompare(b.themeKey));
      const items = all.slice(0, limit);
      const nextCursor = all.length > limit ? (items[items.length - 1]?.themeKey ?? null) : null;
      return { items, nextCursor };
    },
  };

  const branchingRepo: BranchDagRepository = {
    async saveDag(record) {
      dags.set(`${record.tenantId}:${record.dagId}`, record);
      return record;
    },
    async getDag(tenantId, dagId) {
      return dags.get(`${tenantId}:${dagId}`) ?? null;
    },
    async listDags(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...dags.values()]
        .filter((d) => d.tenantId === tenantId && (!opts?.cursor || d.dagId > opts.cursor))
        .sort((a, b) => a.dagId.localeCompare(b.dagId));
      const items = all.slice(0, limit);
      const nextCursor = all.length > limit ? (items[items.length - 1]?.dagId ?? null) : null;
      return { items, nextCursor };
    },
    async deleteDag(tenantId, dagId) {
      return dags.delete(`${tenantId}:${dagId}`);
    },
  };

  const resolvePrincipal = async (creds: { apiKey?: string }) => {
    if (creds.apiKey === "key-t1-admin") {
      return {
        actorId: "admin_1",
        tenantId: "tenant_1",
        roles: ["owner", "admin", "editor", "viewer"] as const,
        authMethod: "api_key" as const,
      };
    }
    if (creds.apiKey === "key-t2-admin") {
      return {
        actorId: "admin_2",
        tenantId: "tenant_2",
        roles: ["admin", "editor", "viewer"] as const,
        authMethod: "api_key" as const,
      };
    }
    if (creds.apiKey === "key-t1-viewer") {
      return {
        actorId: "viewer_1",
        tenantId: "tenant_1",
        roles: ["viewer"] as const,
        authMethod: "api_key" as const,
      };
    }
    return null;
  };

  return {
    resolvePrincipal,
    services: {
      rebac: new ProductionRebacService(rebacRepo, TEST_SECRET),
      microSurveys: new ProductionMicroSurveyService(microRepo),
      probing: new ProductionProbingService(probingRepo, generateAdaptiveProbe),
      sentiment: new ProductionSentimentService(sentimentRepo),
      branching: new ProductionBranchingService(branchingRepo, TEST_SECRET),
    },
  };
}

describe("Batch 1 Wave 2 Remediation (R22-F01 to R22-F05)", () => {
  test("R22-F01: domain-separated HMAC ZedTokens, PATCH relation upgrade, Idempotency-Key replay, and cross-tenant 404", async () => {
    const deps = createTestDeps();
    const createReq = new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "key-t1-admin",
        "idempotency-key": "idem-rebac-1",
      },
      body: JSON.stringify({
        objectType: "survey",
        objectId: "srv_1",
        relation: "editor",
        subjectType: "user",
        subjectId: "usr_42",
      }),
    });
    const res1 = await handleRebacPost(createReq, deps);
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as { tuple: RebacTupleRecord & { id: string } };
    expect(await deps.services.rebac.verifyZedToken(body1.tuple)).toBe(true);

    const replayRes = await handleRebacPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": "key-t1-admin",
          "idempotency-key": "idem-rebac-1",
        },
        body: JSON.stringify({
          objectType: "survey",
          objectId: "srv_1",
          relation: "editor",
          subjectType: "user",
          subjectId: "usr_42",
        }),
      }),
      deps
    );
    expect(replayRes.headers.get("x-idempotency-replay")).toBe("true");

    const crossGet = await handleRebacGet(
      new Request(`https://app.fmgmake.test/api/v2/fmgmake/rebac?id=${body1.tuple.id}`, {
        headers: { "x-api-key": "key-t2-admin" },
      }),
      deps
    );
    expect(crossGet.status).toBe(404);

    const patchRes = await handleRebacPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: body1.tuple.id, relation: "admin" }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { tuple: RebacTupleRecord };
    expect(patched.tuple.relation).toBe("admin");
    expect(await deps.services.rebac.verifyZedToken(patched.tuple)).toBe(true);

    const delRes = await handleRebacDelete(
      new Request(`https://app.fmgmake.test/api/v2/fmgmake/rebac?id=${body1.tuple.id}`, {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { revoked: boolean }).revoked).toBe(true);
  });

  test("R22-F02: deterministic sampleRate enforcement, cooldown, pagination, and PATCH toggle", async () => {
    const deps = createTestDeps();
    const createRes = await handleMicroSurveysPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/micro-surveys", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          action: "create",
          id: "ms_sampled",
          name: "Checkout Pulse",
          routePattern: "/checkout*",
          triggerType: "checkout_drop",
          cooldownSec: 3600,
          sampleRate: 0.5,
          active: true,
        }),
      }),
      deps
    );
    expect(createRes.status).toBe(201);

    let insideUser = "";
    let outsideUser = "";
    for (let i = 0; i < 40; i += 1) {
      const uid = `user_${i}`;
      const bucket = await computeDeterministicSampleBucket("tenant_1", "ms_sampled", uid);
      if (bucket < 0.5 && !insideUser) insideUser = uid;
      if (bucket >= 0.5 && !outsideUser) outsideUser = uid;
      if (insideUser && outsideUser) break;
    }

    const outEval = await handleMicroSurveysPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/micro-surveys", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          userId: outsideUser,
          route: "/checkout/step-2",
          triggerType: "checkout_drop",
          nowMs: 1_000_000,
        }),
      }),
      deps
    );
    expect(((await outEval.json()) as { matchedSurveyId: string | null }).matchedSurveyId).toBeNull();

    const inEval = await handleMicroSurveysPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/micro-surveys", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          userId: insideUser,
          route: "/checkout/step-2",
          triggerType: "checkout_drop",
          nowMs: 1_000_000,
        }),
      }),
      deps
    );
    expect(((await inEval.json()) as { matchedSurveyId: string | null }).matchedSurveyId).toBe("ms_sampled");

    const patchRes = await handleMicroSurveysPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/micro-surveys", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "ms_sampled", active: false }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { survey: MicroSurveyRecord }).survey.active).toBe(false);

    const listRes = await handleMicroSurveysGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/micro-surveys?limit=1", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(listRes.status).toBe(200);
  });

  test("R22-F03: per-tenant degraded isolation, optimistic 409 conflict, adaptive probing, and PATCH close", async () => {
    const deps = createTestDeps();
    const createdRes = await handleProbingPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/probing", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          action: "create",
          id: "sess_1",
          surveyId: "srv_1",
          respondentId: "resp_1",
        }),
      }),
      deps
    );
    expect(createdRes.status).toBe(201);

    deps.services.probing.setTenantDegradedMode("tenant_1", true);
    expect(deps.services.probing.isTenantDegraded("tenant_1")).toBe(true);
    expect(deps.services.probing.isTenantDegraded("tenant_2")).toBe(false);

    const conflictRes = await handleProbingPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/probing", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          sessionId: "sess_1",
          expectedVersion: 99,
          answerText: "Checkout was slow and confusing.",
        }),
      }),
      deps
    );
    expect(conflictRes.status).toBe(409);
    expect(new ProbingConflictError("x").status).toBe(409);

    const turnRes = await handleProbingPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/probing", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          sessionId: "sess_1",
          expectedVersion: 1,
          answerText: "Pricing feels expensive for small teams.",
        }),
      }),
      deps
    );
    expect(turnRes.status).toBe(200);

    const closeRes = await handleProbingPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/probing", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "sess_1", status: "closed", degraded: false }),
      }),
      deps
    );
    expect(closeRes.status).toBe(200);
    const closed = (await closeRes.json()) as { session: ProbingSessionRecord };
    expect(closed.session.status).toBe("closed");

    const getRes = await handleProbingGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/probing?id=sess_1", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(getRes.status).toBe(200);
  });

  test("R22-F04: server-side text sentiment scoring with negation, PATCH rename, and zero cluster resurrection", async () => {
    expect(scoreResponseText("This product is extremely fast and intuitive!")).toBeGreaterThan(0.5);
    expect(scoreResponseText("Not great, very slow and broken checkout.")).toBeLessThan(-0.3);

    const deps = createTestDeps();
    const postRes = await handleSentimentPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/sentiment", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          themeKey: "checkout_ux",
          score: 0.99,
          responseText: "Checkout is terrible, slow, and broken!",
        }),
      }),
      deps
    );
    expect(postRes.status).toBe(201);
    const body = (await postRes.json()) as {
      computedScore: number;
      clusters: SentimentClusterRecord[];
    };
    expect(body.computedScore).toBeLessThan(-0.3);
    expect(body.clusters[0]?.polarity).toBe("negative");

    const patchRes = await handleSentimentPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/sentiment", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ fromThemeKey: "checkout_ux", toThemeKey: "billing_ux" }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handleSentimentDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/sentiment?themeKey=billing_ux", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(delRes.status).toBe(200);

    const getRes = await handleSentimentGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/sentiment", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    const listBody = (await getRes.json()) as { clusters: SentimentClusterRecord[] };
    expect(listBody.clusters).toHaveLength(0);
  });

  test("R22-F05: compound AND/OR/NOT DAG predicates, cycle rejection, HMAC hidden fields, PATCH & DELETE", async () => {
    const compoundOk = evaluateBranchPredicate(
      {
        op: "and",
        rules: [
          { field: "nps", operator: "gte", value: 9 },
          { op: "not", rule: { field: "plan", operator: "eq", value: "free" } },
          { field: "region", operator: "in", value: ["us", "eu"] },
        ],
      },
      { nps: 10, plan: "enterprise", region: "eu" }
    );
    expect(compoundOk).toBe(true);

    const deps = createTestDeps();
    const cycleRes = await handleBranchingPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/branching", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          dagId: "dag_cycle",
          nodes: ["q1", "q2"],
          edges: [
            { from: "q1", to: "q2", field: "a", equals: "1" },
            { from: "q2", to: "q1", field: "b", equals: "2" },
          ],
        }),
      }),
      deps
    );
    expect(cycleRes.status).toBe(400);

    const okRes = await handleBranchingPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/branching", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          dagId: "dag_nps",
          nodes: ["q1", "q_promoter", "q_detractor"],
          edges: [
            {
              from: "q1",
              to: "q_promoter",
              predicate: { field: "nps", operator: "gte", value: 9 },
            },
            {
              from: "q1",
              to: "q_detractor",
              predicate: { field: "nps", operator: "lte", value: 6 },
            },
          ],
          hiddenFields: { plan: "pro", cohort: "q4" },
        }),
      }),
      deps
    );
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as { hiddenFieldSignature: string };
    expect(
      await deps.services.branching.verifyHiddenFields(
        "tenant_1",
        "dag_nps",
        { plan: "pro", cohort: "q4" },
        created.hiddenFieldSignature
      )
    ).toBe(true);

    const evalRes = await handleBranchingGet(
      new Request(
        "https://app.fmgmake.test/api/v2/fmgmake/branching?dagId=dag_nps&currentNode=q1&field=nps&value=10",
        { headers: { "x-api-key": "key-t1-admin" } }
      ),
      deps
    );
    expect(((await evalRes.json()) as { nextNode: string | null }).nextNode).toBe("q_promoter");

    const patchRes = await handleBranchingPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/branching", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          dagId: "dag_nps",
          nodes: ["q1", "q_end"],
          edges: [{ from: "q1", to: "q_end", predicate: { field: "nps", operator: "gt", value: 0 } }],
        }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handleBranchingDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/branching?dagId=dag_nps", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);
  });

  test("Multi-org auth-resolver scopes session membership by requestedOrgId and rejects unauthorized callers", async () => {
    const keyHash = await sha256Hex("live-secret-key");
    const resolver = createFormbricksPrincipalResolver(
      {
        apiKey: {
          async findUnique({ where }) {
            if (where.lookupHash !== keyHash) return null;
            return {
              id: "ak_1",
              organizationId: "org_primary",
              organizationAccess: {},
              apiKeyWorkspaces: [{ permission: "manage" }],
            };
          },
        },
        membership: {
          async findFirst({ where }) {
            if (where.userId === "usr_multi" && where.organizationId === "org_beta") {
              return { organizationId: "org_beta", role: "owner" };
            }
            return null;
          },
        },
      },
      async () => ({ user: { id: "usr_multi" } }),
      "org_beta"
    );

    const sessionPrincipal = await resolver({ sessionCookie: "next-auth.session-token=abc" });
    expect(sessionPrincipal?.tenantId).toBe("org_beta");
    expect(sessionPrincipal?.roles).toContain("owner");

    const apiPrincipal = await resolver({ apiKey: "live-secret-key" });
    expect(apiPrincipal?.tenantId).toBe("org_primary");

    const rejected = await resolver({ apiKey: "invalid-key" });
    expect(rejected).toBeNull();
  });
});
