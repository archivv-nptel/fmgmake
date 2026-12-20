import { sha256Hex } from "../crypto";
import type { ProgressiveProfileUpsertInput } from "./schemas";

export class ProgressiveProfilingError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ProgressiveProfilingError";
    this.statusCode = statusCode;
  }
}

export interface ProgressiveProfileEvaluation {
  readonly answeredQuestionIds: readonly string[];
  readonly traits: Record<string, { value: string; consentVersion: string; consentPurpose: string }>;
  readonly nextQuestionId: string | null;
  readonly profileFillPercent: number;
  readonly r26SyncDigest: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.profiling.drip.updated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly userId: string;
      readonly nextQuestionId: string | null;
      readonly profileFillPercent: number;
    };
  };
}

export async function evaluateProgressiveProfile(
  tenantId: string,
  input: ProgressiveProfileUpsertInput,
  existingAnswered: readonly string[],
  existingTraits: Record<string, { value: string; consentVersion: string; consentPurpose: string }>
): Promise<ProgressiveProfileEvaluation> {
  if (!input.consentGranted) {
    throw new ProgressiveProfilingError(
      "Explicit zero-party consent is required before storing or dripping profile traits",
      403
    );
  }

  const answeredSet = new Set<string>(existingAnswered);
  const nextTraits: Record<string, { value: string; consentVersion: string; consentPurpose: string }> = {
    ...existingTraits,
  };

  if (input.submittedAnswer) {
    if (answeredSet.has(input.submittedAnswer.questionId)) {
      throw new ProgressiveProfilingError(
        `Question ${input.submittedAnswer.questionId} was already answered for user ${input.userId}; repeat drip prevented`,
        409
      );
    }
    answeredSet.add(input.submittedAnswer.questionId);
    nextTraits[input.submittedAnswer.traitKey] = {
      value: input.submittedAnswer.value,
      consentVersion: input.consentVersion,
      consentPurpose: input.consentPurpose,
    };
  }

  const unanswered = input.questionBank.filter((q) => !answeredSet.has(q.questionId));
  const nextQuestionId = unanswered.length > 0 ? unanswered[0].questionId : null;
  const totalQuestions = input.questionBank.length;
  const answeredFromBank = input.questionBank.filter((q) => answeredSet.has(q.questionId)).length;
  const profileFillPercent = Number(((answeredFromBank / totalQuestions) * 100).toFixed(2));
  const answeredQuestionIds = Array.from(answeredSet);

  const r26SyncDigest = await sha256Hex(
    JSON.stringify({
      tenantId,
      userId: input.userId,
      answeredQuestionIds,
      consentVersion: input.consentVersion,
    })
  );

  return {
    answeredQuestionIds,
    traits: nextTraits,
    nextQuestionId,
    profileFillPercent,
    r26SyncDigest,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.profiling.drip.updated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f53`,
      id: `zpd-${r26SyncDigest.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        userId: input.userId,
        nextQuestionId,
        profileFillPercent,
      },
    },
  };
}
