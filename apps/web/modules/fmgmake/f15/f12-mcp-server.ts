import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import { type McpApprovalDecision, type McpInvokeInput } from "./schemas";

export const F12_CLOUDEVENT_TYPE = "com.meridian.r22.typed_mcp_server_tool_schema_contract.v1";

export interface McpToolInvocationRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly toolName: string;
  readonly schemaVersion: string;
  readonly inputHash: string;
  readonly inputPayloadJson: string;
  readonly capabilityTokenHash: string;
  readonly requiresApproval: boolean;
  readonly status: string;
  readonly approvedBy: string | null;
  readonly outputPayloadJson: string | null;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface McpToolInvocationRepository {
  create(
    data: Omit<McpToolInvocationRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<McpToolInvocationRecord>;
  findById(tenantId: string, id: string): Promise<McpToolInvocationRecord | null>;
  list(tenantId: string, status?: string, limit?: number): Promise<McpToolInvocationRecord[]>;
  updateStatus(
    tenantId: string,
    id: string,
    patch: { status: string; approvedBy?: string | null; outputPayloadJson?: string | null }
  ): Promise<McpToolInvocationRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export interface McpToolSpec {
  readonly toolName: string;
  readonly requiredParams: readonly string[];
  readonly mutating: boolean;
}

export const MCP_TOOL_CATALOG: Readonly<Record<string, McpToolSpec>> = {
  "survey.read": { toolName: "survey.read", requiredParams: ["surveyId"], mutating: false },
  "survey.publish": {
    toolName: "survey.publish",
    requiredParams: ["surveyId", "environmentId"],
    mutating: true,
  },
  "webhook.dispatch": {
    toolName: "webhook.dispatch",
    requiredParams: ["endpointId", "event"],
    mutating: true,
  },
  "analytics.query": { toolName: "analytics.query", requiredParams: ["metric", "window"], mutating: false },
};

export class McpPolicyError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionMcpServerService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: McpToolInvocationRepository,
    private readonly signingSecret: string
  ) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async issueCapabilityToken(tenantId: string, toolName: string): Promise<string> {
    const hmacKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    return signHmacSha256(hmacKey, `mcp-cap:${tenantId}:${toolName}`);
  }

  async invokeTool(
    tenantId: string,
    input: McpInvokeInput
  ): Promise<{ record: McpToolInvocationRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const spec = MCP_TOOL_CATALOG[input.toolName];
    if (!spec) {
      throw new McpPolicyError(
        400,
        "UNKNOWN_MCP_TOOL",
        `Tool '${input.toolName}' is not registered in OWN-20 catalog`
      );
    }

    for (const requiredKey of spec.requiredParams) {
      const value = input.input[requiredKey];
      if (value === undefined || value === null || (typeof value === "string" && value.trim().length === 0)) {
        throw new McpPolicyError(
          400,
          "INVALID_TOOL_SCHEMA",
          `Missing required parameter '${requiredKey}' for ${input.toolName}`
        );
      }
    }

    const hmacKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    const tokenValid = await verifyHmacSha256(
      hmacKey,
      `mcp-cap:${tenantId}:${input.toolName}`,
      input.capabilityToken
    );
    if (!tokenValid) {
      throw new McpPolicyError(
        403,
        "INVALID_CAPABILITY_TOKEN",
        "R22 MCP capability token verification failed"
      );
    }

    const degraded = this.isDegraded(tenantId);
    if (degraded && spec.mutating) {
      throw new McpPolicyError(
        503,
        "MCP_DEGRADED_READONLY",
        "Mutating MCP tools are blocked while tenant is in degraded mode"
      );
    }

    const inputPayloadJson = JSON.stringify(input.input);
    const inputHash = await sha256Hex(inputPayloadJson);
    const capabilityTokenHash = await sha256Hex(input.capabilityToken);
    const needsHitl = input.requiresApproval || spec.mutating;
    const status = needsHitl ? "pending_approval" : "executed";
    const outputPayloadJson = needsHitl
      ? null
      : JSON.stringify({
          ok: true,
          toolName: input.toolName,
          schemaVersion: input.schemaVersion,
          mode: degraded ? "degraded_readonly" : "live",
        });

    const cloudEventId = `ce-f12-${inputHash.slice(0, 16)}`;
    const record = await this.repo.create({
      tenantId,
      toolName: input.toolName,
      schemaVersion: input.schemaVersion,
      inputHash,
      inputPayloadJson,
      capabilityTokenHash,
      requiresApproval: needsHitl,
      status,
      approvedBy: null,
      outputPayloadJson,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:mcp-gateway",
      type: F12_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.toolName}/${record.id}`,
      time: record.createdAt.toISOString(),
      data: { tenantId, invocationId: record.id, toolName: record.toolName, status: record.status },
    };

    return { record, cloudEvent, degraded };
  }

  async decideApproval(
    tenantId: string,
    actorId: string,
    decision: McpApprovalDecision
  ): Promise<McpToolInvocationRecord> {
    const existing = await this.repo.findById(tenantId, decision.invocationId);
    if (!existing) {
      throw new McpPolicyError(404, "INVOCATION_NOT_FOUND", "MCP invocation not found for tenant");
    }
    if (existing.status !== "pending_approval") {
      throw new McpPolicyError(
        409,
        "INVALID_HITL_TRANSITION",
        `Cannot decide invocation in status '${existing.status}'`
      );
    }

    const nextStatus = decision.decision === "approved" ? "executed" : "rejected";
    const outputPayloadJson =
      nextStatus === "executed"
        ? JSON.stringify({ ok: true, toolName: existing.toolName, approvedBy: actorId, executed: true })
        : JSON.stringify({ ok: false, rejectedBy: actorId });

    const updated = await this.repo.updateStatus(tenantId, existing.id, {
      status: nextStatus,
      approvedBy: actorId,
      outputPayloadJson,
    });
    if (!updated) {
      throw new McpPolicyError(404, "INVOCATION_NOT_FOUND", "MCP invocation disappeared during update");
    }
    return updated;
  }

  async listInvocations(
    tenantId: string,
    status?: string
  ): Promise<{ degraded: boolean; records: McpToolInvocationRecord[] }> {
    const records = await this.repo.list(tenantId, status, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getInvocationById(tenantId: string, id: string): Promise<McpToolInvocationRecord | null> {
    return this.repo.findById(tenantId, id);
  }

  async deleteInvocation(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
