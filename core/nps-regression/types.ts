export type RebacRole = "viewer" | "analyst" | "admin";

export interface RebacActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly RebacRole[];
}

export interface CohortObservation {
  readonly observationId: string;
  readonly segmentLabel?: string;
  readonly npsScore: number;
  readonly revenueUsd: number;
  readonly driverScores: Readonly<Record<string, number>>;
}

export interface NpsRegressionInput {
  readonly cohortId: string;
  readonly cohortName: string;
  readonly periodLabel: string;
  readonly driverKeys: readonly string[];
  readonly observations: readonly CohortObservation[];
  readonly sampleSize?: number;
  readonly ridgeLambda?: number;
  readonly revenuePerNpsPointUsd?: number;
  readonly recordedAtIso?: string;
}

export interface DriverAttribution {
  readonly driverKey: string;
  readonly ridgeCoefficient: number;
  readonly shapleySharePct: number;
  readonly npsPointLiftPerUnit: number;
  readonly revenueImpactPerUnitUsd: number;
  readonly attributedRevenueUsd: number;
  readonly rank: number;
}

export interface ConfidenceBandAssessment {
  readonly sampleSize: number;
  readonly smallSampleThreshold: number;
  readonly isSmallSample: boolean;
  readonly confidenceLevel: number;
  readonly marginOfErrorNps: number;
  readonly bandWidthLabel: "standard" | "wide";
  readonly warning: string | null;
}

export interface R38NarrativePayload {
  readonly schemaVersion: "r38.v1";
  readonly prompt: string;
  readonly executiveSummary: string;
  readonly highlights: readonly string[];
  readonly caveats: readonly string[];
}

export interface R37R07TelemetryMetadata {
  readonly featureCode: "R22-F41";
  readonly r37EventName: "r37.nps_regression.completed";
  readonly r07MetricNamespace: "r07.econometrics.nps_revenue_attribution";
  readonly tenantId: string;
  readonly actorId: string;
  readonly runId: string;
  readonly recordedAtIso: string;
  readonly metrics: {
    readonly sampleSize: number;
    readonly driverCount: number;
    readonly rSquared: number;
    readonly meetsTargetR2: boolean;
    readonly isSmallSample: boolean;
    readonly ridgeLambda: number;
    readonly totalAttributedRevenueUsd: number;
  };
}

export interface NpsRegressionResult {
  readonly runId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly cohortId: string;
  readonly cohortName: string;
  readonly periodLabel: string;
  readonly intercept: number;
  readonly ridgeLambda: number;
  readonly rSquared: number;
  readonly targetR2: number;
  readonly meetsTargetR2: boolean;
  readonly revenuePerNpsPointUsd: number;
  readonly totalCohortRevenueUsd: number;
  readonly totalAttributedRevenueUsd: number;
  readonly drivers: readonly DriverAttribution[];
  readonly confidenceBand: ConfidenceBandAssessment;
  readonly narrativePayload: R38NarrativePayload;
  readonly telemetry: R37R07TelemetryMetadata;
  readonly createdAtIso: string;
}

export type NpsRegressionErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "VALIDATION_ERROR" | "NOT_FOUND";

export class NpsRegressionError extends Error {
  public readonly code: NpsRegressionErrorCode;

  public constructor(code: NpsRegressionErrorCode, message: string) {
    super(message);
    this.name = "NpsRegressionError";
    this.code = code;
  }
}
