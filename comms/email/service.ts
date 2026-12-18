import { CommsDeliveryLogRepository, type DeliveryLogFilter } from "./repository";
import {
  API_ROUTE_PATH,
  type ActorContext,
  type BounceEventInput,
  type BounceEventResult,
  type BrandedDomainPolicy,
  CLOUDEVENT_TYPE,
  CONTRACT_ID,
  type CommsCloudEvent,
  type CommsEventAction,
  DELIVERY_LOG_TABLE,
  type DeliveryLogRecord,
  type DispatchEmailInput,
  type DispatchEmailResult,
  type DkimSignatureHeader,
  type DrainSpoolResult,
  ENQUEUE_SLA_TARGET_MS,
  type EmailPermission,
  EmailServiceError,
  type InboundReplyInput,
  type InboundReplyResult,
  OWNERSHIP_CODE,
  type ParsedReplyToken,
  type SlaMetricsSnapshot,
  type SmtpRelayAdapter,
  type SmtpRelayRequest,
  type SmtpRelayResponse,
  type SpoolEntryStatus,
  type SpoolQueueEntry,
  type SuppressionRecord,
} from "./types";

const DEFAULT_MAX_SPOOL_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 30_000;
const SIGNING_PEPPER = "r22-f26-own18-r25-meridian-edge-v1";

export function computeDeterministicDigest(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x243f6a88;
  let h4 = 0xb7e15162;

  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((code + i) & 0xff), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (code ^ (i * 31)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((code << 3) ^ i), 0x27d4eb2f) >>> 0;
  }

  const parts = [h1, h2, h3, h4].map((value) => value.toString(16).padStart(8, "0"));
  return parts.join("");
}

export function signDkimMessage(
  policy: BrandedDomainPolicy,
  subject: string,
  bodyText: string,
  toAddress: string
): DkimSignatureHeader {
  const bodyHash = computeDeterministicDigest(`body::${bodyText}`);
  const signingInput = [
    SIGNING_PEPPER,
    policy.dkimKeyId,
    policy.domain,
    policy.dkimSelector,
    policy.fromAddress,
    toAddress.trim().toLowerCase(),
    subject,
    bodyHash,
  ].join("|");
  const signature = computeDeterministicDigest(signingInput);
  const headerValue = `v=1; a=det-fnv256; d=${policy.domain}; s=${policy.dkimSelector}; bh=${bodyHash}; b=${signature}`;

  return {
    version: "v=1",
    algorithm: "det-fnv256",
    domain: policy.domain,
    selector: policy.dkimSelector,
    keyId: policy.dkimKeyId,
    bodyHash,
    signature,
    headerValue,
  };
}

export function verifyDkimSignature(
  policy: BrandedDomainPolicy,
  subject: string,
  bodyText: string,
  toAddress: string,
  dkim: DkimSignatureHeader
): boolean {
  const expected = signDkimMessage(policy, subject, bodyText, toAddress);
  return expected.signature === dkim.signature && expected.bodyHash === dkim.bodyHash;
}

export function buildSignedReplyToAddress(
  policy: BrandedDomainPolicy,
  tenantId: string,
  threadId: string,
  messageId: string
): string {
  const signature = computeReplyTokenSignature(policy.dkimKeyId, tenantId, threadId, messageId);
  const token = `${tenantId}.${threadId}.${messageId}.${signature}`;
  return `reply+${token}@${policy.domain}`;
}

export function parseSignedReplyToAddress(toAddress: string, policy: BrandedDomainPolicy): ParsedReplyToken {
  const normalized = toAddress.trim().toLowerCase();
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) {
    throw new EmailServiceError("INVALID_REPLY_TOKEN", "Malformed reply-to address.", 400);
  }
  const localPart = normalized.slice(0, atIndex);
  const domainPart = normalized.slice(atIndex + 1);
  if (domainPart !== policy.domain.toLowerCase() || !localPart.startsWith("reply+")) {
    throw new EmailServiceError("INVALID_REPLY_TOKEN", "Reply-to domain or prefix mismatch.", 400);
  }
  const rawToken = localPart.slice("reply+".length);
  const segments = rawToken.split(".");
  if (segments.length !== 4) {
    throw new EmailServiceError("INVALID_REPLY_TOKEN", "Reply token must contain 4 segments.", 400);
  }
  const [tenantId, threadId, messageId, signature] = segments;
  if (!tenantId || !threadId || !messageId || !signature) {
    throw new EmailServiceError("INVALID_REPLY_TOKEN", "Reply token segments cannot be empty.", 400);
  }
  const expectedSig = computeReplyTokenSignature(policy.dkimKeyId, tenantId, threadId, messageId);
  if (signature !== expectedSig) {
    throw new EmailServiceError("INVALID_REPLY_TOKEN", "Reply token signature verification failed.", 400);
  }
  return { tenantId, threadId, messageId, signature, rawToken };
}

function computeReplyTokenSignature(
  dkimKeyId: string,
  tenantId: string,
  threadId: string,
  messageId: string
): string {
  return computeDeterministicDigest(
    `${SIGNING_PEPPER}|reply|${dkimKeyId}|${tenantId}|${threadId}|${messageId}`
  ).slice(0, 16);
}

export class HealthyMockSmtpRelayAdapter implements SmtpRelayAdapter {
  readonly providerName = "meridian-edge-smtp-v1";
  private sequence = 0;

  send(request: SmtpRelayRequest): SmtpRelayResponse {
    this.sequence += 1;
    const digest = computeDeterministicDigest(`${request.messageId}:${this.sequence}`).slice(0, 12);
    return {
      accepted: true,
      provider: this.providerName,
      providerMessageId: `smtp-${digest}`,
      errorCode: null,
      errorMessage: null,
    };
  }
}

export interface BrandedEmailEdgeServiceOptions {
  readonly repository?: CommsDeliveryLogRepository;
  readonly relay?: SmtpRelayAdapter;
  readonly nowMs?: () => number;
  readonly maxSpoolAttempts?: number;
}

export class BrandedEmailEdgeService {
  readonly repository: CommsDeliveryLogRepository;
  private relay: SmtpRelayAdapter;
  private readonly nowMs: () => number;
  private readonly maxSpoolAttempts: number;
  private sequence = 0;

  constructor(options: BrandedEmailEdgeServiceOptions = {}) {
    this.repository = options.repository ?? new CommsDeliveryLogRepository();
    this.relay = options.relay ?? new HealthyMockSmtpRelayAdapter();
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.maxSpoolAttempts = options.maxSpoolAttempts ?? DEFAULT_MAX_SPOOL_ATTEMPTS;
  }

  setRelayAdapter(relay: SmtpRelayAdapter): void {
    this.relay = relay;
  }

  configureDomainPolicy(actor: ActorContext, policy: BrandedDomainPolicy): BrandedDomainPolicy {
    assertTenantAccess(actor, policy.tenantId, "comms:email:admin");
    return this.repository.saveDomainPolicy(policy);
  }

  dispatchEmail(actor: ActorContext, input: DispatchEmailInput): DispatchEmailResult {
    const startMs = this.nowMs();
    assertTenantAccess(actor, input.tenantId, "comms:email:dispatch");
    validateDispatchInput(input);

    const policy = this.repository.getDomainPolicy(input.tenantId);
    const normalizedTo = input.toAddress.trim().toLowerCase();
    const suppression = this.repository.getSuppression(input.tenantId, normalizedTo);
    if (suppression) {
      return this.handleSuppressedDispatch(policy, input, normalizedTo, suppression, startMs);
    }

    const targetMx = validateMtaStsPolicy(policy, input);
    const messageId = this.nextId("msg", input.tenantId);
    const dkim = signDkimMessage(policy, input.subject, input.bodyText, normalizedTo);
    const replyToAddress = buildSignedReplyToAddress(policy, input.tenantId, input.threadId, messageId);
    const relayOutcome = this.invokeRelay({
      tenantId: input.tenantId,
      messageId,
      fromAddress: policy.fromAddress,
      toAddress: normalizedTo,
      replyToAddress,
      subject: input.subject,
      bodyText: input.bodyText,
      dkimHeader: dkim,
      mtaStsMode: policy.mtaStsMode,
      targetMxHost: targetMx,
    });

    if (!relayOutcome.accepted) {
      return this.handleSpoolFallback(
        policy,
        input,
        normalizedTo,
        messageId,
        dkim,
        replyToAddress,
        relayOutcome,
        startMs
      );
    }

    return this.handleAcceptedDispatch(
      policy,
      input,
      normalizedTo,
      messageId,
      dkim,
      replyToAddress,
      relayOutcome,
      startMs
    );
  }

  ingestInboundReply(actor: ActorContext, input: InboundReplyInput): InboundReplyResult {
    const startMs = this.nowMs();
    assertTenantAccess(actor, input.tenantId, "comms:email:inbound");
    validateInboundInput(input);

    const policy = this.repository.getDomainPolicy(input.tenantId);
    const parsedToken = parseSignedReplyToAddress(input.toAddress, policy);
    if (parsedToken.tenantId !== input.tenantId) {
      throw new EmailServiceError(
        "FORBIDDEN_TENANT_ISOLATION",
        "Reply token tenant does not match authorized tenant context.",
        403
      );
    }

    const outbound = this.repository.findOutboundByMessageId(input.tenantId, parsedToken.messageId);
    if (!outbound || outbound.threadId !== parsedToken.threadId) {
      throw new EmailServiceError(
        "THREAD_NOT_FOUND",
        `Unable to correlate inbound reply to thread ${parsedToken.threadId}.`,
        404
      );
    }

    const latencyMs = this.finishLatency(startMs);
    const inboundMessageId = input.externalMessageId ?? this.nextId("inb", input.tenantId);
    const delivery: DeliveryLogRecord = {
      table: DELIVERY_LOG_TABLE,
      id: this.nextId("dlv", input.tenantId),
      tenantId: input.tenantId,
      threadId: parsedToken.threadId,
      messageId: inboundMessageId,
      parentMessageId: outbound.messageId,
      direction: "inbound",
      status: "correlated",
      fromAddress: input.fromAddress.trim().toLowerCase(),
      toAddress: input.toAddress.trim().toLowerCase(),
      replyToAddress: null,
      subject: input.subject,
      dkimSignature: null,
      mtaStsVerified: true,
      relayProvider: "inbound-reply-pipe",
      enqueueLatencyMs: latencyMs,
      slaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      reason: null,
      createdAt: new Date(this.nowMs()).toISOString(),
    };
    this.repository.saveDeliveryLog(delivery);

    const cloudEvent = this.emitCloudEvent({
      action: "email.inbound_correlated",
      tenantId: input.tenantId,
      deliveryId: delivery.id,
      threadId: delivery.threadId,
      status: delivery.status,
      enqueueLatencyMs: latencyMs,
      slaMet: delivery.slaMet,
      detail: `Correlated inbound reply ${inboundMessageId} to outbound ${outbound.messageId}.`,
    });

    return {
      delivery,
      parsedToken,
      correlatedOutboundId: outbound.id,
      cloudEvent,
    };
  }

  recordBounceOrSuppression(actor: ActorContext, input: BounceEventInput): BounceEventResult {
    assertTenantAccess(actor, input.tenantId, "comms:email:suppress");
    const email = input.email.trim().toLowerCase();
    if (!email.includes("@")) {
      throw new EmailServiceError("INVALID_INPUT", "A valid email address is required.", 400);
    }

    const suppression: SuppressionRecord = {
      id: this.nextId("sup", input.tenantId),
      tenantId: input.tenantId,
      email,
      reason: input.reason,
      sourceMessageId: input.sourceMessageId ?? null,
      createdAt: new Date(this.nowMs()).toISOString(),
      createdBy: actor.actorId,
    };
    this.repository.saveSuppression(suppression);

    const cloudEvent = this.emitCloudEvent({
      action: "email.bounce_recorded",
      tenantId: input.tenantId,
      deliveryId: null,
      threadId: null,
      status: input.reason,
      enqueueLatencyMs: null,
      slaMet: null,
      detail: `Suppressed ${email} due to ${input.reason}.`,
    });

    return { suppression, cloudEvent };
  }

  drainSpoolQueue(actor: ActorContext, tenantId: string): DrainSpoolResult {
    assertTenantAccess(actor, tenantId, "comms:email:spool:drain");
    const policy = this.repository.getDomainPolicy(tenantId);
    const queued = this.repository.listSpoolEntries(tenantId, "queued");

    let delivered = 0;
    let deadLettered = 0;
    let stillQueued = 0;
    const events: CommsCloudEvent[] = [];

    for (const entry of queued) {
      const outcome = this.retrySingleSpoolEntry(policy, entry);
      if (outcome.status === "delivered") {
        delivered += 1;
      } else if (outcome.status === "dead_letter") {
        deadLettered += 1;
      } else {
        stillQueued += 1;
      }
      events.push(outcome.event);
    }

    return {
      processed: queued.length,
      delivered,
      deadLettered,
      stillQueued,
      events,
    };
  }

  listDeliveryLogs(actor: ActorContext, filter: DeliveryLogFilter): readonly DeliveryLogRecord[] {
    assertTenantAccess(actor, filter.tenantId, "comms:email:read");
    return this.repository.listDeliveryLogs(filter);
  }

  listSuppressions(actor: ActorContext, tenantId: string): readonly SuppressionRecord[] {
    assertTenantAccess(actor, tenantId, "comms:email:read");
    return this.repository.listSuppressions(tenantId);
  }

  listSpoolEntries(
    actor: ActorContext,
    tenantId: string,
    status?: SpoolEntryStatus
  ): readonly SpoolQueueEntry[] {
    assertTenantAccess(actor, tenantId, "comms:email:read");
    return this.repository.listSpoolEntries(tenantId, status);
  }

  listCloudEvents(actor: ActorContext, tenantId: string): readonly CommsCloudEvent[] {
    assertTenantAccess(actor, tenantId, "comms:email:read");
    return this.repository.listCloudEvents(tenantId);
  }

  getSlaMetrics(actor: ActorContext, tenantId: string): SlaMetricsSnapshot {
    assertTenantAccess(actor, tenantId, "comms:email:read");
    const samples = this.repository.listLatencies();
    const total = samples.length;
    if (total === 0) {
      return {
        targetMs: ENQUEUE_SLA_TARGET_MS,
        totalEnqueued: 0,
        withinSlaCount: 0,
        breachedSlaCount: 0,
        complianceRatePct: 100,
        avgLatencyMs: 0,
        maxLatencyMs: 0,
        p95LatencyMs: 0,
      };
    }

    const sorted = samples.toSorted((a, b) => a - b);
    const within = sorted.filter((ms) => ms < ENQUEUE_SLA_TARGET_MS).length;
    const sum = sorted.reduce((acc, value) => acc + value, 0);
    const p95Index = Math.min(total - 1, Math.ceil(total * 0.95) - 1);

    return {
      targetMs: ENQUEUE_SLA_TARGET_MS,
      totalEnqueued: total,
      withinSlaCount: within,
      breachedSlaCount: total - within,
      complianceRatePct: Math.round((within / total) * 10_000) / 100,
      avgLatencyMs: Math.round((sum / total) * 100) / 100,
      maxLatencyMs: sorted[total - 1] ?? 0,
      p95LatencyMs: sorted[p95Index] ?? 0,
    };
  }

  private handleSuppressedDispatch(
    policy: BrandedDomainPolicy,
    input: DispatchEmailInput,
    normalizedTo: string,
    suppression: SuppressionRecord,
    startMs: number
  ): DispatchEmailResult {
    const latencyMs = this.finishLatency(startMs);
    const delivery: DeliveryLogRecord = {
      table: DELIVERY_LOG_TABLE,
      id: this.nextId("dlv", input.tenantId),
      tenantId: input.tenantId,
      threadId: input.threadId,
      messageId: this.nextId("msg", input.tenantId),
      parentMessageId: null,
      direction: "outbound",
      status: "suppressed",
      fromAddress: policy.fromAddress,
      toAddress: normalizedTo,
      replyToAddress: null,
      subject: input.subject,
      dkimSignature: null,
      mtaStsVerified: false,
      relayProvider: "suppression-guard",
      enqueueLatencyMs: latencyMs,
      slaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      reason: `Suppressed recipient (${suppression.reason})`,
      createdAt: new Date(this.nowMs()).toISOString(),
    };
    this.repository.saveDeliveryLog(delivery);

    const cloudEvent = this.emitCloudEvent({
      action: "email.suppressed",
      tenantId: input.tenantId,
      deliveryId: delivery.id,
      threadId: input.threadId,
      status: "suppressed",
      enqueueLatencyMs: latencyMs,
      slaMet: delivery.slaMet,
      detail: `Blocked outbound delivery to ${normalizedTo}: ${suppression.reason}.`,
    });

    return {
      delivery,
      dkim: null,
      replyToAddress: null,
      spooled: false,
      spoolEntryId: null,
      suppressed: true,
      cloudEvent,
    };
  }

  private handleSpoolFallback(
    policy: BrandedDomainPolicy,
    input: DispatchEmailInput,
    normalizedTo: string,
    messageId: string,
    dkim: DkimSignatureHeader,
    replyToAddress: string,
    relayOutcome: SmtpRelayResponse,
    startMs: number
  ): DispatchEmailResult {
    const latencyMs = this.finishLatency(startMs);
    const nowIso = new Date(this.nowMs()).toISOString();
    const deliveryId = this.nextId("dlv", input.tenantId);
    const errorReason = relayOutcome.errorMessage ?? "SMTP relay degraded";

    const delivery: DeliveryLogRecord = {
      table: DELIVERY_LOG_TABLE,
      id: deliveryId,
      tenantId: input.tenantId,
      threadId: input.threadId,
      messageId,
      parentMessageId: null,
      direction: "outbound",
      status: "spooled",
      fromAddress: policy.fromAddress,
      toAddress: normalizedTo,
      replyToAddress,
      subject: input.subject,
      dkimSignature: dkim.headerValue,
      mtaStsVerified: true,
      relayProvider: relayOutcome.provider,
      enqueueLatencyMs: latencyMs,
      slaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      reason: errorReason,
      createdAt: nowIso,
    };
    this.repository.saveDeliveryLog(delivery);

    const spoolEntry: SpoolQueueEntry = {
      id: this.nextId("spl", input.tenantId),
      tenantId: input.tenantId,
      deliveryLogId: deliveryId,
      threadId: input.threadId,
      messageId,
      payload: input,
      dkimHeader: dkim,
      replyToAddress,
      attemptCount: 1,
      maxAttempts: this.maxSpoolAttempts,
      status: "queued",
      lastError: errorReason,
      nextRetryAt: new Date(this.nowMs() + DEFAULT_RETRY_DELAY_MS).toISOString(),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.repository.saveSpoolEntry(spoolEntry);

    const cloudEvent = this.emitCloudEvent({
      action: "email.spooled",
      tenantId: input.tenantId,
      deliveryId,
      threadId: input.threadId,
      status: "spooled",
      enqueueLatencyMs: latencyMs,
      slaMet: delivery.slaMet,
      detail: `SMTP relay degraded; queued message ${messageId} in spool ${spoolEntry.id}.`,
    });

    return {
      delivery,
      dkim,
      replyToAddress,
      spooled: true,
      spoolEntryId: spoolEntry.id,
      suppressed: false,
      cloudEvent,
    };
  }

  private handleAcceptedDispatch(
    policy: BrandedDomainPolicy,
    input: DispatchEmailInput,
    normalizedTo: string,
    messageId: string,
    dkim: DkimSignatureHeader,
    replyToAddress: string,
    relayOutcome: SmtpRelayResponse,
    startMs: number
  ): DispatchEmailResult {
    const latencyMs = this.finishLatency(startMs);
    const delivery: DeliveryLogRecord = {
      table: DELIVERY_LOG_TABLE,
      id: this.nextId("dlv", input.tenantId),
      tenantId: input.tenantId,
      threadId: input.threadId,
      messageId,
      parentMessageId: null,
      direction: "outbound",
      status: "dispatched",
      fromAddress: policy.fromAddress,
      toAddress: normalizedTo,
      replyToAddress,
      subject: input.subject,
      dkimSignature: dkim.headerValue,
      mtaStsVerified: true,
      relayProvider: relayOutcome.provider,
      enqueueLatencyMs: latencyMs,
      slaMet: latencyMs < ENQUEUE_SLA_TARGET_MS,
      reason: null,
      createdAt: new Date(this.nowMs()).toISOString(),
    };
    this.repository.saveDeliveryLog(delivery);

    const cloudEvent = this.emitCloudEvent({
      action: "email.dispatched",
      tenantId: input.tenantId,
      deliveryId: delivery.id,
      threadId: input.threadId,
      status: "dispatched",
      enqueueLatencyMs: latencyMs,
      slaMet: delivery.slaMet,
      detail: `Dispatched DKIM-signed message ${messageId} via ${relayOutcome.provider}.`,
    });

    return {
      delivery,
      dkim,
      replyToAddress,
      spooled: false,
      spoolEntryId: null,
      suppressed: false,
      cloudEvent,
    };
  }

  private retrySingleSpoolEntry(
    policy: BrandedDomainPolicy,
    entry: SpoolQueueEntry
  ): { readonly status: SpoolEntryStatus; readonly event: CommsCloudEvent } {
    const targetMx = entry.payload.targetMxHost ?? policy.mxHosts[0] ?? "mx-edge.meridian.local";
    const relayOutcome = this.invokeRelay({
      tenantId: entry.tenantId,
      messageId: entry.messageId,
      fromAddress: policy.fromAddress,
      toAddress: entry.payload.toAddress.trim().toLowerCase(),
      replyToAddress: entry.replyToAddress,
      subject: entry.payload.subject,
      bodyText: entry.payload.bodyText,
      dkimHeader: entry.dkimHeader,
      mtaStsMode: policy.mtaStsMode,
      targetMxHost: targetMx,
    });

    const nextAttempts = entry.attemptCount + 1;
    const nowIso = new Date(this.nowMs()).toISOString();
    const nextStatus: SpoolEntryStatus = relayOutcome.accepted
      ? "delivered"
      : nextAttempts >= entry.maxAttempts
        ? "dead_letter"
        : "queued";

    const updatedSpool: SpoolQueueEntry = {
      ...entry,
      attemptCount: nextAttempts,
      status: nextStatus,
      lastError: relayOutcome.accepted ? "" : (relayOutcome.errorMessage ?? "SMTP retry failed"),
      updatedAt: nowIso,
    };
    this.repository.saveSpoolEntry(updatedSpool);

    const existingDelivery = this.repository.getDeliveryLogById(entry.tenantId, entry.deliveryLogId);
    if (existingDelivery) {
      this.repository.saveDeliveryLog({
        ...existingDelivery,
        status:
          nextStatus === "delivered"
            ? "dispatched"
            : nextStatus === "dead_letter"
              ? "dead_letter"
              : "spooled",
        reason: nextStatus === "delivered" ? null : updatedSpool.lastError,
      });
    }

    const event = this.emitCloudEvent({
      action: "email.spool_drained",
      tenantId: entry.tenantId,
      deliveryId: entry.deliveryLogId,
      threadId: entry.threadId,
      status: nextStatus,
      enqueueLatencyMs: null,
      slaMet: null,
      detail: `Spool entry ${entry.id} transitioned to ${nextStatus} on attempt ${nextAttempts}.`,
    });

    return { status: nextStatus, event };
  }

  private invokeRelay(request: SmtpRelayRequest): SmtpRelayResponse {
    try {
      return this.relay.send(request);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unexpected SMTP relay failure";
      return {
        accepted: false,
        provider: this.relay.providerName,
        providerMessageId: null,
        errorCode: "RELAY_EXCEPTION",
        errorMessage: message,
      };
    }
  }

  private emitCloudEvent(params: {
    readonly action: CommsEventAction;
    readonly tenantId: string;
    readonly deliveryId: string | null;
    readonly threadId: string | null;
    readonly status: string;
    readonly enqueueLatencyMs: number | null;
    readonly slaMet: boolean | null;
    readonly detail: string;
  }): CommsCloudEvent {
    const event: CommsCloudEvent = {
      specversion: "1.0",
      id: this.nextId("ce", params.tenantId),
      type: CLOUDEVENT_TYPE,
      source: API_ROUTE_PATH,
      subject: params.threadId ?? params.tenantId,
      time: new Date(this.nowMs()).toISOString(),
      datacontenttype: "application/json",
      tenantid: params.tenantId,
      ownership: OWNERSHIP_CODE,
      contract: CONTRACT_ID,
      data: params,
    };
    return this.repository.appendCloudEvent(event);
  }

  private finishLatency(startMs: number): number {
    const elapsed = Math.max(0, this.nowMs() - startMs);
    this.repository.recordLatency(elapsed);
    return elapsed;
  }

  private nextId(prefix: string, tenantId: string): string {
    this.sequence += 1;
    const digest = computeDeterministicDigest(`${prefix}:${tenantId}:${this.sequence}`).slice(0, 10);
    return `${prefix}_${digest}_${this.sequence}`;
  }
}

function assertTenantAccess(
  actor: ActorContext,
  targetTenantId: string,
  requiredPermission: EmailPermission
): void {
  if (!actor.tenantId || actor.tenantId !== targetTenantId) {
    throw new EmailServiceError(
      "FORBIDDEN_TENANT_ISOLATION",
      `[SES-1] Tenant ${actor.tenantId || "unknown"} cannot access tenant ${targetTenantId}.`,
      403
    );
  }
  const hasAdmin =
    actor.permissions.includes("comms:email:admin") ||
    actor.roles.includes("admin") ||
    actor.roles.includes("owner");
  if (!hasAdmin && !actor.permissions.includes(requiredPermission)) {
    throw new EmailServiceError(
      "FORBIDDEN_PERMISSION",
      `[SES-1] Missing required permission: ${requiredPermission}.`,
      403
    );
  }
}

function validateDispatchInput(input: DispatchEmailInput): void {
  if (!input.tenantId.trim() || !input.threadId.trim()) {
    throw new EmailServiceError("INVALID_INPUT", "tenantId and threadId are required.", 400);
  }
  if (!input.toAddress.includes("@")) {
    throw new EmailServiceError("INVALID_INPUT", "A valid recipient email address is required.", 400);
  }
  if (!input.subject.trim() || !input.bodyText.trim()) {
    throw new EmailServiceError("INVALID_INPUT", "subject and bodyText are required.", 400);
  }
}

function validateInboundInput(input: InboundReplyInput): void {
  if (!input.tenantId.trim() || !input.fromAddress.includes("@") || !input.toAddress.includes("@")) {
    throw new EmailServiceError("INVALID_INPUT", "tenantId, fromAddress, and toAddress are required.", 400);
  }
  if (!input.bodyText.trim()) {
    throw new EmailServiceError("INVALID_INPUT", "Inbound reply bodyText is required.", 400);
  }
}

function validateMtaStsPolicy(policy: BrandedDomainPolicy, input: DispatchEmailInput): string {
  const targetMx = input.targetMxHost ?? policy.mxHosts[0] ?? "";
  if (policy.mtaStsMode === "enforce") {
    if (input.requireTls === false) {
      throw new EmailServiceError(
        "MTA_STS_POLICY_VIOLATION",
        `MTA-STS enforce policy forbids non-TLS delivery for ${policy.domain}.`,
        422
      );
    }
    if (!policy.mxHosts.includes(targetMx)) {
      throw new EmailServiceError(
        "MTA_STS_POLICY_VIOLATION",
        `Target MX host ${targetMx || "(none)"} is not permitted by MTA-STS policy.`,
        422
      );
    }
  }
  return targetMx || "mx-edge.meridian.local";
}
