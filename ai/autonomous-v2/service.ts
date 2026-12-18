import { CLOUDEVENT_TYPE, CONTRACT_TIER, CONTRACT_VERSION, FEATURE_ID, STORAGE_MODEL } from "./types";
import type {
  ActorContext,
  AdvisoryDiagnostic,
  AutonomousAgentRunRecord,
  CloudEventEnvelope,
  EvaluateRewardInput,
  GuardrailCheckResult,
  GuardrailViolation,
  ListRunsFilters,
  ListRunsResponse,
  PolicyVersionRecord,
  RewardDecision,
  RewardEvaluation,
  RewardMetricsSummary,
  RewardSignals,
  RollbackRunInput,
  ServiceActionResult,
  SetDegradedModeInput,
  StartRunInput,
  TenantRuntimeState,
} from "./types";

export type AutonomousAgentErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "CONFLICT";

export class AutonomousAgentError extends Error {
  readonly code: AutonomousAgentErrorCode;
  readonly statusCode: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: AutonomousAgentErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AutonomousAgentError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

const DEFAULT_POLICY_VERSION = "v1.0.0";
const DEFAULT_PROMPT_TEMPLATE =
  "Optimize survey question clarity and flow while preserving respondent privacy.";
const DEFAULT_MAX_MUTATION_BUDGET = 5;
const DEFAULT_HITL_THRESHOLD = 0.7;

const WRITE_ROLES = new Set(["admin", "operator", "editor", "agent_admin"]);

const DLP_RULES: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: "email_address",
    pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  },
  {
    label: "ssn_pattern",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/,
  },
  {
    label: "payment_card_number",
    pattern: /\b(?:\d[ -]?){13,16}\b/,
  },
  {
    label: "phone_number",
    pattern: /\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]\d{4}\b/,
  },
  {
    label: "credential_marker",
    pattern: /\b(?:password|api_key|secret_key|private_key)\s*[:=]/i,
  },
];

function canonicalizeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).toSorted(([a], [b]) => a.localeCompare(b));
    const serialized = entries
      .map(([key, val]) => `${JSON.stringify(key)}:${canonicalizeValue(val)}`)
      .join(",");
    return `{${serialized}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function computeFnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function computeRunTraceHash(payload: Record<string, unknown>): string {
  return computeFnv1aHash(canonicalizeValue(payload));
}

export function detectDlpPiiFindings(text: string): readonly string[] {
  const findings: string[] = [];
  for (const rule of DLP_RULES) {
    if (rule.pattern.test(text)) {
      findings.push(rule.label);
    }
  }
  return findings;
}

export function evaluateGuardrails(params: {
  readonly proposedPrompt: string;
  readonly mutationsRequested: number;
  readonly maxMutationBudget: number;
  readonly impactScore: number;
  readonly hitlApprovalThreshold: number;
  readonly humanApproved: boolean;
}): GuardrailCheckResult {
  const violations: GuardrailViolation[] = [];
  const piiFindings = detectDlpPiiFindings(params.proposedPrompt);
  const dlpBlocked = piiFindings.length > 0;

  if (dlpBlocked) {
    violations.push({
      code: "DLP_PII_DETECTED",
      message: `Proposed prompt blocked by DLP/PII guardrail (${piiFindings.join(", ")}).`,
      severity: "block",
    });
  }

  const budgetExceeded = params.mutationsRequested > params.maxMutationBudget;
  if (budgetExceeded) {
    violations.push({
      code: "MUTATION_BUDGET_EXCEEDED",
      message: `Requested mutations (${params.mutationsRequested}) exceed max mutation budget (${params.maxMutationBudget}).`,
      severity: "block",
    });
  }

  const requiresHumanApproval = params.impactScore >= params.hitlApprovalThreshold && !params.humanApproved;
  if (requiresHumanApproval) {
    violations.push({
      code: "HITL_APPROVAL_REQUIRED",
      message: `Impact score (${params.impactScore.toFixed(2)}) meets or exceeds HITL threshold (${params.hitlApprovalThreshold.toFixed(2)}).`,
      severity: "approval_required",
    });
  }

  return {
    passed: !dlpBlocked && !budgetExceeded && !requiresHumanApproval,
    requiresHumanApproval,
    dlpBlocked,
    budgetExceeded,
    violations,
  };
}

function roundToFour(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function scoreReward(signals: RewardSignals, evaluatedAt: string): RewardEvaluation {
  const rawScore =
    signals.completionRateDelta * 0.45 + signals.dropoffReduction * 0.35 + signals.sentimentLift * 0.2;
  const compositeScore = roundToFour(rawScore);

  let decision: RewardDecision = "hold";
  if (compositeScore >= 0.05) {
    decision = "promote";
  } else if (compositeScore <= -0.03) {
    decision = "rollback_recommended";
  }

  const traceHash = computeRunTraceHash({
    compositeScore,
    decision,
    signals,
    evaluatedAt,
  });

  return {
    compositeScore,
    decision,
    signals,
    evaluatedAt,
    traceHash,
  };
}

function incrementPatchVersion(version: string): string {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) {
    return "v1.0.1";
  }
  const major = Number.parseInt(match[1] ?? "1", 10);
  const minor = Number.parseInt(match[2] ?? "0", 10);
  const patch = Number.parseInt(match[3] ?? "0", 10);
  return `v${major}.${minor}.${patch + 1}`;
}

export class AutonomousDomainAgentV2Service {
  private readonly runs = new Map<string, AutonomousAgentRunRecord>();
  private readonly tenantStates = new Map<string, TenantRuntimeState>();
  private sequence = 0;

  private ensureTenantState(tenantId: string, nowIso: string): TenantRuntimeState {
    const existing = this.tenantStates.get(tenantId);
    if (existing) {
      return existing;
    }
    const initialHistory: readonly PolicyVersionRecord[] = [
      {
        version: DEFAULT_POLICY_VERSION,
        promptTemplate: DEFAULT_PROMPT_TEMPLATE,
        updatedAt: nowIso,
        updatedBy: "system",
        isLastKnownGood: true,
      },
    ];
    const created: TenantRuntimeState = {
      tenantId,
      degradedMode: false,
      degradedReason: null,
      activePolicyVersion: DEFAULT_POLICY_VERSION,
      lastKnownGoodVersion: DEFAULT_POLICY_VERSION,
      policyHistory: initialHistory,
    };
    this.tenantStates.set(tenantId, created);
    return created;
  }

  private assertTenantIsolation(actor: ActorContext, targetTenantId: string): void {
    if (actor.tenantId !== targetTenantId) {
      throw new AutonomousAgentError(
        "FORBIDDEN",
        403,
        "Cross-tenant access denied by ReBAC tenant isolation policy."
      );
    }
  }

  private assertWritePermission(actor: ActorContext): void {
    if (actor.roles.length === 0) {
      return;
    }
    const hasWriteRole = actor.roles.some((role) => WRITE_ROLES.has(role.toLowerCase()));
    if (!hasWriteRole) {
      throw new AutonomousAgentError(
        "FORBIDDEN",
        403,
        "Actor role does not permit autonomous agent mutations."
      );
    }
  }

  private buildCloudEvent(
    subject: string,
    data: Record<string, unknown>,
    time: string
  ): CloudEventEnvelope<Record<string, unknown>> {
    this.sequence += 1;
    const idHash = computeRunTraceHash({ subject, data, time, seq: this.sequence });
    return {
      specversion: "1.0",
      id: `evt-${FEATURE_ID.toLowerCase()}-${idHash}`,
      source: `/fmgmake/ai/autonomous-v2/${FEATURE_ID.toLowerCase()}`,
      type: CLOUDEVENT_TYPE,
      time,
      datacontenttype: "application/json",
      subject,
      data,
    };
  }

  private computeMetrics(runs: readonly AutonomousAgentRunRecord[]): RewardMetricsSummary {
    const evaluatedRuns = runs.filter((run) => run.reward !== null);
    const activeRuns = runs.filter(
      (run) => run.status === "running" || run.status === "awaiting_approval"
    ).length;
    const promotedRuns = evaluatedRuns.filter((run) => run.reward?.decision === "promote").length;
    const rolledBackRuns = runs.filter((run) => run.status === "rolled_back").length;

    if (evaluatedRuns.length === 0) {
      return {
        totalRuns: runs.length,
        activeRuns,
        promotedRuns,
        rolledBackRuns,
        averageCompositeReward: 0,
        averageCompletionRateDelta: 0,
        averageDropoffReduction: 0,
        averageSentimentLift: 0,
      };
    }

    let sumComposite = 0;
    let sumCompletion = 0;
    let sumDropoff = 0;
    let sumSentiment = 0;

    for (const run of evaluatedRuns) {
      if (run.reward) {
        sumComposite += run.reward.compositeScore;
        sumCompletion += run.reward.signals.completionRateDelta;
        sumDropoff += run.reward.signals.dropoffReduction;
        sumSentiment += run.reward.signals.sentimentLift;
      }
    }

    const count = evaluatedRuns.length;
    return {
      totalRuns: runs.length,
      activeRuns,
      promotedRuns,
      rolledBackRuns,
      averageCompositeReward: roundToFour(sumComposite / count),
      averageCompletionRateDelta: roundToFour(sumCompletion / count),
      averageDropoffReduction: roundToFour(sumDropoff / count),
      averageSentimentLift: roundToFour(sumSentiment / count),
    };
  }

  listRuns(actor: ActorContext, filters?: ListRunsFilters): ListRunsResponse {
    const nowIso = new Date().toISOString();
    const state = this.ensureTenantState(actor.tenantId, nowIso);

    if (filters?.runId) {
      const target = this.runs.get(filters.runId);
      if (target) {
        this.assertTenantIsolation(actor, target.tenantId);
      }
    }

    const tenantRuns = Array.from(this.runs.values())
      .filter((run) => {
        if (run.tenantId !== actor.tenantId) {
          return false;
        }
        if (filters?.runId && run.runId !== filters.runId) {
          return false;
        }
        if (filters?.surveyId && run.surveyId !== filters.surveyId) {
          return false;
        }
        return true;
      })
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractVersion: CONTRACT_VERSION,
      storageModel: STORAGE_MODEL,
      tenantId: actor.tenantId,
      degradedMode: state.degradedMode,
      degradedReason: state.degradedReason,
      activePolicyVersion: state.activePolicyVersion,
      lastKnownGoodVersion: state.lastKnownGoodVersion,
      rewardMetrics: this.computeMetrics(tenantRuns),
      runs: tenantRuns,
    };
  }

  startRun(actor: ActorContext, input: StartRunInput): ServiceActionResult<AutonomousAgentRunRecord> {
    this.assertWritePermission(actor);
    if (input.tenantId !== undefined) {
      this.assertTenantIsolation(actor, input.tenantId);
    }

    const nowIso = new Date().toISOString();
    const state = this.ensureTenantState(actor.tenantId, nowIso);

    const mutationsRequested = input.mutationsRequested ?? 1;
    const maxMutationBudget = input.maxMutationBudget ?? DEFAULT_MAX_MUTATION_BUDGET;
    const hitlApprovalThreshold = input.hitlApprovalThreshold ?? DEFAULT_HITL_THRESHOLD;
    const humanApproved = input.humanApproved ?? false;

    const guardrails = evaluateGuardrails({
      proposedPrompt: input.proposedPrompt,
      mutationsRequested,
      maxMutationBudget,
      impactScore: input.impactScore,
      hitlApprovalThreshold,
      humanApproved,
    });

    if (guardrails.dlpBlocked || guardrails.budgetExceeded) {
      throw new AutonomousAgentError(
        "VALIDATION_ERROR",
        400,
        guardrails.violations.map((item) => item.message).join(" "),
        { guardrails }
      );
    }

    this.sequence += 1;
    const runSeed = computeRunTraceHash({
      tenantId: actor.tenantId,
      surveyId: input.surveyId,
      actorId: actor.actorId,
      proposedPrompt: input.proposedPrompt,
      seq: this.sequence,
    });
    const runId = `run-f35-${runSeed}`;

    if (state.degradedMode) {
      const advisory: AdvisoryDiagnostic = {
        mode: "degraded_advisory",
        frozenMutations: true,
        activePolicyVersion: state.activePolicyVersion,
        lastKnownGoodVersion: state.lastKnownGoodVersion,
        recommendations: [
          "Autonomous mutations are frozen under SES-2 degraded fallback mode.",
          `Active policy remains pinned at ${state.activePolicyVersion} (last known good: ${state.lastKnownGoodVersion}).`,
          "Review survey drop-off telemetry manually before re-enabling autonomous optimization.",
        ],
        generatedAt: nowIso,
      };

      const traceHash = computeRunTraceHash({
        runId,
        tenantId: actor.tenantId,
        surveyId: input.surveyId,
        status: "degraded_advisory",
        policyVersion: state.activePolicyVersion,
        proposedPrompt: input.proposedPrompt,
      });

      const advisoryRun: AutonomousAgentRunRecord = {
        runId,
        storageModel: STORAGE_MODEL,
        tenantId: actor.tenantId,
        surveyId: input.surveyId,
        actorId: actor.actorId,
        status: "degraded_advisory",
        policyVersion: state.activePolicyVersion,
        previousPolicyVersion: state.activePolicyVersion,
        lastKnownGoodVersion: state.lastKnownGoodVersion,
        proposedPrompt: input.proposedPrompt,
        impactScore: input.impactScore,
        mutationsUsed: 0,
        maxMutationBudget,
        hitlApprovalThreshold,
        humanApproved,
        guardrails,
        reward: null,
        advisory,
        traceHash,
        createdAt: nowIso,
        updatedAt: nowIso,
        cancelledAt: null,
      };

      this.runs.set(runId, advisoryRun);
      const event = this.buildCloudEvent(
        `run/${runId}`,
        {
          action: "start_run_degraded_advisory",
          tenantId: actor.tenantId,
          runId,
          policyVersion: state.activePolicyVersion,
          traceHash,
        },
        nowIso
      );
      return { result: advisoryRun, event };
    }

    const previousPolicyVersion = state.activePolicyVersion;
    const awaitingHitl = guardrails.requiresHumanApproval;
    const nextPolicyVersion = awaitingHitl
      ? previousPolicyVersion
      : incrementPatchVersion(previousPolicyVersion);

    if (!awaitingHitl) {
      const nextHistory: readonly PolicyVersionRecord[] = [
        ...state.policyHistory,
        {
          version: nextPolicyVersion,
          promptTemplate: input.proposedPrompt,
          updatedAt: nowIso,
          updatedBy: actor.actorId,
          isLastKnownGood: false,
        },
      ];
      this.tenantStates.set(actor.tenantId, {
        ...state,
        activePolicyVersion: nextPolicyVersion,
        policyHistory: nextHistory,
      });
    }

    const status = awaitingHitl ? "awaiting_approval" : "running";
    const traceHash = computeRunTraceHash({
      runId,
      tenantId: actor.tenantId,
      surveyId: input.surveyId,
      status,
      policyVersion: nextPolicyVersion,
      previousPolicyVersion,
      proposedPrompt: input.proposedPrompt,
      impactScore: input.impactScore,
      mutationsUsed: awaitingHitl ? 0 : mutationsRequested,
    });

    const record: AutonomousAgentRunRecord = {
      runId,
      storageModel: STORAGE_MODEL,
      tenantId: actor.tenantId,
      surveyId: input.surveyId,
      actorId: actor.actorId,
      status,
      policyVersion: nextPolicyVersion,
      previousPolicyVersion,
      lastKnownGoodVersion: state.lastKnownGoodVersion,
      proposedPrompt: input.proposedPrompt,
      impactScore: input.impactScore,
      mutationsUsed: awaitingHitl ? 0 : mutationsRequested,
      maxMutationBudget,
      hitlApprovalThreshold,
      humanApproved,
      guardrails,
      reward: null,
      advisory: null,
      traceHash,
      createdAt: nowIso,
      updatedAt: nowIso,
      cancelledAt: null,
    };

    this.runs.set(runId, record);
    const event = this.buildCloudEvent(
      `run/${runId}`,
      {
        action: "start_run",
        tenantId: actor.tenantId,
        runId,
        status,
        policyVersion: nextPolicyVersion,
        traceHash,
      },
      nowIso
    );
    return { result: record, event };
  }

  evaluateReward(
    actor: ActorContext,
    input: EvaluateRewardInput
  ): ServiceActionResult<AutonomousAgentRunRecord> {
    this.assertWritePermission(actor);
    const existing = this.runs.get(input.runId);
    if (!existing) {
      throw new AutonomousAgentError("NOT_FOUND", 404, `Run ${input.runId} not found.`);
    }
    this.assertTenantIsolation(actor, existing.tenantId);

    if (existing.status === "cancelled") {
      throw new AutonomousAgentError(
        "CONFLICT",
        409,
        `Run ${input.runId} is cancelled and cannot be evaluated.`
      );
    }

    const nowIso = new Date().toISOString();
    const state = this.ensureTenantState(actor.tenantId, nowIso);
    const reward = scoreReward(
      {
        completionRateDelta: input.completionRateDelta,
        dropoffReduction: input.dropoffReduction,
        sentimentLift: input.sentimentLift,
        sampleSize: input.sampleSize,
      },
      nowIso
    );

    const shouldPromote =
      !state.degradedMode && existing.status === "running" && reward.decision === "promote";

    let updatedLastKnownGood = state.lastKnownGoodVersion;
    if (shouldPromote) {
      updatedLastKnownGood = existing.policyVersion;
      const updatedHistory = state.policyHistory.map((entry) => ({
        ...entry,
        isLastKnownGood: entry.version === existing.policyVersion,
      }));
      this.tenantStates.set(actor.tenantId, {
        ...state,
        lastKnownGoodVersion: updatedLastKnownGood,
        policyHistory: updatedHistory,
      });
    }

    const nextStatus = shouldPromote ? "completed" : existing.status;
    const nextTraceHash = computeRunTraceHash({
      previousTraceHash: existing.traceHash,
      rewardTraceHash: reward.traceHash,
      status: nextStatus,
      lastKnownGoodVersion: updatedLastKnownGood,
    });

    const updatedRecord: AutonomousAgentRunRecord = {
      ...existing,
      status: nextStatus,
      lastKnownGoodVersion: updatedLastKnownGood,
      reward,
      traceHash: nextTraceHash,
      updatedAt: nowIso,
    };

    this.runs.set(existing.runId, updatedRecord);
    const event = this.buildCloudEvent(
      `run/${existing.runId}`,
      {
        action: "evaluate_reward",
        tenantId: actor.tenantId,
        runId: existing.runId,
        compositeScore: reward.compositeScore,
        decision: reward.decision,
        lastKnownGoodVersion: updatedLastKnownGood,
        traceHash: nextTraceHash,
      },
      nowIso
    );
    return { result: updatedRecord, event };
  }

  rollbackRun(actor: ActorContext, input: RollbackRunInput): ServiceActionResult<AutonomousAgentRunRecord> {
    this.assertWritePermission(actor);
    const existing = this.runs.get(input.runId);
    if (!existing) {
      throw new AutonomousAgentError("NOT_FOUND", 404, `Run ${input.runId} not found.`);
    }
    this.assertTenantIsolation(actor, existing.tenantId);

    const nowIso = new Date().toISOString();
    const state = this.ensureTenantState(actor.tenantId, nowIso);
    const targetVersion = input.targetPolicyVersion ?? state.lastKnownGoodVersion;

    const targetExists = state.policyHistory.some((entry) => entry.version === targetVersion);
    if (!targetExists) {
      throw new AutonomousAgentError(
        "VALIDATION_ERROR",
        400,
        `Target policy version ${targetVersion} does not exist in tenant policy history.`
      );
    }

    this.tenantStates.set(actor.tenantId, {
      ...state,
      activePolicyVersion: targetVersion,
    });

    const nextTraceHash = computeRunTraceHash({
      previousTraceHash: existing.traceHash,
      action: "rollback_run",
      restoredVersion: targetVersion,
      reason: input.reason,
      updatedAt: nowIso,
    });

    const updatedRecord: AutonomousAgentRunRecord = {
      ...existing,
      status: "rolled_back",
      policyVersion: targetVersion,
      lastKnownGoodVersion: state.lastKnownGoodVersion,
      traceHash: nextTraceHash,
      updatedAt: nowIso,
    };

    this.runs.set(existing.runId, updatedRecord);
    const event = this.buildCloudEvent(
      `run/${existing.runId}`,
      {
        action: "rollback_run",
        tenantId: actor.tenantId,
        runId: existing.runId,
        restoredPolicyVersion: targetVersion,
        reason: input.reason,
        traceHash: nextTraceHash,
      },
      nowIso
    );
    return { result: updatedRecord, event };
  }

  setDegradedMode(actor: ActorContext, input: SetDegradedModeInput): ServiceActionResult<TenantRuntimeState> {
    this.assertWritePermission(actor);
    const nowIso = new Date().toISOString();
    const state = this.ensureTenantState(actor.tenantId, nowIso);

    const updatedState: TenantRuntimeState = {
      ...state,
      degradedMode: input.enabled,
      degradedReason: input.enabled ? input.reason : null,
    };
    this.tenantStates.set(actor.tenantId, updatedState);

    const event = this.buildCloudEvent(
      `tenant/${actor.tenantId}/degraded-mode`,
      {
        action: "set_degraded_mode",
        tenantId: actor.tenantId,
        degradedMode: updatedState.degradedMode,
        degradedReason: updatedState.degradedReason,
        activePolicyVersion: updatedState.activePolicyVersion,
      },
      nowIso
    );
    return { result: updatedState, event };
  }

  cancelRun(actor: ActorContext, runId: string): ServiceActionResult<AutonomousAgentRunRecord> {
    this.assertWritePermission(actor);
    const existing = this.runs.get(runId);
    if (!existing) {
      throw new AutonomousAgentError("NOT_FOUND", 404, `Run ${runId} not found.`);
    }
    this.assertTenantIsolation(actor, existing.tenantId);

    const nowIso = new Date().toISOString();
    const nextTraceHash = computeRunTraceHash({
      previousTraceHash: existing.traceHash,
      action: "cancel_run",
      cancelledAt: nowIso,
    });

    const cancelledRecord: AutonomousAgentRunRecord = {
      ...existing,
      status: "cancelled",
      traceHash: nextTraceHash,
      updatedAt: nowIso,
      cancelledAt: nowIso,
    };

    this.runs.set(runId, cancelledRecord);
    const event = this.buildCloudEvent(
      `run/${runId}`,
      {
        action: "cancel_run",
        tenantId: actor.tenantId,
        runId,
        traceHash: nextTraceHash,
      },
      nowIso
    );
    return { result: cancelledRecord, event };
  }

  reset(): void {
    this.runs.clear();
    this.tenantStates.clear();
    this.sequence = 0;
  }
}

export const autonomousDomainAgentV2Service = new AutonomousDomainAgentV2Service();
