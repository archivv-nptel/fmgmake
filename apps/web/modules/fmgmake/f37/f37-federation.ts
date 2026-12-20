import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { F37FederationLinkRecord, F37FederationLinkRepository } from "./prisma-repositories";
import { BATCH8_CONTRACTS, type CloudEventEnvelope, type F37FederationInput } from "./schemas";

export interface F37RecentEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly partnerOrgId: string;
  readonly datasetSlug: string;
  readonly eventSummary: string;
  readonly createdAt: string;
}

export interface F37FederationResult {
  readonly record: F37FederationLinkRecord;
  readonly recentEvents: readonly F37RecentEvent[];
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly partnerOrgId: string;
    readonly datasetSlug: string;
    readonly status: string;
  }>;
}

export async function getFederationLinkById(
  tenantId: string,
  id: string,
  repository: F37FederationLinkRepository
): Promise<F37FederationLinkRecord | null> {
  const rows = await repository.listByTenant(tenantId, 1000);
  return rows.find((row) => row.id === id && row.tenantId === tenantId) ?? null;
}

export async function listTenantRecentFederationEvents(
  tenantId: string,
  limit: number,
  repository: F37FederationLinkRepository
): Promise<readonly F37RecentEvent[]> {
  // Explicitly enforce tenant scoping to close PR #78 cross-tenant recentEvents leak.
  const rows = await repository.listByTenant(tenantId, limit);
  return rows
    .filter((row) => row.tenantId === tenantId)
    .map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      partnerOrgId: row.partnerOrgId,
      datasetSlug: row.datasetSlug,
      eventSummary: row.eventSummary,
      createdAt: row.createdAt.toISOString(),
    }));
}

export async function processFederationHandshake(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F37FederationInput;
  readonly signingSecret: string;
  readonly repository: F37FederationLinkRepository;
}): Promise<F37FederationResult> {
  const startedAt = Date.now();
  const degraded = Boolean(params.input.simulatePartnerDegraded);
  const negotiatedCaps = degraded ? ["read:aggregates"] : [...params.input.requestedCapabilities].sort();

  const signingKey = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const contractSignatureHex = await signHmacSha256(
    signingKey,
    `${params.tenantId}|${params.input.partnerOrgId}|${params.input.datasetSlug}|${negotiatedCaps.join(",")}`
  );
  const handshakeLatencyMs = Math.max(1, Date.now() - startedAt);
  const status = degraded ? "degraded_aggregates_only" : "negotiated_active";
  const cloudEventId = `evt_f37_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    partnerOrgId: params.input.partnerOrgId,
    datasetSlug: params.input.datasetSlug,
    negotiatedCapsJson: negotiatedCaps,
    handshakeLatencyMs,
    contractSignatureHex,
    eventSummary: params.input.eventSummary,
    status,
    degradedFallback: degraded,
    cloudEventId,
  });

  const recentEvents = await listTenantRecentFederationEvents(params.tenantId, 10, params.repository);

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly partnerOrgId: string;
    readonly datasetSlug: string;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH8_CONTRACTS.f37.routeSlug}`,
    type: BATCH8_CONTRACTS.f37.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      partnerOrgId: record.partnerOrgId,
      datasetSlug: record.datasetSlug,
      status: record.status,
    },
  };

  return { record, recentEvents, degraded, cloudEvent };
}
