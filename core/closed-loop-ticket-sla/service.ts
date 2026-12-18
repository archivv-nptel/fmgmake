import {
  type AssigneeActor,
  type AssigneeRole,
  ClosedLoopServiceError,
  type ClosedLoopTicket,
  type DetractorIngestionResult,
  type DetractorRescueMetrics,
  type EmpatheticReplyDraft,
  type R03WebhookPayload,
  type R26NotificationPayload,
  type ReSurveyDispatchResult,
  type ReSurveyOutcomeResult,
  type RecordReSurveyResponseInput,
  type SlaBreachCheckResult,
  type SurveyResponseInput,
  type SurveyType,
  type TicketSeverity,
  type TicketStatus,
  type TicketTransitionResult,
  type TransitionTicketInput,
  type WebhookEventType,
} from "./types";

export const COOLDOWN_DAYS = 90;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const COOLDOWN_MS = COOLDOWN_DAYS * MS_PER_DAY;

const SLA_HOURS_BY_SEVERITY: Record<TicketSeverity, number> = {
  critical: 4,
  standard: 24,
};

const ALLOWED_ASSIGNEE_ROLES: ReadonlySet<AssigneeRole> = new Set<AssigneeRole>([
  "support_agent",
  "ticket_owner",
  "team_lead",
  "admin",
]);

const VALID_TRANSITIONS: Record<TicketStatus, ReadonlySet<TicketStatus>> = {
  open: new Set<TicketStatus>(["in_progress", "resolved"]),
  in_progress: new Set<TicketStatus>(["resolved"]),
  resolved: new Set<TicketStatus>(["re_survey_sent"]),
  re_survey_sent: new Set<TicketStatus>(["rescued", "unrescued"]),
  rescued: new Set<TicketStatus>([]),
  unrescued: new Set<TicketStatus>([]),
};

export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function validateScoreRange(surveyType: SurveyType, score: number): void {
  if (!Number.isFinite(score)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Survey score must be a finite number.", 400);
  }
  if (surveyType === "nps" && (score < 0 || score > 10)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "NPS score must be between 0 and 10.", 400);
  }
  if (surveyType === "csat" && (score < 1 || score > 5)) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "CSAT score must be between 1 and 5.", 400);
  }
}

export function isDetractorScore(surveyType: SurveyType, score: number): boolean {
  if (surveyType === "nps") {
    return score <= 6;
  }
  return score <= 2;
}

export function isRescuedScore(surveyType: SurveyType, score: number): boolean {
  if (surveyType === "nps") {
    return score >= 7;
  }
  return score >= 4;
}

function classifySeverity(surveyType: SurveyType, score: number): TicketSeverity {
  if (surveyType === "nps" && score <= 2) {
    return "critical";
  }
  if (surveyType === "csat" && score <= 1) {
    return "critical";
  }
  return "standard";
}

function parseTimestamp(nowIso?: string): Date {
  if (!nowIso) {
    return new Date();
  }
  const parsed = new Date(nowIso);
  if (Number.isNaN(parsed.getTime())) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Invalid ISO timestamp provided.", 400);
  }
  return parsed;
}

function assertValidAssigneeAcl(tenantId: string, actor: AssigneeActor): void {
  if (!actor.actorId.trim()) {
    throw new ClosedLoopServiceError("VALIDATION_ERROR", "Assignee actorId is required.", 400);
  }
  if (actor.tenantId !== tenantId) {
    throw new ClosedLoopServiceError("FORBIDDEN", "Cross-tenant assignee ACL violation.", 403);
  }
  if (!ALLOWED_ASSIGNEE_ROLES.has(actor.role)) {
    throw new ClosedLoopServiceError(
      "FORBIDDEN",
      `Role '${actor.role}' is not permitted to own or mutate closed-loop tickets.`,
      403
    );
  }
}

function buildEmpatheticReplyDraft(
  ticketId: string,
  customerName: string,
  surveyType: SurveyType,
  score: number,
  comment: string,
  createdAtIso: string
): EmpatheticReplyDraft {
  const label = surveyType.toUpperCase();
  const commentLine = comment.trim() ? ` We carefully reviewed your note: "${comment.trim()}".` : "";
  const draftId = `r38_${fnv1aHash(`${ticketId}:${createdAtIso}`)}`;
  return {
    integration: "R38",
    draftId,
    ticketId,
    tone: "empathetic",
    subject: `We're sorry about your experience (Ticket ${ticketId})`,
    body: `Hi ${customerName}, thank you for sharing your ${label} feedback (${score}). We are truly sorry we fell short.${commentLine} A dedicated specialist is already investigating and will follow up promptly.`,
    createdAtIso,
  };
}

function buildWebhookPayload(
  eventType: WebhookEventType,
  ticket: ClosedLoopTicket,
  timestampIso: string,
  extra: Record<string, string | number | boolean | null>
): R03WebhookPayload {
  const payload: Record<string, string | number | boolean | null> = {
    ticketId: ticket.ticketId,
    customerId: ticket.customerId,
    status: ticket.status,
    severity: ticket.severity,
    slaDeadlineIso: ticket.slaDeadlineIso,
    slaBreached: ticket.slaBreached,
    ...extra,
  };
  const signature = fnv1aHash(`${ticket.tenantId}|${eventType}|${ticket.ticketId}|${timestampIso}`);
  const id = `r03_${fnv1aHash(`${signature}:${Object.keys(payload).length}`)}`;
  return {
    id,
    integration: "R03",
    eventType,
    tenantId: ticket.tenantId,
    ticketId: ticket.ticketId,
    timestampIso,
    signature,
    payload,
  };
}

function buildNotificationPayload(
  ticket: ClosedLoopTicket,
  severity: "info" | "warning" | "critical",
  title: string,
  body: string,
  timestampIso: string
): R26NotificationPayload {
  const recipientIds = ticket.assigneeId ? [ticket.assigneeId] : ["sla-triage-queue"];
  const channel = severity === "critical" ? "slack" : "in_app";
  const id = `r26_${fnv1aHash(`${ticket.tenantId}|${ticket.ticketId}|${title}|${timestampIso}`)}`;
  return {
    id,
    integration: "R26",
    channel,
    severity,
    tenantId: ticket.tenantId,
    recipientIds,
    title,
    body,
    timestampIso,
  };
}

function isSlaActiveStatus(status: TicketStatus): boolean {
  return status === "open" || status === "in_progress";
}

function cloneTicket(ticket: ClosedLoopTicket): ClosedLoopTicket {
  return {
    ...ticket,
    replyDraft: ticket.replyDraft ? { ...ticket.replyDraft } : null,
  };
}

export class ClosedLoopTicketSlaService {
  private readonly tickets = new Map<string, ClosedLoopTicket>();
  private readonly webhooksByTenant = new Map<string, R03WebhookPayload[]>();
  private readonly notificationsByTenant = new Map<string, R26NotificationPayload[]>();
  private readonly lastReSurveyByCustomer = new Map<string, string>();
  private sequence = 0;

  reset(): void {
    this.tickets.clear();
    this.webhooksByTenant.clear();
    this.notificationsByTenant.clear();
    this.lastReSurveyByCustomer.clear();
    this.sequence = 0;
  }

  ingestSurveyResponse(input: SurveyResponseInput): DetractorIngestionResult {
    validateScoreRange(input.surveyType, input.score);
    const now = parseTimestamp(input.nowIso);
    const nowIso = now.toISOString();

    if (!isDetractorScore(input.surveyType, input.score)) {
      return {
        triggered: false,
        reason: "Non-detractor survey score does not open a closed-loop ticket.",
        ticket: null,
        webhooks: [],
        notifications: [],
      };
    }

    if (input.assignee) {
      assertValidAssigneeAcl(input.tenantId, input.assignee);
    }

    const severity = classifySeverity(input.surveyType, input.score);
    const slaHours = SLA_HOURS_BY_SEVERITY[severity];
    const slaDeadlineIso = new Date(now.getTime() + slaHours * MS_PER_HOUR).toISOString();
    const ticketId = this.nextTicketId(input.tenantId, input.surveyId);
    const customerName = input.customerName?.trim() || "Valued Customer";
    const comment = input.comment?.trim() || "";
    const replyDraft = input.generateReplyDraft
      ? buildEmpatheticReplyDraft(ticketId, customerName, input.surveyType, input.score, comment, nowIso)
      : null;

    const ticket: ClosedLoopTicket = {
      ticketId,
      integration: "R21",
      tenantId: input.tenantId,
      surveyId: input.surveyId,
      customerId: input.customerId,
      customerName,
      surveyType: input.surveyType,
      initialScore: input.score,
      comment,
      severity,
      status: "open",
      assigneeId: input.assignee ? input.assignee.actorId : null,
      assigneeRole: input.assignee ? input.assignee.role : null,
      slaHours,
      slaDeadlineIso,
      slaBreached: false,
      slaBreachedAtIso: null,
      replyDraft,
      reSurveySentAtIso: null,
      reSurveyScore: null,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      resolvedAtIso: null,
    };

    this.tickets.set(ticketId, ticket);
    const webhook = buildWebhookPayload("ticket.opened", ticket, nowIso, {
      surveyType: ticket.surveyType,
      initialScore: ticket.initialScore,
      slaHours: ticket.slaHours,
    });
    const notifSeverity = severity === "critical" ? "critical" : "warning";
    const notification = buildNotificationPayload(
      ticket,
      notifSeverity,
      `Detractor ticket opened (${severity.toUpperCase()} - ${slaHours}h SLA)`,
      `Ticket ${ticketId} opened for ${customerName} (${input.surveyType.toUpperCase()} ${input.score}).`,
      nowIso
    );

    this.recordEvents(input.tenantId, [webhook], [notification]);
    return {
      triggered: true,
      reason: "Detractor response triggered automated R21 closed-loop ticket.",
      ticket: cloneTicket(ticket),
      webhooks: [webhook],
      notifications: [notification],
    };
  }

  transitionTicket(input: TransitionTicketInput): TicketTransitionResult {
    assertValidAssigneeAcl(input.tenantId, input.actor);
    const ticket = this.requireTenantTicket(input.tenantId, input.ticketId);
    const now = parseTimestamp(input.nowIso);
    const nowIso = now.toISOString();

    const allowedTargets = VALID_TRANSITIONS[ticket.status];
    if (!allowedTargets.has(input.targetStatus)) {
      throw new ClosedLoopServiceError(
        "INVALID_TRANSITION",
        `Cannot transition ticket from '${ticket.status}' to '${input.targetStatus}'.`,
        409
      );
    }

    const previousStatus = ticket.status;
    ticket.status = input.targetStatus;
    ticket.assigneeId = input.actor.actorId;
    ticket.assigneeRole = input.actor.role;
    ticket.updatedAtIso = nowIso;

    if (input.targetStatus === "resolved") {
      ticket.resolvedAtIso = nowIso;
    }

    const webhooks: R03WebhookPayload[] = [];
    const notifications: R26NotificationPayload[] = [];

    if (!ticket.slaBreached && now.getTime() > new Date(ticket.slaDeadlineIso).getTime()) {
      ticket.slaBreached = true;
      ticket.slaBreachedAtIso = nowIso;
      webhooks.push(
        buildWebhookPayload("ticket.sla_breached", ticket, nowIso, {
          previousStatus,
        })
      );
      notifications.push(
        buildNotificationPayload(
          ticket,
          "critical",
          `SLA breached for ticket ${ticket.ticketId}`,
          `Ticket ${ticket.ticketId} breached its ${ticket.slaHours}h SLA deadline.`,
          nowIso
        )
      );
    }

    webhooks.push(
      buildWebhookPayload("ticket.status_changed", ticket, nowIso, {
        previousStatus,
        newStatus: ticket.status,
        actorId: input.actor.actorId,
      })
    );
    notifications.push(
      buildNotificationPayload(
        ticket,
        "info",
        `Ticket ${ticket.ticketId} moved to ${ticket.status}`,
        `Status changed from ${previousStatus} to ${ticket.status} by ${input.actor.actorId}.`,
        nowIso
      )
    );

    this.recordEvents(input.tenantId, webhooks, notifications);
    return {
      ticket: cloneTicket(ticket),
      webhooks,
      notifications,
    };
  }

  triggerPostResolutionReSurvey(
    tenantId: string,
    ticketId: string,
    actor: AssigneeActor,
    nowIso?: string
  ): ReSurveyDispatchResult {
    assertValidAssigneeAcl(tenantId, actor);
    const ticket = this.requireTenantTicket(tenantId, ticketId);
    const now = parseTimestamp(nowIso);
    const timestampIso = now.toISOString();

    if (ticket.status !== "resolved") {
      throw new ClosedLoopServiceError(
        "INVALID_TRANSITION",
        "Post-resolution re-survey can only be sent when ticket status is 'resolved'.",
        409
      );
    }

    const customerKey = `${tenantId}:${ticket.customerId}`;
    const lastSentIso = this.lastReSurveyByCustomer.get(customerKey);
    if (lastSentIso) {
      const nextEligibleMs = new Date(lastSentIso).getTime() + COOLDOWN_MS;
      if (now.getTime() < nextEligibleMs) {
        const nextEligibleAtIso = new Date(nextEligibleMs).toISOString();
        const webhook = buildWebhookPayload("ticket.resurvey_suppressed_cooldown", ticket, timestampIso, {
          cooldownDays: COOLDOWN_DAYS,
          nextEligibleAtIso,
        });
        const notification = buildNotificationPayload(
          ticket,
          "warning",
          `Re-survey suppressed by ${COOLDOWN_DAYS}-day cooldown`,
          `Customer ${ticket.customerId} is on anti-spam cooldown until ${nextEligibleAtIso}.`,
          timestampIso
        );
        this.recordEvents(tenantId, [webhook], [notification]);
        return {
          sent: false,
          reason: "cooldown_active",
          ticket: cloneTicket(ticket),
          cooldownDays: COOLDOWN_DAYS,
          nextEligibleAtIso,
          webhooks: [webhook],
          notifications: [notification],
        };
      }
    }

    ticket.status = "re_survey_sent";
    ticket.reSurveySentAtIso = timestampIso;
    ticket.updatedAtIso = timestampIso;
    this.lastReSurveyByCustomer.set(customerKey, timestampIso);

    const webhook = buildWebhookPayload("ticket.resurvey_sent", ticket, timestampIso, {
      cooldownDays: COOLDOWN_DAYS,
    });
    const notification = buildNotificationPayload(
      ticket,
      "info",
      `Post-resolution re-survey sent for ${ticket.ticketId}`,
      `Re-survey dispatched to customer ${ticket.customerId}.`,
      timestampIso
    );
    this.recordEvents(tenantId, [webhook], [notification]);

    return {
      sent: true,
      reason: "sent",
      ticket: cloneTicket(ticket),
      cooldownDays: COOLDOWN_DAYS,
      nextEligibleAtIso: null,
      webhooks: [webhook],
      notifications: [notification],
    };
  }

  recordReSurveyResponse(input: RecordReSurveyResponseInput): ReSurveyOutcomeResult {
    const ticket = this.requireTenantTicket(input.tenantId, input.ticketId);
    validateScoreRange(ticket.surveyType, input.score);

    if (ticket.status !== "re_survey_sent") {
      throw new ClosedLoopServiceError(
        "INVALID_TRANSITION",
        "Re-survey response can only be recorded when ticket status is 're_survey_sent'.",
        409
      );
    }

    const nowIso = parseTimestamp(input.nowIso).toISOString();
    const rescued = isRescuedScore(ticket.surveyType, input.score);
    ticket.reSurveyScore = input.score;
    ticket.status = rescued ? "rescued" : "unrescued";
    ticket.updatedAtIso = nowIso;

    const eventType: WebhookEventType = rescued ? "ticket.rescued" : "ticket.unrescued";
    const webhook = buildWebhookPayload(eventType, ticket, nowIso, {
      reSurveyScore: input.score,
      rescued,
    });
    const notification = buildNotificationPayload(
      ticket,
      rescued ? "info" : "warning",
      rescued
        ? `Detractor rescued on ticket ${ticket.ticketId}`
        : `Detractor remained unrescued on ticket ${ticket.ticketId}`,
      `Re-survey score: ${input.score} (${ticket.surveyType.toUpperCase()}).`,
      nowIso
    );

    this.recordEvents(input.tenantId, [webhook], [notification]);
    return {
      ticket: cloneTicket(ticket),
      rescued,
      webhooks: [webhook],
      notifications: [notification],
    };
  }

  detectSlaBreaches(tenantId: string, nowIso?: string): SlaBreachCheckResult {
    const now = parseTimestamp(nowIso);
    const checkedAtIso = now.toISOString();
    const breachedTickets: ClosedLoopTicket[] = [];
    const webhooks: R03WebhookPayload[] = [];
    const notifications: R26NotificationPayload[] = [];

    for (const ticket of this.tickets.values()) {
      if (ticket.tenantId !== tenantId) {
        continue;
      }
      if (!isSlaActiveStatus(ticket.status) || ticket.slaBreached) {
        continue;
      }
      if (now.getTime() > new Date(ticket.slaDeadlineIso).getTime()) {
        ticket.slaBreached = true;
        ticket.slaBreachedAtIso = checkedAtIso;
        ticket.updatedAtIso = checkedAtIso;
        breachedTickets.push(cloneTicket(ticket));
        webhooks.push(
          buildWebhookPayload("ticket.sla_breached", ticket, checkedAtIso, {
            slaHours: ticket.slaHours,
          })
        );
        notifications.push(
          buildNotificationPayload(
            ticket,
            "critical",
            `SLA breached for ticket ${ticket.ticketId}`,
            `Ticket ${ticket.ticketId} passed its ${ticket.slaHours}h SLA deadline.`,
            checkedAtIso
          )
        );
      }
    }

    if (webhooks.length > 0 || notifications.length > 0) {
      this.recordEvents(tenantId, webhooks, notifications);
    }

    return {
      checkedAtIso,
      breachedTickets: breachedTickets.toSorted((a, b) => a.createdAtIso.localeCompare(b.createdAtIso)),
      webhooks,
      notifications,
    };
  }

  getTicket(tenantId: string, ticketId: string): ClosedLoopTicket {
    return cloneTicket(this.requireTenantTicket(tenantId, ticketId));
  }

  listTickets(tenantId: string, status?: TicketStatus): ClosedLoopTicket[] {
    const results: ClosedLoopTicket[] = [];
    for (const ticket of this.tickets.values()) {
      if (ticket.tenantId !== tenantId) {
        continue;
      }
      if (status && ticket.status !== status) {
        continue;
      }
      results.push(cloneTicket(ticket));
    }
    return results.toSorted((a, b) => a.createdAtIso.localeCompare(b.createdAtIso));
  }

  computeRescueMetrics(tenantId: string): DetractorRescueMetrics {
    const tenantTickets = this.listTickets(tenantId);
    const counts = {
      open: 0,
      in_progress: 0,
      resolved: 0,
      re_survey_sent: 0,
      rescued: 0,
      unrescued: 0,
    };
    let slaBreachedCount = 0;

    for (const ticket of tenantTickets) {
      counts[ticket.status] += 1;
      if (ticket.slaBreached) {
        slaBreachedCount += 1;
      }
    }

    const completedReSurveys = counts.rescued + counts.unrescued;
    const rawRate = completedReSurveys > 0 ? counts.rescued / completedReSurveys : 0;
    const rescueRate = Math.round(rawRate * 10000) / 10000;
    const rescueRatePercent = Math.round(rawRate * 10000) / 100;

    return {
      tenantId,
      totalTickets: tenantTickets.length,
      openCount: counts.open,
      inProgressCount: counts.in_progress,
      resolvedCount: counts.resolved,
      reSurveySentCount: counts.re_survey_sent,
      rescuedCount: counts.rescued,
      unrescuedCount: counts.unrescued,
      slaBreachedCount,
      rescueRate,
      rescueRatePercent,
    };
  }

  listWebhooks(tenantId: string): R03WebhookPayload[] {
    const entries = this.webhooksByTenant.get(tenantId) ?? [];
    return entries.map((item) => ({ ...item, payload: { ...item.payload } }));
  }

  listNotifications(tenantId: string): R26NotificationPayload[] {
    const entries = this.notificationsByTenant.get(tenantId) ?? [];
    return entries.map((item) => ({ ...item, recipientIds: [...item.recipientIds] }));
  }

  private nextTicketId(tenantId: string, surveyId: string): string {
    this.sequence += 1;
    const digest = fnv1aHash(`${tenantId}:${surveyId}:${this.sequence}`);
    return `r21_${digest}_${String(this.sequence).padStart(4, "0")}`;
  }

  private requireTenantTicket(tenantId: string, ticketId: string): ClosedLoopTicket {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      throw new ClosedLoopServiceError("NOT_FOUND", `Ticket '${ticketId}' was not found.`, 404);
    }
    if (ticket.tenantId !== tenantId) {
      throw new ClosedLoopServiceError("FORBIDDEN", "Cross-tenant ticket access is forbidden.", 403);
    }
    return ticket;
  }

  private recordEvents(
    tenantId: string,
    webhooks: R03WebhookPayload[],
    notifications: R26NotificationPayload[]
  ): void {
    const existingWebhooks = this.webhooksByTenant.get(tenantId) ?? [];
    existingWebhooks.push(...webhooks);
    this.webhooksByTenant.set(tenantId, existingWebhooks);

    const existingNotifications = this.notificationsByTenant.get(tenantId) ?? [];
    existingNotifications.push(...notifications);
    this.notificationsByTenant.set(tenantId, existingNotifications);
  }
}
