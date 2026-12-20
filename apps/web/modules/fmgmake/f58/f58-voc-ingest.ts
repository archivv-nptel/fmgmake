import { sha256Hex } from "../crypto";
import type { VocIngestCreateInput } from "./schemas";

export interface VocIngestEvaluation {
  readonly normalizedScore100: number;
  readonly canonicalBody: string;
  readonly authorHandle: string;
  readonly schemaDriftAdapted: boolean;
  readonly sourceAttribution: string;
  readonly dedupeDigestSha256: string;
  readonly r38R24Envelope: {
    readonly sourceChannel: string;
    readonly externalId: string;
    readonly normalizedScore100: number;
    readonly indexReadyR24: boolean;
    readonly sentimentQueueR38: boolean;
  };
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.voc.feedback.ingested.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly sourceChannel: string;
      readonly externalId: string;
      readonly normalizedScore100: number;
      readonly schemaDriftAdapted: boolean;
    };
  };
}

function readStringField(
  payload: Record<string, unknown>,
  keys: readonly string[]
): { value: string; drifted: boolean } {
  for (let i = 0; i < keys.length; i += 1) {
    const candidate = payload[keys[i]];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return { value: candidate.trim(), drifted: i > 0 };
    }
  }
  return { value: "", drifted: true };
}

function normalizeRating(payload: Record<string, unknown>): { score100: number; drifted: boolean } {
  const candidates = ["score100", "rating", "stars", "nps", "csat"];
  for (let i = 0; i < candidates.length; i += 1) {
    const raw = payload[candidates[i]];
    if (typeof raw === "number" && Number.isFinite(raw)) {
      const drifted = i > 0;
      if (raw <= 5 && raw >= 0) {
        return { score100: Number(((raw / 5) * 100).toFixed(2)), drifted };
      }
      if (raw <= 10 && raw >= 0) {
        return { score100: Number(((raw / 10) * 100).toFixed(2)), drifted };
      }
      const clamped = Math.max(0, Math.min(100, raw));
      return { score100: Number(clamped.toFixed(2)), drifted };
    }
  }
  return { score100: 50, drifted: true };
}

export async function normalizeVocFeedback(
  tenantId: string,
  input: VocIngestCreateInput
): Promise<VocIngestEvaluation> {
  const bodyField = readStringField(input.rawPayload, ["body", "comment", "reviewText", "message", "text"]);
  const authorField = readStringField(input.rawPayload, ["author", "userHandle", "reviewer", "email"]);
  const ratingField = normalizeRating(input.rawPayload);

  const canonicalBody = bodyField.value || "(no verbatim text)";
  const authorHandle = authorField.value || "anonymous";
  const schemaDriftAdapted = bodyField.drifted || authorField.drifted || ratingField.drifted;
  const sourceAttribution = `${input.sourceChannel}:${input.externalId}`;

  const dedupeDigestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      sourceChannel: input.sourceChannel,
      externalId: input.externalId,
      canonicalBody,
      normalizedScore100: ratingField.score100,
    })
  );

  return {
    normalizedScore100: ratingField.score100,
    canonicalBody,
    authorHandle,
    schemaDriftAdapted,
    sourceAttribution,
    dedupeDigestSha256,
    r38R24Envelope: {
      sourceChannel: input.sourceChannel,
      externalId: input.externalId,
      normalizedScore100: ratingField.score100,
      indexReadyR24: true,
      sentimentQueueR38: true,
    },
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.voc.feedback.ingested.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f58`,
      id: `voc-${dedupeDigestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        sourceChannel: input.sourceChannel,
        externalId: input.externalId,
        normalizedScore100: ratingField.score100,
        schemaDriftAdapted,
      },
    },
  };
}
