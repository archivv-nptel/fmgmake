export const MAX_CLARIFICATION_TURNS_PER_SLOT = 2;

export const R38_EXTRACTION_CONTRACT_VERSION = "r38.v1" as const;

export type ActorRole = "owner" | "editor" | "viewer" | "respondent";

export interface RebacActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly ActorRole[];
}

export type SlotType = "text" | "number" | "email" | "enum" | "boolean";

export type SlotValue = string | number | boolean;

export interface SlotDefinition {
  readonly key: string;
  readonly label: string;
  readonly prompt: string;
  readonly type: SlotType;
  readonly required: boolean;
  readonly enumOptions?: readonly string[] | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
}

export type SlotStatus = "pending" | "clarifying" | "filled" | "fallback_widget" | "skipped";

export interface SlotState {
  readonly key: string;
  readonly status: SlotStatus;
  readonly value: SlotValue | null;
  readonly clarificationAttempts: number;
  readonly lastError: string | null;
  readonly fallbackReason: string | null;
}

export type SessionFsmState = "collecting" | "fallback_required" | "completed" | "abandoned";

export interface R38ExtractionPayload {
  readonly contractVersion: typeof R38_EXTRACTION_CONTRACT_VERSION;
  readonly slotKey: string;
  readonly rawInput: string;
  readonly extractedValue: SlotValue | null;
  readonly confidence: number;
  readonly valid: boolean;
  readonly validationError: string | null;
}

export interface FormTelemetry {
  readonly totalParseAttempts: number;
  readonly validParseCount: number;
  readonly validParseRate: number;
  readonly fallbackTriggeredCount: number;
  readonly skippedSlotCount: number;
  readonly filledSlotCount: number;
  readonly totalSlotCount: number;
  readonly completionPercentage: number;
}

export interface ConversationTurn {
  readonly turnId: string;
  readonly slotKey: string;
  readonly userMessage: string;
  readonly extraction: R38ExtractionPayload;
  readonly assistantPrompt: string;
  readonly resultingSlotStatus: SlotStatus;
  readonly timestamp: string;
}

export interface ConversationalFormSession {
  readonly sessionId: string;
  readonly tenantId: string;
  readonly ownerActorId: string;
  readonly formId: string;
  readonly fsmState: SessionFsmState;
  readonly activeSlotKey: string | null;
  readonly slots: readonly SlotDefinition[];
  readonly slotStates: Readonly<Record<string, SlotState>>;
  readonly turns: readonly ConversationTurn[];
  readonly telemetry: FormTelemetry;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StructuredFormExport {
  readonly contractVersion: typeof R38_EXTRACTION_CONTRACT_VERSION;
  readonly sessionId: string;
  readonly tenantId: string;
  readonly formId: string;
  readonly fsmState: SessionFsmState;
  readonly completionPercentage: number;
  readonly validParseRate: number;
  readonly values: Readonly<Record<string, SlotValue | null>>;
  readonly fallbackSlots: readonly string[];
  readonly skippedSlots: readonly string[];
  readonly exportedAt: string;
}

export interface CreateSessionInput {
  readonly formId: string;
  readonly slots: readonly SlotDefinition[];
}

export interface SubmitTurnInput {
  readonly sessionId: string;
  readonly userMessage: string;
  readonly slotKey?: string | undefined;
}

export interface ResolveFallbackInput {
  readonly sessionId: string;
  readonly slotKey: string;
  readonly action: "widget_submit" | "skip";
  readonly value?: SlotValue | undefined;
}

export interface TurnSubmissionResult {
  readonly session: ConversationalFormSession;
  readonly extraction: R38ExtractionPayload;
  readonly nextPrompt: string | null;
  readonly fallbackTriggered: boolean;
}

export interface DeleteSessionResult {
  readonly deleted: boolean;
  readonly sessionId: string;
}

export type ConversationalFormErrorCode = "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_ERROR" | "INVALID_STATE";
