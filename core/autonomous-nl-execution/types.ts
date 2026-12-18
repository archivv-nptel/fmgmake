export const MCP_TOOL_NAMES = [
  "compile_survey_schema",
  "import_qsf_qualtrics",
  "localize_survey_multilang",
  "synthesize_verbatim_themes",
  "enforce_rebac_visibility",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export type ExecutionStepKind = "deterministic" | "agentic";

export type ExecutionStatus = "staged" | "pending_hitl" | "approved" | "executed" | "paused" | "rolled_back";

export type StepStatus = "pending" | "completed" | "blocked_hitl" | "paused" | "rolled_back";

export type TargetEnvironment = "staging" | "production";

export interface R38Guardrails {
  readonly authzedRebacStrict: true;
  readonly piiScrubVerbatims: true;
  readonly maxSurveyFrequencyDays: 30;
  readonly minKAnonymity: 5;
}

export interface R38GuardrailCheckInput {
  readonly authzedRebacStrict?: boolean;
  readonly piiScrubVerbatims?: boolean;
  readonly surveyFrequencyDays?: number;
  readonly cohortSize?: number;
}

export interface R38GuardrailReport {
  readonly passed: boolean;
  readonly violations: readonly string[];
  readonly enforcedPolicy: R38Guardrails;
}

export interface ExecutionStep {
  readonly stepId: string;
  readonly order: number;
  readonly tool: McpToolName;
  readonly kind: ExecutionStepKind;
  readonly requiresHitl: boolean;
  readonly description: string;
  readonly status: StepStatus;
}

export interface VersionedSnapshot {
  readonly version: number;
  readonly snapshotHash: string;
  readonly capturedAt: string;
  readonly status: ExecutionStatus;
  readonly reason: string;
}

export type RebacAuditAction =
  | "plan_created"
  | "guardrail_blocked"
  | "hitl_approved"
  | "execution_paused"
  | "execution_rolled_back";

export interface RebacAuditEntry {
  readonly auditId: string;
  readonly tenantId: string;
  readonly executionId: string;
  readonly actorId: string;
  readonly action: RebacAuditAction;
  readonly rebacRelation: string;
  readonly snapshotHash: string;
  readonly timestamp: string;
  readonly details: string;
}

export interface PlanExecutionInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly prompt: string;
  readonly targetEnvironment?: TargetEnvironment;
  readonly requestedTools?: readonly McpToolName[];
  readonly targetLocales?: readonly string[];
  readonly verbatims?: readonly string[];
  readonly guardrails?: R38GuardrailCheckInput;
}

export interface ApproveHitlInput {
  readonly tenantId: string;
  readonly executionId: string;
  readonly approverId: string;
  readonly decisionNote?: string;
}

export interface PauseExecutionInput {
  readonly tenantId: string;
  readonly executionId: string;
  readonly actorId: string;
  readonly reason?: string;
}

export interface RollbackExecutionInput {
  readonly tenantId: string;
  readonly executionId: string;
  readonly actorId: string;
  readonly targetVersion?: number;
  readonly reason?: string;
}

export interface ExecutionPlan {
  readonly executionId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly prompt: string;
  readonly targetEnvironment: TargetEnvironment;
  readonly status: ExecutionStatus;
  readonly requiresHitl: boolean;
  readonly hitlApprovedBy?: string;
  readonly hitlApprovedAt?: string;
  readonly steps: readonly ExecutionStep[];
  readonly targetLocales: readonly string[];
  readonly scrubbedVerbatims: readonly string[];
  readonly guardrailReport: R38GuardrailReport;
  readonly currentVersion: number;
  readonly currentSnapshotHash: string;
  readonly snapshots: readonly VersionedSnapshot[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ServiceErrorCode =
  | "VALIDATION_ERROR"
  | "GUARDRAIL_VIOLATION"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "TENANT_FORBIDDEN";

export type ServiceResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: string; readonly code: ServiceErrorCode };
