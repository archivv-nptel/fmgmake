import { describe, expect, test } from "vitest";
import { sha256Hex } from "../crypto";
import { type Batch2HandlerDeps, createBatch2PrincipalResolver } from "./auth-resolver";
import { type AmpPollRepository, type AmpPollVoteRecord, ProductionAmpPollService } from "./f06-amp-polls";
import { type ConsentRecord, type ConsentRepository, ProductionConsentService } from "./f07-consent-forms";
import {
  ProductionWebhookService,
  type StoredWebhookEndpoint,
  type WebhookDeliveryRecord,
  type WebhookRepository,
  assertSafeWebhookUrl,
} from "./f08-webhooks";
import {
  type OutboxEventRecord,
  ProductionRebacIsolationService,
  type ReliabilityOutboxRepository,
} from "./f09-rebac-isolation";
import {
  type AiRouterRepository,
  type AiRoutingTraceRecord,
  type AiTokenBudgetRecord,
  ProductionAiRouterService,
  estimatePromptTokens,
  isValidLuhn,
  redactPiiForDlp,
} from "./f10-ai-router";
import {
  handleAiRouterDelete,
  handleAiRouterGet,
  handleAiRouterPatch,
  handleAiRouterPost,
  handleAmpPollsDelete,
  handleAmpPollsGet,
  handleAmpPollsPatch,
  handleAmpPollsPost,
  handleConsentFormsDelete,
  handleConsentFormsGet,
  handleConsentFormsPatch,
  handleConsentFormsPost,
  handleRebacIsolationGet,
  handleRebacIsolationPatch,
  handleRebacIsolationPost,
  handleWebhooksDelete,
  handleWebhooksGet,
  handleWebhooksPatch,
  handleWebhooksPost,
} from "./feature-handlers";

const MASTER_SECRET = "batch2-remediation-master-secret-key-2026-aes-hmac";

function createTestDeps(): Batch2HandlerDeps {
  const votes = new Map<string, AmpPollVoteRecord>();
  const consents = new Map<string, ConsentRecord>();
  const endpoints = new Map<string, StoredWebhookEndpoint>();
  const deliveries: WebhookDeliveryRecord[] = [];
  const outbox = new Map<string, OutboxEventRecord>();
  const traces = new Map<string, AiRoutingTraceRecord>();
  const budgets = new Map<string, AiTokenBudgetRecord>([
    ["tenant_1", { tenantId: "tenant_1", monthlyLimit: 500, tokensUsed: 0 }],
  ]);

  const ampRepo: AmpPollRepository = {
    async findByIdempotencyKey(tenantId, idempotencyKey) {
      return (
        [...votes.values()].find((v) => v.tenantId === tenantId && v.idempotencyKey === idempotencyKey) ??
        null
      );
    },
    async findById(tenantId, id) {
      const v = votes.get(id);
      return v && v.tenantId === tenantId ? v : null;
    },
    async createVote(record) {
      votes.set(record.id, record);
      return record;
    },
    async listVotesByPoll(tenantId, pollId) {
      return [...votes.values()].filter((v) => v.tenantId === tenantId && v.pollId === pollId);
    },
    async listVotesPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...votes.values()]
        .filter(
          (v) =>
            v.tenantId === tenantId &&
            (!opts?.pollId || v.pollId === opts.pollId) &&
            (!opts?.cursor || v.id > opts.cursor)
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      return { items, nextCursor: all.length > limit ? (items[items.length - 1]?.id ?? null) : null };
    },
    async updateVoteOption(tenantId, id, optionId, auditChecksum) {
      const v = votes.get(id);
      if (!v || v.tenantId !== tenantId) return null;
      const updated = { ...v, optionId, auditChecksum };
      votes.set(id, updated);
      return updated;
    },
    async deleteVote(tenantId, id) {
      const v = votes.get(id);
      if (!v || v.tenantId !== tenantId) return false;
      return votes.delete(id);
    },
  };

  const consentRepo: ConsentRepository = {
    async findByIdempotencyKey(tenantId, idempotencyKey) {
      return (
        [...consents.values()].find((c) => c.tenantId === tenantId && c.idempotencyKey === idempotencyKey) ??
        null
      );
    },
    async findById(tenantId, id) {
      const c = consents.get(id);
      return c && c.tenantId === tenantId ? c : null;
    },
    async saveConsent(record) {
      consents.set(record.id, record);
      return record;
    },
    async listBySubjectToken(tenantId, subjectToken) {
      return [...consents.values()].filter((c) => c.tenantId === tenantId && c.subjectToken === subjectToken);
    },
    async listByTenantPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...consents.values()]
        .filter(
          (c) =>
            c.tenantId === tenantId &&
            (!opts?.subjectToken || c.subjectToken === opts.subjectToken) &&
            (!opts?.cursor || c.id > opts.cursor)
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      return { items, nextCursor: all.length > limit ? (items[items.length - 1]?.id ?? null) : null };
    },
    async updateStatus(tenantId, id, status, auditChecksum) {
      const c = consents.get(id);
      if (!c || c.tenantId !== tenantId) return null;
      const updated = { ...c, status, auditChecksum };
      consents.set(id, updated);
      return updated;
    },
    async deleteConsent(tenantId, id) {
      const c = consents.get(id);
      if (!c || c.tenantId !== tenantId) return false;
      return consents.delete(id);
    },
  };

  const webhookRepo: WebhookRepository = {
    async saveEndpoint(record) {
      endpoints.set(record.id, record);
      return record;
    },
    async getEndpoint(tenantId, id) {
      const ep = endpoints.get(id);
      return ep && ep.tenantId === tenantId ? ep : null;
    },
    async listEndpoints(tenantId) {
      return [...endpoints.values()].filter((e) => e.tenantId === tenantId);
    },
    async listEndpointsPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...endpoints.values()]
        .filter((e) => e.tenantId === tenantId && (!opts?.cursor || e.id > opts.cursor))
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      return { items, nextCursor: all.length > limit ? (items[items.length - 1]?.id ?? null) : null };
    },
    async updateEndpoint(tenantId, id, patch) {
      const ep = endpoints.get(id);
      if (!ep || ep.tenantId !== tenantId) return null;
      const updated = { ...ep, ...patch };
      endpoints.set(id, updated);
      return updated;
    },
    async deleteEndpoint(tenantId, id) {
      const ep = endpoints.get(id);
      if (!ep || ep.tenantId !== tenantId) return false;
      return endpoints.delete(id);
    },
    async recordDelivery(record) {
      deliveries.push(record);
      return record;
    },
    async listDeliveries(tenantId, endpointId) {
      return deliveries.filter(
        (d) => d.tenantId === tenantId && (!endpointId || d.endpointId === endpointId)
      );
    },
  };

  const outboxRepo: ReliabilityOutboxRepository = {
    async findByIdempotencyKey(tenantId, idempotencyKey) {
      return (
        [...outbox.values()].find((e) => e.tenantId === tenantId && e.idempotencyKey === idempotencyKey) ??
        null
      );
    },
    async findById(tenantId, id) {
      const e = outbox.get(id);
      return e && e.tenantId === tenantId ? e : null;
    },
    async enqueue(record) {
      outbox.set(record.id, record);
      return record;
    },
    async listPending(tenantId) {
      return [...outbox.values()].filter((e) => e.tenantId === tenantId && e.status === "pending");
    },
    async listEventsPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...outbox.values()]
        .filter(
          (e) =>
            e.tenantId === tenantId &&
            (!opts?.status || e.status === opts.status) &&
            (!opts?.cursor || e.id > opts.cursor)
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      return { items, nextCursor: all.length > limit ? (items[items.length - 1]?.id ?? null) : null };
    },
    async markStatus(tenantId, id, status, attempts) {
      const e = outbox.get(id);
      if (e && e.tenantId === tenantId) {
        outbox.set(id, { ...e, status, attempts });
      }
    },
    async deleteEvent(tenantId, id) {
      const e = outbox.get(id);
      if (!e || e.tenantId !== tenantId) return false;
      return outbox.delete(id);
    },
  };

  const aiRepo: AiRouterRepository = {
    async getBudget(tenantId) {
      return budgets.get(tenantId) ?? null;
    },
    async incrementBudgetUsage(tenantId, deltaTokens) {
      const cur = budgets.get(tenantId) ?? { tenantId, monthlyLimit: 100_000, tokensUsed: 0 };
      const updated = { ...cur, tokensUsed: cur.tokensUsed + deltaTokens };
      budgets.set(tenantId, updated);
      return updated;
    },
    async updateBudgetLimit(tenantId, monthlyLimit) {
      const cur = budgets.get(tenantId) ?? { tenantId, monthlyLimit, tokensUsed: 0 };
      const updated = { ...cur, monthlyLimit };
      budgets.set(tenantId, updated);
      return updated;
    },
    async createTrace(record) {
      traces.set(record.id, record);
      return record;
    },
    async findTraceById(tenantId, id) {
      const t = traces.get(id);
      return t && t.tenantId === tenantId && t.deletedAt === null ? t : null;
    },
    async softDeleteTrace(tenantId, traceId, deletedAt) {
      const t = traces.get(traceId);
      if (!t || t.tenantId !== tenantId || t.deletedAt !== null) return false;
      traces.set(traceId, { ...t, deletedAt });
      return true;
    },
    async listActiveTraces(tenantId) {
      return [...traces.values()].filter((t) => t.tenantId === tenantId && t.deletedAt === null);
    },
    async listActiveTracesPaginated(tenantId, opts) {
      const limit = opts?.limit ?? 25;
      const all = [...traces.values()]
        .filter(
          (t) => t.tenantId === tenantId && t.deletedAt === null && (!opts?.cursor || t.id > opts.cursor)
        )
        .sort((a, b) => a.id.localeCompare(b.id));
      const items = all.slice(0, limit);
      return { items, nextCursor: all.length > limit ? (items[items.length - 1]?.id ?? null) : null };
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
    return null;
  };

  return {
    resolvePrincipal,
    services: {
      ampPolls: new ProductionAmpPollService(ampRepo, MASTER_SECRET),
      consentForms: new ProductionConsentService(consentRepo, MASTER_SECRET),
      webhooks: new ProductionWebhookService(webhookRepo, MASTER_SECRET),
      rebacIsolation: new ProductionRebacIsolationService(outboxRepo),
      aiRouter: new ProductionAiRouterService(aiRepo),
    },
  };
}

describe("Batch 2 Wave 2 Remediation (R22-F06 to R22-F10)", () => {
  test("R22-F06: AMP CORS headers, Idempotency-Key replay, PATCH option update, and DELETE", async () => {
    const deps = createTestDeps();
    const postRes = await handleAmpPollsPost(
      new Request(
        "https://app.fmgmake.test/api/v2/fmgmake/amp-polls?__amp_source_origin=https://mail.google.com",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": "key-t1-admin",
            "idempotency-key": "amp-idem-1",
          },
          body: JSON.stringify({ id: "v_1", pollId: "poll_q1", optionId: "opt_a", voterId: "usr_1" }),
        }
      ),
      deps
    );
    expect(postRes.status).toBe(201);
    expect(postRes.headers.get("AMP-Access-Control-Allow-Source-Origin")).toBe("https://mail.google.com");

    const replay = await handleAmpPollsPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/amp-polls", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": "key-t1-admin",
          "idempotency-key": "amp-idem-1",
        },
        body: JSON.stringify({ id: "v_1", pollId: "poll_q1", optionId: "opt_a", voterId: "usr_1" }),
      }),
      deps
    );
    expect(replay.headers.get("x-idempotency-replay")).toBe("true");

    const patchRes = await handleAmpPollsPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/amp-polls", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "v_1", optionId: "opt_b" }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);

    const getRes = await handleAmpPollsGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/amp-polls?pollId=poll_q1", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    const body = (await getRes.json()) as { tally: Record<string, number> };
    expect(body.tally.opt_b).toBe(1);

    const delRes = await handleAmpPollsDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/amp-polls?id=v_1", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);
  });

  test("R22-F07: forbids raw subjectId PII in GET URL, supports AES-GCM consent vault + PATCH revoke + DELETE", async () => {
    const deps = createTestDeps();
    const piiGet = await handleConsentFormsGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/consent-forms?subjectId=alice@example.com", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(piiGet.status).toBe(400);
    expect(((await piiGet.json()) as { code: string }).code).toBe("PII_IN_QUERY_FORBIDDEN");

    const postRes = await handleConsentFormsPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/consent-forms", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          id: "c_1",
          rawSubjectId: "alice@example.com",
          policyVersion: "hipaa-v2",
          status: "granted",
          metadata: { channel: "web" },
        }),
      }),
      deps
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { record: ConsentRecord };
    expect(created.record.subjectToken).not.toContain("alice@example.com");
    const decrypted = await deps.services.consentForms.decryptMetadata(created.record);
    expect(decrypted.channel).toBe("web");

    const patchRes = await handleConsentFormsPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/consent-forms", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "c_1", status: "revoked" }),
      }),
      deps
    );
    expect(((await patchRes.json()) as { record: ConsentRecord }).record.status).toBe("revoked");

    const delRes = await handleConsentFormsDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/consent-forms?id=c_1", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);
  });

  test("R22-F08: SSRF guard blocks metadata/private IPs, omits secrets, records persistent delivery log", async () => {
    expect(() => assertSafeWebhookUrl("https://169.254.169.254/latest/meta-data/")).toThrow("SSRF_BLOCKED");
    expect(() => assertSafeWebhookUrl("https://127.0.0.1/hook")).toThrow("SSRF_BLOCKED");
    expect(() => assertSafeWebhookUrl("http://hooks.example.com/events")).toThrow("SSRF_BLOCKED");

    const deps = createTestDeps();
    const ssrfRes = await handleWebhooksPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/webhooks", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          targetUrl: "https://10.0.0.1/internal",
          eventTypes: ["response.created"],
          signingSecret: "super-secret-signing-key-1234",
          secretKeyId: "k1",
        }),
      }),
      deps
    );
    expect(ssrfRes.status).toBe(400);
    expect(((await ssrfRes.json()) as { code: string }).code).toBe("SSRF_BLOCKED");

    const okRes = await handleWebhooksPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/webhooks", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          id: "wh_1",
          targetUrl: "https://hooks.customer.example/fmgmake",
          eventTypes: ["response.created"],
          signingSecret: "super-secret-signing-key-1234",
          secretKeyId: "k1",
        }),
      }),
      deps
    );
    expect(okRes.status).toBe(201);
    const createdText = await okRes.text();
    expect(createdText).not.toContain("super-secret-signing-key-1234");

    const signed = await deps.services.webhooks.signDeliveryPayload(
      "tenant_1",
      "wh_1",
      1734567890,
      '{"ok":true}',
      "response.created"
    );
    expect(signed.signatureHeader).toContain("v1=");

    const delivRes = await handleWebhooksGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/webhooks?deliveries=true&endpointId=wh_1", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    const delivBody = (await delivRes.json()) as { deliveries: WebhookDeliveryRecord[] };
    expect(delivBody.deliveries).toHaveLength(1);

    const patchRes = await handleWebhooksPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/webhooks", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "wh_1", active: false }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handleWebhooksDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/webhooks?id=wh_1", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);
  });

  test("R22-F09: per-tenant circuit breaker isolation, outbox enqueue, PATCH status & circuit reset", async () => {
    const deps = createTestDeps();
    for (let i = 0; i < 5; i += 1) {
      deps.services.rebacIsolation.recordFailure("tenant_1", 10_000 + i * 100);
    }
    expect(deps.services.rebacIsolation.isCircuitOpen("tenant_1", 11_000)).toBe(true);
    expect(deps.services.rebacIsolation.isCircuitOpen("tenant_2", 11_000)).toBe(false);

    const postRes = await handleRebacIsolationPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac-isolation", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "evt_1", eventType: "rebac.sync", payload: { tupleId: "t1" } }),
      }),
      deps
    );
    expect(postRes.status).toBe(201);

    const patchRes = await handleRebacIsolationPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac-isolation", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ id: "evt_1", status: "dispatched", resetCircuit: true }),
      }),
      deps
    );
    expect(patchRes.status).toBe(200);
    expect(deps.services.rebacIsolation.isCircuitOpen("tenant_1", 11_000)).toBe(false);

    const getRes = await handleRebacIsolationGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/rebac-isolation?id=evt_1", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(getRes.status).toBe(200);
  });

  test("R22-F10: Luhn credit-card DLP, server-side token counting anti-spoofing, and immutable budget on DELETE", async () => {
    expect(isValidLuhn("4532015112830366")).toBe(true);
    expect(isValidLuhn("1234567890123456")).toBe(false);

    const dlp = redactPiiForDlp(
      "Contact bob@example.com card 4532-0151-1283-0366 order 1234567890123456 ssn 123-45-6789"
    );
    expect(dlp.sanitized).toContain("[REDACTED_EMAIL]");
    expect(dlp.sanitized).toContain("[REDACTED_CARD]");
    expect(dlp.sanitized).toContain("[REDACTED_SSN]");
    expect(dlp.sanitized).toContain("1234567890123456"); // non-Luhn order ID preserved
    expect(dlp.redactionCount).toBe(3);

    const bigPrompt = "word ".repeat(100);
    expect(estimatePromptTokens(bigPrompt)).toBeGreaterThan(100);

    const deps = createTestDeps();
    const postRes = await handleAiRouterPost(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/ai-router", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({
          traceId: "tr_1",
          prompt: bigPrompt,
          estimatedTokens: 1, // spoofed low estimate must be overridden by server token counter
          priority: "balanced",
        }),
      }),
      deps
    );
    expect(postRes.status).toBe(201);
    const created = (await postRes.json()) as { trace: AiRoutingTraceRecord };
    expect(created.trace.tokensUsed).toBeGreaterThan(100);

    const delRes = await handleAiRouterDelete(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/ai-router?traceId=tr_1", {
        method: "DELETE",
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);

    // Budget must NOT be refunded after trace soft-delete
    const getRes = await handleAiRouterGet(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/ai-router", {
        headers: { "x-api-key": "key-t1-admin" },
      }),
      deps
    );
    const status = (await getRes.json()) as { budget: AiTokenBudgetRecord };
    expect(status.budget.tokensUsed).toBe(created.trace.tokensUsed);

    const patchRes = await handleAiRouterPatch(
      new Request("https://app.fmgmake.test/api/v2/fmgmake/ai-router", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-api-key": "key-t1-admin" },
        body: JSON.stringify({ monthlyLimit: 2000 }),
      }),
      deps
    );
    expect(((await patchRes.json()) as { budget: AiTokenBudgetRecord }).budget.monthlyLimit).toBe(2000);
  });

  test("Multi-org auth-resolver scopes session membership by requestedOrgId", async () => {
    const hash = await sha256Hex("b2-live-key");
    const resolver = createBatch2PrincipalResolver(
      {
        apiKey: {
          async findUnique({ where }) {
            if (where.lookupHash !== hash) return null;
            return {
              id: "ak_b2",
              organizationId: "org_main",
              organizationAccess: {},
              apiKeyWorkspaces: [{ permission: "manage" }],
            };
          },
        },
        membership: {
          async findFirst({ where }) {
            if (where.userId === "usr_b2" && where.organizationId === "org_gamma") {
              return { organizationId: "org_gamma", role: "manager" };
            }
            return null;
          },
        },
      },
      async () => ({ user: { id: "usr_b2" } }),
      "org_gamma"
    );
    const p = await resolver({ sessionCookie: "next-auth.session-token=xyz" });
    expect(p?.tenantId).toBe("org_gamma");
    expect(p?.roles).toContain("admin");
  });
});
