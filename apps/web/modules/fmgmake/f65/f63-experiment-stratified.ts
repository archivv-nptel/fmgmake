import { sha256Hex } from "../crypto";
import type { ExperimentStratifiedCreateInput } from "./schemas";

export const MAX_ARM_SKEW_BUDGET_PERCENT = 2;

export interface ExperimentStratifiedEvaluation {
  readonly samplingMode: "r16_stratified" | "uniform_random_fallback";
  readonly armCounts: Record<string, number>;
  readonly maxSkewPercent: number;
  readonly withinSkewBudget: boolean;
  readonly allocationHash: string;
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.experiments.stratified_sampling.computed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly experimentKey: string;
      readonly samplingMode: string;
      readonly maxSkewPercent: number;
      readonly withinSkewBudget: boolean;
    };
  };
}

export async function evaluateExperimentStratified(
  tenantId: string,
  input: ExperimentStratifiedCreateInput
): Promise<ExperimentStratifiedEvaluation> {
  const samplingMode: ExperimentStratifiedEvaluation["samplingMode"] = input.r16Available
    ? "r16_stratified"
    : "uniform_random_fallback";

  const armCounts: Record<string, number> = {};
  for (const arm of input.arms) {
    armCounts[arm] = 0;
  }

  const armList = input.arms;
  for (const item of input.assignments) {
    let selectedArm: string;
    if (input.r16Available && item.arm && armList.includes(item.arm)) {
      selectedArm = item.arm;
    } else {
      const hashHex = await sha256Hex(
        `${tenantId}:${input.experimentKey}:${item.r16VariantHash ?? item.respondentId}`
      );
      const bucket = Number.parseInt(hashHex.slice(0, 8), 16) % armList.length;
      selectedArm = armList[bucket];
    }

    if (armCounts[selectedArm] < input.targetQuotaPerArm) {
      armCounts[selectedArm] += 1;
    }
  }

  const counts = Object.values(armCounts);
  const total = counts.reduce((sum, n) => sum + n, 0);
  const idealShare = 100 / armList.length;

  let maxSkewPercent = 0;
  if (total > 0) {
    for (const count of counts) {
      const share = (count / total) * 100;
      const skew = Math.abs(share - idealShare);
      if (skew > maxSkewPercent) {
        maxSkewPercent = skew;
      }
    }
  }
  maxSkewPercent = Number(maxSkewPercent.toFixed(2));
  const withinSkewBudget = maxSkewPercent < MAX_ARM_SKEW_BUDGET_PERCENT;

  const allocationHash = await sha256Hex(
    JSON.stringify({
      tenantId,
      experimentKey: input.experimentKey,
      samplingMode,
      armCounts,
    })
  );

  return {
    samplingMode,
    armCounts,
    maxSkewPercent,
    withinSkewBudget,
    allocationHash,
    degraded: !input.r16Available,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.experiments.stratified_sampling.computed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f63`,
      id: `exp-${allocationHash.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        experimentKey: input.experimentKey,
        samplingMode,
        maxSkewPercent,
        withinSkewBudget,
      },
    },
  };
}
