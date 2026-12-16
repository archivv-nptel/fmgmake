/**
 * R22-F10: R38 Unified AI Router & DLP Guardrails — Orchestration Service
 * Part of #7 (R22-F10)
 *
 * Ownership: THIN-ADAPTER | Owner: R38 | Reuse: R22-E004 | Contract: contracts.ai.router.openai.v1
 */
import { z } from "zod";
import {
  type IRoutingTraceRepository,
  InMemoryRoutingTraceRepository,
  R38ThinAdapter,
  type TR38AdapterOptions,
  type TRebacStatus,
  applyDlpGuardrails,
} from "./r38_unified_ai_router_dlp_guardrails_adapter";
import {
  CandidateModelSchema,
  ChatMessageSchema,
  CloudEventEnvelopeSchema,
  DEFAULT_CANDIDATE_MODELS,
  DlpReportSchema,
  IdempotencyConflictError,
  OPENMLS_ALLOWED_CIPHERSUITES,
  OPENMLS_ALLOWED_CIPHERSUITE_SET,
  OpenMlsDowngradeError,
  R22_F10_CLOUDEVENT_SOURCE,
  R22_F10_CLOUDEVENT_TYPE,
  R22_F10_CONTRACT_ID,
  R22_F10_ENTITY_NAME,
  R22_F10_FEATURE_ID,
  R22_F10_OWNER,
  R22_F10_OWNERSHIP_MODE,
  R22_F10_REUSE_ID,
  R22_F10_SLA_OVERHEAD_P99_MS,
  RouterDomainError,
  RouterRequestSchema,
  RoutingProfileSchema,
  RoutingTraceEntitySchema,
  type TCloudEventEnvelope,
  type TRouterRequest,
  type TRoutingTraceEntity,
  TenantForbiddenError,
  TenantUnauthorizedError,
  canonicalJsonStringify,
  sha256Hex,
} from "./r38_unified_ai_router_dlp_guardrails_schema";

export const RouterExecutionResponseSchema = z.object({
  featureId: z.literal(R22_F10_FEATURE_ID),
  contractId: z.literal(R22_F10_CONTRACT_ID),
  owner: z.literal(R22_F10_OWNER),
  ownershipMode: z.literal(R22_F10_OWNERSHIP_MODE),
  reuseId: z.literal(R22_F10_REUSE_ID),
  tenantId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  idempotentReplay: z.boolean(),
  openMlsCiphersuite: z.string().min(1),
  rebacStatus: z.enum(["allowed", "degraded_fallback"]),
  executionMode: z.enum(["upstream_r38", "local_pareto", "local_fallback"]),
  fallbackReason: z.string().optional(),
  routingProfile: RoutingProfileSchema,
  selectedModel: CandidateModelSchema,
  paretoFrontier: z.array(CandidateModelSchema),
  eligibleCount: z.number().int().nonnegative(),
  dominatedCount: z.number().int().nonnegative(),
  sanitizedPrompt: z.string().optional(),
  sanitizedContext: z.string().optional(),
  sanitizedMessages: z.array(ChatMessageSchema).optional(),
  dlpReport: DlpReportSchema,
  routerOverheadMs: z.number().nonnegative(),
  slaOverheadBudgetMs: z.literal(R22_F10_SLA_OVERHEAD_P99_MS),
  trace: RoutingTraceEntitySchema,
  cloudEvent: CloudEventEnvelopeSchema,
});
export type TRouterExecutionResponse = z.infer<typeof RouterExecutionResponseSchema>;

export interface TExecutionContext {
  tenantId?: string | null;
  idempotencyKey?: string | null;
  openMlsCiphersuite?: string | null;
  nowMs?: number;
}

export interface TTenantTracesResult {
  entity: typeof R22_F10_ENTITY_NAME;
  tenantId: string;
  count: number;
  traces: TRoutingTraceEntity[];
}

export interface TR38ServiceOptions {
  adapter?: R38ThinAdapter;
  adapterOptions?: TR38AdapterOptions;
  repository?: IRoutingTraceRepository;
}

const requireTenantId = (tenantId: string | null | undefined): string => {
  const trimmed = tenantId?.trim();
  if (!trimmed) {
    throw new TenantUnauthorizedError();
  }
  return trimmed;
};

const enforceOpenMlsAllowlist = (
  headerSuite: string | null | undefined,
  bodySuite: string | undefined
): string => {
  const candidate = headerSuite?.trim() || bodySuite?.trim();
  if (!candidate) {
    return OPENMLS_ALLOWED_CIPHERSUITES[0];
  }
  if (!OPENMLS_ALLOWED_CIPHERSUITE_SET.has(candidate)) {
    throw new OpenMlsDowngradeError(candidate);
  }
  return candidate;
};

const parseRequestOrThrow = (rawBody: unknown): TRouterRequest => {
  const parsed = RouterRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new RouterDomainError("INVALID_REQUEST", "Request validation failed", 400, {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
};

export class R38UnifiedAiRouterService {
  private readonly adapter: R38ThinAdapter;
  private readonly repository: IRoutingTraceRepository;

  public constructor(options: TR38ServiceOptions = {}) {
    this.adapter = options.adapter ?? new R38ThinAdapter(options.adapterOptions);
    this.repository = options.repository ?? new InMemoryRoutingTraceRepository();
  }

  public async executeRouting(
    context: TExecutionContext,
    rawBody: unknown
  ): Promise<TRouterExecutionResponse> {
    const tenantId = requireTenantId(context.tenantId);
    const request = parseRequestOrThrow(rawBody);

    if (request.tenantId !== undefined && request.tenantId !== tenantId) {
      throw new TenantForbiddenError();
    }

    const openMlsCiphersuite = enforceOpenMlsAllowlist(
      context.openMlsCiphersuite,
      request.openMlsCiphersuite
    );

    const rebacStatus: TRebacStatus = await this.adapter.verifyRebacPermission({
      tenantId,
      subjectId: request.subjectId,
      permission: "ai_router:route",
      resource: "ai_router:r38",
    });

    const payloadHash = sha256Hex(canonicalJsonStringify({ tenantId, request }));
    const idempotencyKey = context.idempotencyKey?.trim() || `auto-${payloadHash.slice(0, 24)}`;

    const cached = this.checkIdempotencyCache(tenantId, idempotencyKey, payloadHash);
    if (cached) {
      return cached;
    }

    const startedAt = performance.now();
    const dlpResult = applyDlpGuardrails(request);
    const candidates = request.candidates ?? DEFAULT_CANDIDATE_MODELS;
    const resolution = await this.adapter.resolveRoute({
      tenantId,
      routingProfile: request.routingProfile,
      candidates,
      constraints: request.constraints,
    });
    const routerOverheadMs = Math.max(0, Number((performance.now() - startedAt).toFixed(3)));

    const nowMs = context.nowMs ?? Date.now();
    const traceId = `r22f10-${sha256Hex(`${tenantId}:${idempotencyKey}:${String(nowMs)}`).slice(0, 16)}`;

    const tracePayloadObj = {
      featureId: R22_F10_FEATURE_ID,
      contractId: R22_F10_CONTRACT_ID,
      selectedModelId: resolution.decision.selected.modelId,
      selectedProvider: resolution.decision.selected.provider,
      routingProfile: request.routingProfile,
      executionMode: resolution.executionMode,
      fallbackReason: resolution.fallbackReason,
      paretoFrontierIds: resolution.decision.paretoFrontier.map((m) => m.modelId),
      dlpReport: dlpResult.report,
      rebacStatus,
      openMlsCiphersuite,
      routerOverheadMs,
    };
    const payloadJson = canonicalJsonStringify(tracePayloadObj);
    const auditChecksum = sha256Hex(payloadJson);

    const trace: TRoutingTraceEntity = {
      id: traceId,
      tenant_id: tenantId,
      idempotency_key: idempotencyKey,
      status: resolution.executionMode === "local_fallback" ? "FALLBACK_LOCAL" : "COMPLETED",
      payload_json: payloadJson,
      audit_checksum: auditChecksum,
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
    };

    const cloudEvent: TCloudEventEnvelope = {
      specversion: "1.0",
      id: `evt-${traceId}`,
      source: R22_F10_CLOUDEVENT_SOURCE,
      type: R22_F10_CLOUDEVENT_TYPE,
      time: new Date(nowMs).toISOString(),
      datacontenttype: "application/json",
      subject: `${R22_F10_ENTITY_NAME}/${traceId}`,
      data: {
        featureId: R22_F10_FEATURE_ID,
        contractId: R22_F10_CONTRACT_ID,
        tenantId,
        traceId,
        selectedModelId: resolution.decision.selected.modelId,
        selectedProvider: resolution.decision.selected.provider,
        routingProfile: request.routingProfile,
        executionMode: resolution.executionMode,
        paretoFrontierIds: resolution.decision.paretoFrontier.map((m) => m.modelId),
        dlpReport: dlpResult.report,
        routerOverheadMs,
        auditChecksum,
      },
    };

    const response: TRouterExecutionResponse = {
      featureId: R22_F10_FEATURE_ID,
      contractId: R22_F10_CONTRACT_ID,
      owner: R22_F10_OWNER,
      ownershipMode: R22_F10_OWNERSHIP_MODE,
      reuseId: R22_F10_REUSE_ID,
      tenantId,
      idempotencyKey,
      idempotentReplay: false,
      openMlsCiphersuite,
      rebacStatus,
      executionMode: resolution.executionMode,
      fallbackReason: resolution.fallbackReason,
      routingProfile: request.routingProfile,
      selectedModel: resolution.decision.selected,
      paretoFrontier: resolution.decision.paretoFrontier,
      eligibleCount: resolution.decision.eligibleCount,
      dominatedCount: resolution.decision.dominatedCount,
      sanitizedPrompt: dlpResult.sanitizedPrompt,
      sanitizedContext: dlpResult.sanitizedContext,
      sanitizedMessages: dlpResult.sanitizedMessages,
      dlpReport: dlpResult.report,
      routerOverheadMs,
      slaOverheadBudgetMs: R22_F10_SLA_OVERHEAD_P99_MS,
      trace,
      cloudEvent,
    };

    this.repository.saveTrace({
      payloadHash,
      trace,
      responseJson: JSON.stringify(response),
    });

    return response;
  }

  public listTenantTraces(
    headerTenantId: string | null | undefined,
    requestedTenantId?: string | null,
    limit?: number
  ): TTenantTracesResult {
    const tenantId = requireTenantId(headerTenantId);
    if (requestedTenantId && requestedTenantId.trim() !== tenantId) {
      throw new TenantForbiddenError();
    }
    const traces = this.repository.listByTenant(tenantId, limit);
    return {
      entity: R22_F10_ENTITY_NAME,
      tenantId,
      count: traces.length,
      traces,
    };
  }

  public clearTraces(): void {
    this.repository.clear();
  }

  private checkIdempotencyCache(
    tenantId: string,
    idempotencyKey: string,
    payloadHash: string
  ): TRouterExecutionResponse | undefined {
    const existing = this.repository.findByIdempotencyKey(tenantId, idempotencyKey);
    if (!existing) {
      return undefined;
    }
    if (existing.payloadHash !== payloadHash) {
      throw new IdempotencyConflictError(idempotencyKey);
    }
    const parsed = RouterExecutionResponseSchema.safeParse(JSON.parse(existing.responseJson));
    if (!parsed.success) {
      return undefined;
    }
    return { ...parsed.data, idempotentReplay: true };
  }
}

let defaultServiceInstance = new R38UnifiedAiRouterService();

export const getDefaultR38RouterService = (): R38UnifiedAiRouterService => defaultServiceInstance;

export const setDefaultR38RouterService = (service: R38UnifiedAiRouterService): void => {
  defaultServiceInstance = service;
};

export const resetDefaultR38RouterService = (): void => {
  defaultServiceInstance = new R38UnifiedAiRouterService();
};
