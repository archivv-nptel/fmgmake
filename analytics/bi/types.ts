export const OWNERSHIP_ID = "OWN-15";
export const CONTRACT_ID = "contracts.bi.embed.jwt.v1";
export const ADAPTER_TIER = "THIN-ADAPTER";
export const OWNER_ID = "R37";
export const TABLE_MODEL_NAME = "fmgmake_report_schedules_f23";
export const CLOUDEVENT_TYPE = "com.meridian.r22.r37_embedded_analytics_executive_dashboards.v1";
export const CLOUDEVENT_SPEC_VERSION = "1.0";
export const CLOUDEVENT_SOURCE = "/analytics/bi/r37-embedded-analytics-executive-dashboards";
export const DEFAULT_JWT_ISSUER = "urn:meridian:bi:embed:own-15";
export const DEFAULT_JWT_AUDIENCE = "urn:meridian:bi:executive-dashboards";
export const DEFAULT_KEY_ID = "rs256-own15-k1";
export const MIN_EMBED_JWT_TTL_SECONDS = 30;
export const DEFAULT_EMBED_JWT_TTL_SECONDS = 300;
export const MAX_EMBED_JWT_TTL_SECONDS = 900;
export const SLA_P95_RENDER_MS = 250;

export type RebacRole = "executive_viewer" | "bi_admin" | "dashboard_scheduler" | "analyst";

export type ReportFormat = "pdf" | "csv" | "xlsx" | "snapshot_json";
export type ScheduleStatus = "active" | "paused" | "archived";
export type BiEngineHealthStatus = "healthy" | "degraded";
export type EmbedRenderMode = "live_embed" | "cached_snapshot_fallback";

export type BiEmbedErrorCode =
  | "UNAUTHORIZED_TENANT"
  | "FORBIDDEN_ROLE"
  | "FORBIDDEN_DASHBOARD"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "NO_CACHED_SNAPSHOT"
  | "INVALID_JWT";

export interface ActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly RebacRole[];
  readonly allowedDashboardIds?: readonly string[];
}

export interface RlsClaims {
  readonly tenant_id: string;
  readonly workspace_scope: string;
  readonly row_filters: Readonly<Record<string, string>>;
  readonly dashboard_ids: readonly string[];
}

export interface EmbedJwtHeader {
  readonly alg: "RS256";
  readonly typ: "JWT";
  readonly kid: string;
}

export interface EmbedJwtPayload {
  readonly iss: string;
  readonly aud: string;
  readonly sub: string;
  readonly tenant_id: string;
  readonly dashboard_id: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
  readonly contract: string;
  readonly rls: RlsClaims;
}

export interface MintEmbedJwtInput {
  readonly actor: ActorContext;
  readonly dashboardId: string;
  readonly ttlSeconds?: number;
  readonly rowFilters?: Readonly<Record<string, string>>;
  readonly workspaceScope?: string;
  readonly nowSeconds?: number;
}

export interface MintedEmbedJwt {
  readonly token: string;
  readonly header: EmbedJwtHeader;
  readonly payload: EmbedJwtPayload;
  readonly expiresAtIso: string;
  readonly clampedTtlSeconds: number;
}

export interface VerifyEmbedJwtInput {
  readonly token: string;
  readonly expectedTenantId: string;
  readonly expectedDashboardId?: string;
  readonly expectedIssuer?: string;
  readonly expectedAudience?: string;
  readonly nowSeconds?: number;
}

export type VerifyEmbedJwtResult =
  | {
      readonly valid: true;
      readonly header: EmbedJwtHeader;
      readonly payload: EmbedJwtPayload;
    }
  | {
      readonly valid: false;
      readonly reason: string;
    };

export interface ReportScheduleRecord {
  readonly id: string;
  readonly tableModel: typeof TABLE_MODEL_NAME;
  readonly tenantId: string;
  readonly dashboardId: string;
  readonly name: string;
  readonly cronExpression: string;
  readonly timezone: string;
  readonly format: ReportFormat;
  readonly recipients: readonly string[];
  readonly status: ScheduleStatus;
  readonly createdBy: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly lastRunAtIso: string | null;
  readonly nextRunAtIso: string | null;
}

export interface CreateReportScheduleInput {
  readonly actor: ActorContext;
  readonly dashboardId: string;
  readonly name: string;
  readonly cronExpression: string;
  readonly timezone?: string;
  readonly format: ReportFormat;
  readonly recipients: readonly string[];
  readonly nextRunAtIso?: string | null;
}

export interface UpdateReportScheduleStatusInput {
  readonly actor: ActorContext;
  readonly scheduleId: string;
  readonly status: ScheduleStatus;
}

export interface SnapshotKpi {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly unit: string;
}

export interface CachedDashboardSnapshot {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly dashboardId: string;
  readonly capturedAtIso: string;
  readonly staleAfterSeconds: number;
  readonly kpis: readonly SnapshotKpi[];
}

export interface CacheSnapshotInput {
  readonly actor: ActorContext;
  readonly dashboardId: string;
  readonly capturedAtIso?: string;
  readonly staleAfterSeconds?: number;
  readonly kpis: readonly SnapshotKpi[];
}

export interface EmbedRenderRequest {
  readonly actor: ActorContext;
  readonly dashboardId: string;
  readonly ttlSeconds?: number;
  readonly rowFilters?: Readonly<Record<string, string>>;
  readonly workspaceScope?: string;
  readonly simulatedRenderMs?: number;
  readonly nowSeconds?: number;
}

export interface EmbedRenderResult {
  readonly mode: EmbedRenderMode;
  readonly degraded: boolean;
  readonly dashboardId: string;
  readonly tenantId: string;
  readonly embedJwt: MintedEmbedJwt | null;
  readonly snapshot: CachedDashboardSnapshot | null;
  readonly renderLatencyMs: number;
  readonly withinSla: boolean;
  readonly cloudEventId: string;
}

export interface CloudEventRecord {
  readonly specversion: typeof CLOUDEVENT_SPEC_VERSION;
  readonly id: string;
  readonly source: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly tenantid: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface SlaMetricsSummary {
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly targetP95Ms: number;
  readonly withinSla: boolean;
  readonly breachCount: number;
}

export interface BiAdapterMetadata {
  readonly ownership: typeof OWNERSHIP_ID;
  readonly contract: typeof CONTRACT_ID;
  readonly tier: typeof ADAPTER_TIER;
  readonly owner: typeof OWNER_ID;
  readonly tableModel: typeof TABLE_MODEL_NAME;
  readonly cloudEventType: typeof CLOUDEVENT_TYPE;
  readonly engineHealth: BiEngineHealthStatus;
  readonly maxJwtTtlSeconds: number;
  readonly slaTargetP95Ms: number;
}

export interface BiServiceConfig {
  readonly issuer?: string;
  readonly audience?: string;
  readonly keyId?: string;
  readonly signingKeyMaterial?: string;
}
