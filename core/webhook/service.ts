import { CLOUD_EVENT_TYPE, CONTRACT_TIER, FEATURE_ID, ISOLATE_COLD_START_SLA_MS } from "./types";
import type {
  ActorContext,
  CloudEventEnvelope,
  DispatchTriggerInput,
  DispatchTriggerOutput,
  DlqEntry,
  DlqStats,
  RegisterWebhookInput,
  ServiceResult,
  TriggerPayload,
  WebhookDeliveryRecord,
  WebhookStateSnapshot,
  WebhookSubscription,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_COLD_START_MS = 4;
const BASE_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 30_000;

export function fnv1a32Hex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function signWebhookPayload(secret: string, payload: string): string {
  const inner = fnv1a32Hex(`${secret}:inner:${payload}`);
  const outer = fnv1a32Hex(`${secret}:outer:${inner}:${payload}`);
  return `fnv1a-hmac-v1=${inner}${outer}`;
}

export function canonicalizePayload(payload: TriggerPayload): string {
  const sortedKeys = Object.keys(payload).toSorted();
  const pairs = sortedKeys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(payload[key])}`);
  return `{${pairs.join(",")}}`;
}

export function computeBackoffDelayMs(attempt: number): number {
  const exponent = Math.max(0, attempt - 1);
  const delay = BASE_BACKOFF_MS * 2 ** exponent;
  return Math.min(MAX_BACKOFF_MS, delay);
}

function parseIpv4Octets(hostname: string): readonly number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4Octets(octets: readonly number[]): boolean {
  const first = octets[0] ?? -1;
  const second = octets[1] ?? -1;
  if (first === 0 || first === 10 || first === 127) {
    return true;
  }
  if (first === 169 && second === 254) {
    return true;
  }
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }
  if (first === 192 && second === 168) {
    return true;
  }
  return first === 100 && second >= 64 && second <= 127;
}

function isPrivateIpv6Host(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (!bare.includes(":")) {
    return false;
  }
  const lower = bare.toLowerCase();
  if (lower === "::1" || lower === "::") {
    return true;
  }
  return (
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80") ||
    lower.startsWith("::ffff:127.") ||
    lower.startsWith("::ffff:10.") ||
    lower.startsWith("::ffff:192.168.")
  );
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  if (isPrivateIpv6Host(lower)) {
    return true;
  }
  const octets = parseIpv4Octets(lower);
  return octets !== null && isPrivateIpv4Octets(octets);
}

export function validateSsrfSafeUrl(
  rawUrl: string
):
  | { readonly valid: true; readonly normalized: string }
  | { readonly valid: false; readonly reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: "Target URL must be a valid absolute URL" };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, reason: "Target URL must use the HTTPS protocol" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { valid: false, reason: "Target URL must not embed credentials" };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return {
      valid: false,
      reason: "Target URL points to a blocked localhost or private IP address",
    };
  }
  return { valid: true, normalized: parsed.toString() };
}

function buildCloudEvent(
  eventId: string,
  tenantId: string,
  payload: TriggerPayload,
  nowIso: string
): CloudEventEnvelope {
  return {
    specversion: "1.0",
    id: eventId,
    source: `/meridian/${FEATURE_ID.toLowerCase()}/${tenantId}`,
    type: CLOUD_EVENT_TYPE,
    time: nowIso,
    tenantId,
    data: payload,
  };
}

export class WebhookR03AutomationService {
  private readonly subscriptions = new Map<string, WebhookSubscription>();
  private readonly deliveries = new Map<string, WebhookDeliveryRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly dlqEntries: DlqEntry[] = [];
  private degradedMode = false;
  private sequence = 0;

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${String(this.sequence).padStart(6, "0")}`;
  }

  public reset(): void {
    this.subscriptions.clear();
    this.deliveries.clear();
    this.idempotencyIndex.clear();
    this.dlqEntries.length = 0;
    this.degradedMode = false;
    this.sequence = 0;
  }

  public isDegradedMode(): boolean {
    return this.degradedMode;
  }

  public setDegradedMode(enabled: boolean): { readonly degradedMode: boolean } {
    this.degradedMode = enabled;
    return { degradedMode: this.degradedMode };
  }

  public getSnapshot(actor: ActorContext): WebhookStateSnapshot {
    const subscriptions = Array.from(this.subscriptions.values())
      .filter((item) => item.tenantId === actor.tenantId)
      .toSorted((a, b) => a.webhookId.localeCompare(b.webhookId));

    const deliveries = Array.from(this.deliveries.values())
      .filter((item) => item.tenantId === actor.tenantId)
      .toSorted((a, b) => a.deliveryId.localeCompare(b.deliveryId));

    const dlq = this.dlqEntries
      .filter((item) => item.tenantId === actor.tenantId)
      .toSorted((a, b) => a.dlqId.localeCompare(b.dlqId));

    const dlqStats: DlqStats = {
      totalBuffered: dlq.length,
      replayableCount: dlq.filter((item) => item.replayable).length,
      degradedMode: this.degradedMode,
    };

    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      cloudEventType: CLOUD_EVENT_TYPE,
      degradedMode: this.degradedMode,
      subscriptions,
      deliveries,
      dlq,
      dlqStats,
    };
  }

  public registerWebhook(
    actor: ActorContext,
    input: RegisterWebhookInput
  ): ServiceResult<WebhookSubscription> {
    const urlCheck = validateSsrfSafeUrl(input.targetUrl);
    if (!urlCheck.valid) {
      return {
        ok: false,
        status: 400,
        code: "SSRF_URL_REJECTED",
        message: urlCheck.reason,
      };
    }

    const subscription: WebhookSubscription = {
      webhookId: this.nextId("whk"),
      tenantId: actor.tenantId,
      createdBy: actor.actorId,
      targetUrl: urlCheck.normalized,
      eventTypes: [...input.eventTypes],
      signingSecret: input.signingSecret,
      maxRetries: input.maxRetries ?? DEFAULT_MAX_RETRIES,
      status: "active",
      createdAt: new Date().toISOString(),
    };

    this.subscriptions.set(subscription.webhookId, subscription);
    return { ok: true, status: 201, data: subscription };
  }

  public dispatchTrigger(
    actor: ActorContext,
    input: DispatchTriggerInput
  ): ServiceResult<DispatchTriggerOutput> {
    const subscription = this.subscriptions.get(input.webhookId);
    if (!subscription) {
      return {
        ok: false,
        status: 404,
        code: "WEBHOOK_NOT_FOUND",
        message: `Webhook ${input.webhookId} not found`,
      };
    }
    if (subscription.tenantId !== actor.tenantId) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_CROSS_TENANT",
        message: "Cross-tenant webhook dispatch is forbidden",
      };
    }

    const dedupeKey = `${actor.tenantId}:${input.idempotencyKey}`;
    const existingId = this.idempotencyIndex.get(dedupeKey);
    if (existingId) {
      const existing = this.deliveries.get(existingId);
      if (existing) {
        return {
          ok: true,
          status: 200,
          data: { delivery: existing, deduplicated: true },
        };
      }
    }

    const delivery = this.createAndStoreDelivery(subscription, input, dedupeKey);
    return {
      ok: true,
      status: 201,
      data: { delivery, deduplicated: false },
    };
  }

  public deleteWebhook(
    actor: ActorContext,
    webhookId: string
  ): ServiceResult<{ readonly deleted: true; readonly webhookId: string }> {
    const subscription = this.subscriptions.get(webhookId);
    if (!subscription) {
      return {
        ok: false,
        status: 404,
        code: "WEBHOOK_NOT_FOUND",
        message: `Webhook ${webhookId} not found`,
      };
    }
    if (subscription.tenantId !== actor.tenantId) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN_CROSS_TENANT",
        message: "Cross-tenant webhook deletion is forbidden",
      };
    }

    this.subscriptions.delete(webhookId);
    return { ok: true, status: 200, data: { deleted: true, webhookId } };
  }

  private createAndStoreDelivery(
    subscription: WebhookSubscription,
    input: DispatchTriggerInput,
    dedupeKey: string
  ): WebhookDeliveryRecord {
    const nowIso = new Date().toISOString();
    const deliveryId = this.nextId("dlv");
    const event = buildCloudEvent(this.nextId("evt"), subscription.tenantId, input.payload, nowIso);
    const canonical = canonicalizePayload(input.payload);
    const signature = signWebhookPayload(
      subscription.signingSecret,
      `${event.type}:${input.idempotencyKey}:${canonical}`
    );
    const coldStartMs = input.coldStartMs ?? DEFAULT_COLD_START_MS;
    const slaBreached = coldStartMs >= ISOLATE_COLD_START_SLA_MS;

    const delivery = this.resolveDeliveryOutcome({
      deliveryId,
      subscription,
      input,
      event,
      signature,
      coldStartMs,
      slaBreached,
      nowIso,
    });

    this.deliveries.set(deliveryId, delivery);
    this.idempotencyIndex.set(dedupeKey, deliveryId);
    return delivery;
  }

  private resolveDeliveryOutcome(params: {
    readonly deliveryId: string;
    readonly subscription: WebhookSubscription;
    readonly input: DispatchTriggerInput;
    readonly event: CloudEventEnvelope;
    readonly signature: string;
    readonly coldStartMs: number;
    readonly slaBreached: boolean;
    readonly nowIso: string;
  }): WebhookDeliveryRecord {
    const { deliveryId, subscription, input, event, signature, coldStartMs, slaBreached, nowIso } = params;

    if (this.degradedMode) {
      this.enqueueDlq(
        deliveryId,
        subscription.webhookId,
        subscription.tenantId,
        "SES-2_DEGRADED_FALLBACK",
        nowIso
      );
      return {
        deliveryId,
        webhookId: subscription.webhookId,
        tenantId: subscription.tenantId,
        idempotencyKey: input.idempotencyKey,
        signature,
        status: "dlq_buffered",
        attempts: 0,
        nextRetryDelayMs: computeBackoffDelayMs(1),
        coldStartMs,
        slaBreached,
        degradedBuffered: true,
        event,
        createdAt: nowIso,
      };
    }

    if (input.simulateFailure === true) {
      this.enqueueDlq(
        deliveryId,
        subscription.webhookId,
        subscription.tenantId,
        "MAX_RETRIES_EXHAUSTED",
        nowIso
      );
      return {
        deliveryId,
        webhookId: subscription.webhookId,
        tenantId: subscription.tenantId,
        idempotencyKey: input.idempotencyKey,
        signature,
        status: "failed",
        attempts: subscription.maxRetries,
        nextRetryDelayMs: computeBackoffDelayMs(subscription.maxRetries),
        coldStartMs,
        slaBreached,
        degradedBuffered: false,
        event,
        createdAt: nowIso,
        lastError: "Downstream webhook endpoint failed after max retries",
      };
    }

    return {
      deliveryId,
      webhookId: subscription.webhookId,
      tenantId: subscription.tenantId,
      idempotencyKey: input.idempotencyKey,
      signature,
      status: "delivered",
      attempts: 1,
      nextRetryDelayMs: 0,
      coldStartMs,
      slaBreached,
      degradedBuffered: false,
      event,
      createdAt: nowIso,
    };
  }

  private enqueueDlq(
    deliveryId: string,
    webhookId: string,
    tenantId: string,
    reason: string,
    nowIso: string
  ): void {
    this.dlqEntries.push({
      dlqId: this.nextId("dlq"),
      deliveryId,
      webhookId,
      tenantId,
      reason,
      replayable: true,
      enqueuedAt: nowIso,
    });
  }
}

export const defaultWebhookService = new WebhookR03AutomationService();
