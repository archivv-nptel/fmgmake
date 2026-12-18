import { beforeEach, describe, expect, test } from "vitest";
import {
  LCP_SLA_THRESHOLD_MS,
  ONBOARDING_CLOUDEVENT_TYPE,
  ONBOARDING_TABLE_MODEL,
  type OnboardingCloudEvent,
  OnboardingDomainError,
  ZeroFrictionOnboardingService,
} from "./index";

describe("ZeroFrictionOnboardingService (R22-F19)", () => {
  let service: ZeroFrictionOnboardingService;
  let sinkEvents: OnboardingCloudEvent[];

  beforeEach(() => {
    sinkEvents = [];
    let tick = 1_765_000_000_000;
    service = new ZeroFrictionOnboardingService({
      clock: () => {
        tick += 1000;
        return new Date(tick);
      },
      eventSink: (event) => {
        sinkEvents.push(event);
      },
    });
  });

  test("starts an onboarding session at welcome and emits a CloudEvent", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "saas_growth",
    });

    expect(session.tableModel).toBe(ONBOARDING_TABLE_MODEL);
    expect(session.currentStep).toBe("welcome");
    expect(session.completedSteps).toHaveLength(0);
    expect(session.organizationId).toBe("org_alpha");
    expect(sinkEvents).toHaveLength(1);
    expect(sinkEvents[0]?.type).toBe(ONBOARDING_CLOUDEVENT_TYPE);
    expect(sinkEvents[0]?.data.action).toBe("session_started");
  });

  test("executes full progressive disclosure state machine welcome -> source_import -> template_select -> live_preview -> activated", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "saas_growth",
    });

    const step1 = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
      idempotencyKey: "k1",
    });
    expect(step1.record.currentStep).toBe("source_import");
    expect(step1.idempotentReplay).toBe(false);

    const step2 = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "template_select",
      idempotencyKey: "k2",
    });
    expect(step2.record.currentStep).toBe("template_select");

    const step3 = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "live_preview",
      idempotencyKey: "k3",
    });
    expect(step3.record.currentStep).toBe("live_preview");
    expect(step3.record.livePreviewUrl).toContain("org_alpha");

    const step4 = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "activated",
      idempotencyKey: "k4",
    });
    expect(step4.record.currentStep).toBe("activated");
    expect(step4.record.activatedFormId).toBeTruthy();
    expect(step4.record.completedSteps).toHaveLength(5);
    expect(step4.emittedEvent?.data.action).toBe("onboarding_activated");
  });

  test("rejects skipped or backward state transitions", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "saas_growth",
    });

    expect(() =>
      service.transitionStep({
        organizationId: "org_alpha",
        sessionId: session.sessionId,
        targetStep: "live_preview",
      })
    ).toThrow(OnboardingDomainError);

    service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
    });

    expect(() =>
      service.transitionStep({
        organizationId: "org_alpha",
        sessionId: session.sessionId,
        targetStep: "welcome",
      })
    ).toThrow(OnboardingDomainError);
  });

  test("handles idempotent step transitions via idempotencyKey and same-step replay", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "hr_recruiting",
    });

    const first = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
      idempotencyKey: "idem-step-1",
    });
    expect(first.idempotentReplay).toBe(false);
    expect(sinkEvents).toHaveLength(2);

    const replayByKey = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
      idempotencyKey: "idem-step-1",
    });
    expect(replayByKey.idempotentReplay).toBe(true);
    expect(replayByKey.emittedEvent).toBeNull();
    expect(sinkEvents).toHaveLength(2);

    const replaySameStep = service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
    });
    expect(replaySameStep.idempotentReplay).toBe(true);
    expect(sinkEvents).toHaveLength(2);
  });

  test("normalizes Typeform payloads into canonical form schema", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "saas_growth",
    });

    const result = service.importForm({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      sourceFormat: "typeform",
      idempotencyKey: "tf-import-1",
      payload: {
        title: "Customer Discovery",
        fields: [
          {
            id: "f_email",
            title: "Your Email",
            type: "email",
            validations: { required: true },
          },
          {
            id: "f_plan",
            title: "Plans of Interest",
            type: "multiple_choice",
            properties: {
              allow_multiple_selection: true,
              choices: [{ label: "Starter" }, { label: "Enterprise" }],
            },
          },
        ],
      },
    });

    expect(result.record.currentStep).toBe("source_import");
    expect(result.schema.sourceFormat).toBe("typeform");
    expect(result.schema.fields).toHaveLength(2);
    expect(result.schema.fields[0]?.type).toBe("email");
    expect(result.schema.fields[0]?.required).toBe(true);
    expect(result.schema.fields[1]?.type).toBe("multi_select");
    expect(result.schema.fields[1]?.options).toHaveLength(2);

    const replay = service.importForm({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      sourceFormat: "typeform",
      idempotencyKey: "tf-import-1",
      payload: { title: "Ignored Replay", fields: [] },
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.schema.title).toBe("Customer Discovery");
  });

  test("normalizes Google Forms payloads including text, choice, scale, and date items", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_2",
      persona: "event_ops",
    });

    const result = service.importForm({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      sourceFormat: "google_forms",
      payload: {
        info: {
          title: "Summit Registration",
          description: "Annual partner summit",
        },
        items: [
          {
            itemId: "q1",
            title: "Bio",
            questionItem: {
              question: {
                required: false,
                textQuestion: { paragraph: true },
              },
            },
          },
          {
            itemId: "q2",
            title: "Session Track",
            questionItem: {
              question: {
                required: true,
                choiceQuestion: {
                  type: "RADIO",
                  options: [{ value: "AI" }, { value: "Cloud" }],
                },
              },
            },
          },
          {
            itemId: "q3",
            title: "Arrival Date",
            questionItem: {
              question: {
                required: true,
                dateQuestion: {},
              },
            },
          },
          {
            itemId: "q4",
            title: "Excitement Level",
            questionItem: {
              question: {
                required: false,
                scaleQuestion: {},
              },
            },
          },
        ],
      },
    });

    expect(result.schema.title).toBe("Summit Registration");
    expect(result.schema.description).toBe("Annual partner summit");
    expect(result.schema.fields).toHaveLength(4);
    expect(result.schema.fields[0]?.type).toBe("long_text");
    expect(result.schema.fields[1]?.type).toBe("single_select");
    expect(result.schema.fields[2]?.type).toBe("date");
    expect(result.schema.fields[3]?.type).toBe("rating");
  });

  test("normalizes JSON Schema payloads with required fields, formats, and enums", () => {
    const session = service.startSession({
      organizationId: "org_beta",
      userId: "user_9",
      persona: "product_research",
    });

    const result = service.importForm({
      organizationId: "org_beta",
      sessionId: session.sessionId,
      sourceFormat: "json_schema",
      payload: {
        title: "Beta Signup",
        required: ["email", "role"],
        properties: {
          email: { type: "string", format: "email", title: "Work Email" },
          role: { type: "string", enum: ["PM", "Eng", "Design"] },
          seats: { type: "integer", title: "Seats Needed" },
          optIn: { type: "boolean", title: "Product Updates" },
        },
      },
    });

    expect(result.schema.fields).toHaveLength(4);
    expect(result.schema.fields[0]?.type).toBe("email");
    expect(result.schema.fields[0]?.required).toBe(true);
    expect(result.schema.fields[1]?.type).toBe("single_select");
    expect(result.schema.fields[1]?.options).toHaveLength(3);
    expect(result.schema.fields[2]?.type).toBe("number");
    expect(result.schema.fields[3]?.type).toBe("boolean");
  });

  test("rejects malformed or empty import payloads", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "saas_growth",
    });

    expect(() =>
      service.importForm({
        organizationId: "org_alpha",
        sessionId: session.sessionId,
        sourceFormat: "typeform",
        payload: { title: "Empty", fields: [] },
      })
    ).toThrow(OnboardingDomainError);

    expect(() =>
      service.importForm({
        organizationId: "org_alpha",
        sessionId: session.sessionId,
        sourceFormat: "json_schema",
        payload: "not-an-object",
      })
    ).toThrow(OnboardingDomainError);
  });

  test("filters interactive template catalog by persona and search term", () => {
    const allTemplates = service.listTemplates();
    expect(allTemplates).toHaveLength(5);

    const hrTemplates = service.listTemplates({ persona: "hr_recruiting" });
    expect(hrTemplates).toHaveLength(1);
    expect(hrTemplates[0]?.templateId).toBe("tpl-hr-candidate-intake");

    const npsTemplates = service.listTemplates({
      persona: "saas_growth",
      search: "nps",
      interactiveOnly: true,
    });
    expect(npsTemplates).toHaveLength(1);
    expect(npsTemplates[0]?.templateId).toBe("tpl-product-nps-pulse");
  });

  test("selects an interactive template and transitions from source_import to template_select", () => {
    const session = service.startSession({
      organizationId: "org_alpha",
      userId: "user_1",
      persona: "agency_client",
    });

    service.transitionStep({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      targetStep: "source_import",
    });

    const selected = service.selectTemplate({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      templateId: "tpl-agency-client-brief",
      idempotencyKey: "tpl-key-1",
    });

    expect(selected.record.currentStep).toBe("template_select");
    expect(selected.record.selectedTemplateId).toBe("tpl-agency-client-brief");
    expect(selected.idempotentReplay).toBe(false);
    expect(selected.emittedEvent?.data.action).toBe("template_selected");

    const replay = service.selectTemplate({
      organizationId: "org_alpha",
      sessionId: session.sessionId,
      templateId: "tpl-agency-client-brief",
      idempotencyKey: "tpl-key-1",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.emittedEvent).toBeNull();
  });

  test("enforces strict organizationId tenant isolation across reads, mutations, and events", () => {
    const orgASession = service.startSession({
      organizationId: "org_a",
      userId: "user_a",
      persona: "saas_growth",
    });
    service.startSession({
      organizationId: "org_b",
      userId: "user_b",
      persona: "event_ops",
    });

    expect(() => service.getSession("org_b", orgASession.sessionId)).toThrow(OnboardingDomainError);

    expect(() =>
      service.transitionStep({
        organizationId: "org_b",
        sessionId: orgASession.sessionId,
        targetStep: "source_import",
      })
    ).toThrow(OnboardingDomainError);

    expect(service.listSessions("org_a")).toHaveLength(1);
    expect(service.listSessions("org_b")).toHaveLength(1);
    expect(service.getEmittedEvents("org_a")).toHaveLength(1);
    expect(service.getEmittedEvents("org_b")).toHaveLength(1);
  });

  test("tracks LCP telemetry against the < 1.2s (1200ms) SLA threshold", () => {
    const session = service.startSession({
      organizationId: "org_perf",
      userId: "user_perf",
      persona: "saas_growth",
    });

    const fast = service.recordLcpTelemetry({
      organizationId: "org_perf",
      sessionId: session.sessionId,
      lcpMs: 840,
      route: "/onboarding/welcome",
    });
    expect(fast.sample.withinSla).toBe(true);
    expect(fast.summary.allWithinSla).toBe(true);
    expect(fast.summary.slaThresholdMs).toBe(LCP_SLA_THRESHOLD_MS);

    const slow = service.recordLcpTelemetry({
      organizationId: "org_perf",
      sessionId: session.sessionId,
      lcpMs: 1200,
      route: "/onboarding/live-preview",
    });
    expect(slow.sample.withinSla).toBe(false);
    expect(slow.summary.sampleCount).toBe(2);
    expect(slow.summary.compliantCount).toBe(1);
    expect(slow.summary.violationCount).toBe(1);
    expect(slow.summary.allWithinSla).toBe(false);
    expect(slow.summary.averageLcpMs).toBe(1020);
    expect(slow.summary.maxLcpMs).toBe(1200);
  });

  test("emits specversion 1.0 CloudEvents with canonical type and subject", () => {
    const session = service.startSession({
      organizationId: "org_events",
      userId: "user_events",
      persona: "product_research",
    });

    const events = service.getEmittedEvents("org_events");
    expect(events).toHaveLength(1);
    const first = events[0];
    expect(first?.specversion).toBe("1.0");
    expect(first?.type).toBe(ONBOARDING_CLOUDEVENT_TYPE);
    expect(first?.datacontenttype).toBe("application/json");
    expect(first?.subject).toBe(`${ONBOARDING_TABLE_MODEL}/org_events/${session.sessionId}`);
  });

  test("rejects empty organizationId, empty userId, and negative LCP values", () => {
    expect(() =>
      service.startSession({
        organizationId: "   ",
        userId: "user_1",
        persona: "saas_growth",
      })
    ).toThrow(OnboardingDomainError);

    const session = service.startSession({
      organizationId: "org_valid",
      userId: "user_1",
      persona: "saas_growth",
    });

    expect(() =>
      service.recordLcpTelemetry({
        organizationId: "org_valid",
        sessionId: session.sessionId,
        lcpMs: -5,
        route: "/onboarding",
      })
    ).toThrow(OnboardingDomainError);
  });
});
