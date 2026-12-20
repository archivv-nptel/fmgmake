import { sha256Hex } from "../crypto";
import type { F44FairVolumeLedgerRecord, F44FairVolumeLedgerRepository } from "./prisma-repositories";
import { BATCH9_CONTRACTS, type CloudEventEnvelope, type F44FairVolumeMeterInput } from "./schemas";

export interface F44FairVolumeMeterResult {
  readonly record: F44FairVolumeLedgerRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly billingPeriod: string;
    readonly billableResponses: number;
    readonly mtuTaxCharged: number;
  }>;
}

export async function processFairVolumeMetering(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F44FairVolumeMeterInput;
  readonly repository: F44FairVolumeLedgerRepository;
}): Promise<F44FairVolumeMeterResult> {
  const effectiveBotFiltered = Math.min(params.input.submittedResponses, params.input.botFilteredResponses);
  const billableResponses = Math.max(0, params.input.submittedResponses - effectiveBotFiltered);
  const mtuTaxCharged = 0;

  const ledgerDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.billingPeriod}|${String(params.input.submittedResponses)}|${String(effectiveBotFiltered)}|${String(billableResponses)}`
  );
  const cloudEventId = `evt_f44_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    billingPeriod: params.input.billingPeriod,
    submittedResponses: params.input.submittedResponses,
    botFilteredResponses: effectiveBotFiltered,
    billableResponses,
    mtuTaxCharged,
    ledgerDigestHex,
    status: "recorded_zero_mtu",
    cloudEventId,
  });

  return {
    record,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH9_CONTRACTS.f44.routeSlug}`,
      type: BATCH9_CONTRACTS.f44.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        billingPeriod: record.billingPeriod,
        billableResponses: record.billableResponses,
        mtuTaxCharged: record.mtuTaxCharged,
      },
    },
  };
}

export async function getFairVolumeLedgerById(
  tenantId: string,
  id: string,
  repository: F44FairVolumeLedgerRepository
): Promise<F44FairVolumeLedgerRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
