import { sha256Hex } from "../crypto";
import { type CiQualityRunInput } from "./schemas";

export const F15_CLOUDEVENT_TYPE = "com.meridian.r22.automated_contract_load_regression_ci_suite.v1";

export interface CiQualitySnapshotRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly pipelineRef: string;
  readonly contractDriftCount: number;
  readonly breakingDriftCount: number;
  readonly idorProbesPassed: number;
  readonly idorProbesTotal: number;
  readonly loadP95Ms: number;
  readonly slaTargetMs: number;
  readonly passed: boolean;
  readonly reportJson: string;
  readonly cloudEventId: string;
  readonly createdAt: Date;
}

export interface CiQualitySnapshotRepository {
  create(data: Omit<CiQualitySnapshotRecord, "id" | "createdAt">): Promise<CiQualitySnapshotRecord>;
  list(tenantId: string, pipelineRef?: string, limit?: number): Promise<CiQualitySnapshotRecord[]>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export interface ContractDriftItem {
  readonly endpoint: string;
  readonly severity: "breaking" | "non_breaking";
  readonly detail: string;
}

function diffEndpointContract(
  key: string,
  base: CiQualityRunInput["baselineContracts"][number],
  cand: CiQualityRunInput["candidateContracts"][number] | undefined
): ContractDriftItem[] {
  if (!cand) {
    return [{ endpoint: key, severity: "breaking", detail: "Endpoint removed from candidate contract" }];
  }

  const items: ContractDriftItem[] = [];
  if (cand.responseStatus !== base.responseStatus) {
    items.push({
      endpoint: key,
      severity: "breaking",
      detail: `Response status changed from ${base.responseStatus} to ${cand.responseStatus}`,
    });
  }

  const baseFields = new Set(base.requiredFields);
  const candFields = new Set(cand.requiredFields);
  for (const field of candFields) {
    if (!baseFields.has(field)) {
      items.push({
        endpoint: key,
        severity: "breaking",
        detail: `New required request field '${field}' added`,
      });
    }
  }
  for (const field of baseFields) {
    if (!candFields.has(field)) {
      items.push({
        endpoint: key,
        severity: "non_breaking",
        detail: `Previously required field '${field}' relaxed`,
      });
    }
  }
  return items;
}

export function detectContractDrifts(
  baselineContracts: CiQualityRunInput["baselineContracts"],
  candidateContracts: CiQualityRunInput["candidateContracts"]
): ContractDriftItem[] {
  const candidateMap = new Map(candidateContracts.map((ep) => [`${ep.method}:${ep.path}`, ep]));
  const drifts: ContractDriftItem[] = [];
  for (const base of baselineContracts) {
    const key = `${base.method}:${base.path}`;
    drifts.push(...diffEndpointContract(key, base, candidateMap.get(key)));
  }
  return drifts;
}

export function computeP95LatencyMs(samples: readonly number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[index] ?? 0;
}

export class ProductionCiSuiteService {
  private readonly degradedTenants = new Set<string>();

  constructor(private readonly repo: CiQualitySnapshotRepository) {}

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

  async runQualitySuite(
    tenantId: string,
    input: CiQualityRunInput
  ): Promise<{
    record: CiQualitySnapshotRecord;
    drifts: ContractDriftItem[];
    cloudEvent: Record<string, unknown>;
    degraded: boolean;
  }> {
    const degraded = this.isDegraded(tenantId);
    const drifts = detectContractDrifts(input.baselineContracts, input.candidateContracts);
    const breakingDriftCount = drifts.filter((d) => d.severity === "breaking").length;
    const idorProbesTotal = input.idorProbes.length;
    const idorProbesPassed = input.idorProbes.filter(
      (probe) => probe.actualStatus === probe.expectedStatus
    ).length;
    const effectiveLoadP95Ms =
      input.latencySamples !== undefined ? computeP95LatencyMs(input.latencySamples) : input.loadP95Ms;
    const slaPassed = effectiveLoadP95Ms <= input.slaTargetMs;
    const passed = !degraded && breakingDriftCount === 0 && idorProbesPassed === idorProbesTotal && slaPassed;

    const digest = await sha256Hex(
      `${tenantId}:${input.pipelineRef}:${breakingDriftCount}:${idorProbesPassed}:${effectiveLoadP95Ms}`
    );
    const cloudEventId = `ce-f15-${digest.slice(0, 16)}`;

    const reportJson = JSON.stringify({
      pipelineRef: input.pipelineRef,
      degraded,
      drifts,
      idorProbesPassed,
      idorProbesTotal,
      slaPassed,
      loadP95Ms: effectiveLoadP95Ms,
      slaTargetMs: input.slaTargetMs,
    });

    const record = await this.repo.create({
      tenantId,
      pipelineRef: input.pipelineRef,
      contractDriftCount: drifts.length,
      breakingDriftCount,
      idorProbesPassed,
      idorProbesTotal,
      loadP95Ms: effectiveLoadP95Ms,
      slaTargetMs: input.slaTargetMs,
      passed,
      reportJson,
      cloudEventId,
    });

    const cloudEvent = {
      specversion: "1.0",
      id: cloudEventId,
      source: "urn:fmgmake:ci-suite",
      type: F15_CLOUDEVENT_TYPE,
      subject: `${tenantId}/${record.pipelineRef}`,
      time: record.createdAt.toISOString(),
      data: {
        tenantId,
        snapshotId: record.id,
        passed: record.passed,
        breakingDriftCount: record.breakingDriftCount,
        idorProbesPassed: record.idorProbesPassed,
        idorProbesTotal: record.idorProbesTotal,
      },
    };

    return { record, drifts, cloudEvent, degraded };
  }

  async listSnapshots(
    tenantId: string,
    pipelineRef?: string
  ): Promise<{ degraded: boolean; records: CiQualitySnapshotRecord[] }> {
    const records = await this.repo.list(tenantId, pipelineRef, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async getSnapshotById(tenantId: string, id: string): Promise<CiQualitySnapshotRecord | null> {
    const records = await this.repo.list(tenantId, undefined, 200);
    return records.find((record) => record.id === id) ?? null;
  }

  async deleteSnapshot(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
