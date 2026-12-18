export const FEATURE_ID = "R22-F26" as const;
export const OWNERSHIP_CODE = "OWN-18" as const;
export const CONTRACT_ID = "contracts.download.rpc.v1" as const;
export const ADAPTER_TIER = "THIN-ADAPTER" as const;
export const OWNER_RING = "R25" as const;
export const API_ROUTE_PATH = "/api/v2/fmgmake/r25-branded-email-edge-inbound-reply-pipe" as const;
export const DELIVERY_LOG_TABLE = "fmgmake_comms_delivery_log_f26" as const;
export const CLOUDEVENT_TYPE = "com.meridian.r22.r25_branded_email_edge_inbound_reply_pipe.v1" as const;
export const ENQUEUE_SLA_TARGET_MS = 120;

export type EmailPermission =
  | "comms:email:dispatch"
  | "comms:email:inbound"
  | "comms:email:suppress"
  | "comms:email:spool:drain"
  | "comms:email:read"
  | "comms:email:admin";

export interface ActorContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly EmailPermission[];
}

export type MtaStsMode = "enforce" | "testing";

export interface BrandedDomainPolicy {
  readonly tenantId: string;
  readonly domain: string;
  readonly dkimSelector: string;
  readonly dkimKeyId: string;
  readonly mtaStsMode: MtaStsMode;
  readonly mtaStsMaxAgeSeconds: number;
  readonly mxHosts: readonly string[];
  readonly fromAddress: string;
  readonly fromDisplayName: string;
}

export interface DkimSignatureHeader {
  readonly version: "v=1";
  readonly algorithm: "det-fnv256";
  readonly domain: string;
  readonly selector: string;
  readonly keyId: string;
  readonly bodyHash: string;
  readonly signature: string;
  readonly headerValue: string;
}

export type DeliveryDirection = "outbound" | "inbound";

export type DeliveryStatus =
  | "dispatched"
  | "spooled"
  | "dead_letter"
  | "suppressed"
  | "bounced"
  | "correlated";

export interface DeliveryLogRecord {
  readonly table: typeof DELIVERY_LOG_TABLE;
  readonly id: string;
  readonly tenantId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly parentMessageId: string | null;
  readonly direction: DeliveryDirection;
  readonly status: DeliveryStatus;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly replyToAddress: string | null;
  readonly subject: string;
  readonly dkimSignature: string | null;
  readonly mtaStsVerified: boolean;
  readonly relayProvider: string;
  readonly enqueueLatencyMs: number;
  readonly slaMet: boolean;
  readonly reason: string | null;
  readonly createdAt: string;
}

export type SuppressionReason =
  | "hard_bounce"
  | "soft_bounce_threshold"
  | "complaint"
  | "unsubscribe"
  | "manual_block";

export interface SuppressionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly email: string;
  readonly reason: SuppressionReason;
  readonly sourceMessageId: string | null;
  readonly createdAt: string;
  readonly createdBy: string;
}

export type SpoolEntryStatus = "queued" | "delivered" | "dead_letter";

export interface SpoolQueueEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly deliveryLogId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly payload: DispatchEmailInput;
  readonly dkimHeader: DkimSignatureHeader;
  readonly replyToAddress: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly status: SpoolEntryStatus;
  readonly lastError: string;
  readonly nextRetryAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DispatchEmailInput {
  readonly tenantId: string;
  readonly threadId: string;
  readonly toAddress: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly requireTls?: boolean;
  readonly targetMxHost?: string;
}

export interface DispatchEmailResult {
  readonly delivery: DeliveryLogRecord;
  readonly dkim: DkimSignatureHeader | null;
  readonly replyToAddress: string | null;
  readonly spooled: boolean;
  readonly spoolEntryId: string | null;
  readonly suppressed: boolean;
  readonly cloudEvent: CommsCloudEvent;
}

export interface InboundReplyInput {
  readonly tenantId: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly externalMessageId?: string;
}

export interface ParsedReplyToken {
  readonly tenantId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly signature: string;
  readonly rawToken: string;
}

export interface InboundReplyResult {
  readonly delivery: DeliveryLogRecord;
  readonly parsedToken: ParsedReplyToken;
  readonly correlatedOutboundId: string;
  readonly cloudEvent: CommsCloudEvent;
}

export interface BounceEventInput {
  readonly tenantId: string;
  readonly email: string;
  readonly reason: SuppressionReason;
  readonly sourceMessageId?: string;
}

export interface BounceEventResult {
  readonly suppression: SuppressionRecord;
  readonly cloudEvent: CommsCloudEvent;
}

export interface DrainSpoolResult {
  readonly processed: number;
  readonly delivered: number;
  readonly deadLettered: number;
  readonly stillQueued: number;
  readonly events: readonly CommsCloudEvent[];
}

export interface SlaMetricsSnapshot {
  readonly targetMs: number;
  readonly totalEnqueued: number;
  readonly withinSlaCount: number;
  readonly breachedSlaCount: number;
  readonly complianceRatePct: number;
  readonly avgLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly p95LatencyMs: number;
}

export type CommsEventAction =
  | "email.dispatched"
  | "email.spooled"
  | "email.suppressed"
  | "email.inbound_correlated"
  | "email.bounce_recorded"
  | "email.spool_drained";

export interface CommsCloudEventData {
  readonly action: CommsEventAction;
  readonly tenantId: string;
  readonly deliveryId: string | null;
  readonly threadId: string | null;
  readonly status: string;
  readonly enqueueLatencyMs: number | null;
  readonly slaMet: boolean | null;
  readonly detail: string;
}

export interface CommsCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUDEVENT_TYPE;
  readonly source: typeof API_ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly tenantid: string;
  readonly ownership: typeof OWNERSHIP_CODE;
  readonly contract: typeof CONTRACT_ID;
  readonly data: CommsCloudEventData;
}

export interface SmtpRelayRequest {
  readonly tenantId: string;
  readonly messageId: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly replyToAddress: string;
  readonly subject: string;
  readonly bodyText: string;
  readonly dkimHeader: DkimSignatureHeader;
  readonly mtaStsMode: MtaStsMode;
  readonly targetMxHost: string;
}

export interface SmtpRelayResponse {
  readonly accepted: boolean;
  readonly provider: string;
  readonly providerMessageId: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

export interface SmtpRelayAdapter {
  readonly providerName: string;
  send(request: SmtpRelayRequest): SmtpRelayResponse;
}

export type EmailServiceErrorCode =
  | "FORBIDDEN_TENANT_ISOLATION"
  | "FORBIDDEN_PERMISSION"
  | "INVALID_INPUT"
  | "MTA_STS_POLICY_VIOLATION"
  | "INVALID_REPLY_TOKEN"
  | "THREAD_NOT_FOUND";

export class EmailServiceError extends Error {
  readonly code: EmailServiceErrorCode;
  readonly statusCode: number;

  constructor(code: EmailServiceErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "EmailServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
