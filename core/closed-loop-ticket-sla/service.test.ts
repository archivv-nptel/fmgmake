import { describe, expect, test } from "vitest";
import {
  type AssigneeActor,
  COOLDOWN_DAYS,
  ClosedLoopServiceError,
  ClosedLoopTicketSlaService,
} from "./index";

const TENANT_A = "tenant-alpha";
const TENANT_B = "tenant-beta";

const AGENT_A: AssigneeActor = {
  actorId: "agent-01",
  tenantId: TENANT_A,
  role: "support_agent",
  displayName: "Asha Rao",
};

const VIEWER_A: AssigneeActor = {
  actorId: "viewer-01",
  tenantId: TENANT_A,
  role: "viewer",
};

const AGENT_B: AssigneeActor = {
  actorId: "agent-02",
  tenantId: TENANT_B,
  role: "support_agent",
};

describe("ClosedLoopTicketSlaService", () => {
  test("opens critical 4h SLA ticket with R38 empathetic draft for severe NPS detractor and skips promoters", () => {
    const service = new ClosedLoopTicketSlaService();
    const promoterResult = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-promoter",
      customerId: "cust-100",
      surveyType: "nps",
      score: 9,
      nowIso: "2026-01-10T10:00:00.000Z",
    });

    expect(promoterResult.triggered).toBe(false);
    expect(promoterResult.ticket).toBeNull();

    const detractorResult = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-detractor",
      customerId: "cust-101",
      customerName: "Priya Mehta",
      surveyType: "nps",
      score: 1,
      comment: "Checkout crashed twice during payment.",
      assignee: AGENT_A,
      generateReplyDraft: true,
      nowIso: "2026-01-10T10:00:00.000Z",
    });

    expect(detractorResult.triggered).toBe(true);
    expect(detractorResult.ticket?.integration).toBe("R21");
    expect(detractorResult.ticket?.severity).toBe("critical");
    expect(detractorResult.ticket?.slaHours).toBe(4);
    expect(detractorResult.ticket?.slaDeadlineIso).toBe("2026-01-10T14:00:00.000Z");
    expect(detractorResult.ticket?.replyDraft?.integration).toBe("R38");
    expect(detractorResult.ticket?.replyDraft?.body).toContain("Priya Mehta");
    expect(detractorResult.webhooks).toHaveLength(1);
    expect(detractorResult.webhooks[0]?.integration).toBe("R03");
    expect(detractorResult.notifications).toHaveLength(1);
    expect(detractorResult.notifications[0]?.integration).toBe("R26");
  });

  test("enforces R22 assignee ACL and blocks viewer or cross-tenant actors", () => {
    const service = new ClosedLoopTicketSlaService();

    expect(() =>
      service.ingestSurveyResponse({
        tenantId: TENANT_A,
        surveyId: "srv-acl-1",
        customerId: "cust-201",
        surveyType: "csat",
        score: 2,
        assignee: VIEWER_A,
      })
    ).toThrow(ClosedLoopServiceError);

    expect(() =>
      service.ingestSurveyResponse({
        tenantId: TENANT_A,
        surveyId: "srv-acl-2",
        customerId: "cust-202",
        surveyType: "csat",
        score: 1,
        assignee: AGENT_B,
      })
    ).toThrow(ClosedLoopServiceError);
  });

  test("tracks full lifecycle through rescue and computes accurate detractor rescue rate", () => {
    const service = new ClosedLoopTicketSlaService();

    const first = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-life-1",
      customerId: "cust-301",
      surveyType: "nps",
      score: 4,
      assignee: AGENT_A,
      nowIso: "2026-02-01T08:00:00.000Z",
    });
    const firstId = first.ticket?.ticketId ?? "";

    service.transitionTicket({
      tenantId: TENANT_A,
      ticketId: firstId,
      targetStatus: "in_progress",
      actor: AGENT_A,
      nowIso: "2026-02-01T09:00:00.000Z",
    });
    service.transitionTicket({
      tenantId: TENANT_A,
      ticketId: firstId,
      targetStatus: "resolved",
      actor: AGENT_A,
      nowIso: "2026-02-01T12:00:00.000Z",
    });
    const sentFirst = service.triggerPostResolutionReSurvey(
      TENANT_A,
      firstId,
      AGENT_A,
      "2026-02-01T13:00:00.000Z"
    );
    expect(sentFirst.sent).toBe(true);

    const outcomeFirst = service.recordReSurveyResponse({
      tenantId: TENANT_A,
      ticketId: firstId,
      score: 9,
      nowIso: "2026-02-02T10:00:00.000Z",
    });
    expect(outcomeFirst.rescued).toBe(true);
    expect(outcomeFirst.ticket.status).toBe("rescued");

    const second = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-life-2",
      customerId: "cust-302",
      surveyType: "csat",
      score: 2,
      assignee: AGENT_A,
      nowIso: "2026-02-01T08:00:00.000Z",
    });
    const secondId = second.ticket?.ticketId ?? "";

    service.transitionTicket({
      tenantId: TENANT_A,
      ticketId: secondId,
      targetStatus: "resolved",
      actor: AGENT_A,
      nowIso: "2026-02-01T11:00:00.000Z",
    });
    service.triggerPostResolutionReSurvey(TENANT_A, secondId, AGENT_A, "2026-02-01T12:00:00.000Z");
    const outcomeSecond = service.recordReSurveyResponse({
      tenantId: TENANT_A,
      ticketId: secondId,
      score: 2,
      nowIso: "2026-02-02T12:00:00.000Z",
    });
    expect(outcomeSecond.rescued).toBe(false);
    expect(outcomeSecond.ticket.status).toBe("unrescued");

    const metrics = service.computeRescueMetrics(TENANT_A);
    expect(metrics.totalTickets).toBe(2);
    expect(metrics.rescuedCount).toBe(1);
    expect(metrics.unrescuedCount).toBe(1);
    expect(metrics.rescueRate).toBe(0.5);
    expect(metrics.rescueRatePercent).toBe(50);
  });

  test("enforces strict 90-day anti-spam cooldown per customer on post-resolution re-surveys", () => {
    const service = new ClosedLoopTicketSlaService();

    const first = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-cd-1",
      customerId: "cust-repeat",
      surveyType: "csat",
      score: 1,
      assignee: AGENT_A,
      nowIso: "2026-03-01T00:00:00.000Z",
    });
    const firstId = first.ticket?.ticketId ?? "";
    service.transitionTicket({
      tenantId: TENANT_A,
      ticketId: firstId,
      targetStatus: "resolved",
      actor: AGENT_A,
      nowIso: "2026-03-01T02:00:00.000Z",
    });
    const firstDispatch = service.triggerPostResolutionReSurvey(
      TENANT_A,
      firstId,
      AGENT_A,
      "2026-03-01T03:00:00.000Z"
    );
    expect(firstDispatch.sent).toBe(true);

    const second = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-cd-2",
      customerId: "cust-repeat",
      surveyType: "csat",
      score: 2,
      assignee: AGENT_A,
      nowIso: "2026-04-01T00:00:00.000Z",
    });
    const secondId = second.ticket?.ticketId ?? "";
    service.transitionTicket({
      tenantId: TENANT_A,
      ticketId: secondId,
      targetStatus: "resolved",
      actor: AGENT_A,
      nowIso: "2026-04-01T02:00:00.000Z",
    });

    const suppressed = service.triggerPostResolutionReSurvey(
      TENANT_A,
      secondId,
      AGENT_A,
      "2026-04-01T03:00:00.000Z"
    );
    expect(suppressed.sent).toBe(false);
    expect(suppressed.reason).toBe("cooldown_active");
    expect(suppressed.cooldownDays).toBe(COOLDOWN_DAYS);
    expect(suppressed.nextEligibleAtIso).toBe("2026-05-30T03:00:00.000Z");

    const allowedAfterCooldown = service.triggerPostResolutionReSurvey(
      TENANT_A,
      secondId,
      AGENT_A,
      "2026-05-30T03:00:01.000Z"
    );
    expect(allowedAfterCooldown.sent).toBe(true);
  });

  test("detects SLA breaches and isolates tickets across tenants", () => {
    const service = new ClosedLoopTicketSlaService();

    const created = service.ingestSurveyResponse({
      tenantId: TENANT_A,
      surveyId: "srv-sla-1",
      customerId: "cust-500",
      surveyType: "nps",
      score: 0,
      assignee: AGENT_A,
      nowIso: "2026-06-01T00:00:00.000Z",
    });
    const ticketId = created.ticket?.ticketId ?? "";

    const breachCheck = service.detectSlaBreaches(TENANT_A, "2026-06-01T05:00:00.000Z");
    expect(breachCheck.breachedTickets).toHaveLength(1);
    expect(breachCheck.breachedTickets[0]?.slaBreached).toBe(true);
    expect(breachCheck.webhooks[0]?.eventType).toBe("ticket.sla_breached");
    expect(breachCheck.notifications[0]?.severity).toBe("critical");

    expect(() => service.getTicket(TENANT_B, ticketId)).toThrow(ClosedLoopServiceError);
    expect(service.listTickets(TENANT_B)).toHaveLength(0);
  });
});
