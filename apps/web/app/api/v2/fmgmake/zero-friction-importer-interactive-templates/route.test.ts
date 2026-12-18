import { beforeEach, describe, expect, test } from "vitest";
import { resetOnboardingService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.internal/api/v2/fmgmake/zero-friction-importer-interactive-templates";

function makeJsonPost(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("API Route /api/v2/fmgmake/zero-friction-importer-interactive-templates", () => {
  beforeEach(() => {
    resetOnboardingService();
  });

  test("GET overview returns feature metadata and persona-filtered templates", async () => {
    const response = await GET(new Request(`${BASE_URL}?persona=hr_recruiting`));
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      tableModel: string;
      cloudEventType: string;
      lcpSlaThresholdMs: number;
      templates: Array<{ templateId: string }>;
    };

    expect(payload.tableModel).toBe("fmgmake_onboarding_progress_f19");
    expect(payload.cloudEventType).toBe("com.meridian.r22.zero_friction_importer_interactive_templates.v1");
    expect(payload.lcpSlaThresholdMs).toBe(1200);
    expect(payload.templates).toHaveLength(1);
    expect(payload.templates[0]?.templateId).toBe("tpl-hr-candidate-intake");
  });

  test("POST start_session creates a session and returns 201", async () => {
    const response = await POST(
      makeJsonPost({
        action: "start_session",
        organizationId: "org_http_1",
        userId: "usr_42",
        persona: "saas_growth",
      })
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      session: {
        sessionId: string;
        organizationId: string;
        currentStep: string;
      };
    };

    expect(payload.session.organizationId).toBe("org_http_1");
    expect(payload.session.currentStep).toBe("welcome");
    expect(payload.session.sessionId).toBeTruthy();
  });

  test("POST import_form, select_template, and transition_step complete activation idempotently", async () => {
    const startRes = await POST(
      makeJsonPost({
        action: "start_session",
        organizationId: "org_flow",
        userId: "usr_1",
        persona: "saas_growth",
      })
    );
    const { session } = (await startRes.json()) as {
      session: { sessionId: string };
    };

    const importRes = await POST(
      makeJsonPost({
        action: "import_form",
        organizationId: "org_flow",
        sessionId: session.sessionId,
        sourceFormat: "typeform",
        idempotencyKey: "imp-1",
        payload: {
          title: "Lead Capture",
          fields: [{ id: "email", title: "Work Email", type: "email" }],
        },
      })
    );
    expect(importRes.status).toBe(200);
    const importPayload = (await importRes.json()) as {
      record: { currentStep: string };
      schema: { fields: Array<{ id: string }> };
    };
    expect(importPayload.record.currentStep).toBe("source_import");
    expect(importPayload.schema.fields).toHaveLength(1);

    const selectRes = await POST(
      makeJsonPost({
        action: "select_template",
        organizationId: "org_flow",
        sessionId: session.sessionId,
        templateId: "tpl-saas-demo-qualification",
      })
    );
    expect(selectRes.status).toBe(200);

    const previewRes = await POST(
      makeJsonPost({
        action: "transition_step",
        organizationId: "org_flow",
        sessionId: session.sessionId,
        targetStep: "live_preview",
        idempotencyKey: "prev-1",
      })
    );
    expect(previewRes.status).toBe(200);

    const activateRes = await POST(
      makeJsonPost({
        action: "transition_step",
        organizationId: "org_flow",
        sessionId: session.sessionId,
        targetStep: "activated",
        idempotencyKey: "act-1",
      })
    );
    expect(activateRes.status).toBe(200);
    const activatedPayload = (await activateRes.json()) as {
      record: { currentStep: string; activatedFormId: string | null };
      idempotentReplay: boolean;
    };
    expect(activatedPayload.record.currentStep).toBe("activated");
    expect(activatedPayload.record.activatedFormId).toBeTruthy();
    expect(activatedPayload.idempotentReplay).toBe(false);

    const replayRes = await POST(
      makeJsonPost({
        action: "transition_step",
        organizationId: "org_flow",
        sessionId: session.sessionId,
        targetStep: "activated",
        idempotencyKey: "act-1",
      })
    );
    expect(replayRes.status).toBe(200);
    const replayPayload = (await replayRes.json()) as {
      idempotentReplay: boolean;
    };
    expect(replayPayload.idempotentReplay).toBe(true);
  });

  test("POST record_lcp and GET lcp_summary track LCP < 1.2s SLA compliance", async () => {
    const startRes = await POST(
      makeJsonPost({
        action: "start_session",
        organizationId: "org_lcp",
        userId: "usr_lcp",
        persona: "product_research",
      })
    );
    const { session } = (await startRes.json()) as {
      session: { sessionId: string };
    };

    const lcpRes = await POST(
      makeJsonPost({
        action: "record_lcp",
        organizationId: "org_lcp",
        sessionId: session.sessionId,
        lcpMs: 920,
        route: "/onboarding/welcome",
      })
    );
    expect(lcpRes.status).toBe(200);

    const summaryRes = await GET(
      new Request(`${BASE_URL}?action=lcp_summary&organizationId=org_lcp&sessionId=${session.sessionId}`)
    );
    expect(summaryRes.status).toBe(200);
    const summaryPayload = (await summaryRes.json()) as {
      summary: {
        sampleCount: number;
        allWithinSla: boolean;
        averageLcpMs: number;
      };
    };
    expect(summaryPayload.summary.sampleCount).toBe(1);
    expect(summaryPayload.summary.allWithinSla).toBe(true);
    expect(summaryPayload.summary.averageLcpMs).toBe(920);
  });

  test("enforces tenant isolation across HTTP GET and POST requests", async () => {
    const startRes = await POST(
      makeJsonPost({
        action: "start_session",
        organizationId: "org_owner",
        userId: "usr_owner",
        persona: "event_ops",
      })
    );
    const { session } = (await startRes.json()) as {
      session: { sessionId: string };
    };

    const crossTenantGet = await GET(
      new Request(`${BASE_URL}?action=session&organizationId=org_intruder&sessionId=${session.sessionId}`)
    );
    expect(crossTenantGet.status).toBe(404);

    const crossTenantPost = await POST(
      makeJsonPost({
        action: "transition_step",
        organizationId: "org_intruder",
        sessionId: session.sessionId,
        targetStep: "source_import",
      })
    );
    expect(crossTenantPost.status).toBe(404);
  });

  test("returns 400 on missing organizationId, invalid JSON, or unknown action", async () => {
    const missingOrgRes = await POST(
      makeJsonPost({
        action: "start_session",
        userId: "usr_1",
        persona: "saas_growth",
      })
    );
    expect(missingOrgRes.status).toBe(400);

    const invalidJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const unknownActionRes = await POST(
      makeJsonPost({
        action: "unknown_op",
        organizationId: "org_x",
      })
    );
    expect(unknownActionRes.status).toBe(400);
  });
});
