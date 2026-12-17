import { describe, expect, test } from "vitest";
import {
  AmpForEmailFederationAdapter,
  type IndexedPollDocument,
} from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_adapter";
import {
  F06_CLOUDEVENT_TYPE,
  F06_CONTRACT_VERSION,
  F06_ENTITY_NAME,
  F06_FALLBACK_BUDGET_MS,
  InvalidCursorError,
  buildCostBasedQueryPlan,
} from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_schema";
import {
  AmpForEmailInteractivePollsService,
  ChecksumMismatchError,
  IdempotencyConflictError,
  QueryNotFoundError,
  TenantIsolationError,
} from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_service";

describe("R22-F06 adapter, SES-1 cache, SES-2 fallback, circuit breaker & service state", () => {
  test("enforces SES-1 read cache TTL and invalidates tenant cache on vote ingestion", async () => {
    let clockMs = 1_760_000_000_000;
    const adapter = new AmpForEmailFederationAdapter({
      readCacheTtlMs: 5_000,
      nowMs: () => clockMs,
    });

    const plan = buildCostBasedQueryPlan({
      pollId: "poll_cache_01",
      sources: ["amp_email_votes"],
      predicates: [{ field: "verified_amp", operator: "eq", value: true }],
    });

    const first = await adapter.fetchAndFilterSource({
      tenantId: "tenant_a",
      pollId: "poll_cache_01",
      queryText: "amp gmail",
      step: plan.steps[0],
    });
    expect(first.cacheHit).toBe(false);
    expect(first.bitmapBytes).toBeGreaterThan(0);

    clockMs += 2_000;
    const second = await adapter.fetchAndFilterSource({
      tenantId: "tenant_a",
      pollId: "poll_cache_01",
      queryText: "amp gmail",
      step: plan.steps[0],
    });
    expect(second.cacheHit).toBe(true);

    // Ingesting a vote invalidates tenant_a's cache
    const ingestedCount = adapter.ingestVotes("tenant_a", [
      {
        voteId: "v_100",
        pollId: "poll_cache_01",
        optionId: "opt_yes",
        respondentHash: "abcdef0123456789abcdef0123456789",
        campaignId: "camp_q1",
        segmentId: "enterprise",
        channel: "amp_gmail",
        verifiedAmp: true,
        locale: "en-US",
        submittedAtMs: clockMs,
        relevanceScore: 5,
      },
    ]);
    expect(ingestedCount).toBe(1);

    const third = await adapter.fetchAndFilterSource({
      tenantId: "tenant_a",
      pollId: "poll_cache_01",
      queryText: "amp gmail",
      step: plan.steps[0],
    });
    expect(third.cacheHit).toBe(false);
    expect(third.documentsById.has("vote_v_100")).toBe(true);

    // Tenant B remains strictly isolated from Tenant A's ingested votes
    const tenantBResult = await adapter.fetchAndFilterSource({
      tenantId: "tenant_b",
      pollId: "poll_cache_01",
      queryText: "amp gmail",
      step: plan.steps[0],
    });
    expect(tenantBResult.documentsById.has("vote_v_100")).toBe(false);
  });

  test("triggers <500ms SES-2 deterministic fallback and circuit breaker transitions on pool degradation", async () => {
    let clockMs = 1_760_000_000_000;
    let shouldFail = true;

    const adapter = new AmpForEmailFederationAdapter({
      poolTimeoutMs: 40,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 1_000,
      readCacheTtlMs: 100,
      nowMs: () => clockMs,
      poolFetcher: async ({ tenantId, pollId, source }) => {
        if (shouldFail) {
          throw new Error("FORMBRICKS_POOL_UNAVAILABLE");
        }
        const doc: IndexedPollDocument = {
          docId: "remote_doc_01",
          tenantId,
          pollId,
          optionId: "opt_yes",
          campaignId: "camp_live",
          segmentId: "enterprise",
          channel: "amp_gmail",
          verifiedAmp: true,
          locale: "en-US",
          submittedAtMs: clockMs,
          baseScore: 2,
          source,
          summaryText: "live remote formbricks response",
        };
        return [doc];
      },
    });

    const plan = buildCostBasedQueryPlan({
      pollId: "poll_resilience",
      sources: ["formbricks_responses"],
      predicates: [],
    });

    const started = performance.now();
    const r1 = await adapter.fetchAndFilterSource({
      tenantId: "tenant_r",
      pollId: "poll_resilience",
      queryText: "amp",
      step: plan.steps[0],
    });
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(F06_FALLBACK_BUDGET_MS);
    expect(r1.degradedFallback).toBe(true);
    expect(r1.items.length).toBeGreaterThan(0);
    expect(adapter.getPoolCircuitState()).toBe("CLOSED");

    // Second failure opens the circuit
    clockMs += 200;
    const r2 = await adapter.fetchAndFilterSource({
      tenantId: "tenant_r",
      pollId: "poll_resilience",
      queryText: "amp",
      step: plan.steps[0],
    });
    expect(r2.degradedFallback).toBe(true);
    expect(adapter.getPoolCircuitState()).toBe("OPEN");

    // While OPEN, immediately uses local snapshot without hitting pool
    clockMs += 200;
    const r3 = await adapter.fetchAndFilterSource({
      tenantId: "tenant_r",
      pollId: "poll_resilience",
      queryText: "amp",
      step: plan.steps[0],
    });
    expect(r3.fallbackReason).toBe("SES2_CIRCUIT_OPEN_LOCAL_SNAPSHOT");

    // After cooldown, circuit transitions to HALF_OPEN and recovers on success
    clockMs += 1_500;
    expect(adapter.getPoolCircuitState()).toBe("HALF_OPEN");
    shouldFail = false;
    const r4 = await adapter.fetchAndFilterSource({
      tenantId: "tenant_r",
      pollId: "poll_resilience",
      queryText: "live",
      step: plan.steps[0],
    });
    expect(r4.degradedFallback).toBe(false);
    expect(adapter.getPoolCircuitState()).toBe("CLOSED");
    expect(r4.documentsById.has("remote_doc_01")).toBe(true);
  });

  test("executes checksummed state transitions, idempotency deduplication, spill-to-disk, and cursor pagination", async () => {
    const service = new AmpForEmailInteractivePollsService();
    const payload = {
      schemaVersion: F06_CONTRACT_VERSION,
      pollId: "poll_exec_01",
      queryText: "enterprise amp gmail",
      limit: 2,
      simulatedWorkingSetMb: 480,
      predicates: [{ field: "channel", operator: "in", value: ["amp_gmail", "amp_yahoo"] }],
    };

    const res = await service.executeFederatedPollQuery({
      tenantId: "tenant_x",
      idempotencyKey: "idem_exec_01",
      correlationId: "corr_01",
      rawPayload: payload,
    });

    expect(res.entityName).toBe(F06_ENTITY_NAME);
    expect(res.status).toBe("COMPLETED");
    expect(res.idempotentReplay).toBe(false);
    expect(res.memoryGuard.spilledToDisk).toBe(true);
    expect(res.cloudEvent.type).toBe(F06_CLOUDEVENT_TYPE);
    expect(res.stateTransitions).toHaveLength(5);
    expect(res.items).toHaveLength(2);
    expect(res.pagination.hasMore).toBe(true);
    expect(res.pagination.nextCursor).not.toBeNull();

    // Tamper check on state transition record
    const tampered = { ...res.stateTransitions[0], payload_json: '{"tampered":true}' };
    expect(() => service.verifyStateRecordChecksum(tampered)).toThrow(ChecksumMismatchError);

    // State history tenant isolation
    expect(service.getStateHistory("tenant_x", res.queryId)).toHaveLength(5);
    expect(() => service.getStateHistory("tenant_y", res.queryId)).toThrow(TenantIsolationError);
    expect(() => service.getStateHistory("tenant_x", "qry_missing")).toThrow(QueryNotFoundError);

    // Idempotent replay with same key & payload
    const replay = await service.executeFederatedPollQuery({
      tenantId: "tenant_x",
      idempotencyKey: "idem_exec_01",
      correlationId: "corr_02",
      rawPayload: payload,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.auditChecksum).toBe(res.auditChecksum);

    // Conflicting payload with same idempotency key -> 409 conflict
    await expect(
      service.executeFederatedPollQuery({
        tenantId: "tenant_x",
        idempotencyKey: "idem_exec_01",
        correlationId: "corr_03",
        rawPayload: { ...payload, queryText: "different query" },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Cursor pagination page 2
    const page2 = service.getPaginatedResults({
      tenantId: "tenant_x",
      queryId: res.queryId,
      cursor: res.pagination.nextCursor ?? undefined,
      limit: 2,
    });
    expect(page2.pagination.offset).toBe(2);
    expect(page2.items.length).toBeGreaterThan(0);

    // Cross-tenant pagination blocked
    expect(() =>
      service.getPaginatedResults({
        tenantId: "tenant_y",
        queryId: res.queryId,
      })
    ).toThrow(TenantIsolationError);

    // Invalid cursor rejected
    expect(() =>
      service.getPaginatedResults({
        tenantId: "tenant_x",
        queryId: res.queryId,
        cursor: "bad_cursor",
      })
    ).toThrow(InvalidCursorError);
  });
});
