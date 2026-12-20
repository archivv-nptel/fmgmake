import { sha256Hex } from "../crypto";
import type { SurveyGitopsCreateInput } from "./schemas";

export class BreakingMigrationRequiredError extends Error {
  public readonly statusCode: number;
  public readonly breakingReasons: readonly string[];

  constructor(breakingReasons: readonly string[]) {
    super(`Breaking schema edit detected without versioned migration: ${breakingReasons.join("; ")}`);
    this.name = "BreakingMigrationRequiredError";
    this.statusCode = 409;
    this.breakingReasons = breakingReasons;
  }
}

export interface SurveyGitopsEvaluation {
  readonly breakingChangeDetected: boolean;
  readonly diffSummary: {
    readonly addedIds: readonly string[];
    readonly removedIds: readonly string[];
    readonly typeChangedIds: readonly string[];
    readonly updatedLabelIds: readonly string[];
  };
  readonly gitAuditSha256: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.gitops.survey_schema.deployed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly surveySlug: string;
      readonly schemaVersion: string;
      readonly breakingChangeDetected: boolean;
      readonly gitAuditSha256: string;
    };
  };
}

export async function evaluateSurveyGitopsSpec(
  tenantId: string,
  input: SurveyGitopsCreateInput
): Promise<SurveyGitopsEvaluation> {
  const prevMap = new Map(input.previousQuestions.map((q) => [q.id, q]));
  const nextMap = new Map(input.nextQuestions.map((q) => [q.id, q]));

  const addedIds: string[] = [];
  const removedIds: string[] = [];
  const typeChangedIds: string[] = [];
  const updatedLabelIds: string[] = [];
  const breakingReasons: string[] = [];

  for (const [id, prev] of prevMap.entries()) {
    const next = nextMap.get(id);
    if (!next) {
      removedIds.push(id);
      breakingReasons.push(`removed question '${id}'`);
    } else if (next.type !== prev.type) {
      typeChangedIds.push(id);
      breakingReasons.push(`changed type of '${id}' (${prev.type} -> ${next.type})`);
    } else if (next.label !== prev.label) {
      updatedLabelIds.push(id);
    }
  }

  for (const id of nextMap.keys()) {
    if (!prevMap.has(id)) {
      addedIds.push(id);
    }
  }

  const breakingChangeDetected = breakingReasons.length > 0;
  if (breakingChangeDetected && !input.migrationVersion) {
    throw new BreakingMigrationRequiredError(breakingReasons);
  }

  const gitAuditSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      surveySlug: input.surveySlug,
      schemaVersion: input.schemaVersion,
      migrationVersion: input.migrationVersion ?? null,
      nextQuestions: input.nextQuestions,
    })
  );

  return {
    breakingChangeDetected,
    diffSummary: {
      addedIds,
      removedIds,
      typeChangedIds,
      updatedLabelIds,
    },
    gitAuditSha256,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.gitops.survey_schema.deployed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f65`,
      id: `git-${gitAuditSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        surveySlug: input.surveySlug,
        schemaVersion: input.schemaVersion,
        breakingChangeDetected,
        gitAuditSha256,
      },
    },
  };
}
