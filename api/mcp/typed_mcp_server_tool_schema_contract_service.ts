import {
  type CapabilityTokenStore,
  type CloudEventPublisher,
  type McpGatewayAdapterBundle,
  type McpGatewayExecutor,
  McpGatewayUnavailableError,
  type McpInvocationRepository,
  type McpToolRegistry,
  createDefaultMcpGatewayAdapterBundle,
} from "./typed_mcp_server_tool_schema_contract_adapter";
import {
  type CapabilityDenialReason,
  type CloudEventEnvelope,
  type HitlAuditEntry,
  type HitlInvocationStatus,
  type HitlTransitionRequest,
  type McpActorContext,
  type McpCloudEventAction,
  type McpGatewayErrorCode,
  type McpInvokeRequest,
  type McpToolDefinition,
  type McpToolInvocationRecord,
  R22_F12_CLOUDEVENT_TYPE,
  R22_F12_CONTRACT_ID,
  R22_F12_CONTRACT_NAME,
  R22_F12_FEATURE_ID,
  R22_F12_POLICY_SLA_MS,
  R22_F12_STORAGE_MODEL,
  validateToolArguments,
} from "./typed_mcp_server_tool_schema_contract_schema";

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;
const CLOUDEVENT_SOURCE = "/meridian/r22/fmgmake/typed-mcp-server-tool-schema-contract";

export interface McpServiceSuccess<TData> {
  readonly ok: true;
  readonly httpStatus: 200 | 202;
  readonly data: TData;
}

export interface McpServiceFailure {
  readonly ok: false;
  readonly httpStatus: 400 | 401 | 403 | 404 | 409 | 503;
  readonly code: McpGatewayErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type McpServiceResult<TData> = McpServiceSuccess<TData> | McpServiceFailure;

export interface InvokeToolResponseData {
  readonly invocation: McpToolInvocationRecord;
  readonly policyOverheadMs: number;
  readonly slaBudgetMs: typeof R22_F12_POLICY_SLA_MS;
  readonly slaBreached: boolean;
  readonly degradedFallback: boolean;
}

export interface HitlTransitionResponseData {
  readonly invocation: McpToolInvocationRecord;
  readonly idempotent: boolean;
  readonly degradedFallback: boolean;
}

export interface ContractDiscoveryData {
  readonly featureId: typeof R22_F12_FEATURE_ID;
  readonly contractId: typeof R22_F12_CONTRACT_ID;
  readonly contractName: typeof R22_F12_CONTRACT_NAME;
  readonly cloudEventType: typeof R22_F12_CLOUDEVENT_TYPE;
  readonly storageModel: typeof R22_F12_STORAGE_MODEL;
  readonly slaBudgetMs: typeof R22_F12_POLICY_SLA_MS;
  readonly backendAvailable: boolean;
  readonly tools: readonly McpToolDefinition[];
}

export interface McpServiceOptions {
  readonly adapters?: McpGatewayAdapterBundle;
  readonly nowMs?: () => number;
  readonly measureMs?: () => number;
}

function roundMs(value: number): number {
  return Math.round(Math.max(0, value) * 1000) / 1000;
}

function formatDenialMessage(reason: CapabilityDenialReason): string {
  switch (reason) {
    case "TOKEN_MISSING":
      return "R22 capability token is required.";
    case "TOKEN_NOT_FOUND":
      return "R22 capability token was not recognized.";
    case "TOKEN_REVOKED":
      return "R22 capability token has been revoked.";
    case "TOKEN_EXPIRED":
      return "R22 capability token has expired.";
    case "TENANT_MISMATCH":
      return "R22 capability token is bound to a different tenant.";
    case "SCOPE_DENIED":
      return "R22 capability token lacks the required tool scope.";
    default:
      return "R22 capability token check failed.";
  }
}

export class TypedMcpServerToolSchemaContractService {
  public readonly registry: McpToolRegistry;
  public readonly tokenStore: CapabilityTokenStore;
  public readonly repository: McpInvocationRepository;
  public readonly executor: McpGatewayExecutor;
  public readonly eventPublisher: CloudEventPublisher;

  private readonly nowMs: () => number;
  private readonly measureMs: () => number;
  private sequenceCounter = 0;

  public constructor(options: McpServiceOptions = {}) {
    const adapters = options.adapters ?? createDefaultMcpGatewayAdapterBundle();
    this.registry = adapters.registry;
    this.tokenStore = adapters.tokenStore;
    this.repository = adapters.repository;
    this.executor = adapters.executor;
    this.eventPublisher = adapters.eventPublisher;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.measureMs = options.measureMs ?? (() => performance.now());
  }

  private nextId(prefix: string): string {
    this.sequenceCounter += 1;
    return `${prefix}_${this.nowMs()}_${this.sequenceCounter}`;
  }

  private emitCloudEvent(params: {
    readonly action: McpCloudEventAction;
    readonly tenantId: string;
    readonly actorId: string;
    readonly toolName: string;
    readonly policyOverheadMs: number;
    readonly degradedFallback: boolean;
    readonly invocationId?: string;
    readonly status?: HitlInvocationStatus;
    readonly reason?: string;
  }): void {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: this.nextId("ce_r22_f12"),
      source: CLOUDEVENT_SOURCE,
      type: R22_F12_CLOUDEVENT_TYPE,
      time: new Date(this.nowMs()).toISOString(),
      datacontenttype: "application/json",
      subject: params.invocationId ?? `${params.tenantId}/${params.toolName}`,
      data: {
        featureId: R22_F12_FEATURE_ID,
        contractId: R22_F12_CONTRACT_ID,
        contractName: R22_F12_CONTRACT_NAME,
        storageModel: R22_F12_STORAGE_MODEL,
        action: params.action,
        tenantId: params.tenantId,
        actorId: params.actorId,
        invocationId: params.invocationId,
        toolName: params.toolName,
        status: params.status,
        policyOverheadMs: params.policyOverheadMs,
        degradedFallback: params.degradedFallback,
        reason: params.reason,
      },
    };
    this.eventPublisher.publish(event);
  }

  public getContractDiscovery(): ContractDiscoveryData {
    return {
      featureId: R22_F12_FEATURE_ID,
      contractId: R22_F12_CONTRACT_ID,
      contractName: R22_F12_CONTRACT_NAME,
      cloudEventType: R22_F12_CLOUDEVENT_TYPE,
      storageModel: R22_F12_STORAGE_MODEL,
      slaBudgetMs: R22_F12_POLICY_SLA_MS,
      backendAvailable: this.executor.isAvailable(),
      tools: this.registry.listTools(),
    };
  }

  public getInvocation(
    invocationId: string,
    actor: McpActorContext
  ): McpServiceResult<McpToolInvocationRecord> {
    const record = this.repository.getById(invocationId);
    if (!record) {
      return {
        ok: false,
        httpStatus: 404,
        code: "INVOCATION_NOT_FOUND",
        message: `Invocation "${invocationId}" was not found.`,
      };
    }

    if (record.tenantId !== actor.tenantId) {
      return {
        ok: false,
        httpStatus: 403,
        code: "FORBIDDEN_TENANT_ISOLATION",
        message: "Cross-tenant invocation access denied by ReBAC isolation policy.",
      };
    }

    return { ok: true, httpStatus: 200, data: record };
  }

  public listInvocations(
    requestedTenantId: string,
    actor: McpActorContext
  ): McpServiceResult<readonly McpToolInvocationRecord[]> {
    if (requestedTenantId !== actor.tenantId) {
      return {
        ok: false,
        httpStatus: 403,
        code: "FORBIDDEN_TENANT_ISOLATION",
        message: "Cross-tenant invocation listing denied by ReBAC isolation policy.",
      };
    }

    return {
      ok: true,
      httpStatus: 200,
      data: this.repository.listByTenant(actor.tenantId),
    };
  }

  public async invokeTool(
    request: McpInvokeRequest,
    actor: McpActorContext
  ): Promise<McpServiceResult<InvokeToolResponseData>> {
    const policyStart = this.measureMs();

    // [SES-1] Strict ReBAC tenant isolation
    if (request.tenantId !== actor.tenantId) {
      const overhead = roundMs(this.measureMs() - policyStart);
      this.emitCloudEvent({
        action: "invocation.denied",
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        toolName: request.toolName,
        policyOverheadMs: overhead,
        degradedFallback: false,
        reason: "FORBIDDEN_TENANT_ISOLATION",
      });
      return {
        ok: false,
        httpStatus: 403,
        code: "FORBIDDEN_TENANT_ISOLATION",
        message: "Cross-tenant tool invocation denied by ReBAC isolation policy.",
      };
    }

    const tool = this.registry.getTool(request.toolName);
    if (!tool) {
      return {
        ok: false,
        httpStatus: 404,
        code: "TOOL_NOT_FOUND",
        message: `MCP tool "${request.toolName}" is not registered.`,
      };
    }

    // R22 capability token verification
    const now = this.nowMs();
    const tokenCheck = this.tokenStore.validateToken(
      actor.capabilityTokenId,
      actor.tenantId,
      tool.requiredScope,
      now
    );

    if (!tokenCheck.valid) {
      const reason = tokenCheck.reason ?? "TOKEN_MISSING";
      const overhead = roundMs(this.measureMs() - policyStart);
      this.emitCloudEvent({
        action: "invocation.denied",
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        toolName: tool.toolName,
        policyOverheadMs: overhead,
        degradedFallback: false,
        reason,
      });
      const httpStatus = reason === "TOKEN_MISSING" ? 401 : 403;
      const code = reason === "TENANT_MISMATCH" ? "FORBIDDEN_TENANT_ISOLATION" : "CAPABILITY_DENIED";
      return {
        ok: false,
        httpStatus,
        code,
        message: formatDenialMessage(reason),
        details: { reason, policyOverheadMs: overhead },
      };
    }

    // Strict JSON-Schema parameter validation
    const schemaCheck = validateToolArguments(tool.inputSchema, request.arguments);
    if (!schemaCheck.valid) {
      const overhead = roundMs(this.measureMs() - policyStart);
      this.emitCloudEvent({
        action: "invocation.denied",
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        toolName: tool.toolName,
        policyOverheadMs: overhead,
        degradedFallback: false,
        reason: "SCHEMA_VALIDATION_FAILED",
      });
      return {
        ok: false,
        httpStatus: 400,
        code: "SCHEMA_VALIDATION_FAILED",
        message: `Tool arguments failed strict JSON-Schema validation for "${tool.toolName}".`,
        details: {
          errors: schemaCheck.errors,
          policyOverheadMs: overhead,
        },
      };
    }

    const policyOverheadMs = roundMs(this.measureMs() - policyStart);
    const slaBreached = policyOverheadMs >= R22_F12_POLICY_SLA_MS;
    const nowIso = new Date(now).toISOString();
    const expiresAtIso = new Date(now + (request.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS)).toISOString();
    const invocationId = this.nextId("inv_f12");

    // HITL approval workflow when required by tool contract
    if (tool.requiresHitlApproval) {
      const pendingRecord: McpToolInvocationRecord = {
        invocationId,
        storageModel: R22_F12_STORAGE_MODEL,
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        toolName: tool.toolName,
        toolVersion: tool.version,
        arguments: request.arguments,
        status: "pending_approval",
        requiresHitlApproval: true,
        degradedFallback: false,
        policyOverheadMs,
        slaBudgetMs: R22_F12_POLICY_SLA_MS,
        slaBreached,
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: expiresAtIso,
        auditTrail: [
          {
            fromStatus: "created",
            toStatus: "pending_approval",
            actorId: actor.actorId,
            reason: "Tool contract requires human-in-the-loop approval.",
            timestamp: nowIso,
          },
        ],
      };

      this.repository.create(pendingRecord);
      this.emitCloudEvent({
        action: "invocation.pending_approval",
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        invocationId,
        toolName: tool.toolName,
        status: "pending_approval",
        policyOverheadMs,
        degradedFallback: false,
      });

      return {
        ok: true,
        httpStatus: 202,
        data: {
          invocation: pendingRecord,
          policyOverheadMs,
          slaBudgetMs: R22_F12_POLICY_SLA_MS,
          slaBreached,
          degradedFallback: false,
        },
      };
    }

    // Direct execution path with [SES-2] graceful fallback on gateway unavailability
    try {
      const execution = await this.executor.execute(tool, request.arguments, actor.tenantId, actor.actorId);

      const executedRecord: McpToolInvocationRecord = {
        invocationId,
        storageModel: R22_F12_STORAGE_MODEL,
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        toolName: tool.toolName,
        toolVersion: tool.version,
        arguments: request.arguments,
        status: "executed",
        requiresHitlApproval: false,
        degradedFallback: false,
        policyOverheadMs,
        slaBudgetMs: R22_F12_POLICY_SLA_MS,
        slaBreached,
        createdAt: nowIso,
        updatedAt: execution.executedAt,
        expiresAt: expiresAtIso,
        result: execution.output,
        auditTrail: [
          {
            fromStatus: "created",
            toStatus: "executed",
            actorId: actor.actorId,
            reason: "Executed directly via MCP gateway.",
            timestamp: execution.executedAt,
          },
        ],
      };

      this.repository.create(executedRecord);
      this.emitCloudEvent({
        action: "invocation.executed",
        tenantId: actor.tenantId,
        actorId: actor.actorId,
        invocationId,
        toolName: tool.toolName,
        status: "executed",
        policyOverheadMs,
        degradedFallback: false,
      });

      return {
        ok: true,
        httpStatus: 200,
        data: {
          invocation: executedRecord,
          policyOverheadMs,
          slaBudgetMs: R22_F12_POLICY_SLA_MS,
          slaBreached,
          degradedFallback: false,
        },
      };
    } catch (error: unknown) {
      if (error instanceof McpGatewayUnavailableError) {
        const fallbackMode = request.fallbackMode ?? "safe_deny";
        if (fallbackMode === "queue_approval") {
          const queuedRecord: McpToolInvocationRecord = {
            invocationId,
            storageModel: R22_F12_STORAGE_MODEL,
            tenantId: actor.tenantId,
            actorId: actor.actorId,
            toolName: tool.toolName,
            toolVersion: tool.version,
            arguments: request.arguments,
            status: "pending_approval",
            requiresHitlApproval: true,
            degradedFallback: true,
            policyOverheadMs,
            slaBudgetMs: R22_F12_POLICY_SLA_MS,
            slaBreached,
            createdAt: nowIso,
            updatedAt: nowIso,
            expiresAt: expiresAtIso,
            auditTrail: [
              {
                fromStatus: "created",
                toStatus: "pending_approval",
                actorId: actor.actorId,
                reason: "MCP gateway unavailable; queued for deferred HITL approval fallback.",
                timestamp: nowIso,
              },
            ],
          };

          this.repository.create(queuedRecord);
          this.emitCloudEvent({
            action: "invocation.degraded_fallback",
            tenantId: actor.tenantId,
            actorId: actor.actorId,
            invocationId,
            toolName: tool.toolName,
            status: "pending_approval",
            policyOverheadMs,
            degradedFallback: true,
            reason: "GATEWAY_UNAVAILABLE_QUEUED",
          });

          return {
            ok: true,
            httpStatus: 202,
            data: {
              invocation: queuedRecord,
              policyOverheadMs,
              slaBudgetMs: R22_F12_POLICY_SLA_MS,
              slaBreached,
              degradedFallback: true,
            },
          };
        }

        this.emitCloudEvent({
          action: "invocation.degraded_fallback",
          tenantId: actor.tenantId,
          actorId: actor.actorId,
          invocationId,
          toolName: tool.toolName,
          policyOverheadMs,
          degradedFallback: true,
          reason: "GATEWAY_UNAVAILABLE_SAFE_DENY",
        });

        return {
          ok: false,
          httpStatus: 503,
          code: "GATEWAY_UNAVAILABLE",
          message: "MCP gateway backend is unavailable; safe-deny fallback enforced.",
          details: {
            degradedFallback: true,
            fallbackMode: "safe_deny",
            policyOverheadMs,
          },
        };
      }

      throw error;
    }
  }

  public async transitionHitlApproval(
    request: HitlTransitionRequest,
    actor: McpActorContext
  ): Promise<McpServiceResult<HitlTransitionResponseData>> {
    const existing = this.repository.getById(request.invocationId);
    if (!existing) {
      return {
        ok: false,
        httpStatus: 404,
        code: "INVOCATION_NOT_FOUND",
        message: `Invocation "${request.invocationId}" was not found.`,
      };
    }

    // [SES-1] ReBAC tenant isolation
    if (existing.tenantId !== actor.tenantId) {
      return {
        ok: false,
        httpStatus: 403,
        code: "FORBIDDEN_TENANT_ISOLATION",
        message: "Cross-tenant HITL approval transition denied by ReBAC isolation policy.",
      };
    }

    const now = this.nowMs();
    const nowIso = new Date(now).toISOString();
    const expiresAtMs = Date.parse(existing.expiresAt);

    // Expire pending approvals past their TTL
    let current = existing;
    if (current.status === "pending_approval" && Number.isFinite(expiresAtMs) && now >= expiresAtMs) {
      const expireEntry: HitlAuditEntry = {
        fromStatus: "pending_approval",
        toStatus: "expired",
        actorId: "system:hitl-ttl",
        reason: "Approval window expired before decision.",
        timestamp: nowIso,
      };
      current = this.repository.update({
        ...current,
        status: "expired",
        updatedAt: nowIso,
        auditTrail: [...current.auditTrail, expireEntry],
      });
      this.emitCloudEvent({
        action: "invocation.expired",
        tenantId: current.tenantId,
        actorId: actor.actorId,
        invocationId: current.invocationId,
        toolName: current.toolName,
        status: "expired",
        policyOverheadMs: current.policyOverheadMs,
        degradedFallback: current.degradedFallback,
      });
    }

    // Idempotent transition check
    if (current.status === request.decision) {
      return {
        ok: true,
        httpStatus: 200,
        data: {
          invocation: current,
          idempotent: true,
          degradedFallback: current.degradedFallback,
        },
      };
    }

    if (request.decision === "approved" || request.decision === "rejected") {
      if (current.status !== "pending_approval") {
        return {
          ok: false,
          httpStatus: 409,
          code: "INVALID_STATE_TRANSITION",
          message: `Cannot transition invocation from "${current.status}" to "${request.decision}".`,
          details: { currentStatus: current.status, requestedStatus: request.decision },
        };
      }

      const auditEntry: HitlAuditEntry = {
        fromStatus: "pending_approval",
        toStatus: request.decision,
        actorId: actor.actorId,
        reason:
          request.reason ??
          (request.decision === "approved" ? "Approved by reviewer." : "Rejected by reviewer."),
        timestamp: nowIso,
      };

      const updated = this.repository.update({
        ...current,
        status: request.decision,
        updatedAt: nowIso,
        auditTrail: [...current.auditTrail, auditEntry],
      });

      this.emitCloudEvent({
        action: request.decision === "approved" ? "invocation.approved" : "invocation.rejected",
        tenantId: updated.tenantId,
        actorId: actor.actorId,
        invocationId: updated.invocationId,
        toolName: updated.toolName,
        status: updated.status,
        policyOverheadMs: updated.policyOverheadMs,
        degradedFallback: updated.degradedFallback,
        reason: auditEntry.reason,
      });

      if (request.decision === "approved" && request.autoExecute) {
        return this.executeApprovedInvocation(updated, actor, nowIso);
      }

      return {
        ok: true,
        httpStatus: 200,
        data: {
          invocation: updated,
          idempotent: false,
          degradedFallback: updated.degradedFallback,
        },
      };
    }

    // request.decision === "executed"
    if (current.status !== "approved") {
      return {
        ok: false,
        httpStatus: 409,
        code: "INVALID_STATE_TRANSITION",
        message: `Cannot execute invocation from status "${current.status}"; must be "approved".`,
        details: { currentStatus: current.status, requestedStatus: "executed" },
      };
    }

    return this.executeApprovedInvocation(current, actor, nowIso);
  }

  private async executeApprovedInvocation(
    record: McpToolInvocationRecord,
    actor: McpActorContext,
    nowIso: string
  ): Promise<McpServiceResult<HitlTransitionResponseData>> {
    const tool = this.registry.getTool(record.toolName);
    if (!tool) {
      return {
        ok: false,
        httpStatus: 404,
        code: "TOOL_NOT_FOUND",
        message: `MCP tool "${record.toolName}" is no longer registered.`,
      };
    }

    try {
      const execution = await this.executor.execute(tool, record.arguments, record.tenantId, actor.actorId);

      const execEntry: HitlAuditEntry = {
        fromStatus: "approved",
        toStatus: "executed",
        actorId: actor.actorId,
        reason: "Executed after HITL approval.",
        timestamp: execution.executedAt,
      };

      const executed = this.repository.update({
        ...record,
        status: "executed",
        degradedFallback: false,
        updatedAt: execution.executedAt,
        result: execution.output,
        auditTrail: [...record.auditTrail, execEntry],
      });

      this.emitCloudEvent({
        action: "invocation.executed",
        tenantId: executed.tenantId,
        actorId: actor.actorId,
        invocationId: executed.invocationId,
        toolName: executed.toolName,
        status: "executed",
        policyOverheadMs: executed.policyOverheadMs,
        degradedFallback: false,
      });

      return {
        ok: true,
        httpStatus: 200,
        data: {
          invocation: executed,
          idempotent: false,
          degradedFallback: false,
        },
      };
    } catch (error: unknown) {
      if (error instanceof McpGatewayUnavailableError) {
        const degraded = this.repository.update({
          ...record,
          degradedFallback: true,
          updatedAt: nowIso,
        });

        this.emitCloudEvent({
          action: "invocation.degraded_fallback",
          tenantId: degraded.tenantId,
          actorId: actor.actorId,
          invocationId: degraded.invocationId,
          toolName: degraded.toolName,
          status: degraded.status,
          policyOverheadMs: degraded.policyOverheadMs,
          degradedFallback: true,
          reason: "GATEWAY_UNAVAILABLE_ON_APPROVED_EXECUTE",
        });

        return {
          ok: false,
          httpStatus: 503,
          code: "GATEWAY_UNAVAILABLE",
          message: "MCP gateway backend is unavailable; approved invocation retained for retry.",
          details: {
            invocationId: degraded.invocationId,
            status: degraded.status,
            degradedFallback: true,
          },
        };
      }

      throw error;
    }
  }
}
