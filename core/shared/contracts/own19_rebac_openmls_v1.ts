export const OWN19_OWNER = "R22" as const;
export const OWN19_CONTRACT_ID = "OWN-19" as const;
export const OWN19_FROZEN_MILESTONE = "Q1-27" as const;
export const OWN19_REBAC_GRPC_CONTRACT = "contracts.auth.rebac.grpc.v1" as const;
export const OWN19_OPENMLS_CONTRACT = "contracts.e2ee.openmls.v1" as const;
export const OWN19_CLOUDEVENT_TYPE = "com.meridian.r22.shared_authzed_spicedb_rebac_service.v1" as const;
export const OWN19_CLOUDEVENT_SPECVERSION = "1.0" as const;
export const OWN19_API_PATH = "/api/v2/fmgmake/shared-authzed-spicedb-rebac-service" as const;
export const OWN19_PROVIDER_UNAVAILABLE_CODE = "OWN19_PROVIDER_UNAVAILABLE" as const;

export const SES2_TIMEOUTS_MS = {
  connect: 1500,
  sync: 5000,
  mediaPdf: 30000,
} as const;

export const SES2_RETRY_MAX_ATTEMPTS = 3 as const;

export const SES2_CIRCUIT_BREAKER = {
  failureThreshold: 5,
  windowMs: 30_000,
  healthProbeIntervalMs: 15_000,
} as const;

export const SES1_READ_CACHE_TTL_MS = 60_000 as const;
export const SES3_OTEL_RING_BUFFER_CAPACITY = 1000 as const;

export const OWN19_POLICY_DAG_LIMITS = {
  maxNodes: 256,
  maxEdges: 1024,
  maxDepth: 32,
} as const;

// ---------------------------------------------------------------------------
// contracts.auth.rebac.grpc.v1
// ---------------------------------------------------------------------------

export interface Own19ObjectRef {
  objectType: string;
  objectId: string;
}

export interface Own19SubjectRef {
  objectType: string;
  objectId: string;
  relation?: string;
}

export type Own19ConsistencyMode =
  | "minimize_latency"
  | "at_least_as_fresh"
  | "at_exact_snapshot"
  | "fully_consistent";

export interface Own19ZedToken {
  token: string;
  issuedAt?: string;
}

export interface Own19RelationshipTuple {
  resource: Own19ObjectRef;
  relation: string;
  subject: Own19SubjectRef;
}

export interface Own19RelationshipMutation {
  operation: "touch" | "delete";
  relationship: Own19RelationshipTuple;
}

export interface Own19PermissionCheckPayload {
  resource: Own19ObjectRef;
  permission: string;
  subject: Own19SubjectRef;
  consistency?: Own19ConsistencyMode;
  zedToken?: string;
}

export interface Own19WriteRelationshipsPayload {
  updates: ReadonlyArray<Own19RelationshipMutation>;
}

export type Own19Permissionship = "no_permission" | "has_permission" | "conditional_permission";

export interface Own19PermissionCheckResult {
  allowed: boolean;
  permissionship: Own19Permissionship;
  checkedAt: Own19ZedToken;
  cached?: boolean;
  degradedFallbackUsed?: boolean;
}

export interface Own19WriteRelationshipsResult {
  writtenAt: Own19ZedToken;
  appliedCount: number;
}

// ---------------------------------------------------------------------------
// Policy DAG compilation payload & result
// ---------------------------------------------------------------------------

export type Own19PolicyDagNodeKind =
  | "subject_set"
  | "permission_check"
  | "relation_union"
  | "relation_intersection"
  | "relation_exclusion"
  | "caveat_guard";

export interface Own19PolicyDagNode {
  id: string;
  kind: Own19PolicyDagNodeKind;
  expression: string;
  resourceType?: string;
  permission?: string;
  metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface Own19PolicyDagEdge {
  from: string;
  to: string;
  label?: string;
}

export interface Own19PolicyDagPayload {
  dagId: string;
  schemaVersion: string;
  nodes: ReadonlyArray<Own19PolicyDagNode>;
  edges: ReadonlyArray<Own19PolicyDagEdge>;
}

export interface Own19PolicyDagCompilationResult {
  dagId: string;
  compiled: boolean;
  topologicalOrder: ReadonlyArray<string>;
  nodeCount: number;
  edgeCount: number;
  checksumSha256: string;
}

// ---------------------------------------------------------------------------
// contracts.e2ee.openmls.v1
// ---------------------------------------------------------------------------

export type OpenMlsCipherSuite =
  | "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519"
  | "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448"
  | "MLS_256_DHKEMP384_AES256GCM_SHA384_P384";

export type OpenMlsSecurityMode = "e2ee_required" | "e2ee_mls_ratchet";

export interface OpenMlsRoomMetadata {
  roomId: string;
  tenantId: string;
  groupId: string;
  epoch: number;
  cipherSuite: OpenMlsCipherSuite;
  securityMode: OpenMlsSecurityMode;
  treeHashSha256: string;
  allowDowngrade: false;
  memberCount: number;
}

export interface OpenMlsValidationResult {
  valid: boolean;
  contract?: typeof OWN19_OPENMLS_CONTRACT;
  roomId: string;
  tenantId?: string;
  epoch: number;
  cipherSuite?: OpenMlsCipherSuite;
  securityMode?: OpenMlsSecurityMode;
  treeHashSha256?: string;
  downgradeAttempted: boolean;
  downgradeBlocked?: boolean;
  validatedAt?: string;
  reason?: string;
}

// ---------------------------------------------------------------------------
// fmgmake_core_f01_state_f01 state entity
// ---------------------------------------------------------------------------

export type FmgmakeCoreF01Status =
  | "PENDING"
  | "VALIDATED"
  | "COMPILED"
  | "EXECUTING"
  | "COMPLETED"
  | "DEGRADED_COMPLETED"
  | "FAILED";

export interface FmgmakeCoreF01StateRecord {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  status: FmgmakeCoreF01Status;
  payload_json: string;
  audit_checksum: string;
}

// ---------------------------------------------------------------------------
// CloudEvent envelope & [SES-2] Error envelope
// ---------------------------------------------------------------------------

export interface Own19CloudEvent<TData = Record<string, unknown>> {
  specversion: typeof OWN19_CLOUDEVENT_SPECVERSION;
  id: string;
  source: string;
  type: typeof OWN19_CLOUDEVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  tenantid: string;
  correlationid: string;
  auditchecksum: string;
  data: TData;
}

export interface Ses2ErrorEnvelope {
  code: string;
  retryable: boolean;
  degraded_fallback_used: boolean;
  correlation_id: string;
  message?: string;
  httpStatus?: number;
  timestamp?: string;
  details?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Service HTTP / SSE request & response contracts
// ---------------------------------------------------------------------------

export type Own19OperationKind =
  | "check_permission"
  | "write_relationships"
  | "compile_policy_dag"
  | "validate_e2ee_room"
  | "health_probe";

export interface Own19WireSubjectRef {
  object: Own19ObjectRef;
  optionalRelation?: string;
}

export interface Own19WireRelationshipMutation {
  operation: "create" | "touch" | "delete";
  resource: Own19ObjectRef;
  relation: string;
  subject: Own19WireSubjectRef;
  caveatName?: string;
  caveatContext?: Record<string, unknown>;
}

export interface Own19WireAstNode {
  id: string;
  kind: "definition" | "relation" | "permission" | "caveat" | "check";
  label: string;
  dependsOn: string[];
  attributes?: Record<string, unknown>;
}

export interface Own19CheckPermissionRequest {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id?: string;
  payload: {
    operation: "check_permission";
    resource: Own19ObjectRef;
    permission: string;
    subject: Own19WireSubjectRef;
    consistency?: Own19ConsistencyMode;
    zedToken?: string;
    openMls?: OpenMlsRoomMetadata;
  };
}

export interface Own19WriteRelationshipsRequest {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id?: string;
  payload: {
    operation: "write_relationships";
    updates: ReadonlyArray<Own19WireRelationshipMutation>;
    openMls?: OpenMlsRoomMetadata;
  };
}

export interface Own19CompilePolicyDagRequest {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id?: string;
  payload: {
    operation: "compile_policy_dag";
    dag: {
      nodes: ReadonlyArray<Own19WireAstNode>;
    };
  };
}

export interface Own19ValidateOpenMlsRoomRequest {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id?: string;
  payload: {
    operation: "validate_e2ee_room";
    room: OpenMlsRoomMetadata;
  };
}

export interface Own19HealthProbeRequest {
  schemaVersion: "v1";
  tenant_id: string;
  correlation_id?: string;
  payload: {
    operation: "health_probe";
  };
}

export type Own19ExecuteRequest =
  | Own19CheckPermissionRequest
  | Own19WriteRelationshipsRequest
  | Own19CompilePolicyDagRequest
  | Own19ValidateOpenMlsRoomRequest
  | Own19HealthProbeRequest;

export interface Own19ExecuteResponse<TResult = Record<string, unknown>> {
  ok: true;
  contract: typeof OWN19_CONTRACT_ID;
  status: FmgmakeCoreF01Status;
  state: FmgmakeCoreF01StateRecord;
  event: Own19CloudEvent<TResult>;
  result: TResult;
  degradedFallbackUsed: boolean;
  correlationId: string;
}

export interface Own19StateQueryResponse {
  state: FmgmakeCoreF01StateRecord;
  event?: Own19CloudEvent;
  correlationId: string;
}

export type Own19CircuitBreakerState = "closed" | "open" | "half_open";

export interface Own19HealthResponse {
  status: "healthy" | "degraded" | "unavailable";
  contract: typeof OWN19_CONTRACT_ID;
  owner: typeof OWN19_OWNER;
  milestone: typeof OWN19_FROZEN_MILESTONE;
  circuitBreakerState: Own19CircuitBreakerState;
  cacheTtlMs: number;
  otelRingBufferCapacity: number;
  checkedAt: string;
}

export interface Own19SseEvent<TData = unknown> {
  id?: string;
  event: string;
  data: TData;
  rawData: string;
  retry?: number;
}

// ---------------------------------------------------------------------------
// Typed Client SDK
// ---------------------------------------------------------------------------

export class Own19ClientError extends Error {
  public readonly status: number;
  public readonly envelope: Ses2ErrorEnvelope;

  constructor(status: number, envelope: Ses2ErrorEnvelope) {
    super(envelope.message ?? `OWN-19 request failed with status ${status} (${envelope.code})`);
    this.name = "Own19ClientError";
    this.status = status;
    this.envelope = envelope;
  }
}

export interface Own19ClientOptions {
  baseUrl: string;
  tenantId: string;
  authorization?: string;
  getAuthorization?: () => string | Promise<string>;
  apiPath?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  defaultHeaders?: Readonly<Record<string, string>>;
}

export interface Own19ExecuteCallOptions {
  idempotencyKey: string;
  tenantId?: string;
  authorization?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Readonly<Record<string, string>>;
}

export interface Own19ReadCallOptions {
  tenantId?: string;
  authorization?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Readonly<Record<string, string>>;
}

export interface Own19GetStateParams {
  id?: string;
  idempotencyKey?: string;
}

export interface Own19RebacClient {
  execute(request: Own19ExecuteRequest, callOptions: Own19ExecuteCallOptions): Promise<Own19ExecuteResponse>;
  executeStream(
    request: Own19ExecuteRequest,
    callOptions: Own19ExecuteCallOptions
  ): AsyncGenerator<Own19SseEvent, void, void>;
  getState(params: Own19GetStateParams, callOptions?: Own19ReadCallOptions): Promise<Own19StateQueryResponse>;
  getHealth(callOptions?: Own19ReadCallOptions): Promise<Own19HealthResponse>;
}

const VALID_F01_STATUSES: ReadonlySet<string> = new Set<FmgmakeCoreF01Status>([
  "PENDING",
  "VALIDATED",
  "COMPILED",
  "EXECUTING",
  "COMPLETED",
  "DEGRADED_COMPLETED",
  "FAILED",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFmgmakeCoreF01Status(value: unknown): value is FmgmakeCoreF01Status {
  return typeof value === "string" && VALID_F01_STATUSES.has(value);
}

function isFmgmakeCoreF01StateRecord(value: unknown): value is FmgmakeCoreF01StateRecord {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    typeof value.tenant_id === "string" &&
    typeof value.idempotency_key === "string" &&
    isFmgmakeCoreF01Status(value.status) &&
    typeof value.payload_json === "string" &&
    typeof value.audit_checksum === "string"
  );
}

function isOwn19CloudEvent(value: unknown): value is Own19CloudEvent {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.specversion === OWN19_CLOUDEVENT_SPECVERSION &&
    typeof value.id === "string" &&
    typeof value.source === "string" &&
    value.type === OWN19_CLOUDEVENT_TYPE &&
    typeof value.subject === "string" &&
    typeof value.time === "string" &&
    value.datacontenttype === "application/json" &&
    typeof value.tenantid === "string" &&
    typeof value.correlationid === "string" &&
    typeof value.auditchecksum === "string" &&
    isRecord(value.data)
  );
}

function isSes2ErrorEnvelope(value: unknown): value is Ses2ErrorEnvelope {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.code === "string" &&
    typeof value.retryable === "boolean" &&
    typeof value.degraded_fallback_used === "boolean" &&
    typeof value.correlation_id === "string"
  );
}

export function isOwn19ExecuteResponse(value: unknown): value is Own19ExecuteResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.ok === true &&
    value.contract === OWN19_CONTRACT_ID &&
    isFmgmakeCoreF01Status(value.status) &&
    isFmgmakeCoreF01StateRecord(value.state) &&
    isOwn19CloudEvent(value.event) &&
    isRecord(value.result) &&
    typeof value.degradedFallbackUsed === "boolean" &&
    typeof value.correlationId === "string"
  );
}

export function isOwn19StateQueryResponse(value: unknown): value is Own19StateQueryResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isFmgmakeCoreF01StateRecord(value.state) &&
    (value.event === undefined || isOwn19CloudEvent(value.event)) &&
    typeof value.correlationId === "string"
  );
}

export function isOwn19HealthResponse(value: unknown): value is Own19HealthResponse {
  if (!isRecord(value)) {
    return false;
  }
  return (
    (value.status === "healthy" || value.status === "degraded" || value.status === "unavailable") &&
    value.contract === OWN19_CONTRACT_ID &&
    value.owner === OWN19_OWNER &&
    value.milestone === OWN19_FROZEN_MILESTONE &&
    (value.circuitBreakerState === "closed" ||
      value.circuitBreakerState === "open" ||
      value.circuitBreakerState === "half_open") &&
    typeof value.cacheTtlMs === "number" &&
    typeof value.otelRingBufferCapacity === "number" &&
    typeof value.checkedAt === "string"
  );
}

function buildUrl(baseUrl: string, apiPath: string, query?: Record<string, string>): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const normalizedPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  const url = new URL(`${normalizedBase}${normalizedPath}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

function parseSseBlock(block: string): Own19SseEvent | null {
  const lines = block.split(/\r?\n/);
  let id: string | undefined;
  let event = "message";
  let retry: number | undefined;
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.length === 0 || line.startsWith(":")) {
      continue;
    }
    const separatorIndex = line.indexOf(":");
    const field = separatorIndex === -1 ? line : line.slice(0, separatorIndex);
    const rawValue = separatorIndex === -1 ? "" : line.slice(separatorIndex + 1);
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

    switch (field) {
      case "id":
        id = value;
        break;
      case "event":
        event = value;
        break;
      case "data":
        dataLines.push(value);
        break;
      case "retry": {
        const parsed = Number.parseInt(value, 10);
        if (!Number.isNaN(parsed)) {
          retry = parsed;
        }
        break;
      }
      default:
        break;
    }
  }

  if (dataLines.length === 0 && id === undefined && event === "message" && retry === undefined) {
    return null;
  }

  const rawData = dataLines.join("\n");
  let parsedData: unknown = rawData;
  if (rawData.length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawData);
      parsedData = parsed;
    } catch {
      parsedData = rawData;
    }
  }

  return {
    id,
    event,
    data: parsedData,
    rawData,
    retry,
  };
}

async function parseErrorEnvelope(response: Response): Promise<Ses2ErrorEnvelope> {
  const fallbackCorrelationId = response.headers.get("x-correlation-id") ?? "unknown";
  try {
    const body: unknown = await response.json();
    if (isSes2ErrorEnvelope(body)) {
      return body;
    }
    if (isRecord(body) && isSes2ErrorEnvelope(body.error)) {
      return body.error;
    }
  } catch {
    // Non-JSON error body; construct a compliant [SES-2] envelope.
  }

  return {
    code: response.status === 503 ? OWN19_PROVIDER_UNAVAILABLE_CODE : `OWN19_HTTP_${response.status}`,
    retryable: response.status === 429 || response.status >= 500,
    degraded_fallback_used: false,
    correlation_id: fallbackCorrelationId,
    message: response.statusText || `HTTP ${response.status}`,
  };
}

function createInvalidResponseError(response: Response, detail: string): Own19ClientError {
  return new Own19ClientError(response.status, {
    code: "OWN19_INVALID_RESPONSE",
    retryable: false,
    degraded_fallback_used: false,
    correlation_id: response.headers.get("x-correlation-id") ?? "unknown",
    message: detail,
  });
}

function createTimedSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`OWN-19 request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

export function createOwn19RebacClient(options: Own19ClientOptions): Own19RebacClient {
  const apiPath = options.apiPath ?? OWN19_API_PATH;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const defaultTimeoutMs = options.timeoutMs ?? SES2_TIMEOUTS_MS.sync;

  async function resolveHeaders(
    accept: string,
    callOptions?: {
      idempotencyKey?: string;
      tenantId?: string;
      authorization?: string;
      headers?: Readonly<Record<string, string>>;
    }
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Accept: accept,
      "X-Tenant-Id": callOptions?.tenantId ?? options.tenantId,
      ...options.defaultHeaders,
      ...callOptions?.headers,
    };

    if (callOptions?.idempotencyKey !== undefined) {
      headers["Idempotency-Key"] = callOptions.idempotencyKey;
    }

    const auth =
      callOptions?.authorization ??
      options.authorization ??
      (options.getAuthorization ? await options.getAuthorization() : undefined);

    if (auth) {
      headers.Authorization = auth;
    }

    return headers;
  }

  return {
    async execute(
      request: Own19ExecuteRequest,
      callOptions: Own19ExecuteCallOptions
    ): Promise<Own19ExecuteResponse> {
      const url = buildUrl(options.baseUrl, apiPath);
      const headers = await resolveHeaders("application/json", callOptions);
      headers["Content-Type"] = "application/json";

      const { signal, cleanup } = createTimedSignal(
        callOptions.timeoutMs ?? defaultTimeoutMs,
        callOptions.signal
      );

      try {
        const response = await fetchFn(url, {
          method: "POST",
          headers,
          body: JSON.stringify(request),
          signal,
        });

        if (!response.ok) {
          const envelope = await parseErrorEnvelope(response);
          throw new Own19ClientError(response.status, envelope);
        }

        const raw: unknown = await response.json();
        if (!isOwn19ExecuteResponse(raw)) {
          throw createInvalidResponseError(response, "Response did not match Own19ExecuteResponse");
        }
        return raw;
      } finally {
        cleanup();
      }
    },

    async *executeStream(
      request: Own19ExecuteRequest,
      callOptions: Own19ExecuteCallOptions
    ): AsyncGenerator<Own19SseEvent, void, void> {
      const url = buildUrl(options.baseUrl, apiPath);
      const headers = await resolveHeaders("text/event-stream", callOptions);
      headers["Content-Type"] = "application/json";

      const { signal, cleanup } = createTimedSignal(
        callOptions.timeoutMs ?? SES2_TIMEOUTS_MS.mediaPdf,
        callOptions.signal
      );

      try {
        const response = await fetchFn(url, {
          method: "POST",
          headers,
          body: JSON.stringify(request),
          signal,
        });

        if (!response.ok) {
          const envelope = await parseErrorEnvelope(response);
          throw new Own19ClientError(response.status, envelope);
        }

        if (!response.body) {
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            buffer += decoder.decode(value, { stream: true });

            let delimiterMatch = /\r?\n\r?\n/.exec(buffer);
            while (delimiterMatch !== null) {
              const block = buffer.slice(0, delimiterMatch.index);
              buffer = buffer.slice(delimiterMatch.index + delimiterMatch[0].length);
              const parsed = parseSseBlock(block);
              if (parsed !== null) {
                yield parsed;
              }
              delimiterMatch = /\r?\n\r?\n/.exec(buffer);
            }
          }

          buffer += decoder.decode();
          if (buffer.trim().length > 0) {
            const trailing = parseSseBlock(buffer);
            if (trailing !== null) {
              yield trailing;
            }
          }
        } finally {
          reader.releaseLock();
        }
      } finally {
        cleanup();
      }
    },

    async getState(
      params: Own19GetStateParams,
      callOptions?: Own19ReadCallOptions
    ): Promise<Own19StateQueryResponse> {
      const query: Record<string, string> = { mode: "state" };
      if (params.id) {
        query.id = params.id;
      }
      if (params.idempotencyKey) {
        query.idempotency_key = params.idempotencyKey;
      }

      const url = buildUrl(options.baseUrl, apiPath, query);
      const headers = await resolveHeaders("application/json", callOptions);
      const { signal, cleanup } = createTimedSignal(
        callOptions?.timeoutMs ?? defaultTimeoutMs,
        callOptions?.signal
      );

      try {
        const response = await fetchFn(url, {
          method: "GET",
          headers,
          signal,
        });

        if (!response.ok) {
          const envelope = await parseErrorEnvelope(response);
          throw new Own19ClientError(response.status, envelope);
        }

        const raw: unknown = await response.json();
        if (!isOwn19StateQueryResponse(raw)) {
          throw createInvalidResponseError(response, "Response did not match Own19StateQueryResponse");
        }
        return raw;
      } finally {
        cleanup();
      }
    },

    async getHealth(callOptions?: Own19ReadCallOptions): Promise<Own19HealthResponse> {
      const url = buildUrl(options.baseUrl, apiPath, { mode: "health" });
      const headers = await resolveHeaders("application/json", callOptions);
      const { signal, cleanup } = createTimedSignal(
        callOptions?.timeoutMs ?? SES2_TIMEOUTS_MS.connect,
        callOptions?.signal
      );

      try {
        const response = await fetchFn(url, {
          method: "GET",
          headers,
          signal,
        });

        if (!response.ok) {
          const envelope = await parseErrorEnvelope(response);
          throw new Own19ClientError(response.status, envelope);
        }

        const raw: unknown = await response.json();
        if (!isOwn19HealthResponse(raw)) {
          throw createInvalidResponseError(response, "Response did not match Own19HealthResponse");
        }
        return raw;
      } finally {
        cleanup();
      }
    },
  };
}
