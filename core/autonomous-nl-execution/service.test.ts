import { describe, expect, test } from "vitest";
import { MCP_TOOL_NAMES, createAutonomousNlExecutionService, fnv1aHash } from "./index";

describe("AutonomousNlExecutionService (R22-F80)", () => {
  test("plans all 5 canonical MCP tools with deterministic/agentic separation and PII scrubbing", () => {
    const service = createAutonomousNlExecutionService();
    const result = service.planExecution({
      tenantId: "tenant-alpha",
      actorId: "user-1",
      prompt:
        "Import Qualtrics QSF, localize into Spanish and Hindi, synthesize verbatim themes, and enforce ReBAC visibility",
      targetEnvironment: "staging",
      targetLocales: ["es-ES", "hi-IN"],
      verbatims: ["Contact jane.doe@example.com or 415-555-0199 regarding SSN 123-45-6789"],
      guardrails: {
        authzedRebacStrict: true,
        piiScrubVerbatims: true,
        surveyFrequencyDays: 45,
        cohortSize: 12,
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    const tools = result.data.steps.map((step) => step.tool);
    expect(tools).toEqual([...MCP_TOOL_NAMES]);

    const deterministicTools = result.data.steps
      .filter((step) => step.kind === "deterministic")
      .map((step) => step.tool);
    const agenticTools = result.data.steps.filter((step) => step.kind === "agentic").map((step) => step.tool);

    expect(deterministicTools).toEqual([
      "compile_survey_schema",
      "import_qsf_qualtrics",
      "enforce_rebac_visibility",
    ]);
    expect(agenticTools).toEqual(["localize_survey_multilang", "synthesize_verbatim_themes"]);
    expect(result.data.scrubbedVerbatims[0]).toBe(
      "Contact [REDACTED_EMAIL] or [REDACTED_PHONE] regarding SSN [REDACTED_SSN]"
    );
    expect(result.data.currentSnapshotHash.startsWith("fnv1a_")).toBe(true);
    expect(result.data.status).toBe("pending_hitl");
  });

  test("enforces mandatory HITL gate for production publish and executes on approval", () => {
    const service = createAutonomousNlExecutionService();
    const planned = service.planExecution({
      tenantId: "tenant-beta",
      actorId: "author-1",
      prompt: "Compile and publish customer NPS survey to production",
      targetEnvironment: "production",
    });

    expect(planned.ok).toBe(true);
    if (!planned.ok) {
      return;
    }
    expect(planned.data.requiresHitl).toBe(true);
    expect(planned.data.status).toBe("pending_hitl");

    const approved = service.approveHitl({
      tenantId: "tenant-beta",
      executionId: planned.data.executionId,
      approverId: "lead-reviewer",
      decisionNote: "Verified schema and ReBAC rules",
    });

    expect(approved.ok).toBe(true);
    if (!approved.ok) {
      return;
    }
    expect(approved.data.status).toBe("executed");
    expect(approved.data.hitlApprovedBy).toBe("lead-reviewer");
    expect(approved.data.currentVersion).toBe(2);
    expect(approved.data.steps.every((step) => step.status === "completed")).toBe(true);
  });

  test("blocks execution on R38 guardrail violations and records immutable audit entry", () => {
    const service = createAutonomousNlExecutionService();
    const blocked = service.planExecution({
      tenantId: "tenant-guard",
      actorId: "user-guard",
      prompt: "Launch weekly pulse survey for tiny team",
      guardrails: {
        authzedRebacStrict: false,
        piiScrubVerbatims: false,
        surveyFrequencyDays: 7,
        cohortSize: 3,
      },
    });

    expect(blocked.ok).toBe(false);
    if (blocked.ok) {
      return;
    }
    expect(blocked.code).toBe("GUARDRAIL_VIOLATION");
    expect(blocked.error).toContain("authzedRebacStrict");
    expect(blocked.error).toContain("piiScrubVerbatims");
    expect(blocked.error).toContain("30 days");
    expect(blocked.error).toContain("k>=5");

    const audit = service.listAuditLog("tenant-guard");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("guardrail_blocked");
    expect(Object.isFrozen(audit[0])).toBe(true);
  });

  test("supports 1-click pause and versioned snapshot rollback with immutable ReBAC audit log", () => {
    const service = createAutonomousNlExecutionService();
    const planned = service.planExecution({
      tenantId: "tenant-ops",
      actorId: "ops-1",
      prompt: "Import Qualtrics QSF for enterprise study",
      targetEnvironment: "production",
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) {
      return;
    }

    const approved = service.approveHitl({
      tenantId: "tenant-ops",
      executionId: planned.data.executionId,
      approverId: "ops-lead",
    });
    expect(approved.ok).toBe(true);

    const paused = service.pauseExecution({
      tenantId: "tenant-ops",
      executionId: planned.data.executionId,
      actorId: "ops-1",
      reason: "Investigating response anomaly",
    });
    expect(paused.ok).toBe(true);
    if (!paused.ok) {
      return;
    }
    expect(paused.data.status).toBe("paused");
    expect(paused.data.currentVersion).toBe(3);

    const rolledBack = service.rollbackExecution({
      tenantId: "tenant-ops",
      executionId: planned.data.executionId,
      actorId: "ops-lead",
      targetVersion: 1,
    });
    expect(rolledBack.ok).toBe(true);
    if (!rolledBack.ok) {
      return;
    }
    expect(rolledBack.data.status).toBe("rolled_back");
    expect(rolledBack.data.currentVersion).toBe(4);
    expect(rolledBack.data.snapshots).toHaveLength(4);

    const audit = service.listAuditLog("tenant-ops", planned.data.executionId);
    expect(audit.map((entry) => entry.action)).toEqual([
      "plan_created",
      "hitl_approved",
      "execution_paused",
      "execution_rolled_back",
    ]);
  });

  test("enforces strict tenant isolation across reads, approvals, pauses, and rollbacks", () => {
    const service = createAutonomousNlExecutionService();
    const created = service.planExecution({
      tenantId: "tenant-one",
      actorId: "user-one",
      prompt: "Publish QSF survey to production",
      targetEnvironment: "production",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    expect(service.getPlan("tenant-two", created.data.executionId)).toBeUndefined();
    expect(service.listPlans("tenant-two")).toHaveLength(0);
    expect(service.listAuditLog("tenant-two")).toHaveLength(0);

    const crossApprove = service.approveHitl({
      tenantId: "tenant-two",
      executionId: created.data.executionId,
      approverId: "attacker",
    });
    expect(crossApprove.ok).toBe(false);
    if (!crossApprove.ok) {
      expect(crossApprove.code).toBe("NOT_FOUND");
    }

    const crossRollback = service.rollbackExecution({
      tenantId: "tenant-two",
      executionId: created.data.executionId,
      actorId: "attacker",
    });
    expect(crossRollback.ok).toBe(false);
    if (!crossRollback.ok) {
      expect(crossRollback.code).toBe("NOT_FOUND");
    }
  });

  test("produces deterministic pure-TS FNV-1a hashes and stages non-production non-QSF plans", () => {
    const hashes = Array.from({ length: 3 }, () => fnv1aHash("r22-f80-snapshot-seed"));
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[1]).toBe(hashes[2]);
    expect(hashes[0]).toMatch(/^fnv1a_[0-9a-f]{8}$/);

    const service = createAutonomousNlExecutionService();
    const staged = service.planExecution({
      tenantId: "tenant-stage",
      actorId: "designer-1",
      prompt: "Compile survey schema and localize into French",
      targetEnvironment: "staging",
    });
    expect(staged.ok).toBe(true);
    if (!staged.ok) {
      return;
    }
    expect(staged.data.requiresHitl).toBe(false);
    expect(staged.data.status).toBe("staged");
  });
});
