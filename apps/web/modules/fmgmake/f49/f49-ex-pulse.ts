import { derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { F49ExPulseRollupRecord, F49ExPulseRollupRepository } from "./prisma-repositories";
import { BATCH10_CONTRACTS, type CloudEventEnvelope, type F49ExPulseInput } from "./schemas";

const MIN_K_ANONYMITY = 5;

export interface F49ExPulseResult {
  readonly record: F49ExPulseRollupRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly effectiveUnitId: string;
    readonly rolledUpToParent: boolean;
    readonly avgEngagementScore: number;
  }>;
}

export async function processExPulseRollup(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F49ExPulseInput;
  readonly encryptionSecret: string;
  readonly repository: F49ExPulseRollupRepository;
}): Promise<F49ExPulseResult> {
  // Enforce strict k >= 5 anonymity: small teams (< 5) auto-roll up to parent unit.
  const rolledUpToParent = params.input.respondentCount < MIN_K_ANONYMITY;
  const effectiveUnitId = rolledUpToParent ? params.input.parentUnitId : params.input.teamUnitId;
  const sumScores = params.input.scores.reduce((sum, score) => sum + score, 0);
  const avgEngagementScore = Number((sumScores / params.input.scores.length).toFixed(2));

  const aesKey = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");
  const { cipherHex, ivHex } = await encryptAes256Gcm(aesKey, params.input.feedbackNotes);
  const encryptedNotesB64 = Buffer.from(`${ivHex}:${cipherHex}`, "utf8").toString("base64");
  const anonymityDigestHex = await sha256Hex(
    `${params.tenantId}|${effectiveUnitId}|${String(params.input.respondentCount)}|${String(rolledUpToParent)}`
  );
  const cloudEventId = `evt_f49_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    teamUnitId: params.input.teamUnitId,
    effectiveUnitId,
    respondentCount: params.input.respondentCount,
    rolledUpToParent,
    avgEngagementScore,
    encryptedNotesB64,
    anonymityDigestHex,
    status: rolledUpToParent ? "rolled_up_k_anon_safe" : "published_k_anon_safe",
    cloudEventId,
  });

  return {
    record,
    cloudEvent: {
      specversion: "1.0",
      id: cloudEventId,
      source: `/fmgmake/${BATCH10_CONTRACTS.f49.routeSlug}`,
      type: BATCH10_CONTRACTS.f49.cloudEventType,
      subject: record.id,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        recordId: record.id,
        tenantId: params.tenantId,
        effectiveUnitId: record.effectiveUnitId,
        rolledUpToParent: record.rolledUpToParent,
        avgEngagementScore: record.avgEngagementScore,
      },
    },
  };
}

export async function getExPulseRollupById(
  tenantId: string,
  id: string,
  repository: F49ExPulseRollupRepository
): Promise<F49ExPulseRollupRecord | null> {
  if (repository.findById) {
    const row = await repository.findById(tenantId, id);
    return row && row.tenantId === tenantId ? row : null;
  }
  const rows = await repository.listByTenant(tenantId, 100);
  return rows.find((r) => r.id === id && r.tenantId === tenantId) ?? null;
}
