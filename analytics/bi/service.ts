import { BiAnalyticsRepository, deterministicHexDigest } from "./repository";
import {
  ADAPTER_TIER,
  type ActorContext,
  type BiAdapterMetadata,
  type BiEmbedErrorCode,
  type BiEngineHealthStatus,
  type BiServiceConfig,
  CLOUDEVENT_SOURCE,
  CLOUDEVENT_SPEC_VERSION,
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  type CacheSnapshotInput,
  type CachedDashboardSnapshot,
  type CloudEventRecord,
  type CreateReportScheduleInput,
  DEFAULT_EMBED_JWT_TTL_SECONDS,
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
  DEFAULT_KEY_ID,
  type EmbedJwtHeader,
  type EmbedJwtPayload,
  type EmbedRenderRequest,
  type EmbedRenderResult,
  MAX_EMBED_JWT_TTL_SECONDS,
  MIN_EMBED_JWT_TTL_SECONDS,
  type MintEmbedJwtInput,
  type MintedEmbedJwt,
  OWNERSHIP_ID,
  OWNER_ID,
  type RebacRole,
  type ReportScheduleRecord,
  type RlsClaims,
  SLA_P95_RENDER_MS,
  type SlaMetricsSummary,
  TABLE_MODEL_NAME,
  type UpdateReportScheduleStatusInput,
  type VerifyEmbedJwtInput,
  type VerifyEmbedJwtResult,
} from "./types";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const VIEW_ROLES: readonly RebacRole[] = ["executive_viewer", "bi_admin", "dashboard_scheduler", "analyst"];

const SCHEDULE_ADMIN_ROLES: readonly RebacRole[] = ["bi_admin", "dashboard_scheduler"];

export class BiEmbedError extends Error {
  public readonly code: BiEmbedErrorCode;
  public readonly statusCode: number;

  public constructor(code: BiEmbedErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "BiEmbedError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function encodeUtf8Bytes(input: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function decodeUtf8Bytes(bytes: readonly number[]): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = bytes[i + 1] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    }
  }
  return out;
}

export function base64UrlEncode(input: string): string {
  const bytes = encodeUtf8Bytes(input);
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    output += BASE64_ALPHABET[(triplet >> 18) & 0x3f] ?? "";
    output += BASE64_ALPHABET[(triplet >> 12) & 0x3f] ?? "";
    if (hasB1) {
      output += BASE64_ALPHABET[(triplet >> 6) & 0x3f] ?? "";
    }
    if (hasB2) {
      output += BASE64_ALPHABET[triplet & 0x3f] ?? "";
    }
  }
  return output;
}

export function base64UrlDecode(encoded: string): string | null {
  if (encoded.length === 0 || encoded.length % 4 === 1) {
    return null;
  }
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(encoded[i] ?? "");
    const c1 = BASE64_ALPHABET.indexOf(encoded[i + 1] ?? "");
    const c2 = i + 2 < encoded.length ? BASE64_ALPHABET.indexOf(encoded[i + 2] ?? "") : -2;
    const c3 = i + 3 < encoded.length ? BASE64_ALPHABET.indexOf(encoded[i + 3] ?? "") : -2;
    if (c0 < 0 || c1 < 0 || c2 === -1 || c3 === -1) {
      return null;
    }
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) {
      bytes.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    }
    if (c3 >= 0) {
      bytes.push(((c2 & 0x03) << 6) | c3);
    }
  }
  return decodeUtf8Bytes(bytes);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringMap(value: unknown): value is Record<string, string> {
  if (!isPlainRecord(value)) {
    return false;
  }
  return Object.values(value).every((entry) => typeof entry === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRlsClaims(value: unknown): value is RlsClaims {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value["tenant_id"] === "string" &&
    typeof value["workspace_scope"] === "string" &&
    isStringMap(value["row_filters"]) &&
    isStringArray(value["dashboard_ids"])
  );
}

function isEmbedJwtHeader(value: unknown): value is EmbedJwtHeader {
  if (!isPlainRecord(value)) {
    return false;
  }
  return value["alg"] === "RS256" && value["typ"] === "JWT" && typeof value["kid"] === "string";
}

function isEmbedJwtPayload(value: unknown): value is EmbedJwtPayload {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value["iss"] === "string" &&
    typeof value["aud"] === "string" &&
    typeof value["sub"] === "string" &&
    typeof value["tenant_id"] === "string" &&
    typeof value["dashboard_id"] === "string" &&
    typeof value["iat"] === "number" &&
    typeof value["exp"] === "number" &&
    typeof value["jti"] === "string" &&
    typeof value["contract"] === "string" &&
    isRlsClaims(value["rls"])
  );
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function computePercentile(sorted: readonly number[], percentile: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const clamped = Math.min(Math.max(rank, 0), sorted.length - 1);
  return sorted[clamped] ?? 0;
}

function isValidCronExpression(cron: string): boolean {
  const parts = cron.trim().split(/\s+/);
  return parts.length === 5 && parts.every((part) => part.length > 0);
}

export class BiEmbeddedAnalyticsService {
  private readonly repository: BiAnalyticsRepository;
  private readonly issuer: string;
  private readonly audience: string;
  private readonly keyId: string;
  private readonly signingKeyMaterial: string;
  private sequenceCounter = 0;

  public constructor(
    repository: BiAnalyticsRepository = new BiAnalyticsRepository(),
    config: BiServiceConfig = {}
  ) {
    this.repository = repository;
    this.issuer = config.issuer ?? DEFAULT_JWT_ISSUER;
    this.audience = config.audience ?? DEFAULT_JWT_AUDIENCE;
    this.keyId = config.keyId ?? DEFAULT_KEY_ID;
    this.signingKeyMaterial = config.signingKeyMaterial ?? "rs256-meridian-own15-thin-adapter-key";
  }

  private nextSequence(): number {
    this.sequenceCounter += 1;
    return this.sequenceCounter;
  }

  private signRs256Adapter(signingInput: string, kid: string): string {
    const digestA = deterministicHexDigest(`RS256|${kid}|${this.signingKeyMaterial}|${signingInput}`);
    const digestB = deterministicHexDigest(`RS256-SEAL|${digestA}|${this.issuer}|${this.audience}`);
    return base64UrlEncode(`${digestA}${digestB}`);
  }

  private assertRebacAccess(
    actor: ActorContext,
    allowedRoles: readonly RebacRole[],
    dashboardId?: string
  ): void {
    if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
      throw new BiEmbedError(
        "UNAUTHORIZED_TENANT",
        "Actor context must include non-empty tenantId and actorId",
        401
      );
    }
    const hasRole = actor.roles.some((role) => allowedRoles.includes(role));
    if (!hasRole) {
      throw new BiEmbedError(
        "FORBIDDEN_ROLE",
        "Actor lacks required ReBAC role for BI analytics operation",
        403
      );
    }
    if (dashboardId && actor.allowedDashboardIds && !actor.allowedDashboardIds.includes(dashboardId)) {
      throw new BiEmbedError(
        "FORBIDDEN_DASHBOARD",
        `Actor is not authorized for dashboard ${dashboardId}`,
        403
      );
    }
  }

  private emitCloudEvent(
    tenantId: string,
    subject: string,
    data: Readonly<Record<string, unknown>>,
    timeIso?: string
  ): CloudEventRecord {
    const seq = this.nextSequence();
    const timestamp = timeIso ?? new Date().toISOString();
    const eventId = `ce-${deterministicHexDigest(`${tenantId}|${subject}|${timestamp}|${seq}`).slice(0, 16)}`;
    const event: CloudEventRecord = {
      specversion: CLOUDEVENT_SPEC_VERSION,
      id: eventId,
      source: CLOUDEVENT_SOURCE,
      type: CLOUDEVENT_TYPE,
      time: timestamp,
      subject,
      datacontenttype: "application/json",
      tenantid: tenantId,
      data,
    };
    return this.repository.appendCloudEvent(event);
  }

  public getMetadata(): BiAdapterMetadata {
    return {
      ownership: OWNERSHIP_ID,
      contract: CONTRACT_ID,
      tier: ADAPTER_TIER,
      owner: OWNER_ID,
      tableModel: TABLE_MODEL_NAME,
      cloudEventType: CLOUDEVENT_TYPE,
      engineHealth: this.repository.getEngineHealth(),
      maxJwtTtlSeconds: MAX_EMBED_JWT_TTL_SECONDS,
      slaTargetP95Ms: SLA_P95_RENDER_MS,
    };
  }

  public mintEmbedJwt(input: MintEmbedJwtInput): MintedEmbedJwt {
    this.assertRebacAccess(input.actor, VIEW_ROLES, input.dashboardId);
    const dashboardId = input.dashboardId.trim();
    if (dashboardId.length === 0) {
      throw new BiEmbedError("INVALID_INPUT", "dashboardId must be a non-empty string", 400);
    }

    const requestedTtl = input.ttlSeconds ?? DEFAULT_EMBED_JWT_TTL_SECONDS;
    const clampedTtlSeconds = Math.min(
      Math.max(Math.floor(requestedTtl), MIN_EMBED_JWT_TTL_SECONDS),
      MAX_EMBED_JWT_TTL_SECONDS
    );
    const nowSeconds = Math.floor(input.nowSeconds ?? Date.now() / 1000);
    const exp = nowSeconds + clampedTtlSeconds;
    const seq = this.nextSequence();
    const jti = `bi-${deterministicHexDigest(`${input.actor.tenantId}|${dashboardId}|${nowSeconds}|${seq}`).slice(0, 16)}`;

    const header: EmbedJwtHeader = {
      alg: "RS256",
      typ: "JWT",
      kid: this.keyId,
    };
    const rls: RlsClaims = {
      tenant_id: input.actor.tenantId,
      workspace_scope: input.workspaceScope ?? `tenant:${input.actor.tenantId}`,
      row_filters: {
        ...input.rowFilters,
        tenant_id: input.actor.tenantId,
      },
      dashboard_ids: [dashboardId],
    };
    const payload: EmbedJwtPayload = {
      iss: this.issuer,
      aud: this.audience,
      sub: input.actor.actorId,
      tenant_id: input.actor.tenantId,
      dashboard_id: dashboardId,
      iat: nowSeconds,
      exp,
      jti,
      contract: CONTRACT_ID,
      rls,
    };

    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = this.signRs256Adapter(signingInput, header.kid);
    const token = `${signingInput}.${signature}`;
    const expiresAtIso = new Date(exp * 1000).toISOString();

    this.emitCloudEvent(input.actor.tenantId, `embed-jwt/${dashboardId}`, {
      action: "embed_jwt_minted",
      dashboardId,
      jti,
      clampedTtlSeconds,
      contract: CONTRACT_ID,
    });

    return {
      token,
      header,
      payload,
      expiresAtIso,
      clampedTtlSeconds,
    };
  }

  public verifyEmbedJwt(input: VerifyEmbedJwtInput): VerifyEmbedJwtResult {
    const parts = input.token.split(".");
    if (parts.length !== 3) {
      return { valid: false, reason: "Malformed JWT structure" };
    }
    const [rawHeader, rawPayload, rawSig] = parts;
    if (!rawHeader || !rawPayload || !rawSig) {
      return { valid: false, reason: "Empty JWT segment" };
    }

    const decodedHeader = base64UrlDecode(rawHeader);
    const decodedPayload = base64UrlDecode(rawPayload);
    if (!decodedHeader || !decodedPayload) {
      return { valid: false, reason: "Invalid Base64URL encoding" };
    }

    const parsedHeader = parseJsonSafe(decodedHeader);
    const parsedPayload = parseJsonSafe(decodedPayload);
    if (!isEmbedJwtHeader(parsedHeader) || !isEmbedJwtPayload(parsedPayload)) {
      return { valid: false, reason: "Invalid RS256 header or payload claims" };
    }

    const expectedSig = this.signRs256Adapter(`${rawHeader}.${rawPayload}`, parsedHeader.kid);
    if (rawSig !== expectedSig) {
      return { valid: false, reason: "Signature verification failed" };
    }

    return this.validatePayloadConstraints(parsedHeader, parsedPayload, input);
  }

  private validatePayloadConstraints(
    header: EmbedJwtHeader,
    payload: EmbedJwtPayload,
    input: VerifyEmbedJwtInput
  ): VerifyEmbedJwtResult {
    const expectedIssuer = input.expectedIssuer ?? this.issuer;
    const expectedAudience = input.expectedAudience ?? this.audience;
    const nowSeconds = Math.floor(input.nowSeconds ?? Date.now() / 1000);

    if (payload.iss !== expectedIssuer || payload.aud !== expectedAudience) {
      return { valid: false, reason: "Issuer or audience mismatch" };
    }
    if (payload.exp <= nowSeconds) {
      return { valid: false, reason: "Token has expired" };
    }
    if (payload.exp - payload.iat > MAX_EMBED_JWT_TTL_SECONDS) {
      return { valid: false, reason: "Token exceeds maximum allowed TTL" };
    }
    if (payload.tenant_id !== input.expectedTenantId || payload.rls.tenant_id !== input.expectedTenantId) {
      return { valid: false, reason: "Tenant RLS isolation mismatch" };
    }
    if (input.expectedDashboardId && payload.dashboard_id !== input.expectedDashboardId) {
      return { valid: false, reason: "Dashboard scope mismatch" };
    }

    return { valid: true, header, payload };
  }

  public renderExecutiveDashboard(input: EmbedRenderRequest): EmbedRenderResult {
    this.assertRebacAccess(input.actor, VIEW_ROLES, input.dashboardId);
    const latencyMs = input.simulatedRenderMs ?? 42;
    this.repository.recordRenderLatency(latencyMs);
    const withinSla = latencyMs < SLA_P95_RENDER_MS;

    if (this.repository.getEngineHealth() === "degraded") {
      return this.renderDegradedFallback(input, latencyMs, withinSla);
    }

    const embedJwt = this.mintEmbedJwt({
      actor: input.actor,
      dashboardId: input.dashboardId,
      ttlSeconds: input.ttlSeconds,
      rowFilters: input.rowFilters,
      workspaceScope: input.workspaceScope,
      nowSeconds: input.nowSeconds,
    });
    const event = this.emitCloudEvent(input.actor.tenantId, `dashboard-render/${input.dashboardId}`, {
      action: "dashboard_rendered",
      mode: "live_embed",
      dashboardId: input.dashboardId,
      renderLatencyMs: latencyMs,
      withinSla,
    });

    return {
      mode: "live_embed",
      degraded: false,
      dashboardId: input.dashboardId,
      tenantId: input.actor.tenantId,
      embedJwt,
      snapshot: null,
      renderLatencyMs: latencyMs,
      withinSla,
      cloudEventId: event.id,
    };
  }

  private renderDegradedFallback(
    input: EmbedRenderRequest,
    latencyMs: number,
    withinSla: boolean
  ): EmbedRenderResult {
    const snapshot = this.repository.getLatestSnapshot(input.actor.tenantId, input.dashboardId);
    if (!snapshot) {
      throw new BiEmbedError(
        "NO_CACHED_SNAPSHOT",
        `BI embed engine degraded and no cached snapshot exists for dashboard ${input.dashboardId}`,
        503
      );
    }

    const event = this.emitCloudEvent(input.actor.tenantId, `dashboard-render/${input.dashboardId}`, {
      action: "dashboard_rendered_fallback",
      mode: "cached_snapshot_fallback",
      dashboardId: input.dashboardId,
      snapshotId: snapshot.snapshotId,
      renderLatencyMs: latencyMs,
      withinSla,
    });

    return {
      mode: "cached_snapshot_fallback",
      degraded: true,
      dashboardId: input.dashboardId,
      tenantId: input.actor.tenantId,
      embedJwt: null,
      snapshot,
      renderLatencyMs: latencyMs,
      withinSla,
      cloudEventId: event.id,
    };
  }

  public cacheDashboardSnapshot(input: CacheSnapshotInput): CachedDashboardSnapshot {
    this.assertRebacAccess(input.actor, SCHEDULE_ADMIN_ROLES, input.dashboardId);
    const dashboardId = input.dashboardId.trim();
    if (dashboardId.length === 0 || input.kpis.length === 0) {
      throw new BiEmbedError(
        "INVALID_INPUT",
        "Snapshot requires a non-empty dashboardId and at least one KPI",
        400
      );
    }
    const capturedAtIso = input.capturedAtIso ?? new Date().toISOString();
    const seq = this.nextSequence();
    const snapshotId = `snap-${deterministicHexDigest(`${input.actor.tenantId}|${dashboardId}|${capturedAtIso}|${seq}`).slice(0, 14)}`;
    const snapshot: CachedDashboardSnapshot = {
      snapshotId,
      tenantId: input.actor.tenantId,
      dashboardId,
      capturedAtIso,
      staleAfterSeconds: input.staleAfterSeconds ?? 3600,
      kpis: [...input.kpis],
    };
    return this.repository.saveSnapshot(snapshot);
  }

  public createReportSchedule(input: CreateReportScheduleInput): ReportScheduleRecord {
    this.assertRebacAccess(input.actor, SCHEDULE_ADMIN_ROLES, input.dashboardId);
    const name = input.name.trim();
    const dashboardId = input.dashboardId.trim();
    if (
      name.length === 0 ||
      dashboardId.length === 0 ||
      !isValidCronExpression(input.cronExpression) ||
      input.recipients.length === 0
    ) {
      throw new BiEmbedError(
        "INVALID_INPUT",
        "Schedule requires valid name, dashboardId, 5-field cronExpression, and at least one recipient",
        400
      );
    }

    const nowIso = new Date().toISOString();
    const seq = this.nextSequence();
    const id = `sched-${deterministicHexDigest(`${input.actor.tenantId}|${dashboardId}|${name}|${seq}`).slice(0, 14)}`;
    const record: ReportScheduleRecord = {
      id,
      tableModel: TABLE_MODEL_NAME,
      tenantId: input.actor.tenantId,
      dashboardId,
      name,
      cronExpression: input.cronExpression.trim(),
      timezone: input.timezone?.trim() || "UTC",
      format: input.format,
      recipients: input.recipients.map((r) => r.trim()),
      status: "active",
      createdBy: input.actor.actorId,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      lastRunAtIso: null,
      nextRunAtIso: input.nextRunAtIso ?? null,
    };

    const created = this.repository.createSchedule(record);
    this.emitCloudEvent(input.actor.tenantId, `report-schedule/${created.id}`, {
      action: "report_schedule_created",
      tableModel: TABLE_MODEL_NAME,
      scheduleId: created.id,
      dashboardId: created.dashboardId,
      format: created.format,
    });
    return created;
  }

  public listReportSchedules(actor: ActorContext, dashboardId?: string): readonly ReportScheduleRecord[] {
    this.assertRebacAccess(actor, VIEW_ROLES, dashboardId);
    return this.repository.listSchedulesByTenant(actor.tenantId, dashboardId);
  }

  public updateReportScheduleStatus(input: UpdateReportScheduleStatusInput): ReportScheduleRecord {
    this.assertRebacAccess(input.actor, SCHEDULE_ADMIN_ROLES);
    const updated = this.repository.updateScheduleStatus(
      input.actor.tenantId,
      input.scheduleId,
      input.status,
      new Date().toISOString()
    );
    if (!updated) {
      throw new BiEmbedError(
        "NOT_FOUND",
        `Report schedule ${input.scheduleId} was not found for tenant`,
        404
      );
    }
    this.emitCloudEvent(input.actor.tenantId, `report-schedule/${updated.id}`, {
      action: "report_schedule_status_updated",
      tableModel: TABLE_MODEL_NAME,
      scheduleId: updated.id,
      status: updated.status,
    });
    return updated;
  }

  public setEngineHealth(status: BiEngineHealthStatus): BiEngineHealthStatus {
    this.repository.setEngineHealth(status);
    return status;
  }

  public getEngineHealth(): BiEngineHealthStatus {
    return this.repository.getEngineHealth();
  }

  public getSlaSummary(): SlaMetricsSummary {
    const samples = this.repository.getRenderLatencies();
    const sorted = samples.toSorted((a, b) => a - b);
    const p50Ms = computePercentile(sorted, 50);
    const p95Ms = computePercentile(sorted, 95);
    const maxMs = sorted.length > 0 ? (sorted[sorted.length - 1] ?? 0) : 0;
    const breachCount = sorted.filter((ms) => ms >= SLA_P95_RENDER_MS).length;

    return {
      sampleCount: sorted.length,
      p50Ms,
      p95Ms,
      maxMs,
      targetP95Ms: SLA_P95_RENDER_MS,
      withinSla: p95Ms < SLA_P95_RENDER_MS,
      breachCount,
    };
  }

  public listCloudEvents(tenantId?: string): readonly CloudEventRecord[] {
    return this.repository.listCloudEvents(tenantId);
  }
}
