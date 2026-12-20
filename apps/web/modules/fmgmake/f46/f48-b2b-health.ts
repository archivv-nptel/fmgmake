import { sha256Hex } from "../crypto";
import type { F48B2bHealthRollupRecord, F48B2bHealthRollupRepository } from "./prisma-repositories";
import { BATCH10_CONTRACTS, type CloudEventEnvelope, type F48B2bHealthInput } from "./schemas";

export interface F48B2bHealthResult {
  readonly record: F48B2bHealthRollupRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly accountId: string;
    readonly weightedNpsScore: number;
    readonly healthBand: string;
  }>;
}

function deriveHealthBand(weightedNps: number): string {
  if (weightedNps >= 50) {
    return "healthy";
  }
  if (weightedNps >= 10) {
    return "watch";
  }
  return "churn_risk";
}

export async function processB2bHealthRollup(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F48B2bHealthInput;
  readonly repository: F48B2bHealthRollupRepository;
}): Promise<F48B2bHealthResult> {
  const emailParts = params.input.respondentEmail.toLowerCase().split("@");
  const accountDomain = emailParts[1] ?? "unknown.invalid";
  const matchedByFallback = !params.input.accountId;
  const accountId = params.input.accountId ?? `domain_acct:${accountDomain.replace(/\./g, "_")}`;

  let totalWeight = 0;
  let weightedScoreSum = 0;
  for (const response of params.input.responses) {
    totalWeight += response.seatWeight;
    let npsContribution = 0;
    if (response.npsScore >= 9) {
      npsContribution = 100;
    } else if (response.npsScore <= 6) {
      npsContribution = -100;
    }
    weightedScoreSum += npsContribution * response.seatWeight;
  }
  const weightedNpsScore = Number((totalWeight > 0 ? weightedScoreSum / totalWeight : 0).toFixed(2));
  const healthBand = deriveHealthBand(weightedNpsScore);

  const r26SyncDigestHex = await sha256Hex(
    `${params.tenantId}|${accountId}|${accountDomain}|${String(weightedNpsScore)}|${healthBand}`
  );
  const cloudEventId = `evt_f48_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    accountDomain,
    accountId,
    matchedByFallback,
    respondentCount: params.input.responses.length,
    weightedNpsScore,
    healthBand,
    r26SyncDigestHex,
    status: "synced_r26",
    cloudEventId,
  });

  return {
    record,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH10_CONTRACTS.f48.routeSlug}`,
      type: BATCH10_CONTRACTS.f48.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        accountId: record.accountId,
        weightedNpsScore: record.weightedNpsScore,
        healthBand: record.healthBand,
      },
    },
  };
}

export async function getB2bHealthRollupById(
  tenantId: string,
  id: string,
  repository: F48B2bHealthRollupRepository
): Promise<F48B2bHealthRollupRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
