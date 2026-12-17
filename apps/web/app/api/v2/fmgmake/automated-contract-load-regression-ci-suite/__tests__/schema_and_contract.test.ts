import { describe, expect, test } from "vitest";
import {
  R22_F15_CLOUDEVENT_TYPE,
  R22_F15_CONTRACT_FAMILY,
  R22_F15_CONTRACT_VERSION,
  R22_F15_FEATURE_ID,
  R22_F15_OWNER,
  R22_F15_OWNERSHIP_ROLE,
  R22_F15_PIPELINE_SLA_MS,
  R22_F15_STORAGE_MODEL,
  R22_F15_TIER,
  validateCiSuiteRunRequest,
} from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_schema";
import { evaluateLoadRegressionGate } from "../../../../../../../../tests/ci-suite/automated_contract_load_regression_ci_suite_service";
import * as routeModule from "../route";

function buildValidRunPayload(): Record<string, unknown> {
  return {
    tenantId: "tenant-alpha",
    pipelineRunId: "run-2026-001",
    commitSha: "9f8e7d6c5b4a",
    branch: "main",
    fixtures: [
      {
        name: "postgres-hermetic",
        image: "postgres:16-alpine",
        isolatedNetwork: true,
        seedProfile: "ci-minimal",
        readinessTimeoutMs: 15_000,
      },
    ],
    baselineContract: {
      format: "openapi",
      version: "1.0.0",
      endpoints: [
        {
          method: "GET",
          path: "/api/v2/items",
          requestFields: [{ name: "limit", type: "number", required: false }],
          responseFields: [{ name: "id", type: "string", required: true }],
        },
      ],
    },
    candidateContract: {
      format: "openapi",
      version: "1.1.0",
      endpoints: [
        {
          method: "GET",
          path: "/api/v2/items",
          requestFields: [{ name: "limit", type: "number", required: false }],
          responseFields: [{ name: "id", type: "string", required: true }],
        },
      ],
    },
    idorTargets: [
      {
        resourceType: "ci_snapshot",
        endpoint: "/api/v2/fmgmake/automated-contract-load-regression-ci-suite",
        ownerTenantId: "tenant-alpha",
        resourceId: "snap-101",
      },
    ],
    fuzzSeed: 1337,
    fuzzIterations: 4,
    loadMetrics: {
      totalPipelineDurationMs: 240_000,
      p95LatencyMs: 180,
      errorRatePercent: 0.1,
      virtualUsers: 50,
      throughputRps: 420,
    },
  };
}

describe("R22-F15 schema, contract metadata, and load SLA gate", () => {
  test("exposes canonical R22-F15 contract, storage, and CloudEvent constants", () => {
    expect(R22_F15_FEATURE_ID).toBe("R22-F15");
    expect(R22_F15_OWNER).toBe("R22");
    expect(R22_F15_OWNERSHIP_ROLE).toBe("CANONICAL-OWNER");
    expect(R22_F15_TIER).toBe("Infra L1");
    expect(R22_F15_CONTRACT_FAMILY).toBe("Core-Unique");
    expect(R22_F15_CONTRACT_VERSION).toBe("internal.core.v1");
    expect(R22_F15_STORAGE_MODEL).toBe("fmgmake_ci_quality_snapshots_f15");
    expect(R22_F15_CLOUDEVENT_TYPE).toBe("com.meridian.r22.automated_contract_load_regression_ci_suite.v1");
    expect(R22_F15_PIPELINE_SLA_MS).toBe(480_000);
  });

  test("route.ts exports strictly GET and POST", () => {
    expect(Object.keys(routeModule).sort()).toEqual(["GET", "POST"]);
  });

  test("validates a well-formed CI suite run request", () => {
    const result = validateCiSuiteRunRequest(buildValidRunPayload());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.tenantId).toBe("tenant-alpha");
      expect(result.value.fixtures).toHaveLength(1);
      expect(result.value.idorTargets).toHaveLength(1);
    }
  });

  test("rejects malformed CI suite run requests with structured errors", () => {
    const invalidPayload = {
      ...buildValidRunPayload(),
      tenantId: "",
      fixtures: [],
      loadMetrics: {
        totalPipelineDurationMs: -10,
        p95LatencyMs: 120,
        errorRatePercent: 150,
        virtualUsers: 0,
        throughputRps: 100,
      },
    };
    const result = validateCiSuiteRunRequest(invalidPayload);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.length).toBeGreaterThanOrEqual(4);
    }
  });

  test("enforces strict < 8 minute (480,000 ms) CI pipeline runtime SLA", () => {
    const passing = evaluateLoadRegressionGate({
      totalPipelineDurationMs: 479_999,
      p95LatencyMs: 250,
      errorRatePercent: 0.2,
      virtualUsers: 40,
      throughputRps: 300,
    });
    expect(passing.passed).toBe(true);
    expect(passing.slaBreached).toBe(false);
    expect(passing.violations).toHaveLength(0);

    const breaching = evaluateLoadRegressionGate({
      totalPipelineDurationMs: 480_000,
      p95LatencyMs: 500,
      errorRatePercent: 1.5,
      virtualUsers: 40,
      throughputRps: 300,
    });
    expect(breaching.passed).toBe(false);
    expect(breaching.slaBreached).toBe(true);
    expect(breaching.violations).toHaveLength(3);
  });
});
