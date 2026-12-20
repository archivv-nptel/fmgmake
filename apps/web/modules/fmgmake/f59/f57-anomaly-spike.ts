import { sha256Hex } from "../crypto";
import type { AnomalySpikeCreateInput } from "./schemas";

export const ANOMALY_MIN_SAMPLE_N = 30;

export interface AnomalySpikeEvaluation {
  readonly zScore: number;
  readonly lowVolumeSuppressed: boolean;
  readonly alertTriggered: boolean;
  readonly severity: "none" | "suppressed_low_volume" | "warning" | "critical";
  readonly r38RootCauseBrief: string;
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.telemetry.sentiment_spike.evaluated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly metricKey: string;
      readonly zScore: number;
      readonly alertTriggered: boolean;
      readonly lowVolumeSuppressed: boolean;
    };
  };
}

export async function evaluateAnomalySpike(
  tenantId: string,
  input: AnomalySpikeCreateInput
): Promise<AnomalySpikeEvaluation> {
  const zScore = Number(((input.currentScore - input.baselineMean) / input.baselineStdDev).toFixed(3));
  const lowVolumeSuppressed = input.sampleCount < ANOMALY_MIN_SAMPLE_N;
  const absZ = Math.abs(zScore);
  const alertTriggered = !lowVolumeSuppressed && absZ >= input.zThreshold;

  let severity: AnomalySpikeEvaluation["severity"] = "none";
  if (lowVolumeSuppressed) {
    severity = "suppressed_low_volume";
  } else if (absZ >= input.zThreshold + 1) {
    severity = "critical";
  } else if (alertTriggered) {
    severity = "warning";
  }

  let r38RootCauseBrief = `Metric '${input.metricKey}' within normal rolling band (Z=${zScore}, n=${input.sampleCount}).`;
  if (lowVolumeSuppressed) {
    r38RootCauseBrief = `Low volume (n=${input.sampleCount} < min-N=${ANOMALY_MIN_SAMPLE_N}): alert suppressed to prevent false-positive paging.`;
  } else if (alertTriggered) {
    r38RootCauseBrief = `R38 Root-Cause Alert [${severity.toUpperCase()}]: '${input.metricKey}' shifted Z=${zScore} (n=${input.sampleCount}) correlated with deploy '${input.deployVersion}'; dispatched to R03/R21.`;
  }

  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      metricKey: input.metricKey,
      sampleCount: input.sampleCount,
      zScore,
      alertTriggered,
      severity,
    })
  );

  return {
    zScore,
    lowVolumeSuppressed,
    alertTriggered,
    severity,
    r38RootCauseBrief,
    digestSha256,
    degraded: lowVolumeSuppressed,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.telemetry.sentiment_spike.evaluated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f57`,
      id: `anom-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        metricKey: input.metricKey,
        zScore,
        alertTriggered,
        lowVolumeSuppressed,
      },
    },
  };
}
