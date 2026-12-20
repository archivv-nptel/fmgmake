import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { F36RegionalShardRecord, F36RegionalShardRepository } from "./prisma-repositories";
import { BATCH8_CONTRACTS, type CloudEventEnvelope, type F36MultiRegionInput } from "./schemas";

export interface F36MultiRegionResult {
  readonly record: F36RegionalShardRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly homeRegion: string;
    readonly replicaCount: number;
    readonly status: string;
  }>;
}

export async function getRegionalShardById(
  tenantId: string,
  id: string,
  repository: F36RegionalShardRepository
): Promise<F36RegionalShardRecord | null> {
  const rows = await repository.listByTenant(tenantId, 1000);
  return rows.find((row) => row.id === id && row.tenantId === tenantId) ?? null;
}

export async function processMultiRegionGeoReplication(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F36MultiRegionInput;
  readonly signingSecret: string;
  readonly repository: F36RegionalShardRepository;
}): Promise<F36MultiRegionResult> {
  const degraded = Boolean(params.input.simulateReplicaDegraded);
  const uniqueReplicas = Array.from(
    new Set(params.input.replicaRegions.filter((region) => region !== params.input.homeRegion))
  );
  const effectiveReplicas = degraded ? [] : uniqueReplicas;

  const signingKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const topologyDigestHex = await signHmacSha256(
    signingKey,
    `${params.tenantId}|${params.input.homeRegion}|${effectiveReplicas.join(",")}|${params.input.geoDnsPolicy}`
  );
  const edgeLatencyP95Ms = degraded ? 72 : Math.max(18, 52 - effectiveReplicas.length * 6);
  const status = degraded ? "single_region_degraded_fallback" : "active_active_replicated";
  const cloudEventId = `evt_f36_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    homeRegion: params.input.homeRegion,
    replicaRegionsJson: effectiveReplicas,
    geoDnsPolicy: params.input.geoDnsPolicy,
    edgeLatencyP95Ms,
    topologyDigestHex,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly homeRegion: string;
    readonly replicaCount: number;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH8_CONTRACTS.f36.routeSlug}`,
    type: BATCH8_CONTRACTS.f36.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      homeRegion: record.homeRegion,
      replicaCount: effectiveReplicas.length,
      status: record.status,
    },
  };

  return { record, degraded, cloudEvent };
}
