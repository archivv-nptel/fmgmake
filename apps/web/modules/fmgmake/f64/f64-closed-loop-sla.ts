import { sha256Hex } from "../crypto";
import type { ClosedLoopSlaCreateInput } from "./schemas";

export const RESURVEY_COOLDOWN_DAYS = 90;

export interface ClosedLoopSlaEvaluation {
  readonly resurveyAllowed: boolean;
  readonly loopSpamBlocked: boolean;
  readonly r38DraftReply: string;
  readonly auditDigestSha256: string;
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.cx.closed_loop_sla.updated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly respondentId: string;
      readonly r21TicketId: string;
      readonly resurveyAllowed: boolean;
      readonly loopSpamBlocked: boolean;
    };
  };
}

export async function evaluateClosedLoopSla(
  tenantId: string,
  input: ClosedLoopSlaCreateInput,
  hadResurveyWithin90Days: boolean
): Promise<ClosedLoopSlaEvaluation> {
  const wantsResurvey = input.ticketStatus === "closed" && input.triggerResurvey;
  const loopSpamBlocked = wantsResurvey && hadResurveyWithin90Days;
  const resurveyAllowed = wantsResurvey && !loopSpamBlocked;

  const r38DraftReply = `R38 Draft (SLA ${input.slaHours}h, Ticket ${input.r21TicketId}, Assignee ${input.assigneeId}): Thank you for sharing "${input.detractorComment.slice(0, 80)}" — our team has addressed your case.`;

  const auditDigestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      respondentId: input.respondentId,
      r21TicketId: input.r21TicketId,
      ticketStatus: input.ticketStatus,
      resurveyAllowed,
      loopSpamBlocked,
    })
  );

  return {
    resurveyAllowed,
    loopSpamBlocked,
    r38DraftReply,
    auditDigestSha256,
    degraded: loopSpamBlocked,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.cx.closed_loop_sla.updated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f64`,
      id: `sla-${auditDigestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        respondentId: input.respondentId,
        r21TicketId: input.r21TicketId,
        resurveyAllowed,
        loopSpamBlocked,
      },
    },
  };
}
