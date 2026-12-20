import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import { type FeatureFlagEvalInput } from "./schemas";

export const F25_CLOUDEVENT_TYPE = "com.meridian.r22.r16_feature_flags_controlled_rollout_sdk.v1";

export interface ExperimentAssignmentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly flagKey: string;
  readonly subjectId: string;
  readonly bucket: number;
  readonly rolloutPct: number;
  readonly variant: string;
  readonly overrideRule: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ExperimentAssignmentRepository {
  upsert(
    data: Omit<ExperimentAssignmentRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<ExperimentAssignmentRecord>;
  list(tenantId: string, flagKey?: string, limit?: number): Promise<ExperimentAssignmentRecord[]>;
  deleteByKey(tenantId: string, flagKey: string, subjectId: string): Promise<boolean>;
}

export class ProductionFeatureFlagsService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: ExperimentAssignmentRepository,
    private readonly masterSecret: string = "fmgmake-f25-feature-flags-v2"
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

  async evaluateFlag(
    tenantId: string,
    input: FeatureFlagEvalInput
  ): Promise<{ record: ExperimentAssignmentRecord; cloudEvent: Record<string, unknown>; degraded: boolean }> {
    const degraded = this.isDegraded(tenantId);
    const hmacKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const digest = await signHmacSha256(hmacKey, `${tenantId}:${input.flagKey}:${input.subjectId}`);
    const bucket = Number.parseInt(digest.slice(0, 8), 16) % 100;

    let variant: "on" | "off" = bucket < input.rolloutPct ? "on" : "off";
    let overrideRule = false;
    if (degraded) {
      variant = "off";
      overrideRule = true;
    } else if (input.overrideVariant) {
      variant = input.overrideVariant;
      overrideRule = true;
    }

    const cloudEventId = `ce-f25-${digest.slice(0, 16)}`;
    const record = await this.repo.upsert({
      tenantId,
      flagKey: input.flagKey,
      subjectId: input.subjectId,
      bucket,
      rolloutPct: input.rolloutPct,
      variant,
      overrideRule,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:r16-feature-flags",
      type: F25_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.flagKey}/${record.subjectId}`,
      time: record.updatedAt.toISOString(),
      data: {
        tenantId,
        flagKey: record.flagKey,
        subjectId: record.subjectId,
        bucket: record.bucket,
        variant: record.variant,
      },
    };

    return { record, cloudEvent, degraded };
  }

  async getFlagById(tenantId: string, id: string): Promise<ExperimentAssignmentRecord | null> {
    const records = await this.repo.list(tenantId, undefined, 100);
    return records.find((record) => record.id === id && record.tenantId === tenantId) ?? null;
  }

  async listAssignments(
    tenantId: string,
    flagKey?: string
  ): Promise<{ degraded: boolean; records: ExperimentAssignmentRecord[] }> {
    const records = await this.repo.list(tenantId, flagKey, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async deleteAssignment(tenantId: string, flagKey: string, subjectId: string): Promise<boolean> {
    return this.repo.deleteByKey(tenantId, flagKey, subjectId);
  }
}
