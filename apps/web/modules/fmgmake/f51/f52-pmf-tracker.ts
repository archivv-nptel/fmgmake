import { sha256Hex } from "../crypto";
import type { PmfCohortCreateInput } from "./schemas";

export const SEAN_ELLIS_PMF_BENCHMARK = 40;

export interface PmfCohortEvaluation {
  readonly sampleSize: number;
  readonly veryDisappointed: number;
  readonly somewhatDisappointed: number;
  readonly notDisappointed: number;
  readonly noLongerUse: number;
  readonly pmfPercent: number;
  readonly meetsBenchmark: boolean;
  readonly samplingSeedHash: string;
  readonly r38SegmentInsight: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.pmf.cohort.evaluated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly cohortKey: string;
      readonly pmfPercent: number;
      readonly meetsBenchmark: boolean;
    };
  };
}

export async function evaluatePmfCohort(
  tenantId: string,
  input: PmfCohortCreateInput
): Promise<PmfCohortEvaluation> {
  let veryDisappointed = 0;
  let somewhatDisappointed = 0;
  let notDisappointed = 0;
  let noLongerUse = 0;
  const segmentCounts = new Map<string, { total: number; very: number }>();

  for (const r of input.responses) {
    if (r.answer === "very_disappointed") {
      veryDisappointed += 1;
    } else if (r.answer === "somewhat_disappointed") {
      somewhatDisappointed += 1;
    } else if (r.answer === "not_disappointed") {
      notDisappointed += 1;
    } else {
      noLongerUse += 1;
    }

    const entry = segmentCounts.get(r.segment) ?? { total: 0, very: 0 };
    entry.total += 1;
    if (r.answer === "very_disappointed") {
      entry.very += 1;
    }
    segmentCounts.set(r.segment, entry);
  }

  const sampleSize = input.responses.length;
  const pmfPercent = Number(((veryDisappointed / sampleSize) * 100).toFixed(2));
  const meetsBenchmark = pmfPercent >= SEAN_ELLIS_PMF_BENCHMARK;

  let topSegment = "general";
  let topSegmentScore = -1;
  for (const [seg, stats] of segmentCounts.entries()) {
    const score = (stats.very / stats.total) * 100;
    if (score > topSegmentScore) {
      topSegmentScore = score;
      topSegment = seg;
    }
  }

  const seedMaterial = `${tenantId}:${input.cohortKey}:${input.samplingSeed ?? "random-cohort"}`;
  const samplingSeedHash = await sha256Hex(seedMaterial);
  const statusLabel = meetsBenchmark ? "ABOVE_40PCT_BENCHMARK" : "BELOW_40PCT_BENCHMARK";
  const r38SegmentInsight = `R38 PMF (${input.productArea}): ${pmfPercent}% very disappointed [${statusLabel}]; strongest segment '${topSegment}' (${topSegmentScore.toFixed(1)}%).`;

  return {
    sampleSize,
    veryDisappointed,
    somewhatDisappointed,
    notDisappointed,
    noLongerUse,
    pmfPercent,
    meetsBenchmark,
    samplingSeedHash,
    r38SegmentInsight,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.pmf.cohort.evaluated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f52`,
      id: `pmf-${samplingSeedHash.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        cohortKey: input.cohortKey,
        pmfPercent,
        meetsBenchmark,
      },
    },
  };
}
