import type {
  ArchiveSurveyResult,
  BehavioralEventItem,
  CloudEventEnvelope,
  CreateMicroSurveyInput,
  CreateSurveyResult,
  DegradedModeInput,
  DegradedModeResult,
  DegradedModeState,
  EvaluateTriggerBatchInput,
  EvaluateTriggerBatchResult,
  ListMicroSurveysResult,
  MicroSurveyRecord,
  RebacActorContext,
  SlaTelemetrySnapshot,
  TriggerEvaluationDecision,
} from "./types";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_SCHEMAS,
  CONTRACT_TIER,
  FEATURE_ID,
  MicroSurveyServiceError,
  SLA_P95_BUDGET_MS,
  STATIC_FALLBACK_PROMPT,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const MAX_SLA_SAMPLES = 512;

export function fnv1a32(input: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return hash >>> 0;
}

export function fnv1aDigest(input: string): string {
  const high = fnv1a32(`r22-f02:hi:${input}`).toString(16).padStart(8, "0");
  const low = fnv1a32(`r22-f02:lo:${input}`).toString(16).padStart(8, "0");
  return `${high}${low}`;
}

function deterministicSampleRatio(seed: string): number {
  const bucket = fnv1a32(seed) % 10000;
  return bucket / 10000;
}

function assertActorAuthenticated(actor: RebacActorContext): void {
  if (!actor.actorId.trim() || !actor.tenantId.trim()) {
    throw new MicroSurveyServiceError("UNAUTHORIZED", 401, "Missing authenticated actor or tenant context.");
  }
}

function assertTenantMatch(actor: RebacActorContext, targetTenantId: string | undefined): string {
  assertActorAuthenticated(actor);
  const resolvedTenant = targetTenantId?.trim() || actor.tenantId;
  if (resolvedTenant !== actor.tenantId) {
    throw new MicroSurveyServiceError(
      "FORBIDDEN",
      403,
      "Cross-tenant access denied by ReBAC isolation policy."
    );
  }
  return resolvedTenant;
}

function routeMatchesPattern(route: string, pattern: string): boolean {
  if (pattern === "*" || pattern === route) {
    return true;
  }
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1);
    return route.startsWith(prefix);
  }
  return false;
}

function buildCloudEvent<TData>(idSeed: string, nowMs: number, data: TData): CloudEventEnvelope<TData> {
  return {
    specversion: "1.0",
    id: `evt_${fnv1aDigest(`${idSeed}:${nowMs}`)}`,
    source: "/meridian/r22/in-app-behavioral-micro-surveys",
    type: CLOUD_EVENT_TYPE,
    time: new Date(nowMs).toISOString(),
    datacontenttype: "application/json",
    data,
  };
}

function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const rank = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clampedIndex = Math.max(0, Math.min(rank, sortedValues.length - 1));
  return sortedValues[clampedIndex] ?? 0;
}

export class InAppMicroSurveyService {
  private readonly surveys = new Map<string, MicroSurveyRecord>();
  private readonly degradedByTenant = new Map<string, DegradedModeState>();
  private readonly cooldownByUserSurvey = new Map<string, number>();
  private readonly slaSamplesByTenant = new Map<string, number[]>();
  private readonly createIdempotencyCache = new Map<string, CreateSurveyResult>();
  private readonly batchIdempotencyCache = new Map<string, EvaluateTriggerBatchResult>();
  private readonly degradedIdempotencyCache = new Map<string, DegradedModeResult>();
  private surveySequence = 0;

  createSurvey(actor: RebacActorContext, input: CreateMicroSurveyInput): CreateSurveyResult {
    const tenantId = assertTenantMatch(actor, input.tenantId);
    const cacheKey = this.buildIdempotencyCacheKey(tenantId, "create", input.idempotencyKey);
    if (cacheKey) {
      const cached = this.createIdempotencyCache.get(cacheKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          survey: cached.survey,
          idempotentReplay: true,
          cloudEvent: cached.cloudEvent,
        };
      }
    }

    const nowMs = input.nowMs ?? Date.now();
    this.surveySequence += 1;
    const digestInput = [
      tenantId,
      input.title,
      input.prompt,
      input.rule.triggerType,
      input.rule.routePattern,
      String(input.rule.minOccurrences),
      String(input.rule.cooldownMs),
      String(input.rule.samplingRate),
    ].join("|");
    const digest = fnv1aDigest(digestInput);
    const surveyId = `msv_${digest.slice(0, 8)}_${this.surveySequence}`;

    const survey: MicroSurveyRecord = {
      surveyId,
      tenantId,
      title: input.title,
      prompt: input.prompt,
      rule: input.rule,
      status: "active",
      digest,
      createdBy: actor.actorId,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    this.surveys.set(surveyId, survey);

    const result: CreateSurveyResult = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      survey,
      idempotentReplay: false,
      cloudEvent: buildCloudEvent(surveyId, nowMs, {
        surveyId,
        tenantId,
        digest,
      }),
    };

    if (cacheKey) {
      this.createIdempotencyCache.set(cacheKey, result);
    }
    return result;
  }

  evaluateTriggerBatch(
    actor: RebacActorContext,
    input: EvaluateTriggerBatchInput
  ): EvaluateTriggerBatchResult {
    const tenantId = assertTenantMatch(actor, input.tenantId);
    const cacheKey = this.buildIdempotencyCacheKey(tenantId, "evaluate", input.idempotencyKey);
    if (cacheKey) {
      const cached = this.batchIdempotencyCache.get(cacheKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          tenantId: cached.tenantId,
          degradedMode: cached.degradedMode,
          processedCount: cached.processedCount,
          triggeredCount: cached.triggeredCount,
          turnaroundMs: cached.turnaroundMs,
          batchDigest: cached.batchDigest,
          idempotentReplay: true,
          decisions: cached.decisions,
          cloudEvent: cached.cloudEvent,
        };
      }
    }

    const startMs = Date.now();
    const nowMs = input.nowMs ?? startMs;
    const degradedState = this.getDegradedState(tenantId);
    const activeSurveys = this.getActiveSurveysForTenant(tenantId);

    const decisions = input.events.map((event) =>
      this.evaluateSingleEvent(tenantId, event, activeSurveys, degradedState)
    );
    const triggeredCount = decisions.filter((item) => item.triggered).length;
    const turnaroundMs = Math.max(1, Date.now() - startMs);
    this.recordSlaSample(tenantId, turnaroundMs);

    const batchDigest = fnv1aDigest(
      `${tenantId}:${degradedState.enabled}:${decisions.map((item) => `${item.eventDigest}:${item.reason}`).join(",")}`
    );

    const result: EvaluateTriggerBatchResult = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId,
      degradedMode: degradedState.enabled,
      processedCount: decisions.length,
      triggeredCount,
      turnaroundMs,
      batchDigest,
      idempotentReplay: false,
      decisions,
      cloudEvent: buildCloudEvent(batchDigest, nowMs, {
        tenantId,
        batchDigest,
        processedCount: decisions.length,
        triggeredCount,
        degradedMode: degradedState.enabled,
      }),
    };

    if (cacheKey) {
      this.batchIdempotencyCache.set(cacheKey, result);
    }
    return result;
  }

  setDegradedMode(actor: RebacActorContext, input: DegradedModeInput): DegradedModeResult {
    const tenantId = assertTenantMatch(actor, input.tenantId);
    const cacheKey = this.buildIdempotencyCacheKey(tenantId, "degraded", input.idempotencyKey);
    if (cacheKey) {
      const cached = this.degradedIdempotencyCache.get(cacheKey);
      if (cached) {
        return {
          featureId: cached.featureId,
          contractTier: cached.contractTier,
          state: cached.state,
          idempotentReplay: true,
        };
      }
    }

    const nowMs = input.nowMs ?? Date.now();
    const state: DegradedModeState = {
      tenantId,
      enabled: input.enabled,
      reason: input.reason?.trim() || (input.enabled ? "SES-2 manual degraded drill" : "Normal operation"),
      fallbackPrompt: STATIC_FALLBACK_PROMPT,
      updatedBy: actor.actorId,
      updatedAtMs: nowMs,
    };

    this.degradedByTenant.set(tenantId, state);

    const result: DegradedModeResult = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      state,
      idempotentReplay: false,
    };

    if (cacheKey) {
      this.degradedIdempotencyCache.set(cacheKey, result);
    }
    return result;
  }

  listSurveys(actor: RebacActorContext, includeArchived = false): ListMicroSurveysResult {
    assertActorAuthenticated(actor);
    const tenantId = actor.tenantId;
    const surveys = Array.from(this.surveys.values())
      .filter((survey) => survey.tenantId === tenantId && (includeArchived || survey.status === "active"))
      .toSorted((left, right) => left.createdAtMs - right.createdAtMs);

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractSchemas: CONTRACT_SCHEMAS,
      tenantId,
      degradedMode: this.getDegradedState(tenantId),
      surveys,
      sla: this.getSlaSnapshot(tenantId),
    };
  }

  archiveSurvey(actor: RebacActorContext, surveyId: string, nowMs = Date.now()): ArchiveSurveyResult {
    assertActorAuthenticated(actor);
    const existing = this.surveys.get(surveyId);
    if (!existing) {
      throw new MicroSurveyServiceError("NOT_FOUND", 404, `Micro-survey ${surveyId} was not found.`);
    }
    if (existing.tenantId !== actor.tenantId) {
      throw new MicroSurveyServiceError(
        "FORBIDDEN",
        403,
        "Cross-tenant survey archival denied by ReBAC isolation policy."
      );
    }

    const archived: MicroSurveyRecord = {
      surveyId: existing.surveyId,
      tenantId: existing.tenantId,
      title: existing.title,
      prompt: existing.prompt,
      rule: existing.rule,
      status: "archived",
      digest: existing.digest,
      createdBy: existing.createdBy,
      createdAtMs: existing.createdAtMs,
      updatedAtMs: nowMs,
    };
    this.surveys.set(surveyId, archived);

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      survey: archived,
    };
  }

  recordSyntheticTurnaroundSample(actor: RebacActorContext, turnaroundMs: number): SlaTelemetrySnapshot {
    assertActorAuthenticated(actor);
    this.recordSlaSample(actor.tenantId, Math.max(0, turnaroundMs));
    return this.getSlaSnapshot(actor.tenantId);
  }

  private buildIdempotencyCacheKey(
    tenantId: string,
    scope: string,
    idempotencyKey: string | undefined
  ): string | null {
    const trimmed = idempotencyKey?.trim();
    if (!trimmed) {
      return null;
    }
    return `${tenantId}:${scope}:${trimmed}`;
  }

  private getDegradedState(tenantId: string): DegradedModeState {
    const existing = this.degradedByTenant.get(tenantId);
    if (existing) {
      return existing;
    }
    return {
      tenantId,
      enabled: false,
      reason: "Normal operation",
      fallbackPrompt: STATIC_FALLBACK_PROMPT,
      updatedBy: "system",
      updatedAtMs: 0,
    };
  }

  private getActiveSurveysForTenant(tenantId: string): readonly MicroSurveyRecord[] {
    return Array.from(this.surveys.values())
      .filter((survey) => survey.tenantId === tenantId && survey.status === "active")
      .toSorted((left, right) => left.createdAtMs - right.createdAtMs);
  }

  private evaluateSingleEvent(
    tenantId: string,
    event: BehavioralEventItem,
    activeSurveys: readonly MicroSurveyRecord[],
    degradedState: DegradedModeState
  ): TriggerEvaluationDecision {
    const eventDigest = fnv1aDigest(
      `${tenantId}|${event.eventId}|${event.userId}|${event.triggerType}|${event.route}|${event.occurrences}`
    );

    if (degradedState.enabled) {
      return {
        eventId: event.eventId,
        userId: event.userId,
        triggered: true,
        surveyId: "static_fallback",
        prompt: degradedState.fallbackPrompt,
        reason: "degraded_static_fallback",
        adaptiveTargetingApplied: false,
        eventDigest,
      };
    }

    const matchedSurvey = activeSurveys.find(
      (survey) =>
        survey.rule.triggerType === event.triggerType &&
        event.occurrences >= survey.rule.minOccurrences &&
        routeMatchesPattern(event.route, survey.rule.routePattern)
    );

    if (!matchedSurvey) {
      return {
        eventId: event.eventId,
        userId: event.userId,
        triggered: false,
        surveyId: null,
        prompt: null,
        reason: "no_matching_rule",
        adaptiveTargetingApplied: true,
        eventDigest,
      };
    }

    return this.evaluateMatchedRule(tenantId, event, matchedSurvey, eventDigest);
  }

  private evaluateMatchedRule(
    tenantId: string,
    event: BehavioralEventItem,
    survey: MicroSurveyRecord,
    eventDigest: string
  ): TriggerEvaluationDecision {
    const cooldownKey = `${tenantId}:${event.userId}:${survey.surveyId}`;
    const lastTriggeredMs = this.cooldownByUserSurvey.get(cooldownKey);
    if (lastTriggeredMs !== undefined && event.timestampMs - lastTriggeredMs < survey.rule.cooldownMs) {
      return {
        eventId: event.eventId,
        userId: event.userId,
        triggered: false,
        surveyId: survey.surveyId,
        prompt: null,
        reason: "cooldown_active",
        adaptiveTargetingApplied: true,
        eventDigest,
      };
    }

    const sampleScore = deterministicSampleRatio(
      `${tenantId}:${survey.surveyId}:${event.userId}:${event.eventId}`
    );
    if (sampleScore >= survey.rule.samplingRate) {
      return {
        eventId: event.eventId,
        userId: event.userId,
        triggered: false,
        surveyId: survey.surveyId,
        prompt: null,
        reason: "sampled_out",
        adaptiveTargetingApplied: true,
        eventDigest,
      };
    }

    this.cooldownByUserSurvey.set(cooldownKey, event.timestampMs);
    return {
      eventId: event.eventId,
      userId: event.userId,
      triggered: true,
      surveyId: survey.surveyId,
      prompt: survey.prompt,
      reason: "matched",
      adaptiveTargetingApplied: true,
      eventDigest,
    };
  }

  private recordSlaSample(tenantId: string, turnaroundMs: number): void {
    const samples = this.slaSamplesByTenant.get(tenantId) ?? [];
    samples.push(turnaroundMs);
    if (samples.length > MAX_SLA_SAMPLES) {
      samples.shift();
    }
    this.slaSamplesByTenant.set(tenantId, samples);
  }

  private getSlaSnapshot(tenantId: string): SlaTelemetrySnapshot {
    const samples = this.slaSamplesByTenant.get(tenantId) ?? [];
    const sorted = samples.toSorted((left, right) => left - right);
    const p50 = computePercentile(sorted, 50);
    const p95 = computePercentile(sorted, 95);
    const max = sorted.length > 0 ? (sorted[sorted.length - 1] ?? 0) : 0;

    return {
      sampleCount: sorted.length,
      p50TurnaroundMs: p50,
      p95TurnaroundMs: p95,
      maxTurnaroundMs: max,
      slaBudgetMs: SLA_P95_BUDGET_MS,
      withinSla: p95 < SLA_P95_BUDGET_MS,
    };
  }
}

export function createInAppMicroSurveyService(): InAppMicroSurveyService {
  return new InAppMicroSurveyService();
}
