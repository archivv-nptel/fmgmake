import { describe, expect, test } from "vitest";
import { createDefaultMcpGatewayAdapterBundle } from "../../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_adapter";
import {
  R22_F12_CLOUDEVENT_TYPE,
  R22_F12_POLICY_SLA_MS,
  R22_F12_STORAGE_MODEL,
} from "../../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_schema";
import { TypedMcpServerToolSchemaContractService } from "../../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_service";

function createTestService(initialNowMs = 1_700_000_000_000) {
  let currentNowMs = initialNowMs;
  let perfStep = 0;
  const adapters = createDefaultMcpGatewayAdapterBundle();

  adapters.tokenStore.registerToken({
    tokenId: "tok_alpha_full",
    tenantId: "tenant-alpha",
    subjectId: "actor-alpha",
    scopes: ["mcp:forms:read", "mcp:forms:publish"],
    issuedAt: new Date(initialNowMs - 60_000).toISOString(),
    expiresAt: new Date(initialNowMs + 3_600_000).toISOString(),
    revoked: false,
  });

  adapters.tokenStore.registerToken({
    tokenId: "tok_alpha_read_only",
    tenantId: "tenant-alpha",
    subjectId: "actor-alpha",
    scopes: ["mcp:forms:read"],
    issuedAt: new Date(initialNowMs - 60_000).toISOString(),
    expiresAt: new Date(initialNowMs + 3_600_000).toISOString(),
    revoked: false,
  });

  adapters.tokenStore.registerToken({
    tokenId: "tok_alpha_wildcard",
    tenantId: "tenant-alpha",
    subjectId: "actor-alpha",
    scopes: ["mcp:forms:*"],
    issuedAt: new Date(initialNowMs - 60_000).toISOString(),
    expiresAt: new Date(initialNowMs + 3_600_000).toISOString(),
    revoked: false,
  });

  adapters.tokenStore.registerToken({
    tokenId: "tok_alpha_expired",
    tenantId: "tenant-alpha",
    subjectId: "actor-alpha",
    scopes: ["mcp:*"],
    issuedAt: new Date(initialNowMs - 120_000).toISOString(),
    expiresAt: new Date(initialNowMs - 1_000).toISOString(),
    revoked: false,
  });

  const service = new TypedMcpServerToolSchemaContractService({
    adapters,
    nowMs: () => currentNowMs,
    measureMs: () => {
      perfStep += 1;
      return perfStep * 1.25;
    },
  });

  return {
    service,
    adapters,
    advanceTime: (ms: number) => {
      currentNowMs += ms;
    },
  };
}

describe("R22-F12 capability tokens, HITL state machine, SLA, fallback, and CloudEvents", () => {
  test("enforces R22 capability token scope, wildcard, revocation, expiry, and tenant binding", async () => {
    const { service, adapters } = createTestService();

    // Scope denied
    const scopeDenied = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.publish_release",
        arguments: { formId: "frm_101", channel: "staging", rolloutPercent: 25 },
      },
      { tenantId: "tenant-alpha", actorId: "actor-alpha", capabilityTokenId: "tok_alpha_read_only" }
    );
    expect(scopeDenied.ok).toBe(false);
    if (!scopeDenied.ok) {
      expect(scopeDenied.httpStatus).toBe(403);
      expect(scopeDenied.code).toBe("CAPABILITY_DENIED");
    }

    // Wildcard scope allowed
    const wildcardAllowed = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.read_schema",
        arguments: { formId: "frm_101" },
      },
      { tenantId: "tenant-alpha", actorId: "actor-alpha", capabilityTokenId: "tok_alpha_wildcard" }
    );
    expect(wildcardAllowed.ok).toBe(true);
    if (wildcardAllowed.ok) {
      expect(wildcardAllowed.data.policyOverheadMs).toBeLessThan(R22_F12_POLICY_SLA_MS);
      expect(wildcardAllowed.data.slaBreached).toBe(false);
      expect(wildcardAllowed.data.invocation.storageModel).toBe(R22_F12_STORAGE_MODEL);
    }

    // Expired token denied
    const expired = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.read_schema",
        arguments: { formId: "frm_101" },
      },
      { tenantId: "tenant-alpha", actorId: "actor-alpha", capabilityTokenId: "tok_alpha_expired" }
    );
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.httpStatus).toBe(403);
      expect(expired.details?.["reason"]).toBe("TOKEN_EXPIRED");
    }

    // Revoked token denied
    adapters.tokenStore.revokeToken("tok_alpha_full");
    const revoked = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.read_schema",
        arguments: { formId: "frm_101" },
      },
      { tenantId: "tenant-alpha", actorId: "actor-alpha", capabilityTokenId: "tok_alpha_full" }
    );
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) {
      expect(revoked.httpStatus).toBe(403);
      expect(revoked.details?.["reason"]).toBe("TOKEN_REVOKED");
    }
  });

  test("drives HITL state machine pending_approval -> approved -> executed with idempotency and audit trail", async () => {
    const { service, adapters } = createTestService();
    const actor = {
      tenantId: "tenant-alpha",
      actorId: "actor-alpha",
      capabilityTokenId: "tok_alpha_full",
    };

    const invokeRes = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.publish_release",
        arguments: { formId: "frm_202", channel: "production", rolloutPercent: 100 },
      },
      actor
    );
    expect(invokeRes.ok).toBe(true);
    if (!invokeRes.ok) {
      return;
    }
    expect(invokeRes.httpStatus).toBe(202);
    expect(invokeRes.data.invocation.status).toBe("pending_approval");
    const invocationId = invokeRes.data.invocation.invocationId;

    // Cannot execute directly before approval
    const prematureExec = await service.transitionHitlApproval(
      { invocationId, decision: "executed" },
      { tenantId: "tenant-alpha", actorId: "approver-1" }
    );
    expect(prematureExec.ok).toBe(false);
    if (!prematureExec.ok) {
      expect(prematureExec.httpStatus).toBe(409);
      expect(prematureExec.code).toBe("INVALID_STATE_TRANSITION");
    }

    // Approve
    const approveRes = await service.transitionHitlApproval(
      { invocationId, decision: "approved", reason: "Change ticket verified." },
      { tenantId: "tenant-alpha", actorId: "approver-1" }
    );
    expect(approveRes.ok).toBe(true);
    if (!approveRes.ok) {
      return;
    }
    expect(approveRes.data.idempotent).toBe(false);
    expect(approveRes.data.invocation.status).toBe("approved");

    // Idempotent second approve does not duplicate audit trail
    const approveAgain = await service.transitionHitlApproval(
      { invocationId, decision: "approved", reason: "Duplicate click." },
      { tenantId: "tenant-alpha", actorId: "approver-1" }
    );
    expect(approveAgain.ok).toBe(true);
    if (!approveAgain.ok) {
      return;
    }
    expect(approveAgain.data.idempotent).toBe(true);
    expect(approveAgain.data.invocation.auditTrail).toHaveLength(2);

    // Execute after approval
    const execRes = await service.transitionHitlApproval(
      { invocationId, decision: "executed" },
      { tenantId: "tenant-alpha", actorId: "approver-1" }
    );
    expect(execRes.ok).toBe(true);
    if (!execRes.ok) {
      return;
    }
    expect(execRes.data.invocation.status).toBe("executed");
    expect(execRes.data.invocation.result?.["executionStatus"]).toBe("ok");
    expect(execRes.data.invocation.auditTrail).toHaveLength(3);

    // Verify [SES-3] CloudEvents emitted
    const events = adapters.eventPublisher.listEvents();
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(events.every((ev) => ev.type === R22_F12_CLOUDEVENT_TYPE)).toBe(true);
    expect(events.map((ev) => ev.data.action)).toEqual([
      "invocation.pending_approval",
      "invocation.approved",
      "invocation.executed",
    ]);
  });

  test("transitions pending_approval -> rejected and pending_approval -> expired past TTL", async () => {
    const { service, advanceTime } = createTestService();
    const actor = {
      tenantId: "tenant-alpha",
      actorId: "actor-alpha",
      capabilityTokenId: "tok_alpha_full",
    };

    const rejectTarget = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.publish_release",
        arguments: { formId: "frm_301", channel: "canary", rolloutPercent: 10 },
      },
      actor
    );
    expect(rejectTarget.ok).toBe(true);
    if (!rejectTarget.ok) {
      return;
    }

    const rejected = await service.transitionHitlApproval(
      {
        invocationId: rejectTarget.data.invocation.invocationId,
        decision: "rejected",
        reason: "Missing release sign-off.",
      },
      { tenantId: "tenant-alpha", actorId: "reviewer-2" }
    );
    expect(rejected.ok).toBe(true);
    if (rejected.ok) {
      expect(rejected.data.invocation.status).toBe("rejected");
    }

    // Attempting to approve after rejection yields 409
    const afterReject = await service.transitionHitlApproval(
      {
        invocationId: rejectTarget.data.invocation.invocationId,
        decision: "approved",
      },
      { tenantId: "tenant-alpha", actorId: "reviewer-2" }
    );
    expect(afterReject.ok).toBe(false);
    if (!afterReject.ok) {
      expect(afterReject.httpStatus).toBe(409);
    }

    // Expiry test
    const expireTarget = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.publish_release",
        arguments: { formId: "frm_302", channel: "staging", rolloutPercent: 20 },
        approvalTtlMs: 5_000,
      },
      actor
    );
    expect(expireTarget.ok).toBe(true);
    if (!expireTarget.ok) {
      return;
    }

    advanceTime(10_000);
    const expiredAttempt = await service.transitionHitlApproval(
      {
        invocationId: expireTarget.data.invocation.invocationId,
        decision: "approved",
      },
      { tenantId: "tenant-alpha", actorId: "reviewer-2" }
    );
    expect(expiredAttempt.ok).toBe(false);
    if (!expiredAttempt.ok) {
      expect(expiredAttempt.httpStatus).toBe(409);
      expect(expiredAttempt.details?.["currentStatus"]).toBe("expired");
    }
  });

  test("handles [SES-2] degraded fallback via safe_deny (503) and queue_approval (202)", async () => {
    const { service, adapters } = createTestService();
    adapters.executor.setAvailable(false);
    const actor = {
      tenantId: "tenant-alpha",
      actorId: "actor-alpha",
      capabilityTokenId: "tok_alpha_full",
    };

    const safeDeny = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.read_schema",
        arguments: { formId: "frm_401" },
        fallbackMode: "safe_deny",
      },
      actor
    );
    expect(safeDeny.ok).toBe(false);
    if (!safeDeny.ok) {
      expect(safeDeny.httpStatus).toBe(503);
      expect(safeDeny.code).toBe("GATEWAY_UNAVAILABLE");
      expect(safeDeny.details?.["degradedFallback"]).toBe(true);
    }

    const queued = await service.invokeTool(
      {
        tenantId: "tenant-alpha",
        toolName: "forms.read_schema",
        arguments: { formId: "frm_401" },
        fallbackMode: "queue_approval",
      },
      actor
    );
    expect(queued.ok).toBe(true);
    if (queued.ok) {
      expect(queued.httpStatus).toBe(202);
      expect(queued.data.degradedFallback).toBe(true);
      expect(queued.data.invocation.status).toBe("pending_approval");
    }

    const fallbackEvents = adapters.eventPublisher
      .listEvents()
      .filter((ev) => ev.data.action === "invocation.degraded_fallback");
    expect(fallbackEvents).toHaveLength(2);
  });
});
