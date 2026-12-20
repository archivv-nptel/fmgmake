import { sha256Hex } from "../crypto";
import type { FatigueWindowRecord } from "./prisma-repositories";
import type { FatigueWindowCreateInput } from "./schemas";

export interface FatigueWindowCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f76.fatigue_window.evaluated";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly respondentKey: string;
    readonly eligibleToSend: boolean;
    readonly cooldownHours: number;
    readonly optimalSendHourUtc: number;
    readonly fatigueScore: number;
    readonly coldStartApplied: boolean;
  };
}

export interface FatigueWindowEvaluationResult {
  readonly recordData: Omit<FatigueWindowRecord, "id" | "createdAt" | "updatedAt">;
  readonly event: FatigueWindowCloudEvent;
}

const COLD_START_COOLDOWN_HOURS = 168; // 7-day global cooldown rule

function computeOptimalHourUtc(activeHours: readonly number[]): number {
  if (activeHours.length === 0) return 14;
  const counts = new Map<number, number>();
  for (const hour of activeHours) {
    counts.set(hour, (counts.get(hour) ?? 0) + 1);
  }
  let bestHour = activeHours[0];
  let bestCount = 0;
  for (const [hour, count] of counts.entries()) {
    if (count > bestCount || (count === bestCount && hour < bestHour)) {
      bestHour = hour;
      bestCount = count;
    }
  }
  return bestHour;
}

export async function evaluatePredictiveSurveyFatigue(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: FatigueWindowCreateInput;
}): Promise<FatigueWindowEvaluationResult> {
  const coldStartApplied =
    params.input.historicalResponseRate === null && params.input.r07ActiveHoursUtc.length === 0;
  const optimalSendHourUtc = computeOptimalHourUtc(params.input.r07ActiveHoursUtc);

  const responseRate = params.input.historicalResponseRate ?? 0.25;
  const frequencyPenalty = Math.min(1, params.input.surveysSentLast30d / 6);
  const recencyPenalty =
    params.input.hoursSinceLastSurvey === null
      ? 0
      : Math.max(0, 1 - params.input.hoursSinceLastSurvey / COLD_START_COOLDOWN_HOURS);
  const rawFatigue = 0.55 * frequencyPenalty + 0.35 * recencyPenalty + 0.1 * (1 - responseRate);
  const fatigueScore = Number(Math.min(1, Math.max(0, rawFatigue)).toFixed(4));

  const cooldownHours = coldStartApplied
    ? COLD_START_COOLDOWN_HOURS
    : Math.max(24, Math.round(COLD_START_COOLDOWN_HOURS * (0.4 + fatigueScore * 0.6)));

  let eligibleToSend = true;
  let decisionReason = "eligible_within_optimal_window";
  if (params.input.optedOut) {
    eligibleToSend = false;
    decisionReason = "user_opted_out";
  } else if (
    params.input.hoursSinceLastSurvey !== null &&
    params.input.hoursSinceLastSurvey < cooldownHours
  ) {
    eligibleToSend = false;
    decisionReason = coldStartApplied ? "cold_start_7d_cooldown_active" : "adaptive_cooldown_active";
  } else if (fatigueScore >= 0.75) {
    eligibleToSend = false;
    decisionReason = "fatigue_threshold_exceeded";
  }

  const auditDigestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId: params.tenantId,
      respondentKey: params.input.respondentKey,
      optedOut: params.input.optedOut,
      coldStartApplied,
      cooldownHours,
      optimalSendHourUtc,
      fatigueScore,
      eligibleToSend,
      decisionReason,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      respondentKey: params.input.respondentKey,
      optedOut: params.input.optedOut,
      coldStartApplied,
      cooldownHours,
      optimalSendHourUtc,
      fatigueScore,
      eligibleToSend,
      decisionReason,
      auditDigestSha256,
      degraded: !eligibleToSend && !params.input.optedOut,
      createdBy: params.actorId,
    },
    event: {
      specversion: "1.0",
      id: `f76-${auditDigestSha256.slice(0, 16)}`,
      source: "/api/v2/fmgmake/predictive-survey-fatigue-send-window",
      type: "fmgmake.r22.f76.fatigue_window.evaluated",
      time: new Date().toISOString(),
      subject: params.input.respondentKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        respondentKey: params.input.respondentKey,
        eligibleToSend,
        cooldownHours,
        optimalSendHourUtc,
        fatigueScore,
        coldStartApplied,
      },
    },
  };
}
