import { z } from "zod";

export const R22_F03_FEATURE_ID = "R22-F03" as const;
export const R22_F03_CONTRACT_TIER = "OWN-19" as const;
export const R22_F03_CLOUDEVENT_TYPE = "com.meridian.r22.ai_conversational_survey_probing.v1" as const;
export const R22_F03_P95_SLA_TARGET_MS = 45 as const;

export type ProbeTriggerReason =
  | "vagueness"
  | "negative_sentiment"
  | "positive_elaboration"
  | "max_depth_reached"
  | "degraded_static_fallback"
  | "sufficient_detail";

export type SentimentPolarity = "negative" | "neutral" | "positive";

export type SessionStatus = "active" | "completed" | "closed";

export type ProbeMode = "adaptive" | "degraded_static";

export type ServiceErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "SESSION_CLOSED";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface ProbingTurn {
  readonly turnIndex: number;
  readonly questionId: string;
  readonly respondentAnswer: string;
  readonly piiRedacted: boolean;
  readonly redactedCategories: readonly string[];
  readonly sentiment: SentimentPolarity;
  readonly vaguenessScore: number;
  readonly followUpProbe: string | null;
  readonly triggerReason: ProbeTriggerReason;
  readonly modeUsed: ProbeMode;
  readonly createdAt: string;
}

export interface ProbingSession {
  readonly sessionId: string;
  readonly surveyId: string;
  readonly tenantId: string;
  readonly ownerActorId: string;
  readonly respondentId: string;
  readonly status: SessionStatus;
  readonly maxProbeDepth: number;
  readonly currentProbeDepth: number;
  readonly version: number;
  readonly digest: string;
  readonly turns: readonly ProbingTurn[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DegradedModeState {
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface SlaTelemetry {
  readonly featureId: typeof R22_F03_FEATURE_ID;
  readonly contractTier: typeof R22_F03_CONTRACT_TIER;
  readonly degradedMode: boolean;
  readonly degradedReason: string | null;
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly slaTargetMs: number;
  readonly slaCompliant: boolean;
}

export interface CloudEventEnvelope<T> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof R22_F03_CLOUDEVENT_TYPE;
  readonly source: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: T;
}

export interface OperationResult<T> {
  readonly data: T;
  readonly idempotentReplay: boolean;
  readonly event: CloudEventEnvelope<T>;
  readonly latencyMs: number;
}

export interface SessionListResult {
  readonly sessions: readonly ProbingSession[];
  readonly telemetry: SlaTelemetry;
}

export class ProbingServiceError extends Error {
  public readonly code: ServiceErrorCode;
  public readonly statusCode: number;

  public constructor(code: ServiceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "ProbingServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const StartSessionInputSchema = z.object({
  surveyId: z.string().trim().min(1).max(128),
  respondentId: z.string().trim().min(1).max(128),
  maxProbeDepth: z.number().int().min(1).max(5).default(3),
  sessionId: z.string().trim().min(1).max(128).optional(),
});

export const SubmitTurnInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  questionId: z.string().trim().min(1).max(128),
  answer: z.string().trim().min(1).max(4000),
  expectedVersion: z.number().int().min(1).optional(),
});

export const SetDegradedModeInputSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().min(1).max(256).optional(),
});

export const ProbingPostActionSchema = z.discriminatedUnion("action", [
  StartSessionInputSchema.extend({
    action: z.literal("start_session"),
  }),
  SubmitTurnInputSchema.extend({
    action: z.literal("submit_turn"),
  }),
  SetDegradedModeInputSchema.extend({
    action: z.literal("set_degraded_mode"),
  }),
]);

export type StartSessionInput = z.input<typeof StartSessionInputSchema>;
export type SubmitTurnInput = z.input<typeof SubmitTurnInputSchema>;
export type SetDegradedModeInput = z.input<typeof SetDegradedModeInputSchema>;
export type ProbingPostAction = z.infer<typeof ProbingPostActionSchema>;
