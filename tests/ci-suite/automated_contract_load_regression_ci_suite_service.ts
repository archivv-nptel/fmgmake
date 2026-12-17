import {
  type CiRunnerBackendPort,
  CiRunnerUnavailableError,
  type CiSnapshotStorePort,
  type CloudEventPublisherPort,
  type RebacAuthorizerPort,
} from "./automated_contract_load_regression_ci_suite_adapter";
import {
  type CiQualitySnapshotRecord,
  type CiQualitySnapshotStatus,
  type CiSuiteCloudEvent,
  type CiSuiteRunRequest,
  type ContainerFixtureStatus,
  type ContractDocument,
  type ContractEndpointSpec,
  type ContractFieldSpec,
  type IdorFuzzProbeResult,
  type IdorFuzzSummary,
  type IdorFuzzTarget,
  type LoadRegressionMetrics,
  type LoadRegressionResult,
  type LoadRegressionThresholds,
  R22_F15_CLOUDEVENT_SOURCE,
  R22_F15_CLOUDEVENT_TYPE,
  R22_F15_CONTRACT_VERSION,
  R22_F15_FEATURE_ID,
  R22_F15_PIPELINE_SLA_MS,
  R22_F15_STORAGE_MODEL,
  type RebacPrincipal,
  type SchemaDriftFinding,
  type SchemaDriftReport,
  getDefaultLoadThresholds,
} from "./automated_contract_load_regression_ci_suite_schema";

export class RebacForbiddenError extends Error {
  readonly statusCode = 403 as const;

  constructor(message: string) {
    super(message);
    this.name = "RebacForbiddenError";
  }
}

export interface ScheduledIdorProbe {
  readonly probeId: string;
  readonly attackerTenantId: string;
  readonly target: IdorFuzzTarget;
}

export interface ExecuteSuiteOutcome {
  readonly snapshot: CiQualitySnapshotRecord;
  readonly event: CiSuiteCloudEvent;
}

export interface CiSuiteServiceDependencies {
  readonly runner: CiRunnerBackendPort;
  readonly store: CiSnapshotStorePort;
  readonly eventPublisher: CloudEventPublisherPort;
  readonly authorizer: RebacAuthorizerPort;
  readonly clock?: () => Date;
}

function endpointKey(endpoint: ContractEndpointSpec): string {
  return `${endpoint.method} ${endpoint.path}`;
}

function indexFields(fields: readonly ContractFieldSpec[]): Map<string, ContractFieldSpec> {
  const map = new Map<string, ContractFieldSpec>();
  for (const field of fields) {
    map.set(field.name, field);
  }
  return map;
}

export function detectSchemaDrift(
  baseline: ContractDocument,
  candidate: ContractDocument
): SchemaDriftReport {
  const findings: SchemaDriftFinding[] = [];
  const baselineMap = new Map<string, ContractEndpointSpec>();
  const candidateMap = new Map<string, ContractEndpointSpec>();

  for (const ep of baseline.endpoints) {
    baselineMap.set(endpointKey(ep), ep);
  }
  for (const ep of candidate.endpoints) {
    candidateMap.set(endpointKey(ep), ep);
  }

  for (const [key, baseEp] of baselineMap.entries()) {
    const candEp = candidateMap.get(key);
    if (candEp === undefined) {
      findings.push({
        severity: "breaking",
        code: "ENDPOINT_REMOVED",
        endpoint: key,
        message: `Endpoint "${key}" was removed in candidate ${candidate.version}`,
      });
      continue;
    }

    const baseReq = indexFields(baseEp.requestFields);
    const candReq = indexFields(candEp.requestFields);

    for (const [fieldName, candField] of candReq.entries()) {
      const baseField = baseReq.get(fieldName);
      if (baseField === undefined) {
        if (candField.required) {
          findings.push({
            severity: "breaking",
            code: "REQUIRED_REQUEST_FIELD_ADDED",
            endpoint: key,
            field: fieldName,
            message: `Required request field "${fieldName}" was added to ${key}`,
          });
        } else {
          findings.push({
            severity: "non_breaking",
            code: "OPTIONAL_REQUEST_FIELD_ADDED",
            endpoint: key,
            field: fieldName,
            message: `Optional request field "${fieldName}" was added to ${key}`,
          });
        }
        continue;
      }

      if (baseField.type !== candField.type) {
        findings.push({
          severity: "breaking",
          code: "REQUEST_FIELD_TYPE_CHANGED",
          endpoint: key,
          field: fieldName,
          message: `Request field "${fieldName}" on ${key} changed type from ${baseField.type} to ${candField.type}`,
        });
      }

      if (!baseField.required && candField.required) {
        findings.push({
          severity: "breaking",
          code: "REQUEST_FIELD_BECAME_REQUIRED",
          endpoint: key,
          field: fieldName,
          message: `Request field "${fieldName}" on ${key} changed from optional to required`,
        });
      }
    }

    for (const fieldName of baseReq.keys()) {
      if (!candReq.has(fieldName)) {
        findings.push({
          severity: "non_breaking",
          code: "REQUEST_FIELD_REMOVED",
          endpoint: key,
          field: fieldName,
          message: `Request field "${fieldName}" was removed from ${key}`,
        });
      }
    }

    const baseRes = indexFields(baseEp.responseFields);
    const candRes = indexFields(candEp.responseFields);

    for (const [fieldName, baseField] of baseRes.entries()) {
      const candField = candRes.get(fieldName);
      if (candField === undefined) {
        findings.push({
          severity: "breaking",
          code: "RESPONSE_FIELD_REMOVED",
          endpoint: key,
          field: fieldName,
          message: `Response field "${fieldName}" was removed from ${key}`,
        });
        continue;
      }

      if (baseField.type !== candField.type) {
        findings.push({
          severity: "breaking",
          code: "RESPONSE_FIELD_TYPE_CHANGED",
          endpoint: key,
          field: fieldName,
          message: `Response field "${fieldName}" on ${key} changed type from ${baseField.type} to ${candField.type}`,
        });
      }

      if (baseField.required && !candField.required) {
        findings.push({
          severity: "breaking",
          code: "RESPONSE_FIELD_BECAME_OPTIONAL",
          endpoint: key,
          field: fieldName,
          message: `Required response field "${fieldName}" on ${key} became optional`,
        });
      }
    }

    for (const fieldName of candRes.keys()) {
      if (!baseRes.has(fieldName)) {
        findings.push({
          severity: "non_breaking",
          code: "RESPONSE_FIELD_ADDED",
          endpoint: key,
          field: fieldName,
          message: `Response field "${fieldName}" was added to ${key}`,
        });
      }
    }
  }

  for (const key of candidateMap.keys()) {
    if (!baselineMap.has(key)) {
      findings.push({
        severity: "non_breaking",
        code: "ENDPOINT_ADDED",
        endpoint: key,
        message: `New endpoint "${key}" was added in candidate ${candidate.version}`,
      });
    }
  }

  let breakingCount = 0;
  let nonBreakingCount = 0;
  for (const finding of findings) {
    if (finding.severity === "breaking") {
      breakingCount += 1;
    } else {
      nonBreakingCount += 1;
    }
  }

  return {
    format: candidate.format,
    baselineVersion: baseline.version,
    candidateVersion: candidate.version,
    breakingCount,
    nonBreakingCount,
    passed: breakingCount === 0,
    findings,
  };
}

export function evaluateLoadRegressionGate(
  metrics: LoadRegressionMetrics,
  overrides?: Partial<LoadRegressionThresholds>
): LoadRegressionResult {
  const defaults = getDefaultLoadThresholds();
  const effectiveMaxDuration = Math.min(
    overrides?.maxPipelineDurationMs ?? defaults.maxPipelineDurationMs,
    R22_F15_PIPELINE_SLA_MS
  );
  const thresholds: LoadRegressionThresholds = {
    maxPipelineDurationMs: effectiveMaxDuration,
    maxP95LatencyMs: overrides?.maxP95LatencyMs ?? defaults.maxP95LatencyMs,
    maxErrorRatePercent: overrides?.maxErrorRatePercent ?? defaults.maxErrorRatePercent,
  };

  const violations: string[] = [];
  const slaBreached = metrics.totalPipelineDurationMs >= thresholds.maxPipelineDurationMs;

  if (slaBreached) {
    violations.push(
      `CI pipeline runtime ${metrics.totalPipelineDurationMs}ms breached strict < ${thresholds.maxPipelineDurationMs}ms (< 8 min) SLA`
    );
  }
  if (metrics.p95LatencyMs > thresholds.maxP95LatencyMs) {
    violations.push(
      `p95 latency ${metrics.p95LatencyMs}ms exceeded threshold ${thresholds.maxP95LatencyMs}ms`
    );
  }
  if (metrics.errorRatePercent > thresholds.maxErrorRatePercent) {
    violations.push(
      `Error rate ${metrics.errorRatePercent}% exceeded threshold ${thresholds.maxErrorRatePercent}%`
    );
  }

  return {
    passed: violations.length === 0,
    slaLimitMs: R22_F15_PIPELINE_SLA_MS,
    slaBreached,
    metrics,
    thresholds,
    violations,
  };
}

function nextDeterministicUint32(state: number): number {
  const next = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return next;
}

export function generateDeterministicIdorProbes(
  targets: readonly IdorFuzzTarget[],
  seed: number,
  iterations: number
): readonly ScheduledIdorProbe[] {
  if (targets.length === 0 || iterations <= 0) {
    return [];
  }

  const probes: ScheduledIdorProbe[] = [];
  let prngState = seed >>> 0;

  for (let idx = 0; idx < iterations; idx += 1) {
    prngState = nextDeterministicUint32(prngState);
    const targetIndex = prngState % targets.length;
    const target = targets[targetIndex];
    if (target === undefined) {
      continue;
    }

    prngState = nextDeterministicUint32(prngState);
    const suffix = (prngState % 9000) + 1000;
    const candidateAttacker = `fuzz-tenant-${suffix}`;
    const attackerTenantId =
      candidateAttacker === target.ownerTenantId ? `${candidateAttacker}-alt` : candidateAttacker;

    probes.push({
      probeId: `idor-${seed}-${idx + 1}`,
      attackerTenantId,
      target,
    });
  }

  return probes;
}

export class AutomatedContractLoadRegressionCiSuiteService {
  private readonly runner: CiRunnerBackendPort;
  private readonly store: CiSnapshotStorePort;
  private readonly eventPublisher: CloudEventPublisherPort;
  private readonly authorizer: RebacAuthorizerPort;
  private readonly clock: () => Date;
  private sequenceCounter = 0;

  constructor(deps: CiSuiteServiceDependencies) {
    this.runner = deps.runner;
    this.store = deps.store;
    this.eventPublisher = deps.eventPublisher;
    this.authorizer = deps.authorizer;
    this.clock = deps.clock ?? (() => new Date());
  }

  private assertAuthorized(
    principal: RebacPrincipal,
    action: "ci_suite:read" | "ci_suite:execute",
    targetTenantId: string
  ): void {
    const decision = this.authorizer.authorize(principal, action, targetTenantId);
    if (!decision.allowed) {
      throw new RebacForbiddenError(decision.reason ?? "Forbidden: ReBAC authorization denied");
    }
  }

  private nextId(prefix: string): string {
    this.sequenceCounter += 1;
    const timestampPart = this.clock().getTime().toString(36);
    return `${prefix}_${timestampPart}_${this.sequenceCounter}`;
  }

  async executeSuite(principal: RebacPrincipal, request: CiSuiteRunRequest): Promise<ExecuteSuiteOutcome> {
    this.assertAuthorized(principal, "ci_suite:execute", request.tenantId);

    const driftReport = detectSchemaDrift(request.baselineContract, request.candidateContract);
    const loadGate = evaluateLoadRegressionGate(request.loadMetrics, request.loadThresholds);

    const fuzzSeed = request.fuzzSeed ?? 42;
    const fuzzIterations = request.fuzzIterations ?? Math.max(request.idorTargets.length * 2, 1);

    let fixtures: readonly ContainerFixtureStatus[] = [];
    let idorSummary: IdorFuzzSummary;
    let degraded = false;
    let fallbackUsed = false;
    let fallbackReason: string | undefined;

    try {
      fixtures = await this.runner.provisionFixtures(request.tenantId, request.fixtures);

      const scheduledProbes = generateDeterministicIdorProbes(
        request.idorTargets,
        fuzzSeed,
        request.idorTargets.length === 0 ? 0 : fuzzIterations
      );

      const probeResults: IdorFuzzProbeResult[] = [];
      let blockedCount = 0;
      let leakedCount = 0;

      for (const scheduled of scheduledProbes) {
        const outcome = await this.runner.probeIdorEndpoint(scheduled.attackerTenantId, scheduled.target);
        if (outcome.leaked) {
          leakedCount += 1;
        } else {
          blockedCount += 1;
        }
        probeResults.push({
          probeId: scheduled.probeId,
          attackerTenantId: scheduled.attackerTenantId,
          ownerTenantId: scheduled.target.ownerTenantId,
          resourceId: scheduled.target.resourceId,
          endpoint: scheduled.target.endpoint,
          statusCode: outcome.statusCode,
          leaked: outcome.leaked,
        });
      }

      idorSummary = {
        seed: fuzzSeed,
        totalProbes: probeResults.length,
        blockedCount,
        leakedCount,
        passed: leakedCount === 0,
        probes: probeResults,
      };
    } catch (error: unknown) {
      if (!(error instanceof CiRunnerUnavailableError)) {
        throw error;
      }

      // [SES-2] Graceful degraded fallback when CI runner backend is unavailable.
      degraded = true;
      fallbackUsed = true;
      fallbackReason = error.message;

      fixtures = request.fixtures.map((spec) => ({
        name: spec.name,
        image: spec.image,
        containerId: `fallback-unprovisioned-${spec.name}`,
        healthy: false,
        isolatedNetwork: spec.isolatedNetwork,
        startupDurationMs: 0,
        tornDown: true,
      }));

      idorSummary = {
        seed: fuzzSeed,
        totalProbes: 0,
        blockedCount: 0,
        leakedCount: 0,
        passed: false,
        probes: [],
      };
    }

    const allFixturesHealthy =
      fixtures.length > 0 && fixtures.every((item) => item.healthy && item.isolatedNetwork);

    let status: CiQualitySnapshotStatus;
    if (degraded) {
      status = "degraded_fallback";
    } else if (driftReport.passed && idorSummary.passed && loadGate.passed && allFixturesHealthy) {
      status = "passed";
    } else {
      status = "failed";
    }

    const createdAt = this.clock().toISOString();
    const snapshotId = this.nextId("ci_snap_f15");

    const snapshot: CiQualitySnapshotRecord = {
      snapshotId,
      storageModel: R22_F15_STORAGE_MODEL,
      featureId: R22_F15_FEATURE_ID,
      contractVersion: R22_F15_CONTRACT_VERSION,
      tenantId: request.tenantId,
      pipelineRunId: request.pipelineRunId,
      commitSha: request.commitSha,
      branch: request.branch,
      status,
      degraded,
      fallbackUsed,
      fallbackReason,
      fixtures,
      driftReport,
      idorSummary,
      loadGate,
      createdAt,
    };

    const persisted = await this.store.save(snapshot);

    const event: CiSuiteCloudEvent = {
      specversion: "1.0",
      id: this.nextId("ce_r22_f15"),
      source: R22_F15_CLOUDEVENT_SOURCE,
      type: R22_F15_CLOUDEVENT_TYPE,
      time: createdAt,
      datacontenttype: "application/json",
      subject: `${request.tenantId}/${persisted.snapshotId}`,
      data: {
        snapshotId: persisted.snapshotId,
        tenantId: persisted.tenantId,
        pipelineRunId: persisted.pipelineRunId,
        status: persisted.status,
        degraded: persisted.degraded,
        fallbackUsed: persisted.fallbackUsed,
        breakingDriftCount: persisted.driftReport.breakingCount,
        idorLeakedCount: persisted.idorSummary.leakedCount,
        slaBreached: persisted.loadGate.slaBreached,
        storageModel: R22_F15_STORAGE_MODEL,
        contractVersion: R22_F15_CONTRACT_VERSION,
      },
    };

    await this.eventPublisher.publish(event);

    return { snapshot: persisted, event };
  }

  async listSnapshots(
    principal: RebacPrincipal,
    targetTenantId: string,
    limit?: number
  ): Promise<readonly CiQualitySnapshotRecord[]> {
    this.assertAuthorized(principal, "ci_suite:read", targetTenantId);
    return this.store.listByTenant(targetTenantId, limit);
  }

  async getSnapshot(
    principal: RebacPrincipal,
    targetTenantId: string,
    snapshotId: string
  ): Promise<CiQualitySnapshotRecord | null> {
    this.assertAuthorized(principal, "ci_suite:read", targetTenantId);
    return this.store.getById(targetTenantId, snapshotId);
  }
}
