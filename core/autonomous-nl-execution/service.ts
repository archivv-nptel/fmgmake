import {
  type ApproveHitlInput,
  type ExecutionPlan,
  type ExecutionStatus,
  type ExecutionStep,
  type ExecutionStepKind,
  MCP_TOOL_NAMES,
  type McpToolName,
  type PauseExecutionInput,
  type PlanExecutionInput,
  type R38GuardrailCheckInput,
  type R38GuardrailReport,
  type R38Guardrails,
  type RebacAuditAction,
  type RebacAuditEntry,
  type RollbackExecutionInput,
  type ServiceResult,
  type StepStatus,
  type TargetEnvironment,
  type VersionedSnapshot,
} from "./types";

export const DEFAULT_R38_GUARDRAILS: R38Guardrails = {
  authzedRebacStrict: true,
  piiScrubVerbatims: true,
  maxSurveyFrequencyDays: 30,
  minKAnonymity: 5,
} as const;

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const TOOL_KIND_MAP: Readonly<Record<McpToolName, ExecutionStepKind>> = {
  compile_survey_schema: "deterministic",
  import_qsf_qualtrics: "deterministic",
  localize_survey_multilang: "agentic",
  synthesize_verbatim_themes: "agentic",
  enforce_rebac_visibility: "deterministic",
} as const;

const TOOL_DESCRIPTION_MAP: Readonly<Record<McpToolName, string>> = {
  compile_survey_schema: "Deterministically compile and validate Formbricks survey JSON schema",
  import_qsf_qualtrics: "Import Qualtrics QSF structure and skip-logic rules (HITL gated)",
  localize_survey_multilang: "Agentically localize survey copy across target languages",
  synthesize_verbatim_themes: "Agentically synthesize themes from PII-scrubbed verbatim responses",
  enforce_rebac_visibility: "Deterministically enforce AuthZed ReBAC visibility policies",
} as const;

const TOOL_ORDER_MAP: Readonly<Record<McpToolName, number>> = {
  compile_survey_schema: 0,
  import_qsf_qualtrics: 1,
  localize_survey_multilang: 2,
  synthesize_verbatim_themes: 3,
  enforce_rebac_visibility: 4,
} as const;

export function fnv1aHash(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return `fnv1a_${hash.toString(16).padStart(8, "0")}`;
}

export function scrubPiiText(raw: string): string {
  const withoutEmail = raw.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
  const withoutSsn = withoutEmail.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]");
  return withoutSsn.replace(
    /\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g,
    "[REDACTED_PHONE]"
  );
}

export function evaluateR38Guardrails(input?: R38GuardrailCheckInput): R38GuardrailReport {
  const violations: string[] = [];

  if (input) {
    if (typeof input.authzedRebacStrict === "boolean" && !input.authzedRebacStrict) {
      violations.push("authzedRebacStrict must remain enabled (R38)");
    }
    if (typeof input.piiScrubVerbatims === "boolean" && !input.piiScrubVerbatims) {
      violations.push("piiScrubVerbatims must remain enabled (R38)");
    }
    if (
      typeof input.surveyFrequencyDays === "number" &&
      input.surveyFrequencyDays < DEFAULT_R38_GUARDRAILS.maxSurveyFrequencyDays
    ) {
      violations.push("surveyFrequencyDays must be at least 30 days (R38)");
    }
    if (typeof input.cohortSize === "number" && input.cohortSize < DEFAULT_R38_GUARDRAILS.minKAnonymity) {
      violations.push("cohortSize must satisfy k>=5 anonymity threshold (R38)");
    }
  }

  return {
    passed: violations.length === 0,
    violations,
    enforcedPolicy: DEFAULT_R38_GUARDRAILS,
  };
}

export function inferToolsFromPrompt(
  prompt: string,
  requestedTools?: readonly McpToolName[]
): readonly McpToolName[] {
  if (requestedTools && requestedTools.length > 0) {
    const unique = Array.from(new Set(requestedTools));
    return unique.toSorted((left, right) => TOOL_ORDER_MAP[left] - TOOL_ORDER_MAP[right]);
  }

  const normalized = prompt.toLowerCase();
  const inferred = new Set<McpToolName>(["compile_survey_schema", "enforce_rebac_visibility"]);

  if (normalized.includes("qsf") || normalized.includes("qualtrics")) {
    inferred.add("import_qsf_qualtrics");
  }
  if (normalized.includes("localiz") || normalized.includes("translat") || normalized.includes("multilang")) {
    inferred.add("localize_survey_multilang");
  }
  if (normalized.includes("verbatim") || normalized.includes("theme") || normalized.includes("synthesiz")) {
    inferred.add("synthesize_verbatim_themes");
  }

  return Array.from(inferred).toSorted((left, right) => TOOL_ORDER_MAP[left] - TOOL_ORDER_MAP[right]);
}

function stepNeedsHitl(tool: McpToolName, env: TargetEnvironment): boolean {
  if (tool === "import_qsf_qualtrics") {
    return true;
  }
  if (env === "production" && tool === "compile_survey_schema") {
    return true;
  }
  return false;
}

function buildSteps(
  executionId: string,
  tools: readonly McpToolName[],
  env: TargetEnvironment
): readonly ExecutionStep[] {
  return tools.map((tool, index) => {
    const requiresHitl = stepNeedsHitl(tool, env);
    const status: StepStatus = requiresHitl ? "blocked_hitl" : "pending";
    return {
      stepId: `${executionId}_step_${index + 1}`,
      order: index + 1,
      tool,
      kind: TOOL_KIND_MAP[tool],
      requiresHitl,
      description: TOOL_DESCRIPTION_MAP[tool],
      status,
    };
  });
}

function computePlanHash(
  tenantId: string,
  executionId: string,
  version: number,
  status: ExecutionStatus,
  steps: readonly ExecutionStep[],
  extra: string
): string {
  const stepSignature = steps.map((step) => `${step.tool}:${step.kind}:${step.status}`).join("|");
  return fnv1aHash(`${tenantId}|${executionId}|v${version}|${status}|${stepSignature}|${extra}`);
}

export function isMcpToolName(value: unknown): value is McpToolName {
  if (typeof value !== "string") {
    return false;
  }
  return (MCP_TOOL_NAMES as readonly string[]).includes(value);
}

export class AutonomousNlExecutionService {
  private readonly plansByTenant = new Map<string, Map<string, ExecutionPlan>>();
  private readonly auditLogByTenant = new Map<string, RebacAuditEntry[]>();
  private sequence = 0;

  private nextId(prefix: string, tenantId: string): string {
    this.sequence += 1;
    const digest = fnv1aHash(`${prefix}|${tenantId}|${this.sequence}`);
    return `${prefix}_${this.sequence}_${digest.slice(6)}`;
  }

  private getTenantPlanMap(tenantId: string): Map<string, ExecutionPlan> {
    const existing = this.plansByTenant.get(tenantId);
    if (existing) {
      return existing;
    }
    const created = new Map<string, ExecutionPlan>();
    this.plansByTenant.set(tenantId, created);
    return created;
  }

  private appendAudit(
    tenantId: string,
    executionId: string,
    actorId: string,
    action: RebacAuditAction,
    rebacRelation: string,
    snapshotHash: string,
    details: string,
    timestamp: string
  ): RebacAuditEntry {
    const entry: RebacAuditEntry = Object.freeze({
      auditId: this.nextId("aud", tenantId),
      tenantId,
      executionId,
      actorId,
      action,
      rebacRelation,
      snapshotHash,
      timestamp,
      details,
    });
    const list = this.auditLogByTenant.get(tenantId);
    if (list) {
      list.push(entry);
    } else {
      this.auditLogByTenant.set(tenantId, [entry]);
    }
    return entry;
  }

  public planExecution(input: PlanExecutionInput): ServiceResult<ExecutionPlan> {
    const tenantId = input.tenantId.trim();
    const actorId = input.actorId.trim();
    const prompt = input.prompt.trim();

    if (!tenantId || !actorId || !prompt) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: "tenantId, actorId, and prompt are required",
      };
    }

    const now = new Date().toISOString();
    const executionId = this.nextId("exec", tenantId);
    const guardrailReport = evaluateR38Guardrails(input.guardrails);

    if (!guardrailReport.passed) {
      const blockedHash = fnv1aHash(
        `${tenantId}|${executionId}|blocked|${guardrailReport.violations.join(";")}`
      );
      this.appendAudit(
        tenantId,
        executionId,
        actorId,
        "guardrail_blocked",
        "tenant#mcp_executor",
        blockedHash,
        guardrailReport.violations.join("; "),
        now
      );
      return {
        ok: false,
        code: "GUARDRAIL_VIOLATION",
        error: guardrailReport.violations.join("; "),
      };
    }

    const targetEnvironment: TargetEnvironment = input.targetEnvironment ?? "staging";
    const tools = inferToolsFromPrompt(prompt, input.requestedTools);
    const steps = buildSteps(executionId, tools, targetEnvironment);
    const requiresHitl = targetEnvironment === "production" || steps.some((step) => step.requiresHitl);
    const status: ExecutionStatus = requiresHitl ? "pending_hitl" : "staged";
    const scrubbedVerbatims = (input.verbatims ?? []).map((item) => scrubPiiText(item));
    const targetLocales = input.targetLocales ? [...input.targetLocales] : [];
    const snapshotHash = computePlanHash(tenantId, executionId, 1, status, steps, prompt);

    const initialSnapshot: VersionedSnapshot = {
      version: 1,
      snapshotHash,
      capturedAt: now,
      status,
      reason: "Initial NL execution plan staged",
    };

    const plan: ExecutionPlan = {
      executionId,
      tenantId,
      actorId,
      prompt,
      targetEnvironment,
      status,
      requiresHitl,
      steps,
      targetLocales,
      scrubbedVerbatims,
      guardrailReport,
      currentVersion: 1,
      currentSnapshotHash: snapshotHash,
      snapshots: [initialSnapshot],
      createdAt: now,
      updatedAt: now,
    };

    this.getTenantPlanMap(tenantId).set(executionId, plan);
    this.appendAudit(
      tenantId,
      executionId,
      actorId,
      "plan_created",
      "tenant#mcp_executor",
      snapshotHash,
      `Planned ${steps.length} MCP steps (${status})`,
      now
    );

    return { ok: true, data: plan };
  }

  public approveHitl(input: ApproveHitlInput): ServiceResult<ExecutionPlan> {
    const tenantId = input.tenantId.trim();
    const executionId = input.executionId.trim();
    const approverId = input.approverId.trim();

    if (!tenantId || !executionId || !approverId) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: "tenantId, executionId, and approverId are required",
      };
    }

    const existing = this.plansByTenant.get(tenantId)?.get(executionId);
    if (!existing) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Execution plan not found for tenant",
      };
    }

    if (existing.status !== "pending_hitl") {
      return {
        ok: false,
        code: "INVALID_STATE",
        error: `Cannot approve HITL for execution in status '${existing.status}'`,
      };
    }

    const now = new Date().toISOString();
    const nextVersion = existing.currentVersion + 1;
    const completedSteps: readonly ExecutionStep[] = existing.steps.map((step) => ({
      ...step,
      status: "completed",
    }));
    const nextStatus: ExecutionStatus = "executed";
    const note = input.decisionNote?.trim() ?? "HITL approved for live execution";
    const snapshotHash = computePlanHash(
      tenantId,
      executionId,
      nextVersion,
      nextStatus,
      completedSteps,
      `${approverId}|${note}`
    );

    const updated: ExecutionPlan = {
      ...existing,
      status: nextStatus,
      hitlApprovedBy: approverId,
      hitlApprovedAt: now,
      steps: completedSteps,
      currentVersion: nextVersion,
      currentSnapshotHash: snapshotHash,
      snapshots: [
        ...existing.snapshots,
        {
          version: nextVersion,
          snapshotHash,
          capturedAt: now,
          status: nextStatus,
          reason: note,
        },
      ],
      updatedAt: now,
    };

    this.getTenantPlanMap(tenantId).set(executionId, updated);
    this.appendAudit(
      tenantId,
      executionId,
      approverId,
      "hitl_approved",
      "tenant#hitl_approver",
      snapshotHash,
      note,
      now
    );

    return { ok: true, data: updated };
  }

  public pauseExecution(input: PauseExecutionInput): ServiceResult<ExecutionPlan> {
    const tenantId = input.tenantId.trim();
    const executionId = input.executionId.trim();
    const actorId = input.actorId.trim();

    if (!tenantId || !executionId || !actorId) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: "tenantId, executionId, and actorId are required",
      };
    }

    const existing = this.plansByTenant.get(tenantId)?.get(executionId);
    if (!existing) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Execution plan not found for tenant",
      };
    }

    if (existing.status === "rolled_back" || existing.status === "paused") {
      return {
        ok: false,
        code: "INVALID_STATE",
        error: `Cannot pause execution in status '${existing.status}'`,
      };
    }

    const now = new Date().toISOString();
    const nextVersion = existing.currentVersion + 1;
    const pausedSteps: readonly ExecutionStep[] = existing.steps.map((step) => ({
      ...step,
      status: "paused",
    }));
    const reason = input.reason?.trim() ?? "1-click survey execution pause";
    const snapshotHash = computePlanHash(
      tenantId,
      executionId,
      nextVersion,
      "paused",
      pausedSteps,
      `${actorId}|${reason}`
    );

    const updated: ExecutionPlan = {
      ...existing,
      status: "paused",
      steps: pausedSteps,
      currentVersion: nextVersion,
      currentSnapshotHash: snapshotHash,
      snapshots: [
        ...existing.snapshots,
        {
          version: nextVersion,
          snapshotHash,
          capturedAt: now,
          status: "paused",
          reason,
        },
      ],
      updatedAt: now,
    };

    this.getTenantPlanMap(tenantId).set(executionId, updated);
    this.appendAudit(
      tenantId,
      executionId,
      actorId,
      "execution_paused",
      "tenant#survey_operator",
      snapshotHash,
      reason,
      now
    );

    return { ok: true, data: updated };
  }

  public rollbackExecution(input: RollbackExecutionInput): ServiceResult<ExecutionPlan> {
    const tenantId = input.tenantId.trim();
    const executionId = input.executionId.trim();
    const actorId = input.actorId.trim();

    if (!tenantId || !executionId || !actorId) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: "tenantId, executionId, and actorId are required",
      };
    }

    const existing = this.plansByTenant.get(tenantId)?.get(executionId);
    if (!existing) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Execution plan not found for tenant",
      };
    }

    if (existing.status === "rolled_back") {
      return {
        ok: false,
        code: "INVALID_STATE",
        error: "Execution plan is already rolled back",
      };
    }

    const targetVersion = input.targetVersion ?? 1;
    const targetSnapshot = existing.snapshots.find((snap) => snap.version === targetVersion);
    if (!targetSnapshot) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: `Snapshot version ${targetVersion} does not exist`,
      };
    }

    const now = new Date().toISOString();
    const nextVersion = existing.currentVersion + 1;
    const rolledBackSteps: readonly ExecutionStep[] = existing.steps.map((step) => ({
      ...step,
      status: "rolled_back",
    }));
    const reason =
      input.reason?.trim() ??
      `1-click rollback to v${targetSnapshot.version} (${targetSnapshot.snapshotHash})`;
    const snapshotHash = computePlanHash(
      tenantId,
      executionId,
      nextVersion,
      "rolled_back",
      rolledBackSteps,
      `${targetSnapshot.snapshotHash}|${actorId}`
    );

    const updated: ExecutionPlan = {
      ...existing,
      status: "rolled_back",
      steps: rolledBackSteps,
      currentVersion: nextVersion,
      currentSnapshotHash: snapshotHash,
      snapshots: [
        ...existing.snapshots,
        {
          version: nextVersion,
          snapshotHash,
          capturedAt: now,
          status: "rolled_back",
          reason,
        },
      ],
      updatedAt: now,
    };

    this.getTenantPlanMap(tenantId).set(executionId, updated);
    this.appendAudit(
      tenantId,
      executionId,
      actorId,
      "execution_rolled_back",
      "tenant#survey_operator",
      snapshotHash,
      reason,
      now
    );

    return { ok: true, data: updated };
  }

  public getPlan(tenantId: string, executionId: string): ExecutionPlan | undefined {
    return this.plansByTenant.get(tenantId.trim())?.get(executionId.trim());
  }

  public listPlans(tenantId: string): readonly ExecutionPlan[] {
    const map = this.plansByTenant.get(tenantId.trim());
    if (!map) {
      return [];
    }
    return Array.from(map.values()).toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  public listAuditLog(tenantId: string, executionId?: string): readonly RebacAuditEntry[] {
    const entries = this.auditLogByTenant.get(tenantId.trim()) ?? [];
    if (!executionId) {
      return [...entries];
    }
    const targetId = executionId.trim();
    return entries.filter((entry) => entry.executionId === targetId);
  }
}

export function createAutonomousNlExecutionService(): AutonomousNlExecutionService {
  return new AutonomousNlExecutionService();
}

export const autonomousNlExecutionService = createAutonomousNlExecutionService();
