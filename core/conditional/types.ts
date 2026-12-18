import { z } from "zod";

export const FEATURE_ID = "R22-F05" as const;
export const CONTRACT_TIER = "OWN-19" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.conditional_branching_hidden_fields.v1" as const;
export const LATENCY_BUDGET_CACHED_MS = 12;
export const LATENCY_BUDGET_COLD_MS = 45;

export const PredicateOperatorSchema = z.enum(["eq", "neq", "gt", "lt", "contains", "in"]);

export type PredicateOperator = z.infer<typeof PredicateOperatorSchema>;

export const FieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

export type FieldValue = z.infer<typeof FieldValueSchema>;

export const BranchPredicateSchema = z.object({
  field: z.string().min(1),
  operator: PredicateOperatorSchema,
  value: FieldValueSchema,
});

export type BranchPredicate = z.infer<typeof BranchPredicateSchema>;

export const BranchEdgeSchema = z.object({
  id: z.string().min(1),
  fromNodeId: z.string().min(1),
  toNodeId: z.string().min(1),
  priority: z.number().int().nonnegative(),
  predicates: z.array(BranchPredicateSchema).min(1),
});

export type BranchEdge = z.infer<typeof BranchEdgeSchema>;

export const DagNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  order: z.number().int().nonnegative(),
  defaultNextNodeId: z.string().min(1).optional(),
});

export type DagNode = z.infer<typeof DagNodeSchema>;

export const HiddenFieldDefinitionSchema = z.object({
  key: z.string().min(1),
  defaultValue: z.string().optional(),
  requiredSignature: z.boolean(),
});

export type HiddenFieldDefinition = z.infer<typeof HiddenFieldDefinitionSchema>;

export const SignedHiddenFieldInputSchema = z.object({
  key: z.string().min(1),
  value: z.string(),
  signature: z.string().min(1),
});

export type SignedHiddenFieldInput = z.infer<typeof SignedHiddenFieldInputSchema>;

export const BranchingDagDefinitionSchema = z.object({
  dagId: z.string().min(1),
  tenantId: z.string().min(1),
  version: z.string().min(1),
  entryNodeId: z.string().min(1),
  nodes: z.array(DagNodeSchema).min(1),
  edges: z.array(BranchEdgeSchema),
  hiddenFields: z.array(HiddenFieldDefinitionSchema),
});

export type BranchingDagDefinition = z.infer<typeof BranchingDagDefinitionSchema>;

export const EvaluateBranchInputSchema = z.object({
  dagId: z.string().min(1),
  currentNodeId: z.string().min(1),
  answers: z.record(z.string(), FieldValueSchema),
  hiddenFields: z.array(SignedHiddenFieldInputSchema),
});

export type EvaluateBranchInput = z.infer<typeof EvaluateBranchInputSchema>;

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
}

export interface RegisteredDagRecord {
  readonly definition: BranchingDagDefinition;
  readonly policyDigest: string;
  readonly registeredAt: string;
  readonly registeredBy: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: TData;
}

export interface RegisterDagEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly action: "register_dag";
  readonly dagId: string;
  readonly tenantId: string;
  readonly policyDigest: string;
}

export interface EvaluateBranchEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly action: "evaluate_branch";
  readonly dagId: string;
  readonly tenantId: string;
  readonly nextNodeId: string | null;
  readonly degradedMode: boolean;
  readonly policyDigest: string;
}

export interface DegradedModeEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly action: "set_degraded_mode";
  readonly tenantId: string;
  readonly degradedMode: boolean;
}

export interface DeleteDagEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly action: "delete_dag";
  readonly dagId: string;
  readonly tenantId: string;
}

export interface RegisterDagResult {
  readonly record: RegisteredDagRecord;
  readonly deduplicated: boolean;
  readonly cloudEvent: CloudEventEnvelope<RegisterDagEventData>;
}

export interface EvaluateBranchResult {
  readonly dagId: string;
  readonly tenantId: string;
  readonly currentNodeId: string;
  readonly nextNodeId: string | null;
  readonly matchedEdgeId: string | null;
  readonly resolvedHiddenFields: Readonly<Record<string, string>>;
  readonly degradedMode: boolean;
  readonly cacheHit: boolean;
  readonly latencyMs: number;
  readonly policyDigest: string;
  readonly idempotencyKey: string;
  readonly deduplicated: boolean;
  readonly cloudEvent: CloudEventEnvelope<EvaluateBranchEventData>;
}

export interface SetDegradedModeResult {
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly deduplicated: boolean;
  readonly cloudEvent: CloudEventEnvelope<DegradedModeEventData>;
}

export interface DeleteDagResult {
  readonly dagId: string;
  readonly tenantId: string;
  readonly deleted: boolean;
  readonly cloudEvent: CloudEventEnvelope<DeleteDagEventData>;
}

export interface LatencyTelemetry {
  readonly sampleCount: number;
  readonly cachedSampleCount: number;
  readonly coldSampleCount: number;
  readonly cachedP99Ms: number;
  readonly coldP99Ms: number;
  readonly cachedBudgetMs: number;
  readonly coldBudgetMs: number;
  readonly withinSlo: boolean;
}

export interface ListDagsResult {
  readonly featureId: typeof FEATURE_ID;
  readonly contractTier: typeof CONTRACT_TIER;
  readonly tenantId: string;
  readonly degradedMode: boolean;
  readonly dags: readonly RegisteredDagRecord[];
  readonly telemetry: LatencyTelemetry;
}

export type ConditionalServiceErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CYCLE_DETECTED"
  | "INVALID_DAG"
  | "INVALID_SIGNATURE"
  | "VALIDATION_ERROR";

export class ConditionalServiceError extends Error {
  public readonly code: ConditionalServiceErrorCode;
  public readonly statusCode: number;
  public readonly details: readonly string[];

  public constructor(
    code: ConditionalServiceErrorCode,
    statusCode: number,
    message: string,
    details: readonly string[] = []
  ) {
    super(message);
    this.name = "ConditionalServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
