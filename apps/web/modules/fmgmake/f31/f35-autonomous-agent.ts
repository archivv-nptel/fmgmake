import { sha256Hex } from "../crypto";
import type {
  F35AgentGraphStep,
  F35AutonomousAgentRunRecord,
  F35AutonomousAgentRunRepository,
} from "./prisma-repositories";
import { BATCH7_CONTRACTS, type CloudEventEnvelope, type F35AgentRunInput } from "./schemas";

export interface F35AgentRunResult {
  readonly record: F35AutonomousAgentRunRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly executedSteps: number;
    readonly terminationReason: string;
    readonly status: string;
  }>;
}

function buildBoundedStateGraph(
  actions: readonly string[],
  maxSteps: number,
  degraded: boolean
): readonly F35AgentGraphStep[] {
  const capped = actions.slice(0, maxSteps);
  return capped.map((action, idx) => {
    let phase: "plan" | "execute" | "verify" = "execute";
    if (idx === 0) {
      phase = "plan";
    } else if (idx === capped.length - 1) {
      phase = "verify";
    }
    return {
      step: idx + 1,
      phase,
      action,
      outcome: degraded ? "deterministic_rule_fallback" : "verified_ok",
    };
  });
}

export async function processAutonomousAgentRun(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F35AgentRunInput;
  readonly repository: F35AutonomousAgentRunRepository;
}): Promise<F35AgentRunResult> {
  const startedAt = Date.now();
  const degraded = Boolean(params.input.simulateModelDegraded);
  const stateGraphJson = buildBoundedStateGraph(params.input.plannedActions, params.input.maxSteps, degraded);
  const truncated = params.input.plannedActions.length > params.input.maxSteps;
  const terminationReason = truncated ? "step_budget_reached" : "goal_completed";
  const status = degraded ? "completed_deterministic_fallback" : "completed_bounded";
  const spinUpLatencyMs = Math.max(1, Date.now() - startedAt);
  const traceHashHex = await sha256Hex(
    `${params.tenantId}|${params.input.domainGoal}|${terminationReason}|${JSON.stringify(stateGraphJson)}`
  );
  const cloudEventId = `evt_f35_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    domainGoal: params.input.domainGoal,
    maxSteps: params.input.maxSteps,
    executedSteps: stateGraphJson.length,
    stateGraphJson,
    terminationReason,
    spinUpLatencyMs,
    traceHashHex,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly executedSteps: number;
    readonly terminationReason: string;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH7_CONTRACTS.f35.routeSlug}`,
    type: BATCH7_CONTRACTS.f35.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      executedSteps: record.executedSteps,
      terminationReason: record.terminationReason,
      status: record.status,
    },
  };

  return { record, degraded, cloudEvent };
}

export async function getAutonomousAgentRunById(
  tenantId: string,
  id: string,
  repository: F35AutonomousAgentRunRepository
): Promise<F35AutonomousAgentRunRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 1000);
  return records.find((record) => record.tenantId === tenantId && record.id === id) ?? null;
}
