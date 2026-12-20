import type { F43BehavioralTriggerRecord, F43BehavioralTriggerRepository } from "./prisma-repositories";
import { BATCH9_CONTRACTS, type CloudEventEnvelope, type F43BehavioralTriggerInput } from "./schemas";

export interface F43PromptHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly eventName: string;
  readonly sessionKey: string;
  readonly surveyId: string;
  readonly promptTriggered: boolean;
  readonly promptSummary: string;
  readonly createdAt: string;
}

export interface F43BehavioralTriggerResult {
  readonly record: F43BehavioralTriggerRecord;
  readonly promptHistory: readonly F43PromptHistoryEntry[];
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly eventName: string;
    readonly promptTriggered: boolean;
    readonly suppressionReason: string | null;
  }>;
}

export async function listTenantPromptHistory(
  tenantId: string,
  limit: number,
  repository: F43BehavioralTriggerRepository
): Promise<readonly F43PromptHistoryEntry[]> {
  // Explicitly close PR #84 promptHistory cross-tenant leak.
  const rows = await repository.listByTenant(tenantId, limit);
  return rows
    .filter((row) => row.tenantId === tenantId)
    .map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      eventName: row.eventName,
      sessionKey: row.sessionKey,
      surveyId: row.surveyId,
      promptTriggered: row.promptTriggered,
      promptSummary: row.promptSummary,
      createdAt: row.createdAt.toISOString(),
    }));
}

export async function processBehavioralEventTrigger(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F43BehavioralTriggerInput;
  readonly repository: F43BehavioralTriggerRepository;
}): Promise<F43BehavioralTriggerResult> {
  const startedAt = Date.now();
  const lastTriggered = await params.repository.findLatestTriggeredBySession(
    params.tenantId,
    params.input.sessionKey
  );

  let promptTriggered = true;
  let suppressionReason: string | null = null;
  if (lastTriggered) {
    const elapsedSec = (Date.now() - lastTriggered.createdAt.getTime()) / 1000;
    if (elapsedSec < params.input.cooldownSeconds) {
      promptTriggered = false;
      suppressionReason = "cooldown_active";
    }
  }

  const evalLatencyMs = Math.max(1, Date.now() - startedAt);
  const cloudEventId = `evt_f43_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    eventName: params.input.eventName,
    sessionKey: params.input.sessionKey,
    surveyId: params.input.surveyId,
    cooldownSeconds: params.input.cooldownSeconds,
    promptTriggered,
    suppressionReason,
    evalLatencyMs,
    promptSummary: params.input.promptSummary,
    cloudEventId,
  });

  const promptHistory = await listTenantPromptHistory(params.tenantId, 10, params.repository);

  return {
    record,
    promptHistory,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH9_CONTRACTS.f43.routeSlug}`,
      type: BATCH9_CONTRACTS.f43.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        eventName: record.eventName,
        promptTriggered: record.promptTriggered,
        suppressionReason: record.suppressionReason,
      },
    },
  };
}

export async function getBehavioralTriggerById(
  tenantId: string,
  id: string,
  repository: F43BehavioralTriggerRepository
): Promise<F43BehavioralTriggerRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
