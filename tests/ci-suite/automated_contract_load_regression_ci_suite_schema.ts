export const R22_F15_FEATURE_ID = "R22-F15" as const;
export const R22_F15_FEATURE_NAME = "Automated Contract, Load & Regression CI Suite" as const;
export const R22_F15_OWNER = "R22" as const;
export const R22_F15_OWNERSHIP_ROLE = "CANONICAL-OWNER" as const;
export const R22_F15_TIER = "Infra L1" as const;
export const R22_F15_CONTRACT_FAMILY = "Core-Unique" as const;
export const R22_F15_CONTRACT_VERSION = "internal.core.v1" as const;
export const R22_F15_STORAGE_MODEL = "fmgmake_ci_quality_snapshots_f15" as const;
export const R22_F15_CLOUDEVENT_TYPE =
  "com.meridian.r22.automated_contract_load_regression_ci_suite.v1" as const;
export const R22_F15_CLOUDEVENT_SOURCE = "/meridian/r22/automated-contract-load-regression-ci-suite" as const;

/** Strict < 8 minute full CI pipeline runtime SLA (480,000 ms). */
export const R22_F15_PIPELINE_SLA_MS = 480_000;

export type RebacAction = "ci_suite:read" | "ci_suite:execute" | "ci_suite:admin";

export interface RebacPrincipal {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly RebacAction[];
}

export interface ContainerFixtureSpec {
  readonly name: string;
  readonly image: string;
  readonly isolatedNetwork: boolean;
  readonly seedProfile: string;
  readonly readinessTimeoutMs: number;
}

export interface ContainerFixtureStatus {
  readonly name: string;
  readonly image: string;
  readonly containerId: string;
  readonly healthy: boolean;
  readonly isolatedNetwork: boolean;
  readonly startupDurationMs: number;
  readonly tornDown: boolean;
}

export interface IdorFuzzTarget {
  readonly resourceType: string;
  readonly endpoint: string;
  readonly ownerTenantId: string;
  readonly resourceId: string;
}

export interface IdorFuzzProbeResult {
  readonly probeId: string;
  readonly attackerTenantId: string;
  readonly ownerTenantId: string;
  readonly resourceId: string;
  readonly endpoint: string;
  readonly statusCode: number;
  readonly leaked: boolean;
}

export interface IdorFuzzSummary {
  readonly seed: number;
  readonly totalProbes: number;
  readonly blockedCount: number;
  readonly leakedCount: number;
  readonly passed: boolean;
  readonly probes: readonly IdorFuzzProbeResult[];
}

export type ContractFieldType = "string" | "number" | "boolean" | "object" | "array";

export interface ContractFieldSpec {
  readonly name: string;
  readonly type: ContractFieldType;
  readonly required: boolean;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ContractEndpointSpec {
  readonly method: HttpMethod;
  readonly path: string;
  readonly requestFields: readonly ContractFieldSpec[];
  readonly responseFields: readonly ContractFieldSpec[];
}

export type ContractFormat = "openapi" | "pact";

export interface ContractDocument {
  readonly format: ContractFormat;
  readonly version: string;
  readonly endpoints: readonly ContractEndpointSpec[];
}

export type DriftSeverity = "breaking" | "non_breaking";

export type DriftFindingCode =
  | "ENDPOINT_REMOVED"
  | "ENDPOINT_ADDED"
  | "REQUIRED_REQUEST_FIELD_ADDED"
  | "OPTIONAL_REQUEST_FIELD_ADDED"
  | "REQUEST_FIELD_BECAME_REQUIRED"
  | "REQUEST_FIELD_TYPE_CHANGED"
  | "REQUEST_FIELD_REMOVED"
  | "RESPONSE_FIELD_REMOVED"
  | "RESPONSE_FIELD_ADDED"
  | "RESPONSE_FIELD_TYPE_CHANGED"
  | "RESPONSE_FIELD_BECAME_OPTIONAL";

export interface SchemaDriftFinding {
  readonly severity: DriftSeverity;
  readonly code: DriftFindingCode;
  readonly endpoint: string;
  readonly field?: string;
  readonly message: string;
}

export interface SchemaDriftReport {
  readonly format: ContractFormat;
  readonly baselineVersion: string;
  readonly candidateVersion: string;
  readonly breakingCount: number;
  readonly nonBreakingCount: number;
  readonly passed: boolean;
  readonly findings: readonly SchemaDriftFinding[];
}

export interface LoadRegressionMetrics {
  readonly totalPipelineDurationMs: number;
  readonly p95LatencyMs: number;
  readonly errorRatePercent: number;
  readonly virtualUsers: number;
  readonly throughputRps: number;
}

export interface LoadRegressionThresholds {
  readonly maxPipelineDurationMs: number;
  readonly maxP95LatencyMs: number;
  readonly maxErrorRatePercent: number;
}

export interface LoadRegressionResult {
  readonly passed: boolean;
  readonly slaLimitMs: number;
  readonly slaBreached: boolean;
  readonly metrics: LoadRegressionMetrics;
  readonly thresholds: LoadRegressionThresholds;
  readonly violations: readonly string[];
}

export interface CiSuiteRunRequest {
  readonly tenantId: string;
  readonly pipelineRunId: string;
  readonly commitSha: string;
  readonly branch: string;
  readonly fixtures: readonly ContainerFixtureSpec[];
  readonly baselineContract: ContractDocument;
  readonly candidateContract: ContractDocument;
  readonly idorTargets: readonly IdorFuzzTarget[];
  readonly fuzzSeed?: number;
  readonly fuzzIterations?: number;
  readonly loadMetrics: LoadRegressionMetrics;
  readonly loadThresholds?: Partial<LoadRegressionThresholds>;
}

export type CiQualitySnapshotStatus = "passed" | "failed" | "degraded_fallback";

export interface CiQualitySnapshotRecord {
  readonly snapshotId: string;
  readonly storageModel: typeof R22_F15_STORAGE_MODEL;
  readonly featureId: typeof R22_F15_FEATURE_ID;
  readonly contractVersion: typeof R22_F15_CONTRACT_VERSION;
  readonly tenantId: string;
  readonly pipelineRunId: string;
  readonly commitSha: string;
  readonly branch: string;
  readonly status: CiQualitySnapshotStatus;
  readonly degraded: boolean;
  readonly fallbackUsed: boolean;
  readonly fallbackReason?: string;
  readonly fixtures: readonly ContainerFixtureStatus[];
  readonly driftReport: SchemaDriftReport;
  readonly idorSummary: IdorFuzzSummary;
  readonly loadGate: LoadRegressionResult;
  readonly createdAt: string;
}

export interface CiSuiteCloudEventData {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly pipelineRunId: string;
  readonly status: CiQualitySnapshotStatus;
  readonly degraded: boolean;
  readonly fallbackUsed: boolean;
  readonly breakingDriftCount: number;
  readonly idorLeakedCount: number;
  readonly slaBreached: boolean;
  readonly storageModel: typeof R22_F15_STORAGE_MODEL;
  readonly contractVersion: typeof R22_F15_CONTRACT_VERSION;
}

export interface CiSuiteCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof R22_F15_CLOUDEVENT_SOURCE;
  readonly type: typeof R22_F15_CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: CiSuiteCloudEventData;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

const VALID_FIELD_TYPES: ReadonlySet<string> = new Set<ContractFieldType>([
  "string",
  "number",
  "boolean",
  "object",
  "array",
]);

const VALID_CONTRACT_FORMATS: ReadonlySet<string> = new Set<ContractFormat>(["openapi", "pact"]);

const VALID_REBAC_ACTIONS: ReadonlySet<string> = new Set<RebacAction>([
  "ci_suite:read",
  "ci_suite:execute",
  "ci_suite:admin",
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRebacAction(value: unknown): value is RebacAction {
  return typeof value === "string" && VALID_REBAC_ACTIONS.has(value);
}

export function isBreakingDriftFinding(finding: SchemaDriftFinding): boolean {
  return finding.severity === "breaking";
}

export function getDefaultLoadThresholds(): LoadRegressionThresholds {
  return {
    maxPipelineDurationMs: R22_F15_PIPELINE_SLA_MS,
    maxP95LatencyMs: 350,
    maxErrorRatePercent: 0.5,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseFieldSpec(raw: unknown, path: string, errors: string[]): ContractFieldSpec | null {
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`);
    return null;
  }
  const fieldName = raw.name;
  const fieldType = raw.type;
  const requiredFlag = raw.required;
  if (!isNonEmptyString(fieldName)) {
    errors.push(`${path}.name must be a non-empty string`);
  }
  if (typeof fieldType !== "string" || !VALID_FIELD_TYPES.has(fieldType)) {
    errors.push(`${path}.type must be a valid ContractFieldType`);
  }
  if (typeof requiredFlag !== "boolean") {
    errors.push(`${path}.required must be a boolean`);
  }
  const normalizedFieldType: ContractFieldType | null =
    fieldType === "string" ||
    fieldType === "number" ||
    fieldType === "boolean" ||
    fieldType === "object" ||
    fieldType === "array"
      ? fieldType
      : null;
  if (!isNonEmptyString(fieldName) || normalizedFieldType === null || typeof requiredFlag !== "boolean") {
    return null;
  }
  return {
    name: fieldName.trim(),
    type: normalizedFieldType,
    required: requiredFlag,
  };
}

function parseContractDocument(raw: unknown, label: string, errors: string[]): ContractDocument | null {
  if (!isRecord(raw)) {
    errors.push(`${label} must be an object`);
    return null;
  }
  const formatVal = raw.format;
  const versionVal = raw.version;
  const endpointsVal = raw.endpoints;

  if (typeof formatVal !== "string" || !VALID_CONTRACT_FORMATS.has(formatVal)) {
    errors.push(`${label}.format must be "openapi" or "pact"`);
  }
  if (!isNonEmptyString(versionVal)) {
    errors.push(`${label}.version must be a non-empty string`);
  }
  if (!Array.isArray(endpointsVal)) {
    errors.push(`${label}.endpoints must be an array`);
    return null;
  }

  const parsedEndpoints: ContractEndpointSpec[] = [];
  for (let idx = 0; idx < endpointsVal.length; idx += 1) {
    const epRaw = endpointsVal[idx];
    const epPath = `${label}.endpoints[${idx}]`;
    if (!isRecord(epRaw)) {
      errors.push(`${epPath} must be an object`);
      continue;
    }
    const methodVal = epRaw.method;
    const routePathVal = epRaw.path;
    const reqFieldsVal = epRaw.requestFields;
    const resFieldsVal = epRaw.responseFields;

    const normalizedMethod: HttpMethod | null =
      methodVal === "GET" ||
      methodVal === "POST" ||
      methodVal === "PUT" ||
      methodVal === "PATCH" ||
      methodVal === "DELETE"
        ? methodVal
        : null;
    if (normalizedMethod === null) {
      errors.push(`${epPath}.method must be a valid HTTP method`);
      continue;
    }
    if (!isNonEmptyString(routePathVal)) {
      errors.push(`${epPath}.path must be a non-empty string`);
      continue;
    }
    if (!Array.isArray(reqFieldsVal) || !Array.isArray(resFieldsVal)) {
      errors.push(`${epPath}.requestFields and responseFields must be arrays`);
      continue;
    }

    const requestFields: ContractFieldSpec[] = [];
    for (let fIdx = 0; fIdx < reqFieldsVal.length; fIdx += 1) {
      const parsed = parseFieldSpec(reqFieldsVal[fIdx], `${epPath}.requestFields[${fIdx}]`, errors);
      if (parsed !== null) {
        requestFields.push(parsed);
      }
    }

    const responseFields: ContractFieldSpec[] = [];
    for (let fIdx = 0; fIdx < resFieldsVal.length; fIdx += 1) {
      const parsed = parseFieldSpec(resFieldsVal[fIdx], `${epPath}.responseFields[${fIdx}]`, errors);
      if (parsed !== null) {
        responseFields.push(parsed);
      }
    }

    parsedEndpoints.push({
      method: normalizedMethod,
      path: routePathVal.trim(),
      requestFields,
      responseFields,
    });
  }

  const normalizedFormat: ContractFormat | null =
    formatVal === "openapi" || formatVal === "pact" ? formatVal : null;
  if (normalizedFormat === null || !isNonEmptyString(versionVal)) {
    return null;
  }

  return {
    format: normalizedFormat,
    version: versionVal.trim(),
    endpoints: parsedEndpoints,
  };
}

function parseFixtureSpecs(raw: unknown, errors: string[]): ContainerFixtureSpec[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push("fixtures must be a non-empty array");
    return [];
  }
  const result: ContainerFixtureSpec[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const item = raw[idx];
    const path = `fixtures[${idx}]`;
    if (!isRecord(item)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    const nameVal = item.name;
    const imageVal = item.image;
    const isolatedVal = item.isolatedNetwork;
    const seedProfileVal = item.seedProfile;
    const timeoutVal = item.readinessTimeoutMs;

    if (!isNonEmptyString(nameVal)) {
      errors.push(`${path}.name must be a non-empty string`);
    }
    if (!isNonEmptyString(imageVal)) {
      errors.push(`${path}.image must be a non-empty string`);
    }
    if (typeof isolatedVal !== "boolean") {
      errors.push(`${path}.isolatedNetwork must be a boolean`);
    }
    if (!isNonEmptyString(seedProfileVal)) {
      errors.push(`${path}.seedProfile must be a non-empty string`);
    }
    if (!isNonNegativeFiniteNumber(timeoutVal) || timeoutVal === 0) {
      errors.push(`${path}.readinessTimeoutMs must be a positive number`);
    }

    if (
      isNonEmptyString(nameVal) &&
      isNonEmptyString(imageVal) &&
      typeof isolatedVal === "boolean" &&
      isNonEmptyString(seedProfileVal) &&
      isNonNegativeFiniteNumber(timeoutVal) &&
      timeoutVal > 0
    ) {
      result.push({
        name: nameVal.trim(),
        image: imageVal.trim(),
        isolatedNetwork: isolatedVal,
        seedProfile: seedProfileVal.trim(),
        readinessTimeoutMs: timeoutVal,
      });
    }
  }
  return result;
}

function parseIdorTargets(raw: unknown, errors: string[]): IdorFuzzTarget[] {
  if (!Array.isArray(raw)) {
    errors.push("idorTargets must be an array");
    return [];
  }
  const result: IdorFuzzTarget[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const item = raw[idx];
    const path = `idorTargets[${idx}]`;
    if (!isRecord(item)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    const resourceTypeVal = item.resourceType;
    const endpointVal = item.endpoint;
    const ownerTenantVal = item.ownerTenantId;
    const resourceIdVal = item.resourceId;

    if (
      !isNonEmptyString(resourceTypeVal) ||
      !isNonEmptyString(endpointVal) ||
      !isNonEmptyString(ownerTenantVal) ||
      !isNonEmptyString(resourceIdVal)
    ) {
      errors.push(`${path} must include non-empty resourceType, endpoint, ownerTenantId, and resourceId`);
      continue;
    }
    result.push({
      resourceType: resourceTypeVal.trim(),
      endpoint: endpointVal.trim(),
      ownerTenantId: ownerTenantVal.trim(),
      resourceId: resourceIdVal.trim(),
    });
  }
  return result;
}

function parseLoadMetrics(raw: unknown, errors: string[]): LoadRegressionMetrics | null {
  if (!isRecord(raw)) {
    errors.push("loadMetrics must be an object");
    return null;
  }
  const totalDuration = raw.totalPipelineDurationMs;
  const p95 = raw.p95LatencyMs;
  const errorRate = raw.errorRatePercent;
  const virtualUsers = raw.virtualUsers;
  const throughput = raw.throughputRps;

  if (!isNonNegativeFiniteNumber(totalDuration)) {
    errors.push("loadMetrics.totalPipelineDurationMs must be >= 0");
  }
  if (!isNonNegativeFiniteNumber(p95)) {
    errors.push("loadMetrics.p95LatencyMs must be >= 0");
  }
  if (!isNonNegativeFiniteNumber(errorRate) || errorRate > 100) {
    errors.push("loadMetrics.errorRatePercent must be between 0 and 100");
  }
  if (!isNonNegativeFiniteNumber(virtualUsers) || virtualUsers === 0) {
    errors.push("loadMetrics.virtualUsers must be > 0");
  }
  if (!isNonNegativeFiniteNumber(throughput)) {
    errors.push("loadMetrics.throughputRps must be >= 0");
  }

  if (
    !isNonNegativeFiniteNumber(totalDuration) ||
    !isNonNegativeFiniteNumber(p95) ||
    !isNonNegativeFiniteNumber(errorRate) ||
    errorRate > 100 ||
    !isNonNegativeFiniteNumber(virtualUsers) ||
    virtualUsers === 0 ||
    !isNonNegativeFiniteNumber(throughput)
  ) {
    return null;
  }

  return {
    totalPipelineDurationMs: totalDuration,
    p95LatencyMs: p95,
    errorRatePercent: errorRate,
    virtualUsers,
    throughputRps: throughput,
  };
}

function parseLoadThresholds(raw: unknown, errors: string[]): Partial<LoadRegressionThresholds> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    errors.push("loadThresholds must be an object when provided");
    return undefined;
  }
  const parsed: {
    maxPipelineDurationMs?: number;
    maxP95LatencyMs?: number;
    maxErrorRatePercent?: number;
  } = {};

  if (raw.maxPipelineDurationMs !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.maxPipelineDurationMs) || raw.maxPipelineDurationMs === 0) {
      errors.push("loadThresholds.maxPipelineDurationMs must be > 0");
    } else {
      parsed.maxPipelineDurationMs = raw.maxPipelineDurationMs;
    }
  }
  if (raw.maxP95LatencyMs !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.maxP95LatencyMs) || raw.maxP95LatencyMs === 0) {
      errors.push("loadThresholds.maxP95LatencyMs must be > 0");
    } else {
      parsed.maxP95LatencyMs = raw.maxP95LatencyMs;
    }
  }
  if (raw.maxErrorRatePercent !== undefined) {
    if (!isNonNegativeFiniteNumber(raw.maxErrorRatePercent) || raw.maxErrorRatePercent > 100) {
      errors.push("loadThresholds.maxErrorRatePercent must be between 0 and 100");
    } else {
      parsed.maxErrorRatePercent = raw.maxErrorRatePercent;
    }
  }
  return parsed;
}

export function validateCiSuiteRunRequest(input: unknown): ValidationResult<CiSuiteRunRequest> {
  if (!isRecord(input)) {
    return { ok: false, errors: ["Request body must be a JSON object"] };
  }

  const errors: string[] = [];

  const tenantId = input.tenantId;
  const pipelineRunId = input.pipelineRunId;
  const commitSha = input.commitSha;
  const branch = input.branch;

  if (!isNonEmptyString(tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(pipelineRunId)) {
    errors.push("pipelineRunId must be a non-empty string");
  }
  if (!isNonEmptyString(commitSha)) {
    errors.push("commitSha must be a non-empty string");
  }
  if (!isNonEmptyString(branch)) {
    errors.push("branch must be a non-empty string");
  }

  const fixtures = parseFixtureSpecs(input.fixtures, errors);
  const baselineContract = parseContractDocument(input.baselineContract, "baselineContract", errors);
  const candidateContract = parseContractDocument(input.candidateContract, "candidateContract", errors);
  const idorTargets = parseIdorTargets(input.idorTargets, errors);
  const loadMetrics = parseLoadMetrics(input.loadMetrics, errors);
  const loadThresholds = parseLoadThresholds(input.loadThresholds, errors);

  let fuzzSeed: number | undefined;
  if (input.fuzzSeed !== undefined) {
    if (typeof input.fuzzSeed !== "number" || !Number.isInteger(input.fuzzSeed) || input.fuzzSeed < 0) {
      errors.push("fuzzSeed must be a non-negative integer");
    } else {
      fuzzSeed = input.fuzzSeed;
    }
  }

  let fuzzIterations: number | undefined;
  if (input.fuzzIterations !== undefined) {
    if (
      typeof input.fuzzIterations !== "number" ||
      !Number.isInteger(input.fuzzIterations) ||
      input.fuzzIterations < 1 ||
      input.fuzzIterations > 500
    ) {
      errors.push("fuzzIterations must be an integer between 1 and 500");
    } else {
      fuzzIterations = input.fuzzIterations;
    }
  }

  if (
    errors.length > 0 ||
    !isNonEmptyString(tenantId) ||
    !isNonEmptyString(pipelineRunId) ||
    !isNonEmptyString(commitSha) ||
    !isNonEmptyString(branch) ||
    baselineContract === null ||
    candidateContract === null ||
    loadMetrics === null
  ) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      tenantId: tenantId.trim(),
      pipelineRunId: pipelineRunId.trim(),
      commitSha: commitSha.trim(),
      branch: branch.trim(),
      fixtures,
      baselineContract,
      candidateContract,
      idorTargets,
      fuzzSeed,
      fuzzIterations,
      loadMetrics,
      loadThresholds,
    },
  };
}
