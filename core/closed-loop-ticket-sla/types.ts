export type SurveyType = "nps" | "csat";

export type TicketSeverity = "critical" | "standard";

export type TicketStatus = "open" | "in_progress" | "resolved" | "re_survey_sent" | "rescued" | "unrescued";

export type AssigneeRole = "support_agent" | "ticket_owner" | "team_lead" | "admin" | "viewer";

export interface AssigneeActor {
  actorId: string;
  tenantId: string;
  role: AssigneeRole;
  displayName?: string;
}

export interface SurveyResponseInput {
  tenantId: string;
  surveyId: string;
  customerId: string;
  customerName?: string;
  surveyType: SurveyType;
  score: number;
  comment?: string;
  assignee?: AssigneeActor;
  generateReplyDraft?: boolean;
  nowIso?: string;
}

export interface EmpatheticReplyDraft {
  integration: "R38";
  draftId: string;
  ticketId: string;
  tone: "empathetic";
  subject: string;
  body: string;
  createdAtIso: string;
}

export interface ClosedLoopTicket {
  ticketId: string;
  integration: "R21";
  tenantId: string;
  surveyId: string;
  customerId: string;
  customerName: string;
  surveyType: SurveyType;
  initialScore: number;
  comment: string;
  severity: TicketSeverity;
  status: TicketStatus;
  assigneeId: string | null;
  assigneeRole: AssigneeRole | null;
  slaHours: number;
  slaDeadlineIso: string;
  slaBreached: boolean;
  slaBreachedAtIso: string | null;
  replyDraft: EmpatheticReplyDraft | null;
  reSurveySentAtIso: string | null;
  reSurveyScore: number | null;
  createdAtIso: string;
  updatedAtIso: string;
  resolvedAtIso: string | null;
}

export type WebhookEventType =
  | "ticket.opened"
  | "ticket.status_changed"
  | "ticket.sla_breached"
  | "ticket.resurvey_sent"
  | "ticket.resurvey_suppressed_cooldown"
  | "ticket.rescued"
  | "ticket.unrescued";

export interface R03WebhookPayload {
  id: string;
  integration: "R03";
  eventType: WebhookEventType;
  tenantId: string;
  ticketId: string;
  timestampIso: string;
  signature: string;
  payload: Record<string, string | number | boolean | null>;
}

export interface R26NotificationPayload {
  id: string;
  integration: "R26";
  channel: "in_app" | "email" | "slack";
  severity: "info" | "warning" | "critical";
  tenantId: string;
  recipientIds: string[];
  title: string;
  body: string;
  timestampIso: string;
}

export interface DetractorIngestionResult {
  triggered: boolean;
  reason: string;
  ticket: ClosedLoopTicket | null;
  webhooks: R03WebhookPayload[];
  notifications: R26NotificationPayload[];
}

export interface TransitionTicketInput {
  tenantId: string;
  ticketId: string;
  targetStatus: TicketStatus;
  actor: AssigneeActor;
  nowIso?: string;
}

export interface TicketTransitionResult {
  ticket: ClosedLoopTicket;
  webhooks: R03WebhookPayload[];
  notifications: R26NotificationPayload[];
}

export interface ReSurveyDispatchResult {
  sent: boolean;
  reason: "sent" | "cooldown_active";
  ticket: ClosedLoopTicket;
  cooldownDays: number;
  nextEligibleAtIso: string | null;
  webhooks: R03WebhookPayload[];
  notifications: R26NotificationPayload[];
}

export interface RecordReSurveyResponseInput {
  tenantId: string;
  ticketId: string;
  score: number;
  nowIso?: string;
}

export interface ReSurveyOutcomeResult {
  ticket: ClosedLoopTicket;
  rescued: boolean;
  webhooks: R03WebhookPayload[];
  notifications: R26NotificationPayload[];
}

export interface SlaBreachCheckResult {
  checkedAtIso: string;
  breachedTickets: ClosedLoopTicket[];
  webhooks: R03WebhookPayload[];
  notifications: R26NotificationPayload[];
}

export interface DetractorRescueMetrics {
  tenantId: string;
  totalTickets: number;
  openCount: number;
  inProgressCount: number;
  resolvedCount: number;
  reSurveySentCount: number;
  rescuedCount: number;
  unrescuedCount: number;
  slaBreachedCount: number;
  rescueRate: number;
  rescueRatePercent: number;
}

export type ClosedLoopErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INVALID_TRANSITION";

export class ClosedLoopServiceError extends Error {
  readonly code: ClosedLoopErrorCode;
  readonly statusCode: number;

  constructor(code: ClosedLoopErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "ClosedLoopServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
