import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { AutonomousNlRunRecord } from "./prisma-repositories";
import type { AutonomousNlRunCreateInput } from "./schemas";

export class AutonomousGuardrailError extends Error {
  readonly code: "guardrail_violation";
  readonly status: 400;

  constructor(message: string) {
    super(message);
    this.name = "AutonomousGuardrailError";
    this.code = "guardrail_violation";
    this.status = 400;
  }
}

export interface AutonomousNlCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f80.autonomous_nl.staged";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly runKey: string;
    readonly status: string;
    readonly hitlApproved: boolean;
    readonly executionHmac: string;
  };
}

export interface AutonomousNlEvaluationResult {
  readonly recordData: Omit<AutonomousNlRunRecord, "id" | "createdAt" | "updatedAt">;
  readonly executionPlan: readonly {
    readonly tool: string;
    readonly mode: "deterministic" | "agentic";
  }[];
  readonly event: AutonomousNlCloudEvent;
}

const DETERMINISTIC_TOOLS = new Set([
  "compile_survey_schema",
  "import_qsf_qualtrics",
  "enforce_rebac_visibility",
]);

export async function stageAutonomousNlRun(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: AutonomousNlRunCreateInput;
}): Promise<AutonomousNlEvaluationResult> {
  if (!params.input.authzedRebacStrict) {
    throw new AutonomousGuardrailError("authzed_rebac_strict must remain enabled for autonomous execution.");
  }
  if (!params.input.piiScrubVerbatims) {
    throw new AutonomousGuardrailError("pii_scrub_verbatims must remain enabled for autonomous execution.");
  }
  if (params.input.maxSurveyFrequencyDays > 30) {
    throw new AutonomousGuardrailError(
      "max_survey_frequency_days cannot exceed 30 days under R38 guardrails."
    );
  }

  const uniqueTools = [...new Set(params.input.requestedTools)];
  const executionPlan = uniqueTools.map((tool) => ({
    tool,
    mode: DETERMINISTIC_TOOLS.has(tool) ? ("deterministic" as const) : ("agentic" as const),
  }));

  const guardrails = {
    authzed_rebac_strict: params.input.authzedRebacStrict,
    pii_scrub_verbatims: params.input.piiScrubVerbatims,
    max_survey_frequency_days: params.input.maxSurveyFrequencyDays,
  };

  const derivedKey = await derivePurposeKeyHex(params.signingKey, "hmac-signing");
  const executionHmac = await signHmacSha256(
    derivedKey,
    JSON.stringify({
      tenantId: params.tenantId,
      runKey: params.input.runKey,
      nlBrief: params.input.nlBrief,
      executionPlan,
      guardrails,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      runKey: params.input.runKey,
      nlBrief: params.input.nlBrief,
      toolsJson: executionPlan,
      status: "pending_hitl_approval",
      hitlApproved: false,
      guardrailsJson: guardrails,
      executionHmac,
      degraded: false,
      createdBy: params.actorId,
    },
    executionPlan,
    event: {
      specversion: "1.0",
      id: `f80-${executionHmac.slice(0, 16)}`,
      source: "/api/v2/fmgmake/autonomous-natural-language-ai-execution",
      type: "fmgmake.r22.f80.autonomous_nl.staged",
      time: new Date().toISOString(),
      subject: params.input.runKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        runKey: params.input.runKey,
        status: "pending_hitl_approval",
        hitlApproved: false,
        executionHmac,
      },
    },
  };
}
