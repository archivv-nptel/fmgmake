import type {
  AcceptablePriceRange,
  CreateStudyInput,
  MonotonicValidationResult,
  R37ExportMarker,
  R37ExportSeries,
  R37ExportSeriesChannel,
  R38NarrativeSummary,
  SubmitResponseResult,
  VanWestendorpAnalysis,
  VanWestendorpCurvePoint,
  VanWestendorpIntersections,
  VanWestendorpResponseInput,
  VanWestendorpResponseRecord,
  VanWestendorpStudy,
} from "./types";

export class VanWestendorpValidationError extends Error {
  readonly statusCode = 400 as const;

  constructor(message: string) {
    super(message);
    this.name = "VanWestendorpValidationError";
  }
}

export class VanWestendorpCrossTenantError extends Error {
  readonly statusCode = 403 as const;

  constructor(message: string) {
    super(message);
    this.name = "VanWestendorpCrossTenantError";
  }
}

export class VanWestendorpNotFoundError extends Error {
  readonly statusCode = 404 as const;

  constructor(message: string) {
    super(message);
    this.name = "VanWestendorpNotFoundError";
  }
}

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function validateMonotonicResponse(input: VanWestendorpResponseInput): MonotonicValidationResult {
  const { tooCheap, cheap, expensive, tooExpensive } = input;
  const values = [tooCheap, cheap, expensive, tooExpensive];

  for (const value of values) {
    if (!Number.isFinite(value)) {
      return {
        valid: false,
        reason: "All four price responses must be finite numbers.",
      };
    }
    if (value < 0) {
      return {
        valid: false,
        reason: "Price responses must be non-negative.",
      };
    }
  }

  if (!(tooCheap <= cheap && cheap <= expensive && expensive <= tooExpensive)) {
    return {
      valid: false,
      reason: "Irrational response: prices must satisfy tooCheap <= cheap <= expensive <= tooExpensive.",
    };
  }

  return {
    valid: true,
    reason: null,
  };
}

export function computeCumulativeCurves(
  responses: readonly VanWestendorpResponseRecord[]
): readonly VanWestendorpCurvePoint[] {
  if (responses.length === 0) {
    return [];
  }

  const priceSet = new Set<number>();
  for (const response of responses) {
    priceSet.add(response.tooCheap);
    priceSet.add(response.cheap);
    priceSet.add(response.expensive);
    priceSet.add(response.tooExpensive);
  }

  const sortedPrices = Array.from(priceSet).toSorted((a, b) => a - b);
  const total = responses.length;

  return sortedPrices.map((price) => {
    let tooCheapCount = 0;
    let cheapCount = 0;
    let expensiveCount = 0;
    let tooExpensiveCount = 0;

    for (const response of responses) {
      if (response.tooCheap >= price) {
        tooCheapCount += 1;
      }
      if (response.cheap >= price) {
        cheapCount += 1;
      }
      if (response.expensive <= price) {
        expensiveCount += 1;
      }
      if (response.tooExpensive <= price) {
        tooExpensiveCount += 1;
      }
    }

    const tooCheapPct = round4(tooCheapCount / total);
    const cheapPct = round4(cheapCount / total);
    const notCheapPct = round4(1 - cheapCount / total);
    const expensivePct = round4(expensiveCount / total);
    const notExpensivePct = round4(1 - expensiveCount / total);
    const tooExpensivePct = round4(tooExpensiveCount / total);

    return {
      price,
      tooCheapPct,
      cheapPct,
      notCheapPct,
      expensivePct,
      notExpensivePct,
      tooExpensivePct,
    };
  });
}

function interpolateIntersection(
  curves: readonly VanWestendorpCurvePoint[],
  decreasingValue: (point: VanWestendorpCurvePoint) => number,
  increasingValue: (point: VanWestendorpCurvePoint) => number
): number {
  const firstPoint = curves.at(0);
  const lastPoint = curves.at(-1);
  if (!firstPoint || !lastPoint) {
    return 0;
  }
  if (curves.length === 1) {
    return round2(firstPoint.price);
  }

  const diffs = curves.map((point) => decreasingValue(point) - increasingValue(point));

  let firstZeroIndex = -1;
  let lastZeroIndex = -1;
  for (let i = 0; i < diffs.length; i += 1) {
    const diff = diffs.at(i);
    if (diff !== undefined && Math.abs(diff) <= 1e-9) {
      if (firstZeroIndex === -1) {
        firstZeroIndex = i;
      }
      lastZeroIndex = i;
    }
  }

  if (firstZeroIndex !== -1 && lastZeroIndex !== -1) {
    const startPoint = curves.at(firstZeroIndex);
    const endPoint = curves.at(lastZeroIndex);
    if (startPoint && endPoint) {
      return round2((startPoint.price + endPoint.price) / 2);
    }
  }

  for (let i = 0; i < diffs.length - 1; i += 1) {
    const currentDiff = diffs.at(i);
    const nextDiff = diffs.at(i + 1);
    const currentPoint = curves.at(i);
    const nextPoint = curves.at(i + 1);

    if (
      currentDiff !== undefined &&
      nextDiff !== undefined &&
      currentPoint &&
      nextPoint &&
      currentDiff > 0 &&
      nextDiff < 0
    ) {
      const span = currentDiff - nextDiff;
      const ratio = span === 0 ? 0.5 : currentDiff / span;
      return round2(currentPoint.price + ratio * (nextPoint.price - currentPoint.price));
    }
  }

  const firstDiff = diffs.at(0);
  if (firstDiff !== undefined && firstDiff < 0) {
    return round2(firstPoint.price);
  }
  return round2(lastPoint.price);
}

export function computeIntersections(curves: readonly VanWestendorpCurvePoint[]): VanWestendorpIntersections {
  const pmc = interpolateIntersection(
    curves,
    (point) => point.tooCheapPct,
    (point) => point.notCheapPct
  );
  const pme = interpolateIntersection(
    curves,
    (point) => point.notExpensivePct,
    (point) => point.tooExpensivePct
  );
  const opp = interpolateIntersection(
    curves,
    (point) => point.tooCheapPct,
    (point) => point.tooExpensivePct
  );
  const idp = interpolateIntersection(
    curves,
    (point) => point.cheapPct,
    (point) => point.expensivePct
  );

  return { pmc, pme, opp, idp };
}

function buildR38NarrativeSummary(
  study: VanWestendorpStudy,
  intersections: VanWestendorpIntersections,
  acceptablePriceRange: AcceptablePriceRange,
  generatedAt: string
): R38NarrativeSummary {
  const currency = study.currency;
  const totalSubmitted = study.responses.length + study.rejectedIrrationalCount;
  const acceptanceRatePct = totalSubmitted > 0 ? round2((study.responses.length / totalSubmitted) * 100) : 0;

  const headline = `${study.productName}: Optimal price ${currency} ${intersections.opp.toFixed(2)} within acceptable range ${currency} ${acceptablePriceRange.min.toFixed(2)}–${currency} ${acceptablePriceRange.max.toFixed(2)}`;

  const summary =
    `Based on ${study.responses.length} valid Van Westendorp responses for ${study.productName}, ` +
    `the Optimal Price Point (OPP) is ${currency} ${intersections.opp.toFixed(2)} and the Indifference Price Point (IDP) is ${currency} ${intersections.idp.toFixed(2)}. ` +
    `The acceptable pricing corridor spans from ${currency} ${acceptablePriceRange.min.toFixed(2)} (PMC) to ${currency} ${acceptablePriceRange.max.toFixed(2)} (PME).`;

  const highlights = [
    `Optimal Price Point (OPP): ${currency} ${intersections.opp.toFixed(2)}`,
    `Indifference Price Point (IDP): ${currency} ${intersections.idp.toFixed(2)}`,
    `Point of Marginal Cheapness (PMC): ${currency} ${intersections.pmc.toFixed(2)}`,
    `Point of Marginal Expensiveness (PME): ${currency} ${intersections.pme.toFixed(2)}`,
  ];

  const dataQualityNote =
    `${study.responses.length} rational responses accepted and ${study.rejectedIrrationalCount} irrational responses rejected ` +
    `(${acceptanceRatePct.toFixed(2)}% acceptance rate).`;

  return {
    schemaVersion: "r38.v1",
    studyId: study.id,
    headline,
    summary,
    currency,
    recommendedOptimalPrice: intersections.opp,
    acceptablePriceRange,
    highlights,
    dataQualityNote,
    generatedAt,
  };
}

function buildR37ExportSeries(
  study: VanWestendorpStudy,
  curves: readonly VanWestendorpCurvePoint[],
  intersections: VanWestendorpIntersections
): R37ExportSeries {
  const pricePoints = curves.map((point) => point.price);
  const series: readonly R37ExportSeriesChannel[] = [
    {
      key: "tooCheap",
      label: "Too Cheap",
      values: curves.map((point) => point.tooCheapPct),
    },
    {
      key: "cheap",
      label: "Cheap (Bargain)",
      values: curves.map((point) => point.cheapPct),
    },
    {
      key: "notCheap",
      label: "Not Cheap",
      values: curves.map((point) => point.notCheapPct),
    },
    {
      key: "expensive",
      label: "Expensive",
      values: curves.map((point) => point.expensivePct),
    },
    {
      key: "notExpensive",
      label: "Not Expensive",
      values: curves.map((point) => point.notExpensivePct),
    },
    {
      key: "tooExpensive",
      label: "Too Expensive",
      values: curves.map((point) => point.tooExpensivePct),
    },
  ];

  const markers: readonly R37ExportMarker[] = [
    {
      key: "pmc",
      label: "Point of Marginal Cheapness (PMC)",
      price: intersections.pmc,
    },
    {
      key: "opp",
      label: "Optimal Price Point (OPP)",
      price: intersections.opp,
    },
    {
      key: "idp",
      label: "Indifference Price Point (IDP)",
      price: intersections.idp,
    },
    {
      key: "pme",
      label: "Point of Marginal Expensiveness (PME)",
      price: intersections.pme,
    },
  ];

  return {
    schemaVersion: "r37.v1",
    seriesId: `r37_${fnv1aHex(`${study.tenantId}:${study.id}:${study.responses.length}`)}`,
    studyId: study.id,
    currency: study.currency,
    xAxisLabel: `Price (${study.currency})`,
    yAxisLabel: "Cumulative Respondent Proportion (0-1)",
    pricePoints,
    series,
    markers,
  };
}

interface MutableStudyRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly productName: string;
  readonly currency: string;
  readonly description: string;
  readonly createdAt: string;
  updatedAt: string;
  readonly responses: VanWestendorpResponseRecord[];
  rejectedIrrationalCount: number;
}

function toReadonlyStudy(record: MutableStudyRecord): VanWestendorpStudy {
  return {
    id: record.id,
    tenantId: record.tenantId,
    name: record.name,
    productName: record.productName,
    currency: record.currency,
    description: record.description,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    responses: record.responses.map((response) => ({ ...response })),
    rejectedIrrationalCount: record.rejectedIrrationalCount,
  };
}

export class VanWestendorpService {
  private readonly studies = new Map<string, MutableStudyRecord>();
  private sequence = 0;

  private assertTenantId(tenantId: string): string {
    const normalized = tenantId.trim();
    if (normalized.length === 0) {
      throw new VanWestendorpValidationError("Tenant ID is required.");
    }
    return normalized;
  }

  private getOwnedMutableStudy(tenantId: string, studyId: string): MutableStudyRecord {
    const normalizedTenant = this.assertTenantId(tenantId);
    const normalizedStudyId = studyId.trim();
    if (normalizedStudyId.length === 0) {
      throw new VanWestendorpValidationError("Study ID is required.");
    }

    const record = this.studies.get(normalizedStudyId);
    if (!record) {
      throw new VanWestendorpNotFoundError(`Study "${normalizedStudyId}" was not found.`);
    }

    if (record.tenantId !== normalizedTenant) {
      throw new VanWestendorpCrossTenantError(
        `Access denied to study "${normalizedStudyId}" for this tenant.`
      );
    }

    return record;
  }

  createStudy(tenantId: string, input: CreateStudyInput): VanWestendorpStudy {
    const normalizedTenant = this.assertTenantId(tenantId);
    const name = input.name.trim();
    if (name.length === 0) {
      throw new VanWestendorpValidationError("Study name is required.");
    }

    const currency = (input.currency ?? "USD").trim().toUpperCase();
    if (currency.length === 0 || currency.length > 8) {
      throw new VanWestendorpValidationError("Currency must be a non-empty code up to 8 characters.");
    }

    const productName = (input.productName ?? name).trim() || name;
    const description = (input.description ?? "").trim();
    this.sequence += 1;
    const now = new Date().toISOString();
    const id = `vw_${fnv1aHex(`${normalizedTenant}:${name}:${this.sequence}`)}_${this.sequence}`;

    const record: MutableStudyRecord = {
      id,
      tenantId: normalizedTenant,
      name,
      productName,
      currency,
      description,
      createdAt: now,
      updatedAt: now,
      responses: [],
      rejectedIrrationalCount: 0,
    };

    this.studies.set(id, record);
    return toReadonlyStudy(record);
  }

  submitResponse(tenantId: string, studyId: string, input: VanWestendorpResponseInput): SubmitResponseResult {
    const record = this.getOwnedMutableStudy(tenantId, studyId);
    const validation = validateMonotonicResponse(input);

    if (!validation.valid) {
      record.rejectedIrrationalCount += 1;
      record.updatedAt = new Date().toISOString();
      return {
        accepted: false,
        reason: validation.reason,
        response: null,
        validResponseCount: record.responses.length,
        rejectedIrrationalCount: record.rejectedIrrationalCount,
      };
    }

    this.sequence += 1;
    const submittedAt = input.submittedAt ?? new Date().toISOString();
    const respondentId =
      input.respondentId && input.respondentId.trim().length > 0
        ? input.respondentId.trim()
        : `resp_${this.sequence}`;
    const responseId = `vwr_${fnv1aHex(`${record.id}:${respondentId}:${this.sequence}`)}_${this.sequence}`;

    const storedResponse: VanWestendorpResponseRecord = {
      id: responseId,
      respondentId,
      tooCheap: input.tooCheap,
      cheap: input.cheap,
      expensive: input.expensive,
      tooExpensive: input.tooExpensive,
      submittedAt,
    };

    record.responses.push(storedResponse);
    record.updatedAt = submittedAt;

    return {
      accepted: true,
      reason: null,
      response: { ...storedResponse },
      validResponseCount: record.responses.length,
      rejectedIrrationalCount: record.rejectedIrrationalCount,
    };
  }

  getStudy(tenantId: string, studyId: string): VanWestendorpStudy {
    const record = this.getOwnedMutableStudy(tenantId, studyId);
    return toReadonlyStudy(record);
  }

  listStudies(tenantId: string): readonly VanWestendorpStudy[] {
    const normalizedTenant = this.assertTenantId(tenantId);
    const owned: VanWestendorpStudy[] = [];
    for (const record of this.studies.values()) {
      if (record.tenantId === normalizedTenant) {
        owned.push(toReadonlyStudy(record));
      }
    }
    return owned.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  analyzeStudy(tenantId: string, studyId: string): VanWestendorpAnalysis {
    const record = this.getOwnedMutableStudy(tenantId, studyId);
    if (record.responses.length === 0) {
      throw new VanWestendorpValidationError("Cannot analyze study with zero valid responses.");
    }

    const snapshot = toReadonlyStudy(record);
    const curves = computeCumulativeCurves(snapshot.responses);
    const intersections = computeIntersections(curves);
    const acceptablePriceRange: AcceptablePriceRange = {
      min: Math.min(intersections.pmc, intersections.pme),
      max: Math.max(intersections.pmc, intersections.pme),
    };
    const generatedAt = new Date().toISOString();
    const r38NarrativeSummary = buildR38NarrativeSummary(
      snapshot,
      intersections,
      acceptablePriceRange,
      generatedAt
    );
    const r37ExportSeries = buildR37ExportSeries(snapshot, curves, intersections);

    return {
      studyId: snapshot.id,
      tenantId: snapshot.tenantId,
      currency: snapshot.currency,
      validResponseCount: snapshot.responses.length,
      rejectedIrrationalCount: snapshot.rejectedIrrationalCount,
      curves,
      intersections,
      acceptablePriceRange,
      recommendedOptimalPrice: intersections.opp,
      r38NarrativeSummary,
      r37ExportSeries,
    };
  }
}

export function createVanWestendorpService(): VanWestendorpService {
  return new VanWestendorpService();
}
