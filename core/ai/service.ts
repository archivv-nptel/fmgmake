import {
  ProbingServiceError,
  R22_F03_CLOUDEVENT_TYPE,
  R22_F03_CONTRACT_TIER,
  R22_F03_FEATURE_ID,
  R22_F03_P95_SLA_TARGET_MS,
  SetDegradedModeInputSchema,
  StartSessionInputSchema,
  SubmitTurnInputSchema,
} from "./types";
import type {
  ActorContext,
  CloudEventEnvelope,
  DegradedModeState,
  OperationResult,
  ProbeMode,
  ProbeTriggerReason,
  ProbingSession,
  ProbingTurn,
  SentimentPolarity,
  SessionListResult,
  SetDegradedModeInput,
  SlaTelemetry,
  StartSessionInput,
  SubmitTurnInput,
} from "./types";

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;

const NEGATIVE_KEYWORDS: readonly string[] = [
  "bad",
  "broken",
  "confusing",
  "disappointed",
  "frustrated",
  "hate",
  "poor",
  "slow",
  "terrible",
  "worst",
];

const POSITIVE_KEYWORDS: readonly string[] = [
  "amazing",
  "excellent",
  "fast",
  "great",
  "helpful",
  "love",
  "smooth",
  "useful",
];

const VAGUE_PHRASES: readonly string[] = [
  "fine",
  "good",
  "idk",
  "maybe",
  "not sure",
  "ok",
  "okay",
  "whatever",
];

const STATIC_FALLBACK_TEMPLATES: readonly string[] = [
  "Could you share one concrete example related to this question?",
  "What specific factor most influenced your answer?",
  "If you could change one thing about this experience, what would it be?",
];

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;
const PHONE_PATTERN = /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function computeFnv1aHex(input: string): string {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function computeSessionDigest(session: Omit<ProbingSession, "digest">): string {
  const turnSummary = session.turns
    .map(
      (turn) =>
        `${turn.turnIndex}:${turn.questionId}:${turn.respondentAnswer}:${turn.triggerReason}:${turn.modeUsed}`
    )
    .join("|");
  const payload = [
    session.sessionId,
    session.surveyId,
    session.tenantId,
    session.respondentId,
    session.status,
    String(session.version),
    String(session.currentProbeDepth),
    turnSummary,
  ].join("::");
  return `fnv1a-${computeFnv1aHex(payload)}`;
}

interface RedactionResult {
  readonly sanitized: string;
  readonly piiRedacted: boolean;
  readonly categories: readonly string[];
}

export function redactPii(rawText: string): RedactionResult {
  const categories: string[] = [];
  let sanitized = rawText;

  if (EMAIL_PATTERN.test(sanitized)) {
    categories.push("email");
    sanitized = sanitized.replace(EMAIL_PATTERN, "[REDACTED_EMAIL]");
  }
  EMAIL_PATTERN.lastIndex = 0;

  if (SSN_PATTERN.test(sanitized)) {
    categories.push("ssn");
    sanitized = sanitized.replace(SSN_PATTERN, "[REDACTED_SSN]");
  }
  SSN_PATTERN.lastIndex = 0;

  if (PHONE_PATTERN.test(sanitized)) {
    categories.push("phone");
    sanitized = sanitized.replace(PHONE_PATTERN, "[REDACTED_PHONE]");
  }
  PHONE_PATTERN.lastIndex = 0;

  return {
    sanitized,
    piiRedacted: categories.length > 0,
    categories,
  };
}

function countKeywordHits(lowerText: string, keywords: readonly string[]): number {
  let count = 0;
  for (const keyword of keywords) {
    if (lowerText.includes(keyword)) {
      count += 1;
    }
  }
  return count;
}

export function detectSentiment(text: string): SentimentPolarity {
  const lower = text.toLowerCase();
  const negativeHits = countKeywordHits(lower, NEGATIVE_KEYWORDS);
  const positiveHits = countKeywordHits(lower, POSITIVE_KEYWORDS);

  if (negativeHits > positiveHits) {
    return "negative";
  }
  if (positiveHits > negativeHits) {
    return "positive";
  }
  return "neutral";
}

export function computeVaguenessScore(text: string): number {
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter((token) => token.length > 0);
  const lower = trimmed.toLowerCase();

  if (words.length <= 2) {
    return 0.9;
  }

  const containsVaguePhrase = VAGUE_PHRASES.some(
    (phrase) => lower === phrase || lower.startsWith(`${phrase} `)
  );
  if (containsVaguePhrase && words.length <= 6) {
    return 0.78;
  }
  if (words.length <= 5) {
    return 0.65;
  }
  return 0.2;
}

function selectStaticFallbackProbe(turnIndex: number, questionId: string): string {
  const template =
    STATIC_FALLBACK_TEMPLATES[turnIndex % STATIC_FALLBACK_TEMPLATES.length] ?? STATIC_FALLBACK_TEMPLATES[0];
  return `[${questionId}] ${template}`;
}

interface ProbeDecision {
  readonly followUpProbe: string | null;
  readonly triggerReason: ProbeTriggerReason;
  readonly modeUsed: ProbeMode;
}

function decideFollowUpProbe(params: {
  readonly degradedMode: boolean;
  readonly currentProbeDepth: number;
  readonly maxProbeDepth: number;
  readonly turnIndex: number;
  readonly questionId: string;
  readonly sentiment: SentimentPolarity;
  readonly vaguenessScore: number;
}): ProbeDecision {
  const activeMode: ProbeMode = params.degradedMode ? "degraded_static" : "adaptive";

  if (params.currentProbeDepth >= params.maxProbeDepth) {
    return {
      followUpProbe: null,
      triggerReason: "max_depth_reached",
      modeUsed: activeMode,
    };
  }

  if (params.degradedMode) {
    return {
      followUpProbe: selectStaticFallbackProbe(params.turnIndex, params.questionId),
      triggerReason: "degraded_static_fallback",
      modeUsed: "degraded_static",
    };
  }

  if (params.vaguenessScore >= 0.6) {
    return {
      followUpProbe: `Could you elaborate with a specific detail on "${params.questionId}"?`,
      triggerReason: "vagueness",
      modeUsed: "adaptive",
    };
  }

  if (params.sentiment === "negative") {
    return {
      followUpProbe: `What part of "${params.questionId}" caused the most friction for you?`,
      triggerReason: "negative_sentiment",
      modeUsed: "adaptive",
    };
  }

  return {
    followUpProbe: null,
    triggerReason: "sufficient_detail",
    modeUsed: "adaptive",
  };
}

function computePercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = values.toSorted((left, right) => left - right);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const clampedIndex = Math.max(0, Math.min(sorted.length - 1, rank));
  const value = sorted[clampedIndex] ?? 0;
  return Number(value.toFixed(3));
}

function assertTenantAccess(actor: ActorContext, session: ProbingSession): void {
  if (session.tenantId !== actor.tenantId) {
    throw new ProbingServiceError(
      "FORBIDDEN",
      403,
      `Cross-tenant access denied for session "${session.sessionId}"`
    );
  }
}

function buildIdempotencyScopeKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}::${idempotencyKey.trim()}`;
}

export class ConversationalSurveyProbingService {
  private readonly sessions = new Map<string, ProbingSession>();
  private readonly sessionIdempotency = new Map<string, OperationResult<ProbingSession>>();
  private readonly degradedIdempotency = new Map<string, OperationResult<DegradedModeState>>();
  private readonly latencySamplesMs: number[] = [];
  private degradedMode = false;
  private degradedReason: string | null = null;
  private sequence = 0;

  private nextEventId(prefix: string, seed: string): string {
    this.sequence += 1;
    const digest = computeFnv1aHex(`${prefix}:${this.sequence}:${seed}`);
    return `${prefix}_${this.sequence}_${digest}`;
  }

  private buildCloudEvent<T>(data: T, sourceSuffix: string): CloudEventEnvelope<T> {
    return {
      specversion: "1.0",
      id: this.nextEventId("evt", sourceSuffix),
      type: R22_F03_CLOUDEVENT_TYPE,
      source: `/meridian/r22/f03/${sourceSuffix}`,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data,
    };
  }

  private recordLatency(startMs: number): number {
    const elapsed = Math.max(0, Number((nowMs() - startMs).toFixed(3)));
    this.latencySamplesMs.push(elapsed);
    return elapsed;
  }

  public startSession(
    actor: ActorContext,
    rawInput: StartSessionInput,
    idempotencyKey?: string
  ): OperationResult<ProbingSession> {
    const startMs = nowMs();
    const scopeKey = idempotencyKey ? buildIdempotencyScopeKey(actor.tenantId, idempotencyKey) : null;

    if (scopeKey) {
      const cached = this.sessionIdempotency.get(scopeKey);
      if (cached) {
        return {
          data: cached.data,
          idempotentReplay: true,
          event: cached.event,
          latencyMs: this.recordLatency(startMs),
        };
      }
    }

    const parsed = StartSessionInputSchema.parse(rawInput);
    const nowIso = new Date().toISOString();
    const sessionId =
      parsed.sessionId ??
      this.nextEventId("sess", `${actor.tenantId}:${parsed.surveyId}:${parsed.respondentId}`);

    const existing = this.sessions.get(sessionId);
    if (existing) {
      assertTenantAccess(actor, existing);
      const replayResult: OperationResult<ProbingSession> = {
        data: existing,
        idempotentReplay: true,
        event: this.buildCloudEvent(existing, `sessions/${existing.sessionId}`),
        latencyMs: this.recordLatency(startMs),
      };
      return replayResult;
    }

    const baseSession: Omit<ProbingSession, "digest"> = {
      sessionId,
      surveyId: parsed.surveyId,
      tenantId: actor.tenantId,
      ownerActorId: actor.actorId,
      respondentId: parsed.respondentId,
      status: "active",
      maxProbeDepth: parsed.maxProbeDepth,
      currentProbeDepth: 0,
      version: 1,
      turns: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const created: ProbingSession = {
      ...baseSession,
      digest: computeSessionDigest(baseSession),
    };

    this.sessions.set(sessionId, created);
    const result: OperationResult<ProbingSession> = {
      data: created,
      idempotentReplay: false,
      event: this.buildCloudEvent(created, `sessions/${sessionId}`),
      latencyMs: this.recordLatency(startMs),
    };

    if (scopeKey) {
      this.sessionIdempotency.set(scopeKey, result);
    }

    return result;
  }

  public submitTurn(
    actor: ActorContext,
    rawInput: SubmitTurnInput,
    idempotencyKey?: string
  ): OperationResult<ProbingSession> {
    const startMs = nowMs();
    const scopeKey = idempotencyKey ? buildIdempotencyScopeKey(actor.tenantId, idempotencyKey) : null;

    if (scopeKey) {
      const cached = this.sessionIdempotency.get(scopeKey);
      if (cached) {
        return {
          data: cached.data,
          idempotentReplay: true,
          event: cached.event,
          latencyMs: this.recordLatency(startMs),
        };
      }
    }

    const parsed = SubmitTurnInputSchema.parse(rawInput);
    const session = this.sessions.get(parsed.sessionId);
    if (!session) {
      throw new ProbingServiceError("NOT_FOUND", 404, `Session "${parsed.sessionId}" was not found`);
    }

    assertTenantAccess(actor, session);

    if (session.status === "closed") {
      throw new ProbingServiceError(
        "SESSION_CLOSED",
        409,
        `Session "${session.sessionId}" is already closed`
      );
    }

    const redaction = redactPii(parsed.answer);
    const sentiment = detectSentiment(redaction.sanitized);
    const vaguenessScore = computeVaguenessScore(redaction.sanitized);
    const turnIndex = session.turns.length;

    const decision = decideFollowUpProbe({
      degradedMode: this.degradedMode,
      currentProbeDepth: session.currentProbeDepth,
      maxProbeDepth: session.maxProbeDepth,
      turnIndex,
      questionId: parsed.questionId,
      sentiment,
      vaguenessScore,
    });

    const nowIso = new Date().toISOString();
    const newTurn: ProbingTurn = {
      turnIndex,
      questionId: parsed.questionId,
      respondentAnswer: redaction.sanitized,
      piiRedacted: redaction.piiRedacted,
      redactedCategories: redaction.categories,
      sentiment,
      vaguenessScore,
      followUpProbe: decision.followUpProbe,
      triggerReason: decision.triggerReason,
      modeUsed: decision.modeUsed,
      createdAt: nowIso,
    };

    const nextProbeDepth =
      decision.followUpProbe === null ? session.currentProbeDepth : session.currentProbeDepth + 1;
    const nextStatus = decision.followUpProbe === null ? "completed" : "active";
    const nextVersion = Math.max(session.version, parsed.expectedVersion ?? session.version) + 1;

    const nextBase: Omit<ProbingSession, "digest"> = {
      sessionId: session.sessionId,
      surveyId: session.surveyId,
      tenantId: session.tenantId,
      ownerActorId: session.ownerActorId,
      respondentId: session.respondentId,
      status: nextStatus,
      maxProbeDepth: session.maxProbeDepth,
      currentProbeDepth: nextProbeDepth,
      version: nextVersion,
      turns: [...session.turns, newTurn],
      createdAt: session.createdAt,
      updatedAt: nowIso,
    };

    const updated: ProbingSession = {
      ...nextBase,
      digest: computeSessionDigest(nextBase),
    };

    this.sessions.set(updated.sessionId, updated);
    const result: OperationResult<ProbingSession> = {
      data: updated,
      idempotentReplay: false,
      event: this.buildCloudEvent(updated, `sessions/${updated.sessionId}/turns`),
      latencyMs: this.recordLatency(startMs),
    };

    if (scopeKey) {
      this.sessionIdempotency.set(scopeKey, result);
    }

    return result;
  }

  public setDegradedMode(
    actor: ActorContext,
    rawInput: SetDegradedModeInput,
    idempotencyKey?: string
  ): OperationResult<DegradedModeState> {
    const startMs = nowMs();
    const scopeKey = idempotencyKey ? buildIdempotencyScopeKey(actor.tenantId, idempotencyKey) : null;

    if (scopeKey) {
      const cached = this.degradedIdempotency.get(scopeKey);
      if (cached) {
        return {
          data: cached.data,
          idempotentReplay: true,
          event: cached.event,
          latencyMs: this.recordLatency(startMs),
        };
      }
    }

    const parsed = SetDegradedModeInputSchema.parse(rawInput);
    this.degradedMode = parsed.enabled;
    this.degradedReason = parsed.enabled ? (parsed.reason ?? "manual_drill") : null;

    const state: DegradedModeState = {
      enabled: this.degradedMode,
      reason: this.degradedReason,
      updatedAt: new Date().toISOString(),
      updatedBy: actor.actorId,
    };

    const result: OperationResult<DegradedModeState> = {
      data: state,
      idempotentReplay: false,
      event: this.buildCloudEvent(state, "degraded-mode"),
      latencyMs: this.recordLatency(startMs),
    };

    if (scopeKey) {
      this.degradedIdempotency.set(scopeKey, result);
    }

    return result;
  }

  public getSession(actor: ActorContext, sessionId: string): ProbingSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new ProbingServiceError("NOT_FOUND", 404, `Session "${sessionId}" was not found`);
    }
    assertTenantAccess(actor, session);
    return session;
  }

  public listSessions(actor: ActorContext): SessionListResult {
    const tenantSessions: ProbingSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.tenantId === actor.tenantId) {
        tenantSessions.push(session);
      }
    }
    const sortedSessions = tenantSessions.toSorted((left, right) =>
      left.sessionId.localeCompare(right.sessionId)
    );
    return {
      sessions: sortedSessions,
      telemetry: this.getSlaTelemetry(),
    };
  }

  public closeSession(actor: ActorContext, sessionId: string): OperationResult<ProbingSession> {
    const startMs = nowMs();
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new ProbingServiceError("NOT_FOUND", 404, `Session "${sessionId}" was not found`);
    }

    assertTenantAccess(actor, session);

    const nowIso = new Date().toISOString();
    const nextBase: Omit<ProbingSession, "digest"> = {
      sessionId: session.sessionId,
      surveyId: session.surveyId,
      tenantId: session.tenantId,
      ownerActorId: session.ownerActorId,
      respondentId: session.respondentId,
      status: "closed",
      maxProbeDepth: session.maxProbeDepth,
      currentProbeDepth: session.currentProbeDepth,
      version: session.version + 1,
      turns: session.turns,
      createdAt: session.createdAt,
      updatedAt: nowIso,
    };

    const closed: ProbingSession = {
      ...nextBase,
      digest: computeSessionDigest(nextBase),
    };

    this.sessions.set(sessionId, closed);
    return {
      data: closed,
      idempotentReplay: false,
      event: this.buildCloudEvent(closed, `sessions/${sessionId}/closed`),
      latencyMs: this.recordLatency(startMs),
    };
  }

  public getSlaTelemetry(): SlaTelemetry {
    const p50Ms = computePercentile(this.latencySamplesMs, 50);
    const p95Ms = computePercentile(this.latencySamplesMs, 95);
    const maxMs = computePercentile(this.latencySamplesMs, 100);
    return {
      featureId: R22_F03_FEATURE_ID,
      contractTier: R22_F03_CONTRACT_TIER,
      degradedMode: this.degradedMode,
      degradedReason: this.degradedReason,
      sampleCount: this.latencySamplesMs.length,
      p50Ms,
      p95Ms,
      maxMs,
      slaTargetMs: R22_F03_P95_SLA_TARGET_MS,
      slaCompliant: p95Ms < R22_F03_P95_SLA_TARGET_MS,
    };
  }

  public reset(): void {
    this.sessions.clear();
    this.sessionIdempotency.clear();
    this.degradedIdempotency.clear();
    this.latencySamplesMs.length = 0;
    this.degradedMode = false;
    this.degradedReason = null;
    this.sequence = 0;
  }
}

export const defaultProbingService = new ConversationalSurveyProbingService();
