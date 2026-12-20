import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { F31DeploymentReleaseRecord, F31DeploymentReleaseRepository } from "./prisma-repositories";
import { BATCH7_CONTRACTS, type CloudEventEnvelope, type F31SovereignBundleInput } from "./schemas";

export interface F31SovereignBundleResult {
  readonly record: F31DeploymentReleaseRecord;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly releaseVersion: string;
    readonly reconciliationState: string;
  }>;
}

export async function getSovereignBundleById(
  tenantId: string,
  id: string,
  repository: F31DeploymentReleaseRepository
): Promise<F31DeploymentReleaseRecord | null> {
  const records = await repository.listByTenant(tenantId, 100);
  return records.find((record) => record.id === id && record.tenantId === tenantId) ?? null;
}

export async function processSovereignBundleReconciliation(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F31SovereignBundleInput;
  readonly signingSecret: string;
  readonly repository: F31DeploymentReleaseRepository;
}): Promise<F31SovereignBundleResult> {
  const degraded = Boolean(params.input.simulateRegistryDegraded);
  const digestCanonical = params.input.imageDigests
    .map((entry) => `${entry.image}@${entry.sha256}`)
    .sort()
    .join(",");

  const signingKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const bundleSignatureHex = await signHmacSha256(
    signingKey,
    `${params.tenantId}|${params.input.releaseVersion}|${params.input.helmChartName}|${params.input.airGappedRegistry}|${digestCanonical}`
  );

  const reconciliationState = degraded ? "degraded_cached_chart" : "reconciled_verified";
  const bootEstimateSec = Math.min(85, 25 + params.input.imageDigests.length * 4);
  const cloudEventId = `evt_f31_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    releaseVersion: params.input.releaseVersion,
    helmChartName: params.input.helmChartName,
    targetCluster: params.input.targetCluster,
    airGappedRegistry: params.input.airGappedRegistry,
    imageDigestsJson: params.input.imageDigests,
    bundleSignatureHex,
    reconciliationState,
    bootEstimateSec,
    degradedFallback: degraded,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly releaseVersion: string;
    readonly reconciliationState: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH7_CONTRACTS.f31.routeSlug}`,
    type: BATCH7_CONTRACTS.f31.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      releaseVersion: record.releaseVersion,
      reconciliationState: record.reconciliationState,
    },
  };

  return { record, degraded, cloudEvent };
}
