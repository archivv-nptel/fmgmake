import { derivePurposeKeyHex, encryptAes256Gcm, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { F26CommsDeliveryRecord, F26CommsDeliveryRepository } from "./prisma-repositories";
import { BATCH6_CONTRACTS, type CloudEventEnvelope, type F26EmailEdgeInput } from "./schemas";

export interface F26EmailEdgeResult {
  readonly record: F26CommsDeliveryRecord;
  readonly correlatedOutboundId: string | null;
  readonly dkimVerified: boolean;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly direction: string;
    readonly replyCorrelationId: string;
    readonly status: string;
  }>;
}

export class F26DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 401 | 404 | 422,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F26DomainError";
  }
}

function buildDkimCanonicalInput(
  tenantId: string,
  senderDomain: string,
  recipientEmail: string,
  subject: string,
  correlationId: string
): string {
  return `${tenantId}|${senderDomain.toLowerCase()}|${recipientEmail.toLowerCase()}|${subject}|${correlationId}`;
}

export async function processEmailEdgeOperation(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F26EmailEdgeInput;
  readonly signingSecret: string;
  readonly encryptionSecret: string;
  readonly repository: F26CommsDeliveryRepository;
}): Promise<F26EmailEdgeResult> {
  const startedAt = Date.now();
  const correlationId = params.input.replyCorrelationId ?? `corr_${crypto.randomUUID().slice(0, 12)}`;
  const canonical = buildDkimCanonicalInput(
    params.tenantId,
    params.input.senderDomain,
    params.input.recipientEmail,
    params.input.subject,
    correlationId
  );

  const signingKeyHex = await derivePurposeKeyHex(params.signingSecret, "hmac-signing");
  const encryptionKeyHex = await derivePurposeKeyHex(params.encryptionSecret, "aes-encryption");

  let dkimVerified = true;
  let correlatedOutboundId: string | null = null;
  let dkimSignatureHex: string;

  if (params.input.direction === "inbound_reply") {
    if (!params.input.inboundDkimSignatureHex) {
      throw new F26DomainError(
        400,
        "MISSING_DKIM_SIGNATURE",
        "Inbound reply requires inboundDkimSignatureHex"
      );
    }
    dkimVerified = await verifyHmacSha256(signingKeyHex, canonical, params.input.inboundDkimSignatureHex);
    if (!dkimVerified) {
      throw new F26DomainError(
        401,
        "INVALID_DKIM_SIGNATURE",
        "Inbound reply DKIM signature verification failed"
      );
    }
    const existing = await params.repository.findByCorrelationId(params.tenantId, correlationId);
    correlatedOutboundId = existing?.id ?? null;
    dkimSignatureHex = params.input.inboundDkimSignatureHex;
  } else {
    dkimSignatureHex = await signHmacSha256(signingKeyHex, canonical);
  }

  const encryptedPayload = await encryptAes256Gcm(encryptionKeyHex, params.input.bodyText);
  const encryptedPayloadB64 = Buffer.from(
    `${encryptedPayload.ivHex}:${encryptedPayload.cipherHex}`,
    "utf8"
  ).toString("base64");
  const degraded = Boolean(params.input.simulateRelayDegraded);
  const status = degraded ? "queued_degraded_relay" : "enqueued_verified";
  const enqueueLatencyMs = Math.max(1, Date.now() - startedAt);
  const cloudEventId = `evt_f26_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    direction: params.input.direction,
    senderDomain: params.input.senderDomain.toLowerCase(),
    recipientEmail: params.input.recipientEmail.toLowerCase(),
    subject: params.input.subject,
    dkimSignatureHex,
    mtaStsPolicyMode: params.input.mtaStsPolicyMode,
    replyCorrelationId: correlationId,
    encryptedPayloadB64,
    enqueueLatencyMs,
    status,
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly direction: string;
    readonly replyCorrelationId: string;
    readonly status: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH6_CONTRACTS.f26.routeSlug}`,
    type: BATCH6_CONTRACTS.f26.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      direction: record.direction,
      replyCorrelationId: record.replyCorrelationId,
      status: record.status,
    },
  };

  return { record, correlatedOutboundId, dkimVerified, degraded, cloudEvent };
}

export async function getCommsDeliveryById(
  tenantId: string,
  id: string,
  repository: F26CommsDeliveryRepository
): Promise<F26CommsDeliveryRecord | null> {
  if (!tenantId || !id) {
    return null;
  }
  const records = await repository.listByTenant(tenantId, 1000);
  return records.find((row) => row.id === id && row.tenantId === tenantId) ?? null;
}
