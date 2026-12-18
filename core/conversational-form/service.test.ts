import { describe, expect, test } from "vitest";
import {
  AdaptiveConversationalFormService,
  ConversationalFormError,
  MAX_CLARIFICATION_TURNS_PER_SLOT,
  R38_EXTRACTION_CONTRACT_VERSION,
  fnv1aHash,
} from "./index";
import type { RebacActorContext, SlotDefinition } from "./index";

const TENANT_A_OWNER: RebacActorContext = {
  tenantId: "tenant_alpha",
  actorId: "actor_1",
  roles: ["owner"],
};

const TENANT_A_VIEWER: RebacActorContext = {
  tenantId: "tenant_alpha",
  actorId: "actor_viewer",
  roles: ["viewer"],
};

const TENANT_B_OWNER: RebacActorContext = {
  tenantId: "tenant_beta",
  actorId: "actor_2",
  roles: ["owner"],
};

const FULL_SLOTS: readonly SlotDefinition[] = [
  {
    key: "fullName",
    label: "Full Name",
    prompt: "What is your full name?",
    type: "text",
    required: true,
    minLength: 2,
    maxLength: 80,
  },
  {
    key: "age",
    label: "Age",
    prompt: "How old are you?",
    type: "number",
    required: true,
    min: 18,
    max: 120,
  },
  {
    key: "email",
    label: "Email",
    prompt: "What is your email address?",
    type: "email",
    required: true,
  },
  {
    key: "plan",
    label: "Plan",
    prompt: "Choose a plan (starter, pro, enterprise).",
    type: "enum",
    required: true,
    enumOptions: ["starter", "pro", "enterprise"],
  },
  {
    key: "newsletter",
    label: "Newsletter",
    prompt: "Subscribe to updates?",
    type: "boolean",
    required: false,
  },
];

describe("AdaptiveConversationalFormService (R22-F45)", () => {
  test("creates a session with deterministic FNV-1a IDs and pending slots", () => {
    const service = new AdaptiveConversationalFormService();
    const session = service.createSession(TENANT_A_OWNER, {
      formId: "onboarding_v1",
      slots: FULL_SLOTS,
    });

    expect(session.sessionId).toMatch(/^cfs_[0-9a-f]{16}$/);
    expect(fnv1aHash("r22-f45")).toHaveLength(8);
    expect(session.fsmState).toBe("collecting");
    expect(session.activeSlotKey).toBe("fullName");
    expect(session.telemetry.completionPercentage).toBe(0);
    expect(session.telemetry.validParseRate).toBe(0);
    expect(session.slotStates["fullName"]?.status).toBe("pending");
  });

  test("validates all 5 slot types with R38 JSON extraction and completes the form", () => {
    const service = new AdaptiveConversationalFormService();
    const created = service.createSession(TENANT_A_OWNER, {
      formId: "onboarding_v1",
      slots: FULL_SLOTS,
    });

    const t1 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: '{"fullName":"Aarav Sharma"}',
    });
    expect(t1.extraction.contractVersion).toBe(R38_EXTRACTION_CONTRACT_VERSION);
    expect(t1.extraction.valid).toBe(true);
    expect(t1.extraction.extractedValue).toBe("Aarav Sharma");
    expect(t1.session.activeSlotKey).toBe("age");

    const t2 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "29",
    });
    expect(t2.extraction.extractedValue).toBe(29);
    expect(t2.session.activeSlotKey).toBe("email");

    const t3 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: '{"value":"AARAV@EXAMPLE.COM"}',
    });
    expect(t3.extraction.extractedValue).toBe("aarav@example.com");

    const t4 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "PRO",
    });
    expect(t4.extraction.extractedValue).toBe("pro");

    const t5 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "yes",
    });
    expect(t5.extraction.extractedValue).toBe(true);
    expect(t5.session.fsmState).toBe("completed");
    expect(t5.session.activeSlotKey).toBeNull();
    expect(t5.session.telemetry.completionPercentage).toBe(100);
    expect(t5.session.telemetry.validParseRate).toBe(100);
  });

  test("enforces hard max-2-turn cap on required slots and recovers via structured widget", () => {
    const service = new AdaptiveConversationalFormService();
    const created = service.createSession(TENANT_A_OWNER, {
      formId: "email_capture",
      slots: [
        {
          key: "email",
          label: "Work Email",
          prompt: "Enter your work email.",
          type: "email",
          required: true,
        },
      ],
    });

    expect(MAX_CLARIFICATION_TURNS_PER_SLOT).toBe(2);

    const attempt1 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "not-an-email",
    });
    expect(attempt1.fallbackTriggered).toBe(false);
    expect(attempt1.session.slotStates["email"]?.status).toBe("clarifying");
    expect(attempt1.session.slotStates["email"]?.clarificationAttempts).toBe(1);

    const attempt2 = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "still-invalid",
    });
    expect(attempt2.fallbackTriggered).toBe(true);
    expect(attempt2.session.fsmState).toBe("fallback_required");
    expect(attempt2.session.slotStates["email"]?.status).toBe("fallback_widget");
    expect(attempt2.session.telemetry.fallbackTriggeredCount).toBe(1);

    expect(() =>
      service.submitTurn(TENANT_A_OWNER, {
        sessionId: created.sessionId,
        userMessage: "third@loop.com",
      })
    ).toThrow(ConversationalFormError);

    const recovered = service.resolveFallback(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      slotKey: "email",
      action: "widget_submit",
      value: "valid@company.com",
    });
    expect(recovered.fsmState).toBe("completed");
    expect(recovered.slotStates["email"]?.status).toBe("filled");
    expect(recovered.slotStates["email"]?.value).toBe("valid@company.com");
  });

  test("auto-skips optional slots after 2 failed clarification turns and continues", () => {
    const service = new AdaptiveConversationalFormService();
    const created = service.createSession(TENANT_A_OWNER, {
      formId: "optional_skip_form",
      slots: [
        {
          key: "optIn",
          label: "Opt In",
          prompt: "Opt in to SMS?",
          type: "boolean",
          required: false,
        },
        {
          key: "name",
          label: "Name",
          prompt: "Your name?",
          type: "text",
          required: true,
        },
      ],
    });

    service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "maybe",
    });
    const secondFail = service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "later",
    });

    expect(secondFail.fallbackTriggered).toBe(true);
    expect(secondFail.session.slotStates["optIn"]?.status).toBe("skipped");
    expect(secondFail.session.fsmState).toBe("collecting");
    expect(secondFail.session.activeSlotKey).toBe("name");
    expect(secondFail.session.telemetry.skippedSlotCount).toBe(1);
    expect(secondFail.session.telemetry.completionPercentage).toBe(50);
  });

  test("exports structured JSON with accurate telemetry and parse rate", () => {
    const service = new AdaptiveConversationalFormService();
    const created = service.createSession(TENANT_A_OWNER, {
      formId: "telemetry_form",
      slots: [
        {
          key: "seats",
          label: "Seats",
          prompt: "How many seats?",
          type: "number",
          required: true,
          min: 1,
        },
        {
          key: "tier",
          label: "Tier",
          prompt: "Select tier.",
          type: "enum",
          required: true,
          enumOptions: ["basic", "scale"],
        },
      ],
    });

    service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "zero",
    });
    service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "10",
    });
    service.submitTurn(TENANT_A_OWNER, {
      sessionId: created.sessionId,
      userMessage: "scale",
    });

    const exported = service.exportStructuredJson(TENANT_A_OWNER, created.sessionId);
    expect(exported.contractVersion).toBe(R38_EXTRACTION_CONTRACT_VERSION);
    expect(exported.completionPercentage).toBe(100);
    expect(exported.validParseRate).toBe(66.67);
    expect(exported.values).toEqual({ seats: 10, tier: "scale" });
    expect(exported.fallbackSlots).toEqual([]);
    expect(exported.skippedSlots).toEqual([]);
  });

  test("enforces ReBAC tenant isolation and role-based delete permissions", () => {
    const service = new AdaptiveConversationalFormService();
    const created = service.createSession(TENANT_A_OWNER, {
      formId: "isolated_form",
      slots: [
        {
          key: "title",
          label: "Title",
          prompt: "Title?",
          type: "text",
          required: true,
        },
      ],
    });

    expect(() => service.getSession(TENANT_B_OWNER, created.sessionId)).toThrow(ConversationalFormError);
    expect(service.listSessions(TENANT_B_OWNER)).toHaveLength(0);
    expect(service.listSessions(TENANT_A_VIEWER)).toHaveLength(1);

    expect(() => service.deleteSession(TENANT_A_VIEWER, created.sessionId)).toThrow(ConversationalFormError);

    const deleted = service.deleteSession(TENANT_A_OWNER, created.sessionId);
    expect(deleted).toEqual({ deleted: true, sessionId: created.sessionId });
    expect(() => service.getSession(TENANT_A_OWNER, created.sessionId)).toThrow(ConversationalFormError);
  });

  test("rejects invalid slot schemas such as duplicate keys or empty enum options", () => {
    const service = new AdaptiveConversationalFormService();

    expect(() =>
      service.createSession(TENANT_A_OWNER, {
        formId: "bad_enum",
        slots: [
          {
            key: "choice",
            label: "Choice",
            prompt: "Pick one",
            type: "enum",
            required: true,
          },
        ],
      })
    ).toThrow(ConversationalFormError);

    expect(() =>
      service.createSession(TENANT_A_OWNER, {
        formId: "dup_keys",
        slots: [
          {
            key: "dup",
            label: "One",
            prompt: "One",
            type: "text",
            required: true,
          },
          {
            key: "dup",
            label: "Two",
            prompt: "Two",
            type: "text",
            required: true,
          },
        ],
      })
    ).toThrow(ConversationalFormError);
  });
});
