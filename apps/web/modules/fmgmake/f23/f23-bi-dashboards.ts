import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import { type ReportScheduleCreateInput } from "./schemas";

export const F23_CLOUDEVENT_TYPE = "com.meridian.r22.r37_embedded_analytics_executive_dashboards.v1";

export interface ReportScheduleRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly dashboardId: string;
  readonly scheduleName: string;
  readonly cronExpr: string;
  readonly embedJwtId: string | null;
  readonly embedExpiresAt: Date | null;
  readonly tokenHmac: string;
  readonly status: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ReportScheduleRepository {
  create(data: Omit<ReportScheduleRecord, "id" | "createdAt" | "updatedAt">): Promise<ReportScheduleRecord>;
  findById(tenantId: string, id: string): Promise<ReportScheduleRecord | null>;
  list(tenantId: string, dashboardId?: string, limit?: number): Promise<ReportScheduleRecord[]>;
  updateStatus(tenantId: string, id: string, status: string): Promise<ReportScheduleRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

function toBase64Url(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

export class ProductionBiDashboardsService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: ReportScheduleRepository,
    private readonly masterSecret: string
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

  async createScheduleWithEmbedToken(
    tenantId: string,
    input: ReportScheduleCreateInput
  ): Promise<{
    record: ReportScheduleRecord;
    embedToken: string;
    cloudEvent: Record<string, unknown>;
    degraded: boolean;
  }> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expSeconds = nowSeconds + input.embedTtlSeconds;
    const jti = `emb_${tenantId}_${input.dashboardId}_${nowSeconds}`;
    const header = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = toBase64Url(
      JSON.stringify({
        jti,
        sub: tenantId,
        dashboardId: input.dashboardId,
        iat: nowSeconds,
        exp: expSeconds,
        scope: "bi:embed:read",
      })
    );
    const signingKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const tokenHmac = await signHmacSha256(signingKey, `${header}.${payload}`);
    const embedToken = `${header}.${payload}.${tokenHmac}`;
    const cloudEventId = `ce-f23-${tokenHmac.slice(0, 16)}`;

    const record = await this.repo.create({
      tenantId,
      dashboardId: input.dashboardId,
      scheduleName: input.scheduleName,
      cronExpr: input.cronExpr,
      embedJwtId: jti,
      embedExpiresAt: new Date(expSeconds * 1000),
      tokenHmac,
      status: "active",
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r37-bi-embed",
      type: F23_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.dashboardId}`,
      time: record.createdAt.toISOString(),
      data: {
        tenantId,
        scheduleId: record.id,
        dashboardId: record.dashboardId,
        embedJwtId: record.embedJwtId,
      },
    };

    return { record, embedToken, cloudEvent, degraded: this.isDegraded(tenantId) };
  }

  async updateStatus(
    tenantId: string,
    scheduleId: string,
    status: "active" | "paused"
  ): Promise<ReportScheduleRecord | null> {
    return this.repo.updateStatus(tenantId, scheduleId, status);
  }

  async listSchedules(
    tenantId: string,
    dashboardId?: string
  ): Promise<{ degraded: boolean; records: ReportScheduleRecord[] }> {
    const records = await this.repo.list(tenantId, dashboardId, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getDashboardById(tenantId: string, id: string): Promise<ReportScheduleRecord | null> {
    const record = await this.repo.findById(tenantId, id);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return record;
  }

  async deleteSchedule(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
