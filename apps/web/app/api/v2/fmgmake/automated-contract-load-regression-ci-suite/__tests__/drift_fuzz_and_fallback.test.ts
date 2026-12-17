import { beforeEach, describe, expect, test } from "vitest";
import {
  InMemoryCiRunnerBackendAdapter,
  InMemoryCiSnapshotStoreAdapter,
  InMemoryCloudEventPublisherAdapter,
  StrictRebacAuthorizerAdapter,
} from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_adapter";
import {
  type CiSuiteRunRequest,
  type ContractDocument,
  R22_F15_CLOUDEVENT_TYPE,
  R22_F15_STORAGE_MODEL,
  type RebacPrincipal,
} from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_schema";
import {
  AutomatedContractLoadRegressionCiSuiteService,
  detectSchemaDrift,
} from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_service";

function createPrincipal(tenantId: string): RebacPrincipal {
  return {
    actorId: "ci-bot-01",
    tenantId,
    roles: ["ci_runner"],
    permissions: ["ci_suite:execute", "ci_suite:read"],
  };
}

function createBaselineContract(): ContractDocument {
  return {
    format: "pact",
    version: "2.0.0",
    endpoints: [
      {
        method: "POST",
        path: "/api/v2/orders",
        requestFields: [
          { name: "orderId", type: "string", required: true },
          { name: "note", type: "string", required: false },
        ],
        responseFields: [
          { name: "status", type: "string", required: true },
          { name: "totalCents", type: "number", required: true },
        ],
      },
      {
        method: "GET",
        path: "/api/v2/orders/summary",
        requestFields: [],
        responseFields: [{ name: "count", type: "number", required: true }],
      },
    ],
  };
}

function createSuiteRequest(overrides?: Partial<CiSuiteRunRequest>): CiSuiteRunRequest {
  const baseline = createBaselineContract();
  return {
    tenantId: "tenant-meridian",
    pipelineRunId: "pipe-9001",
    commitSha: "abc123def456",
    branch: "feat/r22-f15",
    fixtures: [
      {
        name: "pg-fixture",
        image: "postgres:16-alpine",
        isolatedNetwork: true,
        seedProfile: "orders-seed",
        readinessTimeoutMs: 10_000,
      },
      {
        name: "redis-fixture",
        image: "redis:7-alpine",
        isolatedNetwork: true,
        seedProfile: "cache-empty",
        readinessTimeoutMs: 5_000,
      },
    ],
    baselineContract: baseline,
    candidateContract: baseline,
    idorTargets: [
      {
        resourceType: "order",
        endpoint: "/api/v2/orders/ord-1",
        ownerTenantId: "tenant-meridian",
        resourceId: "ord-1",
      },
    ],
    fuzzSeed: 77,
    fuzzIterations: 5,
    loadMetrics: {
      totalPipelineDurationMs: 195_000,
      p95LatencyMs: 140,
      errorRatePercent: 0.05,
      virtualUsers: 80,
      throughputRps: 650,
    },
    ...overrides,
  };
}

describe("R22-F15 schema drift, IDOR fuzzing, fixtures, and [SES-2] fallback", () => {
  let runner: InMemoryCiRunnerBackendAdapter;
  let store: InMemoryCiSnapshotStoreAdapter;
  let publisher: InMemoryCloudEventPublisherAdapter;
  let service: AutomatedContractLoadRegressionCiSuiteService;

  beforeEach(() => {
    runner = new InMemoryCiRunnerBackendAdapter();
    store = new InMemoryCiSnapshotStoreAdapter();
    publisher = new InMemoryCloudEventPublisherAdapter();
    service = new AutomatedContractLoadRegressionCiSuiteService({
      runner,
      store,
      eventPublisher: publisher,
      authorizer: new StrictRebacAuthorizerAdapter(),
      clock: () => new Date("2026-12-17T18:00:00.000Z"),
    });
  });

  test("classifies non-breaking Pact/OpenAPI additions without failing drift gate", () => {
    const baseline = createBaselineContract();
    const candidate: ContractDocument = {
      format: "pact",
      version: "2.1.0",
      endpoints: [
        {
          method: "POST",
          path: "/api/v2/orders",
          requestFields: [
            { name: "orderId", type: "string", required: true },
            { name: "note", type: "string", required: false },
            { name: "correlationId", type: "string", required: false },
          ],
          responseFields: [
            { name: "status", type: "string", required: true },
            { name: "totalCents", type: "number", required: true },
            { name: "auditId", type: "string", required: false },
          ],
        },
        {
          method: "GET",
          path: "/api/v2/orders/summary",
          requestFields: [],
          responseFields: [{ name: "count", type: "number", required: true }],
        },
        {
          method: "GET",
          path: "/api/v2/orders/health",
          requestFields: [],
          responseFields: [{ name: "ok", type: "boolean", required: true }],
        },
      ],
    };

    const report = detectSchemaDrift(baseline, candidate);
    expect(report.passed).toBe(true);
    expect(report.breakingCount).toBe(0);
    expect(report.nonBreakingCount).toBe(3);
    expect(report.findings).toHaveLength(3);
  });

  test("detects breaking contract drift on removed endpoints, removed response fields, and type changes", () => {
    const baseline = createBaselineContract();
    const candidate: ContractDocument = {
      format: "pact",
      version: "3.0.0",
      endpoints: [
        {
          method: "POST",
          path: "/api/v2/orders",
          requestFields: [
            { name: "orderId", type: "number", required: true },
            { name: "note", type: "string", required: true },
            { name: "region", type: "string", required: true },
          ],
          responseFields: [{ name: "status", type: "string", required: true }],
        },
      ],
    };

    const report = detectSchemaDrift(baseline, candidate);
    expect(report.passed).toBe(false);
    expect(report.breakingCount).toBe(5);
    expect(report.findings).toHaveLength(5);
  });

  test("orchestrates hermetic fixtures, passes deterministic IDOR fuzzing, persists snapshot, and emits [SES-3] CloudEvent", async () => {
    const outcome = await service.executeSuite(createPrincipal("tenant-meridian"), createSuiteRequest());

    expect(outcome.snapshot.status).toBe("passed");
    expect(outcome.snapshot.degraded).toBe(false);
    expect(outcome.snapshot.fallbackUsed).toBe(false);
    expect(outcome.snapshot.storageModel).toBe(R22_F15_STORAGE_MODEL);
    expect(outcome.snapshot.fixtures).toHaveLength(2);
    expect(outcome.snapshot.fixtures.every((f) => f.healthy && f.tornDown)).toBe(true);
    expect(outcome.snapshot.idorSummary.totalProbes).toBe(5);
    expect(outcome.snapshot.idorSummary.blockedCount).toBe(5);
    expect(outcome.snapshot.idorSummary.leakedCount).toBe(0);
    expect(outcome.snapshot.idorSummary.passed).toBe(true);

    const emitted = publisher.getEvents();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe(R22_F15_CLOUDEVENT_TYPE);
    expect(emitted[0]?.data.snapshotId).toBe(outcome.snapshot.snapshotId);
  });

  test("fails the CI suite when property-based cross-tenant IDOR fuzzing detects a tenant leak", async () => {
    runner.setSimulatedLeakEndpoints(["/api/v2/orders/ord-1"]);

    const outcome = await service.executeSuite(createPrincipal("tenant-meridian"), createSuiteRequest());

    expect(outcome.snapshot.status).toBe("failed");
    expect(outcome.snapshot.idorSummary.passed).toBe(false);
    expect(outcome.snapshot.idorSummary.leakedCount).toBe(5);
    expect(outcome.event.data.idorLeakedCount).toBe(5);
  });

  test("[SES-2] returns graceful degraded fallback snapshot and emits CloudEvent when CI runner backend is unavailable", async () => {
    runner.setUnavailable(true, "Docker daemon socket offline");

    const outcome = await service.executeSuite(createPrincipal("tenant-meridian"), createSuiteRequest());

    expect(outcome.snapshot.status).toBe("degraded_fallback");
    expect(outcome.snapshot.degraded).toBe(true);
    expect(outcome.snapshot.fallbackUsed).toBe(true);
    expect(outcome.snapshot.fallbackReason).toBe("Docker daemon socket offline");
    expect(outcome.snapshot.fixtures).toHaveLength(2);
    expect(outcome.snapshot.idorSummary.probes).toHaveLength(0);

    const saved = await store.getById("tenant-meridian", outcome.snapshot.snapshotId);
    expect(saved).not.toBeNull();
    expect(saved?.status).toBe("degraded_fallback");

    const emitted = publisher.getEvents();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.data.degraded).toBe(true);
    expect(emitted[0]?.data.fallbackUsed).toBe(true);
  });
});
