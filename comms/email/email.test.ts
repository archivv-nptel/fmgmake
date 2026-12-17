import { describe, expect, test } from "vitest";
import {
  type ActorContext,
  BrandedEmailEdgeService,
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  DELIVERY_LOG_TABLE,
  ENQUEUE_SLA_TARGET_MS,
  EmailServiceError,
  HealthyMockSmtpRelayAdapter,
  OWNERSHIP_CODE,
  type SmtpRelayAdapter,
  type SmtpRelayRequest,
  type SmtpRelayResponse,
  computeDeterministicDigest,
  parseSignedReplyToAddress,
  verifyDkimSignature,
} from "./index";

function createActor(tenantId: string, overrides: Partial<ActorContext> = {}): ActorContext {
  return {
    tenantId,
    actorId: overrides.actorId ?? `user-${tenantId}`,
    roles: overrides.roles ?? ["member"],
    permissions: overrides.permissions ?? [
      "comms:email:dispatch",
      "comms:email:inbound",
      "comms:email:suppress",
      "comms:email:spool:drain",
      "comms:email:read",
      "comms:email:admin",
    ],
  };
}

class DegradedRelayAdapter implements SmtpRelayAdapter {
  readonly providerName = "degraded-smtp-edge";
  private readonly throwError: boolean;

  constructor(throwError = false) {
    this.throwError = throwError;
  }

  send(_request: SmtpRelayRequest): SmtpRelayResponse {
    if (this.throwError) {
      throw new Error("Connection reset by peer");
    }
    return {
      accepted: false,
      provider: this.providerName,
      providerMessageId: null,
      errorCode: "SMTP_421_DEGRADED",
      errorMessage: "421 4.3.2 Edge SMTP relay temporarily degraded",
    };
  }
}

describe("BrandedEmailEdgeService (R22-F26)", () => {
  test("computes distinct deterministic digests without crypto.createHash", () => {
    const a = computeDeterministicDigest("alpha-payload-1");
    const b = computeDeterministicDigest("alpha-payload-2");
    const aRepeat = computeDeterministicDigest("alpha-payload-1");

    expect(a).toHaveLength(32);
    expect(a).toBe(aRepeat);
    expect(a).not.toBe(b);
  });

  test("dispatches DKIM-signed branded email with verified MTA-STS and logs to fmgmake_comms_delivery_log_f26", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-acme");

    const result = service.dispatchEmail(actor, {
      tenantId: "tenant-acme",
      threadId: "thr-1001",
      toAddress: "Customer@Example.com",
      subject: "Your invoice is ready",
      bodyText: "Hello, your monthly invoice is attached.",
    });

    expect(result.suppressed).toBe(false);
    expect(result.spooled).toBe(false);
    expect(result.delivery.table).toBe(DELIVERY_LOG_TABLE);
    expect(result.delivery.status).toBe("dispatched");
    expect(result.delivery.toAddress).toBe("customer@example.com");
    expect(result.delivery.mtaStsVerified).toBe(true);
    expect(result.dkim).not.toBeNull();
    expect(result.replyToAddress).toContain("reply+tenant-acme.thr-1001.");

    const policy = service.repository.getDomainPolicy("tenant-acme");
    if (result.dkim) {
      expect(
        verifyDkimSignature(
          policy,
          "Your invoice is ready",
          "Hello, your monthly invoice is attached.",
          "customer@example.com",
          result.dkim
        )
      ).toBe(true);
    }
  });

  test("enforces MTA-STS policy by rejecting non-TLS or unauthorized MX host in enforce mode", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-secure");

    expect(() =>
      service.dispatchEmail(actor, {
        tenantId: "tenant-secure",
        threadId: "thr-sec-1",
        toAddress: "alice@example.com",
        subject: "TLS Check",
        bodyText: "Must use TLS.",
        requireTls: false,
      })
    ).toThrow(EmailServiceError);

    expect(() =>
      service.dispatchEmail(actor, {
        tenantId: "tenant-secure",
        threadId: "thr-sec-2",
        toAddress: "alice@example.com",
        subject: "MX Check",
        bodyText: "Unauthorized MX.",
        targetMxHost: "rogue.mx.invalid",
      })
    ).toThrow(EmailServiceError);
  });

  test("correlates inbound reply via signed reply-to token to original outbound thread", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-alpha");

    const outbound = service.dispatchEmail(actor, {
      tenantId: "tenant-alpha",
      threadId: "thr-42",
      toAddress: "bob@client.org",
      subject: "Project Kickoff",
      bodyText: "Please reply to confirm attendance.",
    });

    expect(outbound.replyToAddress).not.toBeNull();
    const replyTo = outbound.replyToAddress ?? "";
    const policy = service.repository.getDomainPolicy("tenant-alpha");
    const parsed = parseSignedReplyToAddress(replyTo, policy);
    expect(parsed.threadId).toBe("thr-42");
    expect(parsed.messageId).toBe(outbound.delivery.messageId);

    const inbound = service.ingestInboundReply(actor, {
      tenantId: "tenant-alpha",
      fromAddress: "bob@client.org",
      toAddress: replyTo,
      subject: "Re: Project Kickoff",
      bodyText: "Confirmed, see you Tuesday.",
    });

    expect(inbound.delivery.direction).toBe("inbound");
    expect(inbound.delivery.status).toBe("correlated");
    expect(inbound.delivery.parentMessageId).toBe(outbound.delivery.messageId);
    expect(inbound.correlatedOutboundId).toBe(outbound.delivery.id);

    const threadLogs = service.listDeliveryLogs(actor, {
      tenantId: "tenant-alpha",
      threadId: "thr-42",
    });
    expect(threadLogs).toHaveLength(2);
  });

  test("rejects tampered inbound reply token signature", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-alpha");

    const outbound = service.dispatchEmail(actor, {
      tenantId: "tenant-alpha",
      threadId: "thr-99",
      toAddress: "bob@client.org",
      subject: "Security Check",
      bodyText: "Token integrity test.",
    });

    const tampered = (outbound.replyToAddress ?? "").replace(/@/, "x@");
    expect(() =>
      service.ingestInboundReply(actor, {
        tenantId: "tenant-alpha",
        fromAddress: "bob@client.org",
        toAddress: tampered,
        subject: "Re: Security Check",
        bodyText: "Tampered reply.",
      })
    ).toThrow(EmailServiceError);
  });

  test("blocks outbound dispatch when recipient is on tenant bounce/suppression list", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-guard");

    const bounce = service.recordBounceOrSuppression(actor, {
      tenantId: "tenant-guard",
      email: "BouncedUser@Example.com",
      reason: "hard_bounce",
      sourceMessageId: "msg_prev_1",
    });
    expect(bounce.suppression.email).toBe("bounceduser@example.com");

    const dispatch = service.dispatchEmail(actor, {
      tenantId: "tenant-guard",
      threadId: "thr-sup-1",
      toAddress: "bounceduser@example.com",
      subject: "Follow up",
      bodyText: "Should be blocked by suppression guard.",
    });

    expect(dispatch.suppressed).toBe(true);
    expect(dispatch.delivery.status).toBe("suppressed");
    expect(dispatch.delivery.relayProvider).toBe("suppression-guard");
    expect(dispatch.dkim).toBeNull();
    expect(service.listSuppressions(actor, "tenant-guard")).toHaveLength(1);
  });

  test("[SES-1] enforces ReBAC tenant isolation across dispatch, reads, and inbound reply", () => {
    const service = new BrandedEmailEdgeService();
    const actorA = createActor("tenant-a");
    const actorB = createActor("tenant-b");

    const sentA = service.dispatchEmail(actorA, {
      tenantId: "tenant-a",
      threadId: "thr-isolated",
      toAddress: "user@example.com",
      subject: "Confidential",
      bodyText: "Tenant A only.",
    });

    expect(() => service.listDeliveryLogs(actorB, { tenantId: "tenant-a" })).toThrow(EmailServiceError);

    expect(() =>
      service.ingestInboundReply(actorB, {
        tenantId: "tenant-a",
        fromAddress: "user@example.com",
        toAddress: sentA.replyToAddress ?? "",
        subject: "Re: Confidential",
        bodyText: "Cross-tenant attempt.",
      })
    ).toThrow(EmailServiceError);
  });

  test("[SES-1] enforces granular RBAC permissions for non-admin actors", () => {
    const service = new BrandedEmailEdgeService();
    const readOnlyActor = createActor("tenant-rbac", {
      roles: ["viewer"],
      permissions: ["comms:email:read"],
    });

    expect(() =>
      service.dispatchEmail(readOnlyActor, {
        tenantId: "tenant-rbac",
        threadId: "thr-1",
        toAddress: "user@example.com",
        subject: "No permission",
        bodyText: "Should fail.",
      })
    ).toThrow(EmailServiceError);

    expect(service.listDeliveryLogs(readOnlyActor, { tenantId: "tenant-rbac" })).toHaveLength(0);
  });

  test("[SES-2] falls back to spool queue when SMTP relay is degraded and delivers on drain after recovery", () => {
    const service = new BrandedEmailEdgeService({
      relay: new DegradedRelayAdapter(false),
      maxSpoolAttempts: 3,
    });
    const actor = createActor("tenant-spool");

    const spooled = service.dispatchEmail(actor, {
      tenantId: "tenant-spool",
      threadId: "thr-spool-1",
      toAddress: "ops@example.com",
      subject: "Degraded Relay Test",
      bodyText: "Must spool instead of dropping.",
    });

    expect(spooled.spooled).toBe(true);
    expect(spooled.spoolEntryId).not.toBeNull();
    expect(spooled.delivery.status).toBe("spooled");
    expect(service.listSpoolEntries(actor, "tenant-spool", "queued")).toHaveLength(1);

    service.setRelayAdapter(new HealthyMockSmtpRelayAdapter());
    const drain = service.drainSpoolQueue(actor, "tenant-spool");

    expect(drain.processed).toBe(1);
    expect(drain.delivered).toBe(1);
    expect(drain.deadLettered).toBe(0);
    expect(service.listSpoolEntries(actor, "tenant-spool", "queued")).toHaveLength(0);
    expect(service.listSpoolEntries(actor, "tenant-spool", "delivered")).toHaveLength(1);
  });

  test("[SES-2] transitions spooled email to dead_letter when SMTP relay throws past maxAttempts", () => {
    const service = new BrandedEmailEdgeService({
      relay: new DegradedRelayAdapter(true),
      maxSpoolAttempts: 2,
    });
    const actor = createActor("tenant-dlq");

    service.dispatchEmail(actor, {
      tenantId: "tenant-dlq",
      threadId: "thr-dlq-1",
      toAddress: "ops@example.com",
      subject: "Persistent Failure",
      bodyText: "Will reach dead letter.",
    });

    const drain = service.drainSpoolQueue(actor, "tenant-dlq");
    expect(drain.processed).toBe(1);
    expect(drain.deadLettered).toBe(1);
    expect(service.listSpoolEntries(actor, "tenant-dlq", "dead_letter")).toHaveLength(1);

    const logs = service.listDeliveryLogs(actor, {
      tenantId: "tenant-dlq",
      status: "dead_letter",
    });
    expect(logs).toHaveLength(1);
  });

  test("[SES-3] emits CloudEvents with required type, ownership, and contract metadata", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-ce");

    const result = service.dispatchEmail(actor, {
      tenantId: "tenant-ce",
      threadId: "thr-ce-1",
      toAddress: "events@example.com",
      subject: "CloudEvent Verification",
      bodyText: "Emit CloudEvent on dispatch.",
    });

    expect(result.cloudEvent.specversion).toBe("1.0");
    expect(result.cloudEvent.type).toBe(CLOUDEVENT_TYPE);
    expect(result.cloudEvent.ownership).toBe(OWNERSHIP_CODE);
    expect(result.cloudEvent.contract).toBe(CONTRACT_ID);
    expect(result.cloudEvent.tenantid).toBe("tenant-ce");
    expect(result.cloudEvent.data.action).toBe("email.dispatched");

    const storedEvents = service.listCloudEvents(actor, "tenant-ce");
    expect(storedEvents).toHaveLength(1);
  });

  test("tracks enqueue SLA (< 120ms) and detects SLA breaches deterministically via injected clock", () => {
    const timestamps = [1000, 1025, 1025, 1025, 2000, 2150, 2150, 2150];
    let index = 0;
    const fakeNow = (): number => {
      const value = timestamps[Math.min(index, timestamps.length - 1)] ?? 2150;
      index += 1;
      return value;
    };

    const service = new BrandedEmailEdgeService({ nowMs: fakeNow });
    const actor = createActor("tenant-sla");

    const fast = service.dispatchEmail(actor, {
      tenantId: "tenant-sla",
      threadId: "thr-sla-1",
      toAddress: "fast@example.com",
      subject: "Fast Enqueue",
      bodyText: "25ms enqueue.",
    });
    const slow = service.dispatchEmail(actor, {
      tenantId: "tenant-sla",
      threadId: "thr-sla-2",
      toAddress: "slow@example.com",
      subject: "Slow Enqueue",
      bodyText: "150ms enqueue.",
    });

    expect(fast.delivery.enqueueLatencyMs).toBe(25);
    expect(fast.delivery.slaMet).toBe(true);
    expect(slow.delivery.enqueueLatencyMs).toBe(150);
    expect(slow.delivery.slaMet).toBe(false);

    const metrics = service.getSlaMetrics(actor, "tenant-sla");
    expect(metrics.targetMs).toBe(ENQUEUE_SLA_TARGET_MS);
    expect(metrics.totalEnqueued).toBe(2);
    expect(metrics.withinSlaCount).toBe(1);
    expect(metrics.breachedSlaCount).toBe(1);
    expect(metrics.complianceRatePct).toBe(50);
    expect(metrics.maxLatencyMs).toBe(150);
  });

  test("allows custom branded domain policy configuration and uses it for DKIM signing", () => {
    const service = new BrandedEmailEdgeService();
    const actor = createActor("tenant-brand");

    service.configureDomainPolicy(actor, {
      tenantId: "tenant-brand",
      domain: "comms.brandcorp.io",
      dkimSelector: "brand2026",
      dkimKeyId: "key-brandcorp-2026",
      mtaStsMode: "testing",
      mtaStsMaxAgeSeconds: 3600,
      mxHosts: ["mx.brandcorp.io"],
      fromAddress: "support@comms.brandcorp.io",
      fromDisplayName: "BrandCorp Support",
    });

    const result = service.dispatchEmail(actor, {
      tenantId: "tenant-brand",
      threadId: "thr-brand-1",
      toAddress: "vip@customer.io",
      subject: "Welcome to BrandCorp",
      bodyText: "Signed with your branded domain.",
      requireTls: false,
    });

    expect(result.delivery.fromAddress).toBe("support@comms.brandcorp.io");
    expect(result.dkim?.domain).toBe("comms.brandcorp.io");
    expect(result.dkim?.selector).toBe("brand2026");
    expect(result.replyToAddress).toContain("@comms.brandcorp.io");
  });
});
