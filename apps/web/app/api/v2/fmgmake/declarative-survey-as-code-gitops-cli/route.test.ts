import { describe, expect, test } from "vitest";
import { resetSurveyGitOpsService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/declarative-survey-as-code-gitops-cli";

function sampleSurveySpec(surveyId = "checkout-csat"): Record<string, unknown> {
  return {
    schemaVersion: "1.0",
    surveyId,
    title: "Checkout CSAT",
    metadata: { owner: "checkout", tier: "gold" },
    questions: [
      {
        id: "q1",
        type: "rating",
        label: "Rate your checkout experience",
        required: true,
        min: 1,
        max: 5,
        branches: [{ whenEquals: 1, targetQuestionId: "q2" }],
      },
      {
        id: "q2",
        type: "single_choice",
        label: "What went wrong?",
        required: false,
        options: ["Payment", "Shipping", "Other"],
      },
    ],
  };
}

function buildPostRequest(body: Record<string, unknown>, tenantId?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function buildGetRequest(query: string, tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(`${BASE_URL}${query}`, {
    method: "GET",
    headers,
  });
}

describe("Declarative Survey-as-Code GitOps CLI Route", () => {
  test("returns 401 when x-tenant-id header is missing", async () => {
    resetSurveyGitOpsService();

    const getRes = await GET(buildGetRequest("?action=list"));
    expect(getRes.status).toBe(401);

    const postRes = await POST(buildPostRequest({ action: "validate", spec: sampleSurveySpec() }));
    expect(postRes.status).toBe(401);
  });

  test("validates, lints, and serializes canonical survey JSON with deterministic FNV-1a hash", async () => {
    resetSurveyGitOpsService();
    const spec = sampleSurveySpec();

    const validateRes = await POST(buildPostRequest({ action: "validate", spec }, "tenant-1"));
    expect(validateRes.status).toBe(200);
    const validateBody: Record<string, unknown> = await validateRes.json();
    expect(validateBody["validation"]).toBeDefined();

    const lintRes = await POST(buildPostRequest({ action: "lint", spec }, "tenant-1"));
    expect(lintRes.status).toBe(200);

    const serializeRes = await POST(buildPostRequest({ action: "serialize", spec }, "tenant-1"));
    expect(serializeRes.status).toBe(200);
    const serializeBody: { export: { canonicalJson: string; schemaHash: string } } =
      await serializeRes.json();
    expect(serializeBody.export.schemaHash.startsWith("fnv1a-")).toBe(true);
    expect(serializeBody.export.canonicalJson).toContain('"surveyId":"checkout-csat"');
  });

  test("computes deterministic schema diff with breaking-change detection", async () => {
    resetSurveyGitOpsService();
    const baseSpec = sampleSurveySpec();
    const targetSpec = {
      ...baseSpec,
      questions: [
        {
          id: "q1",
          type: "text",
          label: "Describe your checkout experience",
          required: true,
        },
      ],
    };

    const diffRes = await POST(buildPostRequest({ action: "diff", baseSpec, targetSpec }, "tenant-1"));
    expect(diffRes.status).toBe(200);
    const diffBody: {
      diff: {
        hasBreakingChanges: boolean;
        removedQuestions: Array<{ id: string }>;
        breakingChanges: Array<{ code: string }>;
      };
    } = await diffRes.json();

    expect(diffBody.diff.hasBreakingChanges).toBe(true);
    expect(diffBody.diff.removedQuestions.map((q) => q.id)).toEqual(["q2"]);
    expect(diffBody.diff.breakingChanges.map((b) => b.code)).toContain("QUESTION_TYPE_CHANGED");
  });

  test("applies versioned GitOps deployment and serves state, export, and audit trail", async () => {
    resetSurveyGitOpsService();
    const applyRes = await POST(
      buildPostRequest(
        {
          action: "apply",
          spec: sampleSurveySpec("post-purchase"),
          commitSha: "9f8e7d6",
          prNumber: 42,
          actor: "release-bot",
          branch: "main",
        },
        "tenant-1"
      )
    );
    expect(applyRes.status).toBe(201);

    const stateRes = await GET(buildGetRequest("?action=state&surveyId=post-purchase", "tenant-1"));
    expect(stateRes.status).toBe(200);

    const exportRes = await GET(buildGetRequest("?action=export&surveyId=post-purchase", "tenant-1"));
    expect(exportRes.status).toBe(200);
    const exportBody: { export: { version: number; schemaHash: string } } = await exportRes.json();
    expect(exportBody.export.version).toBe(1);
    expect(exportBody.export.schemaHash.startsWith("fnv1a-")).toBe(true);

    const auditRes = await GET(buildGetRequest("?action=audit&surveyId=post-purchase", "tenant-1"));
    expect(auditRes.status).toBe(200);
    const auditBody: { auditTrail: Array<{ prNumber: number; actor: string }> } = await auditRes.json();
    expect(auditBody.auditTrail).toHaveLength(1);
    expect(auditBody.auditTrail[0]?.prNumber).toBe(42);
    expect(auditBody.auditTrail[0]?.actor).toBe("release-bot");
  });

  test("returns 403 on cross-tenant access and explicit tenantId mismatch", async () => {
    resetSurveyGitOpsService();
    const deployRes = await POST(
      buildPostRequest(
        {
          action: "apply",
          spec: sampleSurveySpec("tenant-owned-survey"),
          commitSha: "a1b2c3d",
          prNumber: 12,
          actor: "alice",
        },
        "tenant-a"
      )
    );
    expect(deployRes.status).toBe(201);

    const crossTenantState = await GET(
      buildGetRequest("?action=state&surveyId=tenant-owned-survey", "tenant-b")
    );
    expect(crossTenantState.status).toBe(403);

    const mismatchBody = await POST(
      buildPostRequest(
        {
          action: "validate",
          tenantId: "tenant-a",
          spec: sampleSurveySpec("tenant-owned-survey"),
        },
        "tenant-b"
      )
    );
    expect(mismatchBody.status).toBe(403);
  });
});
