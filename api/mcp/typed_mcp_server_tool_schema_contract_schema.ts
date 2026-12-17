export const R22_F12_FEATURE_ID = "R22-F12" as const;
export const R22_F12_CONTRACT_ID = "OWN-20" as const;
export const R22_F12_CONTRACT_NAME = "contracts.mcp.gateway.v1" as const;
export const R22_F12_CLOUDEVENT_TYPE = "com.meridian.r22.typed_mcp_server_tool_schema_contract.v1" as const;
export const R22_F12_STORAGE_MODEL = "fmgmake_mcp_tool_invocations_f12" as const;
export const R22_F12_POLICY_SLA_MS = 8 as const;

export type JsonSchemaPrimitiveType = "string" | "number" | "integer" | "boolean" | "object" | "array";

export interface JsonSchemaPropertyDefinition {
  readonly type: JsonSchemaPrimitiveType;
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly items?: JsonSchemaPropertyDefinition;
  readonly properties?: Readonly<Record<string, JsonSchemaPropertyDefinition>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface McpToolJsonSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, JsonSchemaPropertyDefinition>>;
  readonly required: readonly string[];
  readonly additionalProperties: boolean;
}

export interface McpToolDefinition {
  readonly toolName: string;
  readonly version: string;
  readonly description: string;
  readonly requiredScope: string;
  readonly requiresHitlApproval: boolean;
  readonly inputSchema: McpToolJsonSchema;
}

export interface SchemaValidationError {
  readonly path: string;
  readonly code:
    | "INVALID_TYPE"
    | "MISSING_REQUIRED"
    | "ADDITIONAL_PROPERTY"
    | "ENUM_MISMATCH"
    | "BELOW_MINIMUM"
    | "ABOVE_MAXIMUM"
    | "BELOW_MIN_LENGTH"
    | "ABOVE_MAX_LENGTH";
  readonly message: string;
}

export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly errors: readonly SchemaValidationError[];
}

export interface R22CapabilityToken {
  readonly tokenId: string;
  readonly tenantId: string;
  readonly subjectId: string;
  readonly scopes: readonly string[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revoked: boolean;
}

export type CapabilityDenialReason =
  | "TOKEN_MISSING"
  | "TOKEN_NOT_FOUND"
  | "TOKEN_REVOKED"
  | "TOKEN_EXPIRED"
  | "TENANT_MISMATCH"
  | "SCOPE_DENIED";

export interface CapabilityValidationResult {
  readonly valid: boolean;
  readonly reason?: CapabilityDenialReason;
  readonly token?: R22CapabilityToken;
}

export type HitlInvocationStatus = "pending_approval" | "approved" | "rejected" | "expired" | "executed";

export interface HitlAuditEntry {
  readonly fromStatus: HitlInvocationStatus | "created";
  readonly toStatus: HitlInvocationStatus;
  readonly actorId: string;
  readonly reason: string;
  readonly timestamp: string;
}

export interface McpToolInvocationRecord {
  readonly invocationId: string;
  readonly storageModel: typeof R22_F12_STORAGE_MODEL;
  readonly tenantId: string;
  readonly actorId: string;
  readonly toolName: string;
  readonly toolVersion: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly status: HitlInvocationStatus;
  readonly requiresHitlApproval: boolean;
  readonly degradedFallback: boolean;
  readonly policyOverheadMs: number;
  readonly slaBudgetMs: typeof R22_F12_POLICY_SLA_MS;
  readonly slaBreached: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
  readonly result?: Readonly<Record<string, unknown>>;
  readonly auditTrail: readonly HitlAuditEntry[];
}

export type McpCloudEventAction =
  | "invocation.pending_approval"
  | "invocation.approved"
  | "invocation.rejected"
  | "invocation.expired"
  | "invocation.executed"
  | "invocation.degraded_fallback"
  | "invocation.denied";

export interface McpCloudEventData {
  readonly featureId: typeof R22_F12_FEATURE_ID;
  readonly contractId: typeof R22_F12_CONTRACT_ID;
  readonly contractName: typeof R22_F12_CONTRACT_NAME;
  readonly storageModel: typeof R22_F12_STORAGE_MODEL;
  readonly action: McpCloudEventAction;
  readonly tenantId: string;
  readonly actorId: string;
  readonly invocationId?: string;
  readonly toolName: string;
  readonly status?: HitlInvocationStatus;
  readonly policyOverheadMs: number;
  readonly degradedFallback: boolean;
  readonly reason?: string;
}

export interface CloudEventEnvelope<TData = McpCloudEventData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof R22_F12_CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: TData;
}

export type McpGatewayErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN_TENANT_ISOLATION"
  | "CAPABILITY_DENIED"
  | "TOOL_NOT_FOUND"
  | "INVOCATION_NOT_FOUND"
  | "SCHEMA_VALIDATION_FAILED"
  | "INVALID_REQUEST"
  | "INVALID_STATE_TRANSITION"
  | "GATEWAY_UNAVAILABLE";

export interface McpActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly capabilityTokenId?: string;
  readonly roles?: readonly string[];
}

export type DegradedFallbackMode = "safe_deny" | "queue_approval";

export interface McpInvokeRequest {
  readonly tenantId: string;
  readonly toolName: string;
  readonly arguments: Record<string, unknown>;
  readonly approvalTtlMs?: number;
  readonly fallbackMode?: DegradedFallbackMode;
}

export interface HitlTransitionRequest {
  readonly invocationId: string;
  readonly decision: "approved" | "rejected" | "executed";
  readonly reason?: string;
  readonly autoExecute?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateValueAgainstDefinition(
  value: unknown,
  def: JsonSchemaPropertyDefinition,
  path: string,
  errors: SchemaValidationError[]
): void {
  if (def.type === "string") {
    if (typeof value !== "string") {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected string at "${path}".`,
      });
      return;
    }
    if (def.minLength !== undefined && value.length < def.minLength) {
      errors.push({
        path,
        code: "BELOW_MIN_LENGTH",
        message: `String length at "${path}" must be >= ${def.minLength}.`,
      });
    }
    if (def.maxLength !== undefined && value.length > def.maxLength) {
      errors.push({
        path,
        code: "ABOVE_MAX_LENGTH",
        message: `String length at "${path}" must be <= ${def.maxLength}.`,
      });
    }
  } else if (def.type === "number" || def.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected ${def.type} at "${path}".`,
      });
      return;
    }
    if (def.type === "integer" && !Number.isInteger(value)) {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected integer at "${path}".`,
      });
      return;
    }
    if (def.minimum !== undefined && value < def.minimum) {
      errors.push({
        path,
        code: "BELOW_MINIMUM",
        message: `Value at "${path}" must be >= ${def.minimum}.`,
      });
    }
    if (def.maximum !== undefined && value > def.maximum) {
      errors.push({
        path,
        code: "ABOVE_MAXIMUM",
        message: `Value at "${path}" must be <= ${def.maximum}.`,
      });
    }
  } else if (def.type === "boolean") {
    if (typeof value !== "boolean") {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected boolean at "${path}".`,
      });
      return;
    }
  } else if (def.type === "array") {
    if (!Array.isArray(value)) {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected array at "${path}".`,
      });
      return;
    }
    if (def.items) {
      for (let idx = 0; idx < value.length; idx += 1) {
        validateValueAgainstDefinition(value[idx], def.items, `${path}[${idx}]`, errors);
      }
    }
  } else if (def.type === "object") {
    if (!isPlainObject(value)) {
      errors.push({
        path,
        code: "INVALID_TYPE",
        message: `Expected object at "${path}".`,
      });
      return;
    }
    const nestedProperties = def.properties ?? {};
    const nestedRequired = def.required ?? [];
    const allowAdditional = def.additionalProperties ?? false;
    validateObjectFields(value, nestedProperties, nestedRequired, allowAdditional, path, errors);
  }

  if (def.enum !== undefined) {
    const matched = def.enum.some((allowed) => allowed === value);
    if (!matched) {
      errors.push({
        path,
        code: "ENUM_MISMATCH",
        message: `Value at "${path}" is not in allowed enum [${def.enum.join(", ")}].`,
      });
    }
  }
}

function validateObjectFields(
  obj: Record<string, unknown>,
  properties: Readonly<Record<string, JsonSchemaPropertyDefinition>>,
  required: readonly string[],
  additionalProperties: boolean,
  basePath: string,
  errors: SchemaValidationError[]
): void {
  const prefix = basePath === "$" ? "" : `${basePath}.`;

  for (const reqKey of required) {
    if (!(reqKey in obj) || obj[reqKey] === undefined) {
      errors.push({
        path: `${prefix}${reqKey}`,
        code: "MISSING_REQUIRED",
        message: `Missing required property "${prefix}${reqKey}".`,
      });
    }
  }

  for (const [key, val] of Object.entries(obj)) {
    const propPath = `${prefix}${key}`;
    const propDef = properties[key];
    if (!propDef) {
      if (!additionalProperties) {
        errors.push({
          path: propPath,
          code: "ADDITIONAL_PROPERTY",
          message: `Additional property "${propPath}" is not allowed.`,
        });
      }
      continue;
    }
    if (val !== undefined) {
      validateValueAgainstDefinition(val, propDef, propPath, errors);
    }
  }
}

export function validateToolArguments(schema: McpToolJsonSchema, args: unknown): SchemaValidationResult {
  const errors: SchemaValidationError[] = [];
  if (!isPlainObject(args)) {
    errors.push({
      path: "$",
      code: "INVALID_TYPE",
      message: "Tool arguments must be a JSON object.",
    });
    return { valid: false, errors };
  }

  validateObjectFields(args, schema.properties, schema.required, schema.additionalProperties, "$", errors);

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function parseInvokeRequestPayload(
  payload: unknown,
  fallbackTenantId?: string
): { readonly ok: true; readonly data: McpInvokeRequest } | { readonly ok: false; readonly error: string } {
  if (!isPlainObject(payload)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const rawTenantId =
    typeof payload["tenantId"] === "string" && payload["tenantId"].trim().length > 0
      ? payload["tenantId"].trim()
      : fallbackTenantId;

  if (!rawTenantId) {
    return { ok: false, error: "Field 'tenantId' is required." };
  }

  const toolName = payload["toolName"];
  if (typeof toolName !== "string" || toolName.trim().length === 0) {
    return { ok: false, error: "Field 'toolName' must be a non-empty string." };
  }

  const args = payload["arguments"];
  if (!isPlainObject(args)) {
    return { ok: false, error: "Field 'arguments' must be a JSON object." };
  }

  const rawTtl = payload["approvalTtlMs"];
  let approvalTtlMs: number | undefined;
  if (rawTtl !== undefined) {
    if (typeof rawTtl !== "number" || !Number.isFinite(rawTtl) || rawTtl <= 0) {
      return { ok: false, error: "Field 'approvalTtlMs' must be a positive number." };
    }
    approvalTtlMs = rawTtl;
  }

  const rawFallback = payload["fallbackMode"];
  let fallbackMode: DegradedFallbackMode | undefined;
  if (rawFallback !== undefined) {
    if (rawFallback !== "safe_deny" && rawFallback !== "queue_approval") {
      return {
        ok: false,
        error: "Field 'fallbackMode' must be 'safe_deny' or 'queue_approval'.",
      };
    }
    fallbackMode = rawFallback;
  }

  return {
    ok: true,
    data: {
      tenantId: rawTenantId,
      toolName: toolName.trim(),
      arguments: args,
      approvalTtlMs,
      fallbackMode,
    },
  };
}

export function parseHitlTransitionPayload(
  payload: unknown,
  decisionOverride?: "approved" | "rejected" | "executed"
):
  | { readonly ok: true; readonly data: HitlTransitionRequest }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainObject(payload)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const invocationId = payload["invocationId"];
  if (typeof invocationId !== "string" || invocationId.trim().length === 0) {
    return { ok: false, error: "Field 'invocationId' must be a non-empty string." };
  }

  const decision = decisionOverride ?? payload["decision"];
  if (decision !== "approved" && decision !== "rejected" && decision !== "executed") {
    return {
      ok: false,
      error: "Field 'decision' must be 'approved', 'rejected', or 'executed'.",
    };
  }

  const rawReason = payload["reason"];
  if (rawReason !== undefined && typeof rawReason !== "string") {
    return { ok: false, error: "Field 'reason' must be a string when provided." };
  }

  const rawAutoExecute = payload["autoExecute"];
  if (rawAutoExecute !== undefined && typeof rawAutoExecute !== "boolean") {
    return { ok: false, error: "Field 'autoExecute' must be a boolean when provided." };
  }

  return {
    ok: true,
    data: {
      invocationId: invocationId.trim(),
      decision,
      reason: rawReason,
      autoExecute: rawAutoExecute,
    },
  };
}
