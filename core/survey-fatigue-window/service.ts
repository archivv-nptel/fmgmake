import {
  type ActivityEvent,
  type CandidateHourScore,
  type EvaluateSendWindowInput,
  FATIGUE_POLICY_DEFAULTS,
  type OptimalSendWindow,
  type RecordActivityInput,
  type RecordSurveySentInput,
  type RespondentFatigueProfile,
  type ScoringMode,
  type SendWindowEvaluation,
  type SetOptOutInput,
  type SurveyDeliveryRecord,
} from "./types";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const HOURS_IN_DAY = 24;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

interface RespondentState {
  optedOut: boolean;
  optOutReason: string | null;
  optOutUpdatedAt: string | null;
  activities: ActivityEvent[];
  deliveries: SurveyDeliveryRecord[];
}

interface RecentSurveyMetrics {
  readonly surveysSent30d: number;
  readonly surveysCompleted30d: number;
  readonly completionRate: number;
  readonly lastSurveySentMs: number | null;
  readonly fatigueScore: number;
}

export function fnv1aHash(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function assertNonEmptyId(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function parseTimestampMs(isoValue: string, fieldName: string): number {
  const parsed = Date.parse(isoValue);
  if (Number.isNaN(parsed)) {
    throw new Error(`${fieldName} must be a valid ISO-8601 timestamp`);
  }
  return parsed;
}

function normalizeHour(hour: number, fieldName: string): number {
  if (!Number.isInteger(hour) || hour < 0 || hour >= HOURS_IN_DAY) {
    throw new Error(`${fieldName} must be an integer between 0 and 23`);
  }
  return hour;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeRecentMetrics(
  deliveries: readonly SurveyDeliveryRecord[],
  nowMs: number
): RecentSurveyMetrics {
  const cutoffMs = nowMs - FATIGUE_POLICY_DEFAULTS.lookbackWindowDays * MS_PER_DAY;
  let surveysSent30d = 0;
  let surveysCompleted30d = 0;
  let lastSurveySentMs: number | null = null;

  for (const delivery of deliveries) {
    const sentMs = Date.parse(delivery.sentAt);
    if (sentMs > nowMs) {
      continue;
    }
    if (lastSurveySentMs === null || sentMs > lastSurveySentMs) {
      lastSurveySentMs = sentMs;
    }
    if (sentMs >= cutoffMs) {
      surveysSent30d += 1;
      if (delivery.completed) {
        surveysCompleted30d += 1;
      }
    }
  }

  const completionRate = surveysSent30d > 0 ? roundTwoDecimals(surveysCompleted30d / surveysSent30d) : 0.5;
  const frequencyPenalty = Math.min(50, surveysSent30d * 14);
  const recencyPenalty = computeRecencyPenalty(lastSurveySentMs, nowMs);
  const nonCompletionPenalty = surveysSent30d > 0 ? Math.round((1 - completionRate) * 20) : 0;
  const fatigueScore = clamp(frequencyPenalty + recencyPenalty + nonCompletionPenalty, 0, 100);

  return {
    surveysSent30d,
    surveysCompleted30d,
    completionRate,
    lastSurveySentMs,
    fatigueScore,
  };
}

function computeRecencyPenalty(lastSurveySentMs: number | null, nowMs: number): number {
  if (lastSurveySentMs === null) {
    return 0;
  }
  const daysSinceLast = (nowMs - lastSurveySentMs) / MS_PER_DAY;
  if (daysSinceLast >= FATIGUE_POLICY_DEFAULTS.coldStartCooldownDays) {
    return 0;
  }
  const decay = 1 - Math.max(0, daysSinceLast) / FATIGUE_POLICY_DEFAULTS.coldStartCooldownDays;
  return Math.round(30 * decay);
}

function buildHourlyActivitySignals(
  activities: readonly ActivityEvent[],
  isColdStart: boolean
): readonly number[] {
  if (isColdStart) {
    return Array.from({ length: HOURS_IN_DAY }, (_, hour) => computeColdStartPrior(hour));
  }

  const buckets = Array.from({ length: HOURS_IN_DAY }, () => 0);
  for (const event of activities) {
    const prevHour = (event.localHour + HOURS_IN_DAY - 1) % HOURS_IN_DAY;
    const nextHour = (event.localHour + 1) % HOURS_IN_DAY;
    buckets[event.localHour] = (buckets[event.localHour] ?? 0) + event.engagementWeight;
    buckets[prevHour] = (buckets[prevHour] ?? 0) + event.engagementWeight * 0.35;
    buckets[nextHour] = (buckets[nextHour] ?? 0) + event.engagementWeight * 0.35;
  }

  const maxBucket = Math.max(...buckets, 0.0001);
  return buckets.map((value) => roundTwoDecimals(clamp(value / maxBucket, 0, 1)));
}

function computeColdStartPrior(hour: number): number {
  if (hour >= 10 && hour <= 18) {
    return 0.55;
  }
  if (hour === 8 || hour === 9 || hour === 19 || hour === 20) {
    return 0.25;
  }
  return 0.05;
}

function computeHourCompletionBoost(
  deliveries: readonly SurveyDeliveryRecord[],
  hour: number,
  baseRate: number
): number {
  let matchedCompleted = 0;
  for (const delivery of deliveries) {
    if (!delivery.completed || delivery.localHour === null) {
      continue;
    }
    const distance = Math.min(
      Math.abs(delivery.localHour - hour),
      HOURS_IN_DAY - Math.abs(delivery.localHour - hour)
    );
    if (distance <= 1) {
      matchedCompleted += 1;
    }
  }
  const boost = matchedCompleted > 0 ? Math.min(0.15, matchedCompleted * 0.05) : 0;
  return roundTwoDecimals(clamp(baseRate + boost, 0, 1));
}

function evaluateLightGbmTreeLeafs(
  activitySignal: number,
  completionSignal: number,
  fatiguePenalty: number,
  isColdStart: boolean
): number {
  let treeOne = 8;
  if (activitySignal >= 0.75) {
    treeOne = 44;
  } else if (activitySignal >= 0.45) {
    treeOne = 28;
  } else if (activitySignal >= 0.2) {
    treeOne = 16;
  }

  let treeTwo = 10;
  if (completionSignal >= 0.7) {
    treeTwo = 26;
  } else if (completionSignal >= 0.45) {
    treeTwo = 18;
  }

  let treeThree = 20;
  if (fatiguePenalty >= 0.65) {
    treeThree = -18;
  } else if (fatiguePenalty >= 0.35) {
    treeThree = 4;
  }

  const coldStartDiscount = isColdStart ? -8 : 0;
  const linearBlend = activitySignal * 12 + completionSignal * 6 - fatiguePenalty * 10;
  return clamp(roundTwoDecimals(treeOne + treeTwo + treeThree + coldStartDiscount + linearBlend), 0, 100);
}

function computeNextLocalHourIso(nowMs: number, bestHour: number, timezoneOffsetMinutes: number): string {
  const offsetMs = timezoneOffsetMinutes * 60_000;
  const localNowMs = nowMs + offsetMs;
  const localDate = new Date(localNowMs);
  const currentLocalHour = localDate.getUTCHours();

  if (currentLocalHour === bestHour) {
    return new Date(nowMs).toISOString();
  }

  const localDayStartMs = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate()
  );
  let targetLocalMs = localDayStartMs + bestHour * MS_PER_HOUR;
  if (targetLocalMs <= localNowMs) {
    targetLocalMs += MS_PER_DAY;
  }
  return new Date(targetLocalMs - offsetMs).toISOString();
}

function resolveCandidateHours(preferredHours?: readonly number[]): readonly number[] {
  if (!preferredHours || preferredHours.length === 0) {
    return Array.from({ length: HOURS_IN_DAY }, (_, hour) => hour);
  }
  const unique = new Set<number>();
  for (const hour of preferredHours) {
    unique.add(normalizeHour(hour, "preferredHours"));
  }
  return Array.from(unique).toSorted((a, b) => a - b);
}

export class SurveyFatigueWindowService {
  private readonly tenants = new Map<string, Map<string, RespondentState>>();

  private getOrCreateState(tenantId: string, respondentId: string): RespondentState {
    let tenantMap = this.tenants.get(tenantId);
    if (!tenantMap) {
      tenantMap = new Map<string, RespondentState>();
      this.tenants.set(tenantId, tenantMap);
    }
    let state = tenantMap.get(respondentId);
    if (!state) {
      state = {
        optedOut: false,
        optOutReason: null,
        optOutUpdatedAt: null,
        activities: [],
        deliveries: [],
      };
      tenantMap.set(respondentId, state);
    }
    return state;
  }

  recordActivity(input: RecordActivityInput): ActivityEvent {
    const tenantId = assertNonEmptyId(input.tenantId, "tenantId");
    const respondentId = assertNonEmptyId(input.respondentId, "respondentId");
    const occurredMs = parseTimestampMs(input.occurredAt, "occurredAt");
    const localHour = normalizeHour(input.localHour, "localHour");
    const channel = input.channel?.trim() ? input.channel.trim() : "app";
    const engagementWeight = roundTwoDecimals(clamp(input.engagementWeight ?? 1, 0.1, 3));

    const state = this.getOrCreateState(tenantId, respondentId);
    const occurredAt = new Date(occurredMs).toISOString();
    const eventId = `act_${fnv1aHash(`${tenantId}:${respondentId}:${occurredAt}:${localHour}:${state.activities.length}`)}`;

    const event: ActivityEvent = {
      eventId,
      tenantId,
      respondentId,
      occurredAt,
      localHour,
      channel,
      engagementWeight,
    };
    state.activities.push(event);
    return event;
  }

  recordSurveySent(input: RecordSurveySentInput): SurveyDeliveryRecord {
    const tenantId = assertNonEmptyId(input.tenantId, "tenantId");
    const respondentId = assertNonEmptyId(input.respondentId, "respondentId");
    const surveyId = assertNonEmptyId(input.surveyId, "surveyId");
    const sentMs = parseTimestampMs(input.sentAt, "sentAt");
    const sentAt = new Date(sentMs).toISOString();
    const completed = Boolean(input.completed);
    const respondedAt = input.respondedAt
      ? new Date(parseTimestampMs(input.respondedAt, "respondedAt")).toISOString()
      : null;
    const localHour = input.localHour === undefined ? null : normalizeHour(input.localHour, "localHour");

    const state = this.getOrCreateState(tenantId, respondentId);
    const deliveryId = `dlv_${fnv1aHash(`${tenantId}:${respondentId}:${surveyId}:${sentAt}:${state.deliveries.length}`)}`;

    const record: SurveyDeliveryRecord = {
      deliveryId,
      tenantId,
      respondentId,
      surveyId,
      sentAt,
      completed,
      respondedAt,
      localHour,
    };
    state.deliveries.push(record);
    return record;
  }

  setOptOut(input: SetOptOutInput): RespondentFatigueProfile {
    const tenantId = assertNonEmptyId(input.tenantId, "tenantId");
    const respondentId = assertNonEmptyId(input.respondentId, "respondentId");
    const updatedAtIso = input.updatedAt
      ? new Date(parseTimestampMs(input.updatedAt, "updatedAt")).toISOString()
      : new Date().toISOString();

    const state = this.getOrCreateState(tenantId, respondentId);
    state.optedOut = input.optedOut;
    state.optOutUpdatedAt = updatedAtIso;
    state.optOutReason = input.optedOut ? input.reason?.trim() || "user_opt_out" : null;

    return this.getFatigueProfile(tenantId, respondentId, updatedAtIso);
  }

  getFatigueProfile(
    tenantIdInput: string,
    respondentIdInput: string,
    nowIso?: string
  ): RespondentFatigueProfile {
    const tenantId = assertNonEmptyId(tenantIdInput, "tenantId");
    const respondentId = assertNonEmptyId(respondentIdInput, "respondentId");
    const nowMs = nowIso ? parseTimestampMs(nowIso, "now") : Date.now();
    const state = this.tenants.get(tenantId)?.get(respondentId);

    if (!state) {
      return {
        tenantId,
        respondentId,
        profileHash: fnv1aHash(`${tenantId}:${respondentId}:empty`),
        optedOut: false,
        optOutReason: null,
        optOutUpdatedAt: null,
        activityCount: 0,
        isColdStart: true,
        surveysSent30d: 0,
        surveysCompleted30d: 0,
        completionRate: 0.5,
        fatigueScore: 0,
        lastSurveySentAt: null,
        nextEligibleAt: new Date(nowMs).toISOString(),
        topActiveHours: [],
      };
    }

    const isColdStart = state.activities.length < FATIGUE_POLICY_DEFAULTS.coldStartMinActivities;
    const metrics = computeRecentMetrics(state.deliveries, nowMs);
    const cooldownDays = isColdStart
      ? FATIGUE_POLICY_DEFAULTS.coldStartCooldownDays
      : FATIGUE_POLICY_DEFAULTS.defaultWarmCooldownDays;
    const nextEligibleAt = this.resolveProfileNextEligibleAt(
      state.optedOut,
      metrics.lastSurveySentMs,
      cooldownDays,
      nowMs
    );
    const topActiveHours = this.computeTopActiveHours(state.activities);
    const profileHash = fnv1aHash(
      `${tenantId}:${respondentId}:${state.optedOut}:${state.activities.length}:${metrics.surveysSent30d}:${metrics.fatigueScore}`
    );

    return {
      tenantId,
      respondentId,
      profileHash,
      optedOut: state.optedOut,
      optOutReason: state.optOutReason,
      optOutUpdatedAt: state.optOutUpdatedAt,
      activityCount: state.activities.length,
      isColdStart,
      surveysSent30d: metrics.surveysSent30d,
      surveysCompleted30d: metrics.surveysCompleted30d,
      completionRate: metrics.completionRate,
      fatigueScore: metrics.fatigueScore,
      lastSurveySentAt:
        metrics.lastSurveySentMs === null ? null : new Date(metrics.lastSurveySentMs).toISOString(),
      nextEligibleAt,
      topActiveHours,
    };
  }

  evaluateSendWindow(input: EvaluateSendWindowInput): SendWindowEvaluation {
    const tenantId = assertNonEmptyId(input.tenantId, "tenantId");
    const respondentId = assertNonEmptyId(input.respondentId, "respondentId");
    const nowMs = input.now ? parseTimestampMs(input.now, "now") : Date.now();
    const evaluatedAt = new Date(nowMs).toISOString();
    const timezoneOffsetMinutes = clamp(Math.trunc(input.timezoneOffsetMinutes ?? 0), -720, 840);
    const maxFatigueScore = clamp(
      input.maxFatigueScore ?? FATIGUE_POLICY_DEFAULTS.defaultMaxFatigueScore,
      10,
      100
    );

    const state = this.getOrCreateState(tenantId, respondentId);
    const isColdStart = state.activities.length < FATIGUE_POLICY_DEFAULTS.coldStartMinActivities;
    const scoringMode: ScoringMode = isColdStart ? "cold_start_fallback" : "lightgbm_r07";
    const cooldownDaysApplied = isColdStart
      ? FATIGUE_POLICY_DEFAULTS.coldStartCooldownDays
      : clamp(Math.trunc(input.cooldownDays ?? FATIGUE_POLICY_DEFAULTS.defaultWarmCooldownDays), 1, 30);
    const metrics = computeRecentMetrics(state.deliveries, nowMs);

    if (state.optedOut) {
      return this.buildBlockedEvaluation({
        tenantId,
        respondentId,
        decision: "blocked_opt_out",
        scoringMode,
        fatigueScore: metrics.fatigueScore,
        cooldownDaysApplied,
        optedOut: true,
        nextEligibleAt: null,
        evaluatedAt,
        reason: "Respondent has opted out of survey communications.",
      });
    }

    if (metrics.lastSurveySentMs !== null) {
      const cooldownUntilMs = metrics.lastSurveySentMs + cooldownDaysApplied * MS_PER_DAY;
      if (nowMs < cooldownUntilMs) {
        const nextEligibleAt = new Date(cooldownUntilMs).toISOString();
        const modeLabel = isColdStart ? "cold-start 7-day global cooldown" : "per-user cooldown";
        return this.buildBlockedEvaluation({
          tenantId,
          respondentId,
          decision: "blocked_cooldown",
          scoringMode,
          fatigueScore: metrics.fatigueScore,
          cooldownDaysApplied,
          optedOut: false,
          nextEligibleAt,
          evaluatedAt,
          reason: `Respondent is within ${modeLabel} (${cooldownDaysApplied} days).`,
        });
      }
    }

    if (metrics.fatigueScore >= maxFatigueScore) {
      const nextEligibleAt = new Date(nowMs + cooldownDaysApplied * MS_PER_DAY).toISOString();
      return this.buildBlockedEvaluation({
        tenantId,
        respondentId,
        decision: "blocked_fatigue_threshold",
        scoringMode,
        fatigueScore: metrics.fatigueScore,
        cooldownDaysApplied,
        optedOut: false,
        nextEligibleAt,
        evaluatedAt,
        reason: `Fatigue score ${metrics.fatigueScore} meets or exceeds threshold ${maxFatigueScore}.`,
      });
    }

    const candidateHours = resolveCandidateHours(input.preferredHours);
    const hourlySignals = buildHourlyActivitySignals(state.activities, isColdStart);
    const fatiguePenalty = roundTwoDecimals(metrics.fatigueScore / 100);

    const candidateScores = candidateHours
      .map((hour) =>
        this.scoreCandidateHour({
          tenantId,
          respondentId,
          hour,
          activitySignal: hourlySignals[hour] ?? 0,
          deliveries: state.deliveries,
          baseCompletionRate: metrics.completionRate,
          fatiguePenalty,
          isColdStart,
        })
      )
      .toSorted((left, right) => right.score - left.score || left.hour - right.hour);

    const best = candidateScores[0];
    if (!best) {
      throw new Error("No candidate send hours available");
    }

    const optimalWindow: OptimalSendWindow = {
      startHour: best.hour,
      endHour: (best.hour + FATIGUE_POLICY_DEFAULTS.windowSpanHours) % HOURS_IN_DAY,
      bestHour: best.hour,
      score: best.score,
      predictedResponseLiftPct: best.predictedResponseLiftPct,
      timezoneOffsetMinutes,
    };
    const nextEligibleAt = computeNextLocalHourIso(nowMs, best.hour, timezoneOffsetMinutes);
    const evaluationHash = fnv1aHash(
      `${tenantId}:${respondentId}:${evaluatedAt}:${scoringMode}:${metrics.fatigueScore}:${best.hour}:${best.score}`
    );

    return {
      evaluationHash,
      tenantId,
      respondentId,
      eligible: true,
      decision: "eligible",
      scoringMode,
      fatigueScore: metrics.fatigueScore,
      cooldownDaysApplied,
      optedOut: false,
      optimalWindow,
      candidateScores,
      nextEligibleAt,
      evaluatedAt,
      reason: isColdStart
        ? "Eligible under cold-start fallback policy."
        : "Eligible under R07 LightGBM activity-window scoring.",
    };
  }

  private scoreCandidateHour(params: {
    readonly tenantId: string;
    readonly respondentId: string;
    readonly hour: number;
    readonly activitySignal: number;
    readonly deliveries: readonly SurveyDeliveryRecord[];
    readonly baseCompletionRate: number;
    readonly fatiguePenalty: number;
    readonly isColdStart: boolean;
  }): CandidateHourScore {
    const completionSignal = computeHourCompletionBoost(
      params.deliveries,
      params.hour,
      params.baseCompletionRate
    );
    const rawScore = evaluateLightGbmTreeLeafs(
      params.activitySignal,
      completionSignal,
      params.fatiguePenalty,
      params.isColdStart
    );
    const tieHex = fnv1aHash(`${params.tenantId}:${params.respondentId}:h${params.hour}`);
    const deterministicMicroJitter = (Number.parseInt(tieHex.slice(0, 4), 16) % 100) / 10_000;
    const score = clamp(roundTwoDecimals(rawScore + deterministicMicroJitter), 0, 100);
    const predictedResponseLiftPct = roundTwoDecimals(clamp((score - 45) * 0.65, 0, 35));

    return {
      hour: params.hour,
      score,
      activitySignal: params.activitySignal,
      completionSignal,
      fatiguePenalty: params.fatiguePenalty,
      predictedResponseLiftPct,
    };
  }

  private buildBlockedEvaluation(params: {
    readonly tenantId: string;
    readonly respondentId: string;
    readonly decision: SendWindowEvaluation["decision"];
    readonly scoringMode: ScoringMode;
    readonly fatigueScore: number;
    readonly cooldownDaysApplied: number;
    readonly optedOut: boolean;
    readonly nextEligibleAt: string | null;
    readonly evaluatedAt: string;
    readonly reason: string;
  }): SendWindowEvaluation {
    const evaluationHash = fnv1aHash(
      `${params.tenantId}:${params.respondentId}:${params.evaluatedAt}:${params.decision}:${params.fatigueScore}`
    );
    return {
      evaluationHash,
      tenantId: params.tenantId,
      respondentId: params.respondentId,
      eligible: false,
      decision: params.decision,
      scoringMode: params.scoringMode,
      fatigueScore: params.fatigueScore,
      cooldownDaysApplied: params.cooldownDaysApplied,
      optedOut: params.optedOut,
      optimalWindow: null,
      candidateScores: [],
      nextEligibleAt: params.nextEligibleAt,
      evaluatedAt: params.evaluatedAt,
      reason: params.reason,
    };
  }

  private resolveProfileNextEligibleAt(
    optedOut: boolean,
    lastSurveySentMs: number | null,
    cooldownDays: number,
    nowMs: number
  ): string | null {
    if (optedOut) {
      return null;
    }
    if (lastSurveySentMs === null) {
      return new Date(nowMs).toISOString();
    }
    const cooldownUntilMs = lastSurveySentMs + cooldownDays * MS_PER_DAY;
    return new Date(Math.max(nowMs, cooldownUntilMs)).toISOString();
  }

  private computeTopActiveHours(activities: readonly ActivityEvent[]): readonly number[] {
    if (activities.length === 0) {
      return [];
    }
    const totals = Array.from({ length: HOURS_IN_DAY }, () => 0);
    for (const event of activities) {
      totals[event.localHour] = (totals[event.localHour] ?? 0) + event.engagementWeight;
    }
    return totals
      .map((weight, hour) => ({ hour, weight }))
      .filter((entry) => entry.weight > 0)
      .toSorted((left, right) => right.weight - left.weight || left.hour - right.hour)
      .slice(0, 3)
      .map((entry) => entry.hour);
  }
}

export function createSurveyFatigueWindowService(): SurveyFatigueWindowService {
  return new SurveyFatigueWindowService();
}
