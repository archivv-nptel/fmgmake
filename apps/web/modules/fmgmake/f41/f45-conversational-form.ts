import { sha256Hex } from "../crypto";
import type {
  F45ConversationalSessionRecord,
  F45ConversationalSessionRepository,
} from "./prisma-repositories";
import { BATCH9_CONTRACTS, type CloudEventEnvelope, type F45ConversationalFormInput } from "./schemas";

const MAX_TURNS_PER_SLOT = 2;

export interface F45ConversationalFormResult {
  readonly record: F45ConversationalSessionRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly respondentId: string;
    readonly slotKey: string;
    readonly fsmState: string;
    readonly fallbackStructured: boolean;
  }>;
}

function parseSlotValue(utterance: string, expectedPattern: "email" | "number" | "text"): string | null {
  const trimmed = utterance.trim();
  if (expectedPattern === "email") {
    const match = trimmed.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    return match ? match[0].toLowerCase() : null;
  }
  if (expectedPattern === "number") {
    const match = trimmed.match(/-?\d+(\.\d+)?/);
    return match ? match[0] : null;
  }
  return trimmed.length > 0 ? trimmed : null;
}

export async function listTenantRespondentSessions(
  tenantId: string,
  limit: number,
  repository: F45ConversationalSessionRepository,
  respondentId?: string
): Promise<readonly F45ConversationalSessionRecord[]> {
  // Explicitly close PR #86 respondent cross-tenant leak.
  const rows = await repository.listByTenant(tenantId, limit, respondentId);
  return rows.filter((row) => row.tenantId === tenantId);
}

export async function getConversationalSessionById(
  tenantId: string,
  id: string,
  repository: F45ConversationalSessionRepository
): Promise<F45ConversationalSessionRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}

export async function processConversationalFormTurn(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F45ConversationalFormInput;
  readonly repository: F45ConversationalSessionRepository;
}): Promise<F45ConversationalFormResult> {
  const previousTurns = await params.repository.countTurnsForSlot(
    params.tenantId,
    params.input.respondentId,
    params.input.formId,
    params.input.slotKey
  );
  const turnCount = previousTurns + 1;
  const parsedValue = parseSlotValue(params.input.userUtterance, params.input.expectedPattern);

  let fsmState = "slot_filled";
  let fallbackStructured = false;
  if (parsedValue === null) {
    if (turnCount >= MAX_TURNS_PER_SLOT) {
      fsmState = "fallback_structured_input";
      fallbackStructured = true;
    } else {
      fsmState = "awaiting_clarification";
    }
  }

  const sessionDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.respondentId}|${params.input.formId}|${params.input.slotKey}|${String(turnCount)}|${fsmState}`
  );
  const cloudEventId = `evt_f45_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    respondentId: params.input.respondentId,
    formId: params.input.formId,
    slotKey: params.input.slotKey,
    turnCount,
    parsedValue,
    fsmState,
    fallbackStructured,
    sessionDigestHex,
    cloudEventId,
  });

  return {
    record,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH9_CONTRACTS.f45.routeSlug}`,
      type: BATCH9_CONTRACTS.f45.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        respondentId: record.respondentId,
        slotKey: record.slotKey,
        fsmState: record.fsmState,
        fallbackStructured: record.fallbackStructured,
      },
    },
  };
}
