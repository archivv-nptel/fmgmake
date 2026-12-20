import { sha256Hex } from "../crypto";
import type {
  F41DriverWeight,
  F41NpsDriverRunRecord,
  F41NpsDriverRunRepository,
} from "./prisma-repositories";
import { BATCH9_CONTRACTS, type CloudEventEnvelope, type F41NpsRegressionInput } from "./schemas";

export class F41DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 409,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F41DomainError";
  }
}

export interface F41NpsRegressionResult {
  readonly record: F41NpsDriverRunRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly rSquared: number;
    readonly smallSampleWarning: boolean;
  }>;
}

export async function processNpsDriverRegression(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F41NpsRegressionInput;
  readonly repository: F41NpsDriverRunRepository;
}): Promise<F41NpsRegressionResult> {
  // Explicitly close PR #82 runId overwrite bug: reject duplicate runId per tenant with HTTP 409.
  const existing = await params.repository.findByTenantAndRunId(params.tenantId, params.input.runId);
  if (existing) {
    throw new F41DomainError(
      409,
      "DUPLICATE_RUN_ID",
      `NPS regression runId "${params.input.runId}" already exists for this tenant`
    );
  }

  const totalShare = params.input.drivers.reduce((sum, d) => sum + d.varianceShare, 0);
  const driverWeightsJson: F41DriverWeight[] = params.input.drivers
    .map((d) => ({
      factor: d.factor,
      correlation: d.correlation,
      weight: totalShare > 0 ? Number((d.varianceShare / totalShare).toFixed(4)) : 0,
    }))
    .sort((a, b) => b.weight - a.weight);

  const rSquared = Number(Math.min(0.99, Math.max(0.05, totalShare)).toFixed(4));
  const smallSampleWarning = params.input.sampleSize < 30;
  const topDriver = driverWeightsJson[0];
  const narrativeSummary = topDriver
    ? `Top NPS driver is ${topDriver.factor} (weight ${(topDriver.weight * 100).toFixed(1)}%, R^2=${String(rSquared)})`
    : `Computed NPS regression (R^2=${String(rSquared)})`;

  const digestHex = await sha256Hex(
    `${params.tenantId}|${params.input.runId}|${params.input.surveyId}|${String(rSquared)}`
  );
  const cloudEventId = `evt_f41_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    runId: params.input.runId,
    surveyId: params.input.surveyId,
    sampleSize: params.input.sampleSize,
    rSquared,
    smallSampleWarning,
    driverWeightsJson,
    narrativeSummary,
    digestHex,
    status: smallSampleWarning ? "completed_small_sample_warning" : "completed_verified",
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly rSquared: number;
    readonly smallSampleWarning: boolean;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH9_CONTRACTS.f41.routeSlug}`,
    type: BATCH9_CONTRACTS.f41.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      runId: record.runId,
      rSquared: record.rSquared,
      smallSampleWarning: record.smallSampleWarning,
    },
  };

  return { record, cloudEvent };
}

export async function getNpsDriverRunById(
  tenantId: string,
  id: string,
  repository: F41NpsDriverRunRepository
): Promise<F41NpsDriverRunRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
