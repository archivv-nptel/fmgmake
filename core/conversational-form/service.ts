import { MAX_CLARIFICATION_TURNS_PER_SLOT, R38_EXTRACTION_CONTRACT_VERSION } from "./types";
import type {
  ActorRole,
  ConversationTurn,
  ConversationalFormErrorCode,
  ConversationalFormSession,
  CreateSessionInput,
  DeleteSessionResult,
  FormTelemetry,
  R38ExtractionPayload,
  RebacActorContext,
  ResolveFallbackInput,
  SessionFsmState,
  SlotDefinition,
  SlotState,
  SlotValue,
  StructuredFormExport,
  SubmitTurnInput,
  TurnSubmissionResult,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const WRITE_ROLES: readonly ActorRole[] = ["owner", "editor", "respondent"];
const READ_ROLES: readonly ActorRole[] = ["owner", "editor", "viewer", "respondent"];
const DELETE_ROLES: readonly ActorRole[] = ["owner", "editor"];

export class ConversationalFormError extends Error {
  public readonly code: ConversationalFormErrorCode;
  public readonly statusCode: number;

  public constructor(code: ConversationalFormErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "ConversationalFormError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function fnv1aHash(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function generateFnvId(prefix: string, seed: string): string {
  const partA = fnv1aHash(seed);
  const partB = fnv1aHash(`${seed}:r22-f45`);
  return `${prefix}_${partA}${partB}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSlotPrimitive(value: unknown): value is SlotValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function unwrapR38Candidate(rawInput: string, slotKey: string): unknown {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return trimmed;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainRecord(parsed)) {
      return trimmed;
    }
    if (slotKey in parsed) {
      return parsed[slotKey];
    }
    if ("value" in parsed) {
      return parsed["value"];
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

interface ValidationOutcome {
  readonly valid: boolean;
  readonly value: SlotValue | null;
  readonly error: string | null;
}

function validateTextSlot(slot: SlotDefinition, candidate: unknown): ValidationOutcome {
  if (typeof candidate !== "string") {
    return { valid: false, value: null, error: "Expected a text value." };
  }
  const normalized = candidate.trim();
  if (normalized.length === 0) {
    return { valid: false, value: null, error: "Text value cannot be empty." };
  }
  if (slot.minLength !== undefined && normalized.length < slot.minLength) {
    return {
      valid: false,
      value: null,
      error: `Text must be at least ${String(slot.minLength)} characters.`,
    };
  }
  if (slot.maxLength !== undefined && normalized.length > slot.maxLength) {
    return {
      valid: false,
      value: null,
      error: `Text must be at most ${String(slot.maxLength)} characters.`,
    };
  }
  return { valid: true, value: normalized, error: null };
}

function validateNumberSlot(slot: SlotDefinition, candidate: unknown): ValidationOutcome {
  let numeric: number;
  if (typeof candidate === "number") {
    numeric = candidate;
  } else if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      return { valid: false, value: null, error: "Expected a valid number." };
    }
    numeric = Number(trimmed);
  } else {
    return { valid: false, value: null, error: "Expected a valid number." };
  }

  if (!Number.isFinite(numeric)) {
    return { valid: false, value: null, error: "Expected a finite number." };
  }
  if (slot.min !== undefined && numeric < slot.min) {
    return {
      valid: false,
      value: null,
      error: `Number must be at least ${String(slot.min)}.`,
    };
  }
  if (slot.max !== undefined && numeric > slot.max) {
    return {
      valid: false,
      value: null,
      error: `Number must be at most ${String(slot.max)}.`,
    };
  }
  return { valid: true, value: numeric, error: null };
}

function validateEmailSlot(candidate: unknown): ValidationOutcome {
  if (typeof candidate !== "string") {
    return { valid: false, value: null, error: "Expected an email address." };
  }
  const normalized = candidate.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normalized)) {
    return {
      valid: false,
      value: null,
      error: "Please provide a valid email address.",
    };
  }
  return { valid: true, value: normalized, error: null };
}

function validateEnumSlot(slot: SlotDefinition, candidate: unknown): ValidationOutcome {
  if (typeof candidate !== "string") {
    return { valid: false, value: null, error: "Expected one of the options." };
  }
  const options = slot.enumOptions ?? [];
  const normalized = candidate.trim().toLowerCase();
  const matched = options.find((opt) => opt.toLowerCase() === normalized);
  if (matched === undefined) {
    return {
      valid: false,
      value: null,
      error: `Expected one of: ${options.join(", ")}.`,
    };
  }
  return { valid: true, value: matched, error: null };
}

function validateBooleanSlot(candidate: unknown): ValidationOutcome {
  if (typeof candidate === "boolean") {
    return { valid: true, value: candidate, error: null };
  }
  if (typeof candidate !== "string") {
    return { valid: false, value: null, error: "Expected yes/no or true/false." };
  }
  const normalized = candidate.trim().toLowerCase();
  if (normalized === "true" || normalized === "yes" || normalized === "1") {
    return { valid: true, value: true, error: null };
  }
  if (normalized === "false" || normalized === "no" || normalized === "0") {
    return { valid: true, value: false, error: null };
  }
  return {
    valid: false,
    value: null,
    error: "Expected yes/no or true/false.",
  };
}

function validateSlotCandidate(slot: SlotDefinition, candidate: unknown): ValidationOutcome {
  switch (slot.type) {
    case "text":
      return validateTextSlot(slot, candidate);
    case "number":
      return validateNumberSlot(slot, candidate);
    case "email":
      return validateEmailSlot(candidate);
    case "enum":
      return validateEnumSlot(slot, candidate);
    case "boolean":
      return validateBooleanSlot(candidate);
    default:
      return { valid: false, value: null, error: "Unsupported slot type." };
  }
}

export function extractSlotValueR38(slot: SlotDefinition, rawInput: string): R38ExtractionPayload {
  const candidate = unwrapR38Candidate(rawInput, slot.key);
  const outcome = validateSlotCandidate(slot, candidate);
  return {
    contractVersion: R38_EXTRACTION_CONTRACT_VERSION,
    slotKey: slot.key,
    rawInput,
    extractedValue: outcome.value,
    confidence: outcome.valid ? 1 : 0,
    valid: outcome.valid,
    validationError: outcome.error,
  };
}

function assertActorValid(actor: RebacActorContext, allowedRoles: readonly ActorRole[]): void {
  if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
    throw new ConversationalFormError("FORBIDDEN", "Actor context must include tenantId and actorId.", 403);
  }
  const hasRole = actor.roles.some((role) => allowedRoles.includes(role));
  if (!hasRole) {
    throw new ConversationalFormError(
      "FORBIDDEN",
      "Actor does not have required ReBAC role for this operation.",
      403
    );
  }
}

function validateSlotDefinitions(slots: readonly SlotDefinition[]): void {
  if (slots.length === 0) {
    throw new ConversationalFormError("VALIDATION_ERROR", "At least one slot definition is required.", 400);
  }
  const seenKeys = new Set<string>();
  for (const slot of slots) {
    if (slot.key.trim().length === 0) {
      throw new ConversationalFormError("VALIDATION_ERROR", "Slot key cannot be empty.", 400);
    }
    if (seenKeys.has(slot.key)) {
      throw new ConversationalFormError("VALIDATION_ERROR", `Duplicate slot key: ${slot.key}`, 400);
    }
    seenKeys.add(slot.key);
    if (slot.type === "enum" && (!slot.enumOptions || slot.enumOptions.length === 0)) {
      throw new ConversationalFormError(
        "VALIDATION_ERROR",
        `Enum slot '${slot.key}' must define at least one option.`,
        400
      );
    }
  }
}

function roundPercentage(numerator: number, denominator: number): number {
  if (denominator === 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

function computeTelemetry(
  slots: readonly SlotDefinition[],
  slotStates: Readonly<Record<string, SlotState>>,
  totalParseAttempts: number,
  validParseCount: number,
  fallbackTriggeredCount: number
): FormTelemetry {
  let filledSlotCount = 0;
  let skippedSlotCount = 0;

  for (const slot of slots) {
    const state = slotStates[slot.key];
    if (state?.status === "filled") {
      filledSlotCount += 1;
    } else if (state?.status === "skipped") {
      skippedSlotCount += 1;
    }
  }

  const resolvedCount = filledSlotCount + skippedSlotCount;
  return {
    totalParseAttempts,
    validParseCount,
    validParseRate: roundPercentage(validParseCount, totalParseAttempts),
    fallbackTriggeredCount,
    skippedSlotCount,
    filledSlotCount,
    totalSlotCount: slots.length,
    completionPercentage: roundPercentage(resolvedCount, slots.length),
  };
}

function findNextOpenSlotKey(
  slots: readonly SlotDefinition[],
  slotStates: Readonly<Record<string, SlotState>>
): string | null {
  for (const slot of slots) {
    const status = slotStates[slot.key]?.status;
    if (status === "pending" || status === "clarifying") {
      return slot.key;
    }
  }
  return null;
}

function findNextFallbackSlotKey(
  slots: readonly SlotDefinition[],
  slotStates: Readonly<Record<string, SlotState>>
): string | null {
  for (const slot of slots) {
    if (slotStates[slot.key]?.status === "fallback_widget") {
      return slot.key;
    }
  }
  return null;
}

function resolveSessionFsmState(
  slots: readonly SlotDefinition[],
  slotStates: Readonly<Record<string, SlotState>>
): { readonly fsmState: SessionFsmState; readonly activeSlotKey: string | null } {
  const fallbackKey = findNextFallbackSlotKey(slots, slotStates);
  if (fallbackKey !== null) {
    return { fsmState: "fallback_required", activeSlotKey: fallbackKey };
  }
  const openKey = findNextOpenSlotKey(slots, slotStates);
  if (openKey !== null) {
    return { fsmState: "collecting", activeSlotKey: openKey };
  }
  return { fsmState: "completed", activeSlotKey: null };
}

function buildNextPrompt(
  slots: readonly SlotDefinition[],
  activeSlotKey: string | null,
  fallbackTriggered: boolean,
  validationError: string | null
): string | null {
  if (activeSlotKey === null) {
    return null;
  }
  const slot = slots.find((item) => item.key === activeSlotKey);
  if (!slot) {
    return null;
  }
  if (fallbackTriggered) {
    return `Switching '${slot.label}' to structured widget input after ${String(MAX_CLARIFICATION_TURNS_PER_SLOT)} failed attempts.`;
  }
  if (validationError !== null) {
    return `${validationError} ${slot.prompt}`;
  }
  return slot.prompt;
}

export class AdaptiveConversationalFormService {
  private readonly sessions = new Map<string, ConversationalFormSession>();
  private sequenceCounter = 0;

  public createSession(actor: RebacActorContext, input: CreateSessionInput): ConversationalFormSession {
    assertActorValid(actor, WRITE_ROLES);
    if (input.formId.trim().length === 0) {
      throw new ConversationalFormError("VALIDATION_ERROR", "formId cannot be empty.", 400);
    }
    validateSlotDefinitions(input.slots);

    this.sequenceCounter += 1;
    const now = new Date().toISOString();
    const sessionId = generateFnvId(
      "cfs",
      `${actor.tenantId}:${actor.actorId}:${input.formId}:${String(this.sequenceCounter)}`
    );

    const slotStates: Record<string, SlotState> = {};
    for (const slot of input.slots) {
      slotStates[slot.key] = {
        key: slot.key,
        status: "pending",
        value: null,
        clarificationAttempts: 0,
        lastError: null,
        fallbackReason: null,
      };
    }

    const firstSlotKey = input.slots[0]?.key ?? null;
    const session: ConversationalFormSession = {
      sessionId,
      tenantId: actor.tenantId,
      ownerActorId: actor.actorId,
      formId: input.formId,
      fsmState: firstSlotKey === null ? "completed" : "collecting",
      activeSlotKey: firstSlotKey,
      slots: [...input.slots],
      slotStates,
      turns: [],
      telemetry: computeTelemetry(input.slots, slotStates, 0, 0, 0),
      createdAt: now,
      updatedAt: now,
    };

    this.sessions.set(sessionId, session);
    return session;
  }

  public getSession(actor: RebacActorContext, sessionId: string): ConversationalFormSession {
    assertActorValid(actor, READ_ROLES);
    return this.requireTenantSession(actor, sessionId);
  }

  public listSessions(actor: RebacActorContext): readonly ConversationalFormSession[] {
    assertActorValid(actor, READ_ROLES);
    const result: ConversationalFormSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.tenantId === actor.tenantId) {
        result.push(session);
      }
    }
    return result;
  }

  public submitTurn(actor: RebacActorContext, input: SubmitTurnInput): TurnSubmissionResult {
    assertActorValid(actor, WRITE_ROLES);
    const session = this.requireTenantSession(actor, input.sessionId);

    if (session.fsmState === "completed" || session.fsmState === "abandoned") {
      throw new ConversationalFormError(
        "INVALID_STATE",
        `Cannot submit turn when session is ${session.fsmState}.`,
        409
      );
    }

    const targetSlotKey = input.slotKey ?? session.activeSlotKey;
    if (targetSlotKey === null) {
      throw new ConversationalFormError("INVALID_STATE", "No active slot available for this session.", 409);
    }

    const slotDef = session.slots.find((item) => item.key === targetSlotKey);
    const currentSlotState = session.slotStates[targetSlotKey];
    if (!slotDef || !currentSlotState) {
      throw new ConversationalFormError("NOT_FOUND", `Slot '${targetSlotKey}' not found in session.`, 404);
    }

    if (currentSlotState.status === "fallback_widget") {
      throw new ConversationalFormError(
        "INVALID_STATE",
        `Slot '${targetSlotKey}' requires structured widget resolution or skip.`,
        409
      );
    }

    const extraction = extractSlotValueR38(slotDef, input.userMessage);
    const nextSlotStates: Record<string, SlotState> = { ...session.slotStates };
    let fallbackTriggered = false;
    let updatedSlotState: SlotState;

    if (extraction.valid) {
      updatedSlotState = {
        key: slotDef.key,
        status: "filled",
        value: extraction.extractedValue,
        clarificationAttempts: currentSlotState.clarificationAttempts,
        lastError: null,
        fallbackReason: null,
      };
    } else {
      const nextAttempts = currentSlotState.clarificationAttempts + 1;
      if (nextAttempts >= MAX_CLARIFICATION_TURNS_PER_SLOT) {
        fallbackTriggered = true;
        updatedSlotState = slotDef.required
          ? {
              key: slotDef.key,
              status: "fallback_widget",
              value: null,
              clarificationAttempts: nextAttempts,
              lastError: extraction.validationError,
              fallbackReason: "max_clarification_turns_exceeded",
            }
          : {
              key: slotDef.key,
              status: "skipped",
              value: null,
              clarificationAttempts: nextAttempts,
              lastError: extraction.validationError,
              fallbackReason: "max_clarification_turns_exceeded_optional_skip",
            };
      } else {
        updatedSlotState = {
          key: slotDef.key,
          status: "clarifying",
          value: null,
          clarificationAttempts: nextAttempts,
          lastError: extraction.validationError,
          fallbackReason: null,
        };
      }
    }

    nextSlotStates[slotDef.key] = updatedSlotState;
    const transition = resolveSessionFsmState(session.slots, nextSlotStates);
    const nextPrompt = buildNextPrompt(
      session.slots,
      transition.activeSlotKey,
      fallbackTriggered && updatedSlotState.status === "fallback_widget",
      extraction.valid || fallbackTriggered ? null : extraction.validationError
    );

    this.sequenceCounter += 1;
    const now = new Date().toISOString();
    const turn: ConversationTurn = {
      turnId: generateFnvId("turn", `${session.sessionId}:${slotDef.key}:${String(this.sequenceCounter)}`),
      slotKey: slotDef.key,
      userMessage: input.userMessage,
      extraction,
      assistantPrompt: nextPrompt ?? "All slots have been resolved.",
      resultingSlotStatus: updatedSlotState.status,
      timestamp: now,
    };

    const telemetry = computeTelemetry(
      session.slots,
      nextSlotStates,
      session.telemetry.totalParseAttempts + 1,
      session.telemetry.validParseCount + (extraction.valid ? 1 : 0),
      session.telemetry.fallbackTriggeredCount + (fallbackTriggered ? 1 : 0)
    );

    const updatedSession: ConversationalFormSession = {
      ...session,
      fsmState: transition.fsmState,
      activeSlotKey: transition.activeSlotKey,
      slotStates: nextSlotStates,
      turns: [...session.turns, turn],
      telemetry,
      updatedAt: now,
    };

    this.sessions.set(session.sessionId, updatedSession);
    return {
      session: updatedSession,
      extraction,
      nextPrompt,
      fallbackTriggered,
    };
  }

  public resolveFallback(actor: RebacActorContext, input: ResolveFallbackInput): ConversationalFormSession {
    assertActorValid(actor, WRITE_ROLES);
    const session = this.requireTenantSession(actor, input.sessionId);

    const slotDef = session.slots.find((item) => item.key === input.slotKey);
    const currentSlotState = session.slotStates[input.slotKey];
    if (!slotDef || !currentSlotState) {
      throw new ConversationalFormError("NOT_FOUND", `Slot '${input.slotKey}' not found in session.`, 404);
    }

    if (currentSlotState.status !== "fallback_widget") {
      throw new ConversationalFormError(
        "INVALID_STATE",
        `Slot '${input.slotKey}' is not in fallback_widget state.`,
        409
      );
    }

    const nextSlotStates: Record<string, SlotState> = { ...session.slotStates };
    if (input.action === "skip") {
      nextSlotStates[slotDef.key] = {
        ...currentSlotState,
        status: "skipped",
        value: null,
        fallbackReason: "user_skipped_after_fallback",
      };
    } else {
      if (!isSlotPrimitive(input.value)) {
        throw new ConversationalFormError(
          "VALIDATION_ERROR",
          "Structured widget submission requires a valid primitive value.",
          400
        );
      }
      const outcome = validateSlotCandidate(slotDef, input.value);
      if (!outcome.valid) {
        throw new ConversationalFormError(
          "VALIDATION_ERROR",
          outcome.error ?? "Invalid structured widget value.",
          400
        );
      }
      nextSlotStates[slotDef.key] = {
        ...currentSlotState,
        status: "filled",
        value: outcome.value,
        lastError: null,
        fallbackReason: "resolved_via_structured_widget",
      };
    }

    const transition = resolveSessionFsmState(session.slots, nextSlotStates);
    const telemetry = computeTelemetry(
      session.slots,
      nextSlotStates,
      session.telemetry.totalParseAttempts,
      session.telemetry.validParseCount,
      session.telemetry.fallbackTriggeredCount
    );

    const updatedSession: ConversationalFormSession = {
      ...session,
      fsmState: transition.fsmState,
      activeSlotKey: transition.activeSlotKey,
      slotStates: nextSlotStates,
      telemetry,
      updatedAt: new Date().toISOString(),
    };

    this.sessions.set(session.sessionId, updatedSession);
    return updatedSession;
  }

  public exportStructuredJson(actor: RebacActorContext, sessionId: string): StructuredFormExport {
    assertActorValid(actor, READ_ROLES);
    const session = this.requireTenantSession(actor, sessionId);

    const values: Record<string, SlotValue | null> = {};
    const fallbackSlots: string[] = [];
    const skippedSlots: string[] = [];

    for (const slot of session.slots) {
      const state = session.slotStates[slot.key];
      values[slot.key] = state?.value ?? null;
      if (state?.status === "fallback_widget") {
        fallbackSlots.push(slot.key);
      } else if (state?.status === "skipped") {
        skippedSlots.push(slot.key);
      }
    }

    return {
      contractVersion: R38_EXTRACTION_CONTRACT_VERSION,
      sessionId: session.sessionId,
      tenantId: session.tenantId,
      formId: session.formId,
      fsmState: session.fsmState,
      completionPercentage: session.telemetry.completionPercentage,
      validParseRate: session.telemetry.validParseRate,
      values,
      fallbackSlots,
      skippedSlots,
      exportedAt: new Date().toISOString(),
    };
  }

  public deleteSession(actor: RebacActorContext, sessionId: string): DeleteSessionResult {
    assertActorValid(actor, DELETE_ROLES);
    this.requireTenantSession(actor, sessionId);
    this.sessions.delete(sessionId);
    return { deleted: true, sessionId };
  }

  private requireTenantSession(actor: RebacActorContext, sessionId: string): ConversationalFormSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new ConversationalFormError("NOT_FOUND", `Session '${sessionId}' not found.`, 404);
    }
    if (session.tenantId !== actor.tenantId) {
      throw new ConversationalFormError(
        "FORBIDDEN",
        "Cross-tenant access to conversational form session is forbidden.",
        403
      );
    }
    return session;
  }
}
