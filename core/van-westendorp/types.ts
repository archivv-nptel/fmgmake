export interface VanWestendorpResponseInput {
  readonly respondentId?: string;
  readonly tooCheap: number;
  readonly cheap: number;
  readonly expensive: number;
  readonly tooExpensive: number;
  readonly submittedAt?: string;
}

export interface VanWestendorpResponseRecord {
  readonly id: string;
  readonly respondentId: string;
  readonly tooCheap: number;
  readonly cheap: number;
  readonly expensive: number;
  readonly tooExpensive: number;
  readonly submittedAt: string;
}

export interface MonotonicValidationResult {
  readonly valid: boolean;
  readonly reason: string | null;
}

export interface CreateStudyInput {
  readonly name: string;
  readonly productName?: string;
  readonly currency?: string;
  readonly description?: string;
}

export interface VanWestendorpStudy {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly productName: string;
  readonly currency: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly responses: readonly VanWestendorpResponseRecord[];
  readonly rejectedIrrationalCount: number;
}

export interface SubmitResponseResult {
  readonly accepted: boolean;
  readonly reason: string | null;
  readonly response: VanWestendorpResponseRecord | null;
  readonly validResponseCount: number;
  readonly rejectedIrrationalCount: number;
}

export interface VanWestendorpCurvePoint {
  readonly price: number;
  readonly tooCheapPct: number;
  readonly cheapPct: number;
  readonly notCheapPct: number;
  readonly expensivePct: number;
  readonly notExpensivePct: number;
  readonly tooExpensivePct: number;
}

export interface VanWestendorpIntersections {
  readonly pmc: number;
  readonly pme: number;
  readonly opp: number;
  readonly idp: number;
}

export interface AcceptablePriceRange {
  readonly min: number;
  readonly max: number;
}

export interface R38NarrativeSummary {
  readonly schemaVersion: "r38.v1";
  readonly studyId: string;
  readonly headline: string;
  readonly summary: string;
  readonly currency: string;
  readonly recommendedOptimalPrice: number;
  readonly acceptablePriceRange: AcceptablePriceRange;
  readonly highlights: readonly string[];
  readonly dataQualityNote: string;
  readonly generatedAt: string;
}

export interface R37ExportSeriesChannel {
  readonly key: "tooCheap" | "cheap" | "notCheap" | "expensive" | "notExpensive" | "tooExpensive";
  readonly label: string;
  readonly values: readonly number[];
}

export interface R37ExportMarker {
  readonly key: "pmc" | "opp" | "idp" | "pme";
  readonly label: string;
  readonly price: number;
}

export interface R37ExportSeries {
  readonly schemaVersion: "r37.v1";
  readonly seriesId: string;
  readonly studyId: string;
  readonly currency: string;
  readonly xAxisLabel: string;
  readonly yAxisLabel: string;
  readonly pricePoints: readonly number[];
  readonly series: readonly R37ExportSeriesChannel[];
  readonly markers: readonly R37ExportMarker[];
}

export interface VanWestendorpAnalysis {
  readonly studyId: string;
  readonly tenantId: string;
  readonly currency: string;
  readonly validResponseCount: number;
  readonly rejectedIrrationalCount: number;
  readonly curves: readonly VanWestendorpCurvePoint[];
  readonly intersections: VanWestendorpIntersections;
  readonly acceptablePriceRange: AcceptablePriceRange;
  readonly recommendedOptimalPrice: number;
  readonly r38NarrativeSummary: R38NarrativeSummary;
  readonly r37ExportSeries: R37ExportSeries;
}
