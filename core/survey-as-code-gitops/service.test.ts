import { describe, expect, test } from "vitest";
import {
  SurveyAsCodeGitOpsService,
  SurveyGitOpsError,
  type SurveySpec,
  deserializeCanonicalSurvey,
  diffSurveySpecs,
  fnv1aHash,
  lintSurveySpec,
  serializeCanonicalSurvey,
  validateSurveySpec,
} from "./index";

function createSampleSpec(): SurveySpec {
  return {
    schemaVersion: "1.0",
    surveyId: "nps-onboarding",
    title: "Onboarding NPS Survey",
    locale: "en-US",
    metadata: { team: "growth", env: "prod" },
    questions: [
      {
        id: "q1_score",
        type: "rating",
        label: "How likely are you to recommend us?",
        required: true,
        min: 0,
        max: 10,
        branches: [{ whenEquals: 10, targetQuestionId: "q2_reason" }],
      },
      {
        id: "q2_reason",
        type: "single_choice",
        label: "What did you like most?",
        required: false,
        options: ["Speed", "UI", "Support"],
      },
    ],
  };
}

describe("Survey-as-Code GitOps Core Service", () => {
  test("validates declarative survey specs and rejects malformed inputs", () => {
    const valid = validateSurveySpec(createSampleSpec());
    expect(valid.valid).toBe(true);
    expect(valid.errors).toHaveLength(0);
    expect(valid.spec?.surveyId).toBe("nps-onboarding");

    const invalid = validateSurveySpec({
      schemaVersion: "",
      surveyId: "bad-survey",
      title: 123,
      questions: [{ id: "", type: "invalid_type", label: "Oops", required: "yes" }],
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThanOrEqual(4);
  });

  test("CI linter detects duplicate IDs, missing labels, invalid branch targets, and missing choice options", () => {
    const brokenSpec: SurveySpec = {
      schemaVersion: "1.0",
      surveyId: "broken-ci",
      title: "   ",
      questions: [
        {
          id: "q1",
          type: "single_choice",
          label: "  ",
          required: true,
          options: [],
          branches: [{ whenEquals: "yes", targetQuestionId: "missing_q" }],
        },
        {
          id: "q1",
          type: "number",
          label: "Age",
          required: false,
          min: 50,
          max: 10,
        },
      ],
    };

    const report = lintSurveySpec(brokenSpec);
    expect(report.valid).toBe(false);
    const codes = report.issues.map((issue) => issue.code);
    expect(codes).toContain("DUPLICATE_QUESTION_ID");
    expect(codes).toContain("MISSING_LABEL");
    expect(codes).toContain("INVALID_BRANCH_TARGET");
    expect(codes).toContain("MISSING_CHOICE_OPTIONS");
    expect(codes).toContain("INVALID_NUMERIC_RANGE");
  });

  test("deterministic diff engine detects added, removed, modified questions and breaking changes", () => {
    const baseSpec = createSampleSpec();
    const targetSpec: SurveySpec = {
      ...baseSpec,
      questions: [
        {
          id: "q2_reason",
          type: "multi_choice",
          label: "What stood out most?",
          required: true,
          options: ["Speed", "UI"],
        },
        {
          id: "q3_followup",
          type: "text",
          label: "Any additional feedback?",
          required: false,
        },
      ],
    };

    const diff = diffSurveySpecs(baseSpec, targetSpec);
    expect(diff.changed).toBe(true);
    expect(diff.hasBreakingChanges).toBe(true);
    expect(diff.addedQuestions.map((q) => q.id)).toEqual(["q3_followup"]);
    expect(diff.removedQuestions.map((q) => q.id)).toEqual(["q1_score"]);
    expect(diff.modifiedQuestions.map((m) => m.questionId)).toEqual(["q2_reason"]);

    const breakingCodes = diff.breakingChanges.map((b) => b.code);
    expect(breakingCodes).toContain("QUESTION_REMOVED");
    expect(breakingCodes).toContain("QUESTION_TYPE_CHANGED");
    expect(breakingCodes).toContain("CHOICE_OPTION_REMOVED");
    expect(breakingCodes).toContain("REQUIRED_TIGHTENED");
  });

  test("guarantees 100% lossless round-trip canonical JSON serialization and deterministic FNV-1a hash", () => {
    const specA = createSampleSpec();
    const specB: SurveySpec = {
      ...specA,
      metadata: { env: "prod", team: "growth" },
    };

    const exportA = serializeCanonicalSurvey(specA);
    const exportB = serializeCanonicalSurvey(specB);

    expect(exportA.canonicalJson).toBe(exportB.canonicalJson);
    expect(exportA.schemaHash).toBe(exportB.schemaHash);
    expect(exportA.schemaHash).toBe(fnv1aHash(exportA.canonicalJson));

    const roundTripped = deserializeCanonicalSurvey(exportA.canonicalJson);
    expect(roundTripped).toEqual(specA);
    expect(serializeCanonicalSurvey(roundTripped).schemaHash).toBe(exportA.schemaHash);
  });

  test("applies versioned deployments with Git PR audit trail and blocks unapproved breaking edits", () => {
    const service = new SurveyAsCodeGitOpsService();
    const v1Spec = createSampleSpec();

    const first = service.applyDeployment("tenant-a", {
      spec: v1Spec,
      commitSha: "abc1234",
      prNumber: 101,
      actor: "alice",
      branch: "feat/survey-v1",
    });

    expect(first.state.version).toBe(1);
    expect(first.audit.commitSha).toBe("abc1234");
    expect(first.audit.prNumber).toBe(101);
    expect(first.audit.actor).toBe("alice");
    expect(first.audit.previousSchemaHash).toBeNull();

    const breakingV2: SurveySpec = {
      ...v1Spec,
      questions: [{ ...v1Spec.questions[0], branches: undefined }],
    };

    expect(() =>
      service.applyDeployment("tenant-a", {
        spec: breakingV2,
        commitSha: "def5678",
        prNumber: 102,
        actor: "bob",
      })
    ).toThrow(SurveyGitOpsError);

    const second = service.applyDeployment("tenant-a", {
      spec: breakingV2,
      commitSha: "def5678",
      prNumber: 102,
      actor: "bob",
      allowBreaking: true,
    });

    expect(second.state.version).toBe(2);
    expect(second.audit.previousSchemaHash).toBe(first.state.schemaHash);
    expect(second.audit.breakingChangesCount).toBe(1);
    expect(service.listAuditTrail("tenant-a", "nps-onboarding")).toHaveLength(2);
  });

  test("enforces strict cross-tenant isolation on survey state and deployments", () => {
    const service = new SurveyAsCodeGitOpsService();
    service.applyDeployment("tenant-alpha", {
      spec: createSampleSpec(),
      commitSha: "111aaaa",
      prNumber: 7,
      actor: "owner-alpha",
    });

    expect(() => service.getSurveyState("tenant-beta", "nps-onboarding")).toThrow(SurveyGitOpsError);
    expect(() =>
      service.applyDeployment("tenant-beta", {
        spec: createSampleSpec(),
        commitSha: "222bbbb",
        prNumber: 8,
        actor: "attacker-beta",
      })
    ).toThrow(SurveyGitOpsError);
  });
});
