import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import { type ApiKeyGrantCreateInput } from "./schemas";

export const F16_CLOUDEVENT_TYPE = "com.meridian.r22.frozen_v1_0_openapi_grpc_typed_client_sdks.v1";

export interface ApiKeyGrantRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly grantName: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
  readonly scopesJson: string;
  readonly sdkTarget: string;
  readonly contractVer: string;
  readonly revoked: boolean;
  readonly cloudEventId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ApiKeyGrantRepository {
  create(data: Omit<ApiKeyGrantRecord, "id" | "createdAt" | "updatedAt">): Promise<ApiKeyGrantRecord>;
  findById(tenantId: string, id: string): Promise<ApiKeyGrantRecord | null>;
  list(tenantId: string, revoked?: boolean, limit?: number): Promise<ApiKeyGrantRecord[]>;
  revoke(tenantId: string, id: string): Promise<ApiKeyGrantRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export interface SdkManifest {
  readonly contractVersion: "v1.0.0";
  readonly openapiVersion: "3.1.0";
  readonly grpcPackage: "meridian.fmgmake.v1";
  readonly sdkTarget: string;
  readonly operations: readonly string[];
}

export class ProductionSdkGrantsService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: ApiKeyGrantRepository,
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

  async issueGrant(
    tenantId: string,
    input: ApiKeyGrantCreateInput
  ): Promise<{
    record: ApiKeyGrantRecord;
    oneTimePlaintextKey: string;
    sdkManifest: SdkManifest;
    cloudEvent: Record<string, unknown>;
  }> {
    const signingKey = await derivePurposeKeyHex(this.masterSecret, "hmac-signing");
    const entropy = await signHmacSha256(
      signingKey,
      `${tenantId}:${input.grantName}:${Date.now()}:${crypto.randomUUID()}`
    );
    const oneTimePlaintextKey = `fmk_v1_${entropy.slice(0, 36)}`;
    const keyPrefix = oneTimePlaintextKey.slice(0, 14);
    const keyHash = await sha256Hex(oneTimePlaintextKey);
    const cloudEventId = `ce-f16-${keyHash.slice(0, 16)}`;

    const record = await this.repo.create({
      tenantId,
      grantName: input.grantName,
      keyPrefix,
      keyHash,
      scopesJson: JSON.stringify(input.scopes),
      sdkTarget: input.sdkTarget,
      contractVer: input.contractVer,
      revoked: false,
      cloudEventId,
    });

    const sdkManifest: SdkManifest = {
      contractVersion: "v1.0.0",
      openapiVersion: "3.1.0",
      grpcPackage: "meridian.fmgmake.v1",
      sdkTarget: input.sdkTarget,
      operations: ["ListSurveys", "CreateSurvey", "IngestResponse", "QueryAnalytics"],
    };

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:sdk-v1",
      type: F16_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.id}`,
      time: record.createdAt.toISOString(),
      data: { tenantId, grantId: record.id, keyPrefix, sdkTarget: record.sdkTarget, contractVer: "v1.0.0" },
    };

    return { record, oneTimePlaintextKey, sdkManifest, cloudEvent };
  }

  async revokeGrant(tenantId: string, grantId: string): Promise<ApiKeyGrantRecord | null> {
    return this.repo.revoke(tenantId, grantId);
  }

  async listGrants(
    tenantId: string,
    revoked?: boolean
  ): Promise<{ degraded: boolean; records: ApiKeyGrantRecord[] }> {
    const records = await this.repo.list(tenantId, revoked, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getGrantById(tenantId: string, id: string): Promise<ApiKeyGrantRecord | null> {
    const record = await this.repo.findById(tenantId, id);
    if (!record || record.tenantId !== tenantId) {
      return null;
    }
    return record;
  }

  async deleteGrant(tenantId: string, grantId: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, grantId);
  }
}
