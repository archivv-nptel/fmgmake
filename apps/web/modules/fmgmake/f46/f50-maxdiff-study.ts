import { sha256Hex } from "../crypto";
import type {
  F50MaxDiffStudyRecord,
  F50MaxDiffStudyRepository,
  F50UtilityScore,
} from "./prisma-repositories";
import { BATCH10_CONTRACTS, type CloudEventEnvelope, type F50MaxDiffInput } from "./schemas";

export interface F50MaxDiffResult {
  readonly record: F50MaxDiffStudyRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly studyId: string;
    readonly taskCount: number;
    readonly topFeature: string;
  }>;
}

export async function processMaxDiffStudy(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F50MaxDiffInput;
  readonly repository: F50MaxDiffStudyRepository;
}): Promise<F50MaxDiffResult> {
  const startedAt = Date.now();
  const scores = new Map<string, number>();
  for (const feature of params.input.features) {
    scores.set(feature, 0);
  }
  for (const task of params.input.tasks) {
    scores.set(task.bestFeature, (scores.get(task.bestFeature) ?? 0) + 1);
    scores.set(task.worstFeature, (scores.get(task.worstFeature) ?? 0) - 1);
  }

  const taskCount = params.input.tasks.length;
  const utilityScoresJson: F50UtilityScore[] = Array.from(scores.entries())
    .map(([feature, netScore]) => ({
      feature,
      utility: Number((netScore / taskCount).toFixed(4)),
      rank: 0,
    }))
    .sort((a, b) => b.utility - a.utility)
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

  const calcLatencyMs = Math.max(1, Date.now() - startedAt);
  const studyDigestHex = await sha256Hex(
    `${params.tenantId}|${params.input.studyId}|${String(taskCount)}|${JSON.stringify(utilityScoresJson)}`
  );
  const cloudEventId = `evt_f50_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    studyId: params.input.studyId,
    taskCount,
    utilityScoresJson,
    calcLatencyMs,
    studyDigestHex,
    status: "scored_verified",
    cloudEventId,
  });

  return {
    record,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH10_CONTRACTS.f50.routeSlug}`,
      type: BATCH10_CONTRACTS.f50.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        studyId: record.studyId,
        taskCount: record.taskCount,
        topFeature: utilityScoresJson[0]?.feature ?? "",
      },
    },
  };
}

export async function getMaxDiffStudyById(
  tenantId: string,
  id: string,
  repository: F50MaxDiffStudyRepository
): Promise<F50MaxDiffStudyRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
