import { sha256Hex } from "../crypto";
import type { VanWestendorpCreateInput } from "./schemas";

export class VanWestendorpValidationError extends Error {
  public readonly statusCode: number;
  public readonly respondentId: string;

  constructor(message: string, respondentId: string, statusCode = 400) {
    super(message);
    this.name = "VanWestendorpValidationError";
    this.statusCode = statusCode;
    this.respondentId = respondentId;
  }
}

export interface VanWestendorpEvaluation {
  readonly sampleSize: number;
  readonly opp: number;
  readonly idp: number;
  readonly pmc: number;
  readonly pme: number;
  readonly optimalBandMin: number;
  readonly optimalBandMax: number;
  readonly r38Summary: string;
  readonly digestSha256: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.pricing.van_westendorp.computed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly studyKey: string;
      readonly opp: number;
      readonly idp: number;
      readonly optimalBandMin: number;
      readonly optimalBandMax: number;
    };
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
  }
  return Number(sorted[mid].toFixed(2));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export async function evaluateVanWestendorpLab(
  tenantId: string,
  input: VanWestendorpCreateInput
): Promise<VanWestendorpEvaluation> {
  for (const r of input.responses) {
    const monotonic = r.tooCheap <= r.bargain && r.bargain <= r.expensive && r.expensive <= r.tooExpensive;
    if (!monotonic) {
      throw new VanWestendorpValidationError(
        `Irrational pricing response for ${r.respondentId}: requires tooCheap <= bargain <= expensive <= tooExpensive`,
        r.respondentId,
        400
      );
    }
  }

  const tooCheapMed = median(input.responses.map((r) => r.tooCheap));
  const bargainMed = median(input.responses.map((r) => r.bargain));
  const expensiveMed = median(input.responses.map((r) => r.expensive));
  const tooExpensiveMed = median(input.responses.map((r) => r.tooExpensive));

  const pmc = round2((tooCheapMed + bargainMed) / 2);
  const opp = round2((tooCheapMed + tooExpensiveMed) / 2);
  const idp = round2((bargainMed + expensiveMed) / 2);
  const pme = round2((expensiveMed + tooExpensiveMed) / 2);
  const optimalBandMin = Math.min(pmc, opp, idp);
  const optimalBandMax = Math.max(pme, opp, idp);

  const r38Summary = `R38 Pricing Brief (${input.currency}): Optimal band ${optimalBandMin}–${optimalBandMax} ${input.currency}, OPP=${opp}, IDP=${idp} (n=${input.responses.length}).`;
  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      studyKey: input.studyKey,
      currency: input.currency,
      opp,
      idp,
      pmc,
      pme,
      sampleSize: input.responses.length,
    })
  );

  return {
    sampleSize: input.responses.length,
    opp,
    idp,
    pmc,
    pme,
    optimalBandMin,
    optimalBandMax,
    r38Summary,
    digestSha256,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.pricing.van_westendorp.computed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f51`,
      id: `vw-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        studyKey: input.studyKey,
        opp,
        idp,
        optimalBandMin,
        optimalBandMax,
      },
    },
  };
}
