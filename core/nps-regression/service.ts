import {
  type CohortObservation,
  type ConfidenceBandAssessment,
  type DriverAttribution,
  NpsRegressionError,
  type NpsRegressionInput,
  type NpsRegressionResult,
  type R37R07TelemetryMetadata,
  type R38NarrativePayload,
  type RebacActorContext,
  type RebacRole,
} from "./types";

export const TARGET_R2_THRESHOLD = 0.75;
export const SMALL_SAMPLE_THRESHOLD = 30;
export const DEFAULT_RIDGE_LAMBDA = 0.1;
const EXACT_SHAPLEY_MAX_DRIVERS = 6;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function createDeterministicFnvId(prefix: string, payload: string): string {
  const partA = fnv1a32(payload, 0x811c9dc5).toString(16).padStart(8, "0");
  const partB = fnv1a32(`r22-f41:${payload}`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${prefix}_${partA}${partB}`;
}

function assertActorAuthorized(actor: RebacActorContext, allowedRoles: readonly RebacRole[]): void {
  if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
    throw new NpsRegressionError("UNAUTHORIZED", "Actor tenantId and actorId are required.");
  }
  const hasRole = actor.roles.some((role) => allowedRoles.includes(role));
  if (!hasRole) {
    throw new NpsRegressionError(
      "FORBIDDEN",
      `Actor ${actor.actorId} lacks required ReBAC role (${allowedRoles.join(" or ")}).`
    );
  }
}

function validateInput(input: NpsRegressionInput): void {
  if (input.driverKeys.length === 0) {
    throw new NpsRegressionError("VALIDATION_ERROR", "At least one driver key is required.");
  }
  const uniqueDrivers = new Set(input.driverKeys);
  if (uniqueDrivers.size !== input.driverKeys.length) {
    throw new NpsRegressionError("VALIDATION_ERROR", "Driver keys must be unique.");
  }
  if (input.observations.length < 2) {
    throw new NpsRegressionError(
      "VALIDATION_ERROR",
      "At least 2 cohort observations are required for regression."
    );
  }
  const lambda = input.ridgeLambda ?? DEFAULT_RIDGE_LAMBDA;
  if (!Number.isFinite(lambda) || lambda < 0) {
    throw new NpsRegressionError("VALIDATION_ERROR", "ridgeLambda must be a non-negative number.");
  }
  const sampleSize = input.sampleSize ?? input.observations.length;
  if (!Number.isInteger(sampleSize) || sampleSize < 1) {
    throw new NpsRegressionError("VALIDATION_ERROR", "sampleSize must be a positive integer.");
  }
}

function extractDesignMatrix(
  observations: readonly CohortObservation[],
  driverKeys: readonly string[]
): number[][] {
  return observations.map((obs) =>
    driverKeys.map((key) => {
      const value = obs.driverScores[key];
      if (value === undefined || !Number.isFinite(value)) {
        throw new NpsRegressionError(
          "VALIDATION_ERROR",
          `Observation ${obs.observationId} is missing numeric driver score for "${key}".`
        );
      }
      return value;
    })
  );
}

function computeMean(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  let total = 0;
  for (const value of values) {
    total += value;
  }
  return total / values.length;
}

function centerMatrixAndTarget(
  matrix: readonly (readonly number[])[],
  target: readonly number[]
): {
  readonly xCentered: number[][];
  readonly yCentered: number[];
  readonly xMeans: number[];
  readonly yMean: number;
} {
  const rowCount = matrix.length;
  const colCount = matrix[0]?.length ?? 0;
  const xMeans: number[] = [];

  for (let col = 0; col < colCount; col += 1) {
    let sum = 0;
    for (let row = 0; row < rowCount; row += 1) {
      sum += matrix[row]?.[col] ?? 0;
    }
    xMeans.push(rowCount > 0 ? sum / rowCount : 0);
  }

  const yMean = computeMean(target);
  const xCentered = matrix.map((row) => row.map((val, col) => val - (xMeans[col] ?? 0)));
  const yCentered = target.map((val) => val - yMean);

  return { xCentered, yCentered, xMeans, yMean };
}

function findPivotRow(matrix: readonly (readonly number[])[], col: number): number {
  let pivotRow = col;
  let maxAbs = Math.abs(matrix[col]?.[col] ?? 0);
  for (let row = col + 1; row < matrix.length; row += 1) {
    const candidate = Math.abs(matrix[row]?.[col] ?? 0);
    if (candidate > maxAbs) {
      maxAbs = candidate;
      pivotRow = row;
    }
  }
  return pivotRow;
}

function eliminateColumn(aug: number[][], col: number, size: number): void {
  const pivotVal = aug[col]?.[col] ?? 0;
  const safePivot = Math.abs(pivotVal) < 1e-12 ? 1e-12 : pivotVal;
  const sourceRow = aug[col];
  if (sourceRow === undefined) {
    return;
  }

  for (let row = col + 1; row < size; row += 1) {
    const targetRow = aug[row];
    if (targetRow === undefined) {
      continue;
    }
    const factor = (targetRow[col] ?? 0) / safePivot;
    for (let k = col; k <= size; k += 1) {
      targetRow[k] = (targetRow[k] ?? 0) - factor * (sourceRow[k] ?? 0);
    }
  }
}

function solveLinearSystem(
  matrixInput: readonly (readonly number[])[],
  rhsInput: readonly number[]
): number[] {
  const size = rhsInput.length;
  const aug = matrixInput.map((row, idx) => [...row, rhsInput[idx] ?? 0]);

  for (let col = 0; col < size; col += 1) {
    const pivotRow = findPivotRow(aug, col);
    if (pivotRow !== col) {
      const current = aug[col];
      const swapRow = aug[pivotRow];
      if (current !== undefined && swapRow !== undefined) {
        aug[col] = swapRow;
        aug[pivotRow] = current;
      }
    }
    eliminateColumn(aug, col, size);
  }

  const solution: number[] = Array.from({ length: size }, () => 0);
  for (let row = size - 1; row >= 0; row -= 1) {
    let sum = aug[row]?.[size] ?? 0;
    for (let col = row + 1; col < size; col += 1) {
      sum -= (aug[row]?.[col] ?? 0) * (solution[col] ?? 0);
    }
    const diag = aug[row]?.[row] ?? 0;
    solution[row] = Math.abs(diag) < 1e-12 ? 0 : sum / diag;
  }
  return solution;
}

function accumulateNormalEquations(
  xCentered: readonly (readonly number[])[],
  yCentered: readonly number[],
  subsetIndices: readonly number[],
  ridgeLambda: number
): { readonly xtx: number[][]; readonly xty: number[] } {
  const n = yCentered.length;
  const p = subsetIndices.length;
  const xtx: number[][] = Array.from({ length: p }, () => Array.from({ length: p }, () => 0));
  const xty: number[] = Array.from({ length: p }, () => 0);

  for (let row = 0; row < n; row += 1) {
    const yVal = yCentered[row] ?? 0;
    for (let a = 0; a < p; a += 1) {
      const colA = subsetIndices[a] ?? 0;
      const xA = xCentered[row]?.[colA] ?? 0;
      xty[a] = (xty[a] ?? 0) + xA * yVal;
      const targetRow = xtx[a];
      if (targetRow !== undefined) {
        for (let b = 0; b < p; b += 1) {
          const colB = subsetIndices[b] ?? 0;
          const xB = xCentered[row]?.[colB] ?? 0;
          targetRow[b] = (targetRow[b] ?? 0) + xA * xB;
        }
      }
    }
  }

  const effectiveLambda = ridgeLambda > 0 ? ridgeLambda : 1e-9;
  for (let idx = 0; idx < p; idx += 1) {
    const diagRow = xtx[idx];
    if (diagRow !== undefined) {
      diagRow[idx] = (diagRow[idx] ?? 0) + effectiveLambda;
    }
  }

  return { xtx, xty };
}

function fitCenteredRidge(
  xCentered: readonly (readonly number[])[],
  yCentered: readonly number[],
  subsetIndices: readonly number[],
  ridgeLambda: number
): { readonly coefficients: number[]; readonly rSquared: number; readonly ssRes: number } {
  const n = yCentered.length;
  const p = subsetIndices.length;

  let ssTot = 0;
  for (const yVal of yCentered) {
    ssTot += yVal * yVal;
  }

  if (p === 0 || ssTot <= 1e-12) {
    return { coefficients: [], rSquared: 0, ssRes: ssTot };
  }

  const { xtx, xty } = accumulateNormalEquations(xCentered, yCentered, subsetIndices, ridgeLambda);
  const coefficients = solveLinearSystem(xtx, xty);

  let ssRes = 0;
  for (let row = 0; row < n; row += 1) {
    let pred = 0;
    for (let a = 0; a < p; a += 1) {
      const colA = subsetIndices[a] ?? 0;
      pred += (coefficients[a] ?? 0) * (xCentered[row]?.[colA] ?? 0);
    }
    const residual = (yCentered[row] ?? 0) - pred;
    ssRes += residual * residual;
  }

  const rawR2 = 1 - ssRes / ssTot;
  const rSquared = Math.max(0, Math.min(1, rawR2));
  return { coefficients, rSquared, ssRes };
}

function factorial(n: number): number {
  let result = 1;
  for (let i = 2; i <= n; i += 1) {
    result *= i;
  }
  return result;
}

function countSetBits(mask: number, bitCount: number): number {
  let count = 0;
  for (let b = 0; b < bitCount; b += 1) {
    if ((mask & (1 << b)) !== 0) {
      count += 1;
    }
  }
  return count;
}

function extractMaskIndices(mask: number, bitCount: number): number[] {
  const indices: number[] = [];
  for (let bit = 0; bit < bitCount; bit += 1) {
    if ((mask & (1 << bit)) !== 0) {
      indices.push(bit);
    }
  }
  return indices;
}

function computeExactShapleyWeights(
  xCentered: readonly (readonly number[])[],
  yCentered: readonly number[],
  driverCount: number,
  ridgeLambda: number
): number[] {
  const totalMasks = 1 << driverCount;
  const r2Cache: number[] = Array.from({ length: totalMasks }, () => 0);

  for (let mask = 1; mask < totalMasks; mask += 1) {
    const indices = extractMaskIndices(mask, driverCount);
    r2Cache[mask] = fitCenteredRidge(xCentered, yCentered, indices, ridgeLambda).rSquared;
  }

  const pFact = factorial(driverCount);
  const weights: number[] = Array.from({ length: driverCount }, () => 0);

  for (let driver = 0; driver < driverCount; driver += 1) {
    let phi = 0;
    const bitFlag = 1 << driver;
    for (let mask = 0; mask < totalMasks; mask += 1) {
      if ((mask & bitFlag) !== 0) {
        continue;
      }
      const subsetSize = countSetBits(mask, driverCount);
      const weight = (factorial(subsetSize) * factorial(driverCount - subsetSize - 1)) / pFact;
      const marginal = (r2Cache[mask | bitFlag] ?? 0) - (r2Cache[mask] ?? 0);
      phi += weight * marginal;
    }
    weights[driver] = Math.max(0, phi);
  }

  return weights;
}

function computePrattWeights(
  xCentered: readonly (readonly number[])[],
  yCentered: readonly number[],
  coefficients: readonly number[]
): number[] {
  const n = yCentered.length;
  return coefficients.map((coef, col) => {
    let covNumerator = 0;
    for (let row = 0; row < n; row += 1) {
      covNumerator += (xCentered[row]?.[col] ?? 0) * (yCentered[row] ?? 0);
    }
    return Math.max(0, Math.abs(coef * covNumerator));
  });
}

function normalizeSharesTo100(rawWeights: readonly number[]): number[] {
  const count = rawWeights.length;
  if (count === 0) {
    return [];
  }

  let total = 0;
  for (const w of rawWeights) {
    total += w;
  }

  const baseShares =
    total <= 1e-12
      ? Array.from({ length: count }, () => 100 / count)
      : rawWeights.map((w) => (w / total) * 100);

  const rounded = baseShares.map((share) => roundTo(share, 2));
  let roundedSum = 0;
  let largestIdx = 0;
  let largestVal = -1;

  for (let i = 0; i < rounded.length; i += 1) {
    const val = rounded[i] ?? 0;
    roundedSum += val;
    if (val > largestVal) {
      largestVal = val;
      largestIdx = i;
    }
  }

  const residual = roundTo(100 - roundedSum, 2);
  rounded[largestIdx] = roundTo((rounded[largestIdx] ?? 0) + residual, 2);
  return rounded;
}

function estimateRevenuePerNpsPoint(observations: readonly CohortObservation[]): number {
  const npsValues = observations.map((obs) => obs.npsScore);
  const revValues = observations.map((obs) => obs.revenueUsd);
  const npsMean = computeMean(npsValues);
  const revMean = computeMean(revValues);

  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < observations.length; i += 1) {
    const dx = (npsValues[i] ?? 0) - npsMean;
    const dy = (revValues[i] ?? 0) - revMean;
    numerator += dx * dy;
    denominator += dx * dx;
  }

  if (denominator <= 1e-12) {
    return 0;
  }
  return roundTo(numerator / denominator, 2);
}

function assessConfidenceBand(
  sampleSize: number,
  observationCount: number,
  driverCount: number,
  ssRes: number
): ConfidenceBandAssessment {
  const isSmallSample = sampleSize < SMALL_SAMPLE_THRESHOLD;
  const degreesOfFreedom = Math.max(1, observationCount - driverCount - 1);
  const residualStdErr = Math.sqrt(ssRes / degreesOfFreedom);
  const criticalValue = isSmallSample ? 2.26 : 1.96;
  const marginOfErrorNps = roundTo((criticalValue * residualStdErr) / Math.sqrt(Math.max(1, sampleSize)), 2);

  const warning = isSmallSample
    ? `Small-N confidence band warning: sampleSize (${sampleSize}) is below ${SMALL_SAMPLE_THRESHOLD}; confidence intervals are widened and driver attributions should be treated as directional.`
    : null;

  return {
    sampleSize,
    smallSampleThreshold: SMALL_SAMPLE_THRESHOLD,
    isSmallSample,
    confidenceLevel: 0.95,
    marginOfErrorNps,
    bandWidthLabel: isSmallSample ? "wide" : "standard",
    warning,
  };
}

function buildDriverAttributions(
  driverKeys: readonly string[],
  coefficients: readonly number[],
  shapleyShares: readonly number[],
  revenuePerNpsPointUsd: number,
  totalAttributedRevenueUsd: number
): DriverAttribution[] {
  const unsorted = driverKeys.map((driverKey, index) => {
    const coef = roundTo(coefficients[index] ?? 0, 4);
    const share = shapleyShares[index] ?? 0;
    const revPerUnit = roundTo(coef * revenuePerNpsPointUsd, 2);
    const attributedRev = roundTo((totalAttributedRevenueUsd * share) / 100, 2);

    return {
      driverKey,
      ridgeCoefficient: coef,
      shapleySharePct: share,
      npsPointLiftPerUnit: coef,
      revenueImpactPerUnitUsd: revPerUnit,
      attributedRevenueUsd: attributedRev,
      rank: 0,
    };
  });

  unsorted.sort((a, b) => b.shapleySharePct - a.shapleySharePct || a.driverKey.localeCompare(b.driverKey));

  return unsorted.map((driver, idx) => ({
    ...driver,
    rank: idx + 1,
  }));
}

function buildR38Narrative(
  input: NpsRegressionInput,
  rSquared: number,
  meetsTargetR2: boolean,
  drivers: readonly DriverAttribution[],
  confidenceBand: ConfidenceBandAssessment,
  totalAttributedRevenueUsd: number
): R38NarrativePayload {
  const topDriver = drivers[0];
  const topDriverText =
    topDriver !== undefined
      ? `${topDriver.driverKey} (${topDriver.shapleySharePct}% Shapley share, $${topDriver.attributedRevenueUsd} attributed revenue)`
      : "none";

  const highlights: string[] = [
    `Model goodness-of-fit R² is ${rSquared} (${meetsTargetR2 ? "meets" : "below"} >= ${TARGET_R2_THRESHOLD} target).`,
    `Primary NPS-to-revenue driver: ${topDriverText}.`,
    `Total modeled NPS-attributable cohort revenue: $${totalAttributedRevenueUsd}.`,
  ];

  const caveats: string[] = [];
  if (confidenceBand.warning !== null) {
    caveats.push(confidenceBand.warning);
  }
  if (!meetsTargetR2) {
    caveats.push(
      `Model R² (${rSquared}) is below the ${TARGET_R2_THRESHOLD} reliability threshold; review omitted drivers or cohort aggregation.`
    );
  }

  const executiveSummary =
    `Cohort ${input.cohortName} (${input.periodLabel}) achieved R²=${rSquared} across ${drivers.length} key drivers ` +
    `(N=${confidenceBand.sampleSize}), led by ${topDriverText}.`;

  const prompt = [
    `[R38 Narrative Synthesis — R22-F41 Key-Driver NPS Regression]`,
    `Cohort: ${input.cohortName} (${input.cohortId}) | Period: ${input.periodLabel}`,
    `Fit: R²=${rSquared} (target >= ${TARGET_R2_THRESHOLD}, status=${meetsTargetR2 ? "PASS" : "BELOW_TARGET"})`,
    `Sample Size: N=${confidenceBand.sampleSize} (95% CI margin ±${confidenceBand.marginOfErrorNps} NPS, band=${confidenceBand.bandWidthLabel})`,
    `Top Driver: ${topDriverText}`,
    caveats.length > 0 ? `Caveats: ${caveats.join(" ")}` : `Caveats: None`,
  ].join("\n");

  return {
    schemaVersion: "r38.v1",
    prompt,
    executiveSummary,
    highlights,
    caveats,
  };
}

function buildTelemetry(
  actor: RebacActorContext,
  runId: string,
  recordedAtIso: string,
  sampleSize: number,
  driverCount: number,
  rSquared: number,
  meetsTargetR2: boolean,
  isSmallSample: boolean,
  ridgeLambda: number,
  totalAttributedRevenueUsd: number
): R37R07TelemetryMetadata {
  return {
    featureCode: "R22-F41",
    r37EventName: "r37.nps_regression.completed",
    r07MetricNamespace: "r07.econometrics.nps_revenue_attribution",
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    runId,
    recordedAtIso,
    metrics: {
      sampleSize,
      driverCount,
      rSquared,
      meetsTargetR2,
      isSmallSample,
      ridgeLambda,
      totalAttributedRevenueUsd,
    },
  };
}

export class NpsRegressionService {
  private readonly store = new Map<string, NpsRegressionResult>();

  public runRegression(actor: RebacActorContext, input: NpsRegressionInput): NpsRegressionResult {
    assertActorAuthorized(actor, ["analyst", "admin"]);
    validateInput(input);

    const ridgeLambda = input.ridgeLambda ?? DEFAULT_RIDGE_LAMBDA;
    const sampleSize = input.sampleSize ?? input.observations.length;
    const createdAtIso = input.recordedAtIso ?? new Date().toISOString();

    const designMatrix = extractDesignMatrix(input.observations, input.driverKeys);
    const npsTarget = input.observations.map((obs) => obs.npsScore);
    const { xCentered, yCentered, xMeans, yMean } = centerMatrixAndTarget(designMatrix, npsTarget);

    const allIndices = input.driverKeys.map((_, idx) => idx);
    const fullFit = fitCenteredRidge(xCentered, yCentered, allIndices, ridgeLambda);

    let meanContribution = 0;
    for (let i = 0; i < fullFit.coefficients.length; i += 1) {
      meanContribution += (fullFit.coefficients[i] ?? 0) * (xMeans[i] ?? 0);
    }
    const intercept = roundTo(yMean - meanContribution, 4);
    const rSquared = roundTo(fullFit.rSquared, 4);
    const meetsTargetR2 = rSquared >= TARGET_R2_THRESHOLD;

    const rawShapleyWeights =
      input.driverKeys.length <= EXACT_SHAPLEY_MAX_DRIVERS
        ? computeExactShapleyWeights(xCentered, yCentered, input.driverKeys.length, ridgeLambda)
        : computePrattWeights(xCentered, yCentered, fullFit.coefficients);
    const shapleyShares = normalizeSharesTo100(rawShapleyWeights);

    const revenuePerNpsPointUsd =
      input.revenuePerNpsPointUsd ?? estimateRevenuePerNpsPoint(input.observations);

    let totalCohortRevenueUsd = 0;
    for (const obs of input.observations) {
      totalCohortRevenueUsd += obs.revenueUsd;
    }
    totalCohortRevenueUsd = roundTo(totalCohortRevenueUsd, 2);
    const totalAttributedRevenueUsd = roundTo(totalCohortRevenueUsd * rSquared, 2);

    const drivers = buildDriverAttributions(
      input.driverKeys,
      fullFit.coefficients,
      shapleyShares,
      revenuePerNpsPointUsd,
      totalAttributedRevenueUsd
    );

    const confidenceBand = assessConfidenceBand(
      sampleSize,
      input.observations.length,
      input.driverKeys.length,
      fullFit.ssRes
    );

    const idSeed = JSON.stringify({
      tenantId: actor.tenantId,
      cohortId: input.cohortId,
      periodLabel: input.periodLabel,
      driverKeys: input.driverKeys,
      observationIds: input.observations.map((obs) => obs.observationId),
      sampleSize,
      ridgeLambda,
    });
    const runId = createDeterministicFnvId("npsreg", idSeed);

    const narrativePayload = buildR38Narrative(
      input,
      rSquared,
      meetsTargetR2,
      drivers,
      confidenceBand,
      totalAttributedRevenueUsd
    );

    const telemetry = buildTelemetry(
      actor,
      runId,
      createdAtIso,
      sampleSize,
      input.driverKeys.length,
      rSquared,
      meetsTargetR2,
      confidenceBand.isSmallSample,
      ridgeLambda,
      totalAttributedRevenueUsd
    );

    const result: NpsRegressionResult = {
      runId,
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      cohortId: input.cohortId,
      cohortName: input.cohortName,
      periodLabel: input.periodLabel,
      intercept,
      ridgeLambda,
      rSquared,
      targetR2: TARGET_R2_THRESHOLD,
      meetsTargetR2,
      revenuePerNpsPointUsd,
      totalCohortRevenueUsd,
      totalAttributedRevenueUsd,
      drivers,
      confidenceBand,
      narrativePayload,
      telemetry,
      createdAtIso,
    };

    this.store.set(`${actor.tenantId}:${runId}`, result);
    return result;
  }

  public getRun(actor: RebacActorContext, runId: string): NpsRegressionResult | null {
    assertActorAuthorized(actor, ["viewer", "analyst", "admin"]);
    const record = this.store.get(`${actor.tenantId}:${runId}`);
    return record ?? null;
  }

  public listRuns(actor: RebacActorContext): readonly NpsRegressionResult[] {
    assertActorAuthorized(actor, ["viewer", "analyst", "admin"]);
    const tenantPrefix = `${actor.tenantId}:`;
    const results: NpsRegressionResult[] = [];
    for (const [key, value] of this.store.entries()) {
      if (key.startsWith(tenantPrefix)) {
        results.push(value);
      }
    }
    return results;
  }

  public deleteRun(actor: RebacActorContext, runId: string): boolean {
    assertActorAuthorized(actor, ["analyst", "admin"]);
    return this.store.delete(`${actor.tenantId}:${runId}`);
  }

  public clearAll(): void {
    this.store.clear();
  }
}
