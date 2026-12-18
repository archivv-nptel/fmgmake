import {
  type CohortBreakdownEntry,
  type CreateCampaignInput,
  type EvaluateSamplingInput,
  type GetCohortReportInput,
  type HxcCountItem,
  type HxcSegmentSummaryItem,
  type HxcSummary,
  PMF_APPROACHING_MIN_PCT,
  PMF_BENCHMARK_PCT,
  PMF_DISAPPOINTMENT_CHOICES,
  type PeriodBreakdownEntry,
  type PmfCampaign,
  type PmfChoiceCounts,
  type PmfCohortReport,
  type PmfDisappointmentChoice,
  type PmfResponse,
  type PmfScoreSummary,
  type PmfStatus,
  type PmfTrackerStore,
  type RecordResponseInput,
  SEAN_ELLIS_QUESTION,
  type SamplingDecision,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const UINT32_RANGE = 0x100000000;
const MS_PER_DAY = 86_400_000;

export class PmfError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = "PmfError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class PmfValidationError extends PmfError {
  constructor(message: string) {
    super(message, 400, "VALIDATION_ERROR");
    this.name = "PmfValidationError";
  }
}

export class PmfUnauthorizedError extends PmfError {
  constructor(message = "Missing or invalid tenant identifier") {
    super(message, 401, "UNAUTHORIZED");
    this.name = "PmfUnauthorizedError";
  }
}

export class PmfForbiddenError extends PmfError {
  constructor(message = "Cross-tenant access denied") {
    super(message, 403, "FORBIDDEN");
    this.name = "PmfForbiddenError";
  }
}

export class PmfNotFoundError extends PmfError {
  constructor(message: string) {
    super(message, 404, "NOT_FOUND");
    this.name = "PmfNotFoundError";
  }
}

export class PmfConflictError extends PmfError {
  constructor(message: string) {
    super(message, 409, "CONFLICT");
    this.name = "PmfConflictError";
  }
}

export function fnv1a32(input: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

export function fnv1aHex(input: string): string {
  return fnv1a32(input).toString(16).padStart(8, "0");
}

export function isPmfDisappointmentChoice(value: unknown): value is PmfDisappointmentChoice {
  return typeof value === "string" && (PMF_DISAPPOINTMENT_CHOICES as readonly string[]).includes(value);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new PmfValidationError(`${fieldName} is required`);
  }
  return trimmed;
}

function parseIsoTimestamp(value: string | undefined, fieldName: string): string {
  if (value === undefined) {
    return new Date().toISOString();
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new PmfValidationError(`${fieldName} must be a valid ISO timestamp`);
  }
  return new Date(parsed).toISOString();
}

function derivePeriodFromIso(iso: string): string {
  return iso.slice(0, 7);
}

function classifyPmfStatus(pmfScorePct: number): PmfStatus {
  if (pmfScorePct >= PMF_BENCHMARK_PCT) {
    return "achieved";
  }
  if (pmfScorePct >= PMF_APPROACHING_MIN_PCT) {
    return "approaching";
  }
  return "pre_pmf";
}

export function calculatePmfSummary(responses: readonly PmfResponse[]): PmfScoreSummary {
  const counts: PmfChoiceCounts = {
    very_disappointed: 0,
    somewhat_disappointed: 0,
    not_disappointed: 0,
    no_longer_use: 0,
  };

  for (const response of responses) {
    switch (response.choice) {
      case "very_disappointed":
        counts.very_disappointed += 1;
        break;
      case "somewhat_disappointed":
        counts.somewhat_disappointed += 1;
        break;
      case "not_disappointed":
        counts.not_disappointed += 1;
        break;
      case "no_longer_use":
        counts.no_longer_use += 1;
        break;
      default: {
        const exhaustive: never = response.choice;
        throw new PmfValidationError(`Unsupported choice: ${String(exhaustive)}`);
      }
    }
  }

  const totalResponses = responses.length;
  const eligibleResponses = totalResponses - counts.no_longer_use;
  const pmfScorePct =
    eligibleResponses > 0 ? round2((counts.very_disappointed / eligibleResponses) * 100) : 0;
  const rawPmfScorePct = totalResponses > 0 ? round2((counts.very_disappointed / totalResponses) * 100) : 0;
  const meetsBenchmark = pmfScorePct >= PMF_BENCHMARK_PCT;
  const gapToBenchmarkPct = meetsBenchmark ? 0 : round2(PMF_BENCHMARK_PCT - pmfScorePct);

  return {
    counts,
    totalResponses,
    eligibleResponses,
    pmfScorePct,
    rawPmfScorePct,
    benchmarkPct: PMF_BENCHMARK_PCT,
    meetsBenchmark,
    gapToBenchmarkPct,
    status: classifyPmfStatus(pmfScorePct),
  };
}

function rankTextCounts(values: readonly string[]): HxcCountItem[] {
  const tally = new Map<string, number>();
  for (const raw of values) {
    const label = raw.trim();
    if (!label) {
      continue;
    }
    tally.set(label, (tally.get(label) ?? 0) + 1);
  }
  return Array.from(tally.entries(), ([label, count]) => ({ label, count })).toSorted((a, b) => {
    if (b.count !== a.count) {
      return b.count - a.count;
    }
    return a.label.localeCompare(b.label);
  });
}

export function buildHxcSummary(responses: readonly PmfResponse[]): HxcSummary {
  const activeResponses = responses.filter((r) => r.choice !== "no_longer_use");
  const hxcResponses = responses.filter((r) => r.choice === "very_disappointed");
  const persuadableResponses = responses.filter((r) => r.choice === "somewhat_disappointed");

  const hxcCount = hxcResponses.length;
  const hxcShareOfActivePct =
    activeResponses.length > 0 ? round2((hxcCount / activeResponses.length) * 100) : 0;
  const hxcShareOfTotalPct = responses.length > 0 ? round2((hxcCount / responses.length) * 100) : 0;

  const activeBySegment = new Map<string, number>();
  for (const r of activeResponses) {
    activeBySegment.set(r.segment, (activeBySegment.get(r.segment) ?? 0) + 1);
  }

  const hxcBySegment = new Map<string, number>();
  for (const r of hxcResponses) {
    hxcBySegment.set(r.segment, (hxcBySegment.get(r.segment) ?? 0) + 1);
  }

  const topSegments: HxcSegmentSummaryItem[] = Array.from(
    hxcBySegment.entries(),
    ([segment, segHxcCount]) => {
      const segmentEligibleResponses = activeBySegment.get(segment) ?? 0;
      const segmentPmfScorePct =
        segmentEligibleResponses > 0 ? round2((segHxcCount / segmentEligibleResponses) * 100) : 0;
      const shareOfHxcPct = hxcCount > 0 ? round2((segHxcCount / hxcCount) * 100) : 0;
      return {
        segment,
        hxcCount: segHxcCount,
        shareOfHxcPct,
        segmentEligibleResponses,
        segmentPmfScorePct,
      };
    }
  ).toSorted((a, b) => {
    if (b.hxcCount !== a.hxcCount) {
      return b.hxcCount - a.hxcCount;
    }
    if (b.segmentPmfScorePct !== a.segmentPmfScorePct) {
      return b.segmentPmfScorePct - a.segmentPmfScorePct;
    }
    return a.segment.localeCompare(b.segment);
  });

  const benefitValues: string[] = [];
  const idealUserValues: string[] = [];
  for (const r of hxcResponses) {
    if (r.primaryBenefit) {
      benefitValues.push(r.primaryBenefit);
    }
    if (r.idealUserDescription) {
      idealUserValues.push(r.idealUserDescription);
    }
  }

  const improvementValues: string[] = [];
  for (const r of persuadableResponses) {
    if (r.improvementSuggestion) {
      improvementValues.push(r.improvementSuggestion);
    }
  }

  return {
    hxcCount,
    hxcShareOfActivePct,
    hxcShareOfTotalPct,
    topSegments,
    topBenefits: rankTextCounts(benefitValues),
    topIdealUserProfiles: rankTextCounts(idealUserValues),
    persuadableImprovements: rankTextCounts(improvementValues),
  };
}

export function createPmfTrackerStore(): PmfTrackerStore {
  const campaigns = new Map<string, PmfCampaign>();
  const responsesByCampaign = new Map<string, PmfResponse[]>();
  let sequence = 0;

  function nextId(prefix: string, seed: string): string {
    sequence += 1;
    const hash = fnv1aHex(`${prefix}:${seed}:${sequence}`);
    return `${prefix}_${hash}`;
  }

  function getCampaignForTenant(tenantId: string, campaignId: string): PmfCampaign {
    const cleanTenantId = requireNonEmpty(tenantId, "tenantId");
    const cleanCampaignId = requireNonEmpty(campaignId, "campaignId");
    const campaign = campaigns.get(cleanCampaignId);
    if (!campaign) {
      throw new PmfNotFoundError(`Campaign "${cleanCampaignId}" not found`);
    }
    if (campaign.tenantId !== cleanTenantId) {
      throw new PmfForbiddenError("Cross-tenant access to campaign is forbidden");
    }
    return campaign;
  }

  function createCampaign(input: CreateCampaignInput): PmfCampaign {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const name = requireNonEmpty(input.name, "name");
    const samplingRate = input.samplingRate ?? 0.25;
    if (
      typeof samplingRate !== "number" ||
      Number.isNaN(samplingRate) ||
      samplingRate <= 0 ||
      samplingRate > 1
    ) {
      throw new PmfValidationError("samplingRate must be a number in (0, 1]");
    }

    const minAccountAgeDays = input.minAccountAgeDays ?? 14;
    if (typeof minAccountAgeDays !== "number" || Number.isNaN(minAccountAgeDays) || minAccountAgeDays < 0) {
      throw new PmfValidationError("minAccountAgeDays must be >= 0");
    }

    const minSessions = input.minSessions ?? 2;
    if (typeof minSessions !== "number" || Number.isNaN(minSessions) || minSessions < 0) {
      throw new PmfValidationError("minSessions must be >= 0");
    }

    const cooldownDays = input.cooldownDays ?? 90;
    if (typeof cooldownDays !== "number" || Number.isNaN(cooldownDays) || cooldownDays < 0) {
      throw new PmfValidationError("cooldownDays must be >= 0");
    }

    const createdAt = parseIsoTimestamp(input.nowIso, "nowIso");
    const question = input.question?.trim() || SEAN_ELLIS_QUESTION;
    const id = nextId("pmfc", `${tenantId}:${name}:${createdAt}`);

    const campaign: PmfCampaign = {
      id,
      tenantId,
      name,
      question,
      samplingRate,
      minAccountAgeDays,
      minSessions,
      cooldownDays,
      createdAt,
    };

    campaigns.set(id, campaign);
    responsesByCampaign.set(id, []);
    return campaign;
  }

  function recordResponse(input: RecordResponseInput): PmfResponse {
    const campaign = getCampaignForTenant(input.tenantId, input.campaignId);
    const userId = requireNonEmpty(input.userId, "userId");

    if (!isPmfDisappointmentChoice(input.choice)) {
      throw new PmfValidationError(`choice must be one of: ${PMF_DISAPPOINTMENT_CHOICES.join(", ")}`);
    }

    const submittedAt = parseIsoTimestamp(input.submittedAt, "submittedAt");
    const period = input.period?.trim() || derivePeriodFromIso(submittedAt);
    const cohort = input.cohort?.trim() || "default";
    const segment = input.segment?.trim() || "general";

    const existing = responsesByCampaign.get(campaign.id) ?? [];
    const duplicate = existing.find((r) => r.userId === userId && r.period === period);
    if (duplicate) {
      throw new PmfConflictError(`User "${userId}" has already submitted a response for period "${period}"`);
    }

    const response: PmfResponse = {
      id: nextId("pmfr", `${campaign.id}:${userId}:${period}`),
      tenantId: campaign.tenantId,
      campaignId: campaign.id,
      userId,
      choice: input.choice,
      cohort,
      period,
      segment,
      primaryBenefit: input.primaryBenefit?.trim() || undefined,
      idealUserDescription: input.idealUserDescription?.trim() || undefined,
      improvementSuggestion: input.improvementSuggestion?.trim() || undefined,
      submittedAt,
    };

    existing.push(response);
    responsesByCampaign.set(campaign.id, existing);
    return response;
  }

  function evaluateSamplingEligibility(input: EvaluateSamplingInput): SamplingDecision {
    const campaign = getCampaignForTenant(input.tenantId, input.campaignId);
    const userId = requireNonEmpty(input.userId, "userId");
    const nowIso = parseIsoTimestamp(input.nowIso, "nowIso");
    const nowMs = Date.parse(nowIso);

    const hashInput = `${userId}:${campaign.id}`;
    const hashValue = fnv1a32(hashInput);
    const hashHex = hashValue.toString(16).padStart(8, "0");
    const ratio = hashValue / UINT32_RANGE;
    const bucketPct = round2(ratio * 100);
    const samplingRatePct = round2(campaign.samplingRate * 100);

    const existing = responsesByCampaign.get(campaign.id) ?? [];
    const priorResponse = existing.find((r) => r.userId === userId);
    if (priorResponse) {
      const priorMs = Date.parse(priorResponse.submittedAt);
      const elapsedDays = (nowMs - priorMs) / MS_PER_DAY;
      if (elapsedDays < campaign.cooldownDays) {
        return {
          campaignId: campaign.id,
          userId,
          eligible: false,
          selected: false,
          reason: "already_responded",
          hashHex,
          bucketPct,
          samplingRatePct,
        };
      }
    }

    if (input.accountAgeDays !== undefined && input.accountAgeDays < campaign.minAccountAgeDays) {
      return {
        campaignId: campaign.id,
        userId,
        eligible: false,
        selected: false,
        reason: "account_too_new",
        hashHex,
        bucketPct,
        samplingRatePct,
      };
    }

    if (input.sessionCount !== undefined && input.sessionCount < campaign.minSessions) {
      return {
        campaignId: campaign.id,
        userId,
        eligible: false,
        selected: false,
        reason: "insufficient_sessions",
        hashHex,
        bucketPct,
        samplingRatePct,
      };
    }

    if (input.lastSurveyedAt !== undefined) {
      const lastSurveyedIso = parseIsoTimestamp(input.lastSurveyedAt, "lastSurveyedAt");
      const lastMs = Date.parse(lastSurveyedIso);
      const elapsedDays = (nowMs - lastMs) / MS_PER_DAY;
      if (elapsedDays < campaign.cooldownDays) {
        return {
          campaignId: campaign.id,
          userId,
          eligible: false,
          selected: false,
          reason: "in_cooldown",
          hashHex,
          bucketPct,
          samplingRatePct,
        };
      }
    }

    const selected = ratio < campaign.samplingRate;
    return {
      campaignId: campaign.id,
      userId,
      eligible: true,
      selected,
      reason: selected ? "selected" : "not_in_sample",
      hashHex,
      bucketPct,
      samplingRatePct,
    };
  }

  function getCohortReport(input: GetCohortReportInput): PmfCohortReport {
    const campaign = getCampaignForTenant(input.tenantId, input.campaignId);
    const allResponses = responsesByCampaign.get(campaign.id) ?? [];

    const cohortFilter = input.cohort?.trim() || undefined;
    const periodFilter = input.period?.trim() || undefined;
    const segmentFilter = input.segment?.trim() || undefined;

    const filtered = allResponses.filter((r) => {
      if (cohortFilter && r.cohort !== cohortFilter) {
        return false;
      }
      if (periodFilter && r.period !== periodFilter) {
        return false;
      }
      if (segmentFilter && r.segment !== segmentFilter) {
        return false;
      }
      return true;
    });

    const cohortGroups = new Map<string, PmfResponse[]>();
    const periodGroups = new Map<string, PmfResponse[]>();

    for (const r of filtered) {
      const cohortList = cohortGroups.get(r.cohort) ?? [];
      cohortList.push(r);
      cohortGroups.set(r.cohort, cohortList);

      const periodList = periodGroups.get(r.period) ?? [];
      periodList.push(r);
      periodGroups.set(r.period, periodList);
    }

    const byCohort: CohortBreakdownEntry[] = Array.from(cohortGroups.entries(), ([cohort, items]) => ({
      cohort,
      ...calculatePmfSummary(items),
    })).toSorted((a, b) => a.cohort.localeCompare(b.cohort));

    const byPeriod: PeriodBreakdownEntry[] = Array.from(periodGroups.entries(), ([period, items]) => ({
      period,
      ...calculatePmfSummary(items),
    })).toSorted((a, b) => a.period.localeCompare(b.period));

    return {
      campaign,
      filters: {
        cohort: cohortFilter,
        period: periodFilter,
        segment: segmentFilter,
      },
      overall: calculatePmfSummary(filtered),
      byCohort,
      byPeriod,
      hxcSummary: buildHxcSummary(filtered),
    };
  }

  function listCampaigns(tenantId: string): PmfCampaign[] {
    const cleanTenantId = requireNonEmpty(tenantId, "tenantId");
    return Array.from(campaigns.values())
      .filter((c) => c.tenantId === cleanTenantId)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  function reset(): void {
    campaigns.clear();
    responsesByCampaign.clear();
    sequence = 0;
  }

  return {
    createCampaign,
    recordResponse,
    evaluateSamplingEligibility,
    getCohortReport,
    listCampaigns,
    reset,
  };
}

export const defaultPmfTrackerStore = createPmfTrackerStore();
