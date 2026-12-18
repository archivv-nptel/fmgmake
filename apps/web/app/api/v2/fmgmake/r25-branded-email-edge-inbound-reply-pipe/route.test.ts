import { beforeEach, describe, expect, test } from "vitest";
import {
  BrandedEmailEdgeService,
  CLOUDEVENT_TYPE,
  DELIVERY_LOG_TABLE,
  FEATURE_ID,
  type SmtpRelayAdapter,
  type SmtpRelayRequest,
  type SmtpRelayResponse,
} from "../../../../../../../comms/email/index";
import { resetEmailEdgeService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = await response.json();
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object response.");
  }
  return parsed;
}

class FailingRelay implements SmtpRelayAdapter {
  readonly providerName = "route-degraded-smtp";

  send(_request: SmtpRelayRequest): SmtpRelayResponse {
    return {
      accepted: false,
      provider: this.providerName,
      providerMessageId: null,
      errorCode: "SMTP_503",
      errorMessage: "SMTP relay unavailable",
    };
  }
}

describe("API Route /api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe", () => {
  beforeEach(() => {
    resetEmailEdgeService();
  });

  test("GET returns overview metadata with feature ID, table, and CloudEvent type", async () => {
    const request = new Request(`${BASE_URL}?tenantId=tenant-route`, {
      method: "GET",
      headers: { "x-tenant-id": "tenant-route" },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);

    const data = await readJsonRecord(response);
    expect(data.feature).toBe(FEATURE_ID);
    expect(data.table).toBe(DELIVERY_LOG_TABLE);
    expect(data.cloudEventType).toBe(CLOUDEVENT_TYPE);
  });

  test("POST dispatch sends branded DKIM email and POST inbound_reply correlates thread", async () => {
    const dispatchRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-flow",
        },
        body: JSON.stringify({
          action: "dispatch",
          tenantId: "tenant-flow",
          threadId: "thr-route-1",
          toAddress: "client@example.com",
          subject: "Contract Ready",
          bodyText: "Reply to sign off.",
        }),
      })
    );

    expect(dispatchRes.status).toBe(201);
    const dispatchData = await readJsonRecord(dispatchRes);
    const replyTo = typeof dispatchData.replyToAddress === "string" ? dispatchData.replyToAddress : "";
    expect(replyTo).toContain("reply+tenant-flow.thr-route-1.");

    const inboundRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-flow",
        },
        body: JSON.stringify({
          action: "inbound_reply",
          tenantId: "tenant-flow",
          fromAddress: "client@example.com",
          toAddress: replyTo,
          subject: "Re: Contract Ready",
          bodyText: "Approved!",
        }),
      })
    );

    expect(inboundRes.status).toBe(201);
    const logsRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-flow&view=logs&threadId=thr-route-1`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-flow" },
      })
    );
    expect(logsRes.status).toBe(200);
    const logsData = await readJsonRecord(logsRes);
    const logs = Array.isArray(logsData.logs) ? logsData.logs : [];
    expect(logs).toHaveLength(2);
  });

  test("POST record_bounce suppresses subsequent dispatch via suppression guard", async () => {
    const bounceRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-sup",
        },
        body: JSON.stringify({
          action: "record_bounce",
          tenantId: "tenant-sup",
          email: "bad@example.com",
          reason: "hard_bounce",
        }),
      })
    );
    expect(bounceRes.status).toBe(201);

    const dispatchRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-sup",
        },
        body: JSON.stringify({
          action: "dispatch",
          tenantId: "tenant-sup",
          threadId: "thr-sup",
          toAddress: "bad@example.com",
          subject: "Blocked",
          bodyText: "Should not relay.",
        }),
      })
    );
    expect(dispatchRes.status).toBe(201);
    const dispatchData = await readJsonRecord(dispatchRes);
    expect(dispatchData.suppressed).toBe(true);
  });

  test("POST dispatch returns 202 when SMTP relay is degraded and queues into spool", async () => {
    resetEmailEdgeService(new BrandedEmailEdgeService({ relay: new FailingRelay() }));

    const dispatchRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-degraded",
        },
        body: JSON.stringify({
          action: "dispatch",
          tenantId: "tenant-degraded",
          threadId: "thr-deg",
          toAddress: "ops@example.com",
          subject: "Spool Test",
          bodyText: "Fallback to spool.",
        }),
      })
    );

    expect(dispatchRes.status).toBe(202);
    const data = await readJsonRecord(dispatchRes);
    expect(data.spooled).toBe(true);

    const spoolRes = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-degraded&view=spool&status=queued`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-degraded" },
      })
    );
    const spoolData = await readJsonRecord(spoolRes);
    const spool = Array.isArray(spoolData.spool) ? spoolData.spool : [];
    expect(spool).toHaveLength(1);
  });

  test("GET enforces [SES-1] ReBAC tenant isolation with 403 on mismatched x-tenant-id header", async () => {
    const response = await GET(
      new Request(`${BASE_URL}?tenantId=tenant-victim&view=logs`, {
        method: "GET",
        headers: { "x-tenant-id": "tenant-attacker" },
      })
    );

    expect(response.status).toBe(403);
    const data = await readJsonRecord(response);
    expect(data.error).toBe("FORBIDDEN_TENANT_ISOLATION");
  });

  test("POST rejects unsupported actions with 400", async () => {
    const response = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-bad",
        },
        body: JSON.stringify({
          action: "unknown_action",
          tenantId: "tenant-bad",
        }),
      })
    );

    expect(response.status).toBe(400);
    const data = await readJsonRecord(response);
    expect(data.error).toBe("INVALID_INPUT");
  });
});
