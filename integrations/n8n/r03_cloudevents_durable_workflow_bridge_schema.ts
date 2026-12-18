import { z } from "zod";

export const R22_F13_FEATURE_ID = "R22-F13" as const;
export const R22_F13_CONTRACT_ID = "OWN-05" as const;
export const R22_F13_CONTRACT_VERSION = "contracts.workflow.cloudevents.v1" as const;
export const R22_F13_CLOUDEVENT_TYPE = "com.meridian.r22.r03_cloudevents_durable_workflow_bridge.v1" as const;
export const R22_F13_OUTBOX_TABLE = "fmgmake_cloudevents_outbox_f13" as const;
export const R22_F13_ENQUEUE_SLA_MS = 50 as const;
export const R22_F13_DEFAULT_MAX_ATTEMPTS = 5 as const;
export const R22_F13_DEFAULT_BASE_BACKOFF_MS = 500 as const;
export const R22_F13_MAX_BACKOFF_MS = 30_000 as const;

const ISO_8601_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export const IsoTimestampSchema = z
  .string()
  .min(1, "Timestamp is required")
  .refine((value) => ISO_8601_TIMESTAMP_REGEX.test(value) && !Number.isNaN(Date.parse(value)), {
    message: "Must be a valid ISO-8601 timestamp",
  });

export const CloudEventV1EnvelopeSchema = z
  .object({
    specversion: z.literal("1.0"),
    id: z.string().trim().min(1, "CloudEvent id is required").max(256),
    source: z.string().trim().min(1, "CloudEvent source is required").max(512),
    type: z.string().trim().min(1, "CloudEvent type is required").max(256),
    time: IsoTimestampSchema,
    datacontenttype: z.string().trim().min(1, "CloudEvent datacontenttype is required").max(128),
    tenantid: z.string().trim().min(1, "CloudEvent tenantid extension is required").max(128),
    data: z.record(z.string(), z.unknown()),
    subject: z.string().trim().min(1).max(256).optional(),
    dataschema: z.string().trim().min(1).max(512).optional(),
    correlationid: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export type CloudEventV1Envelope = z.infer<typeof CloudEventV1EnvelopeSchema>;

export const OutboxStatusSchema = z.enum([
  "pending",
  "queued_fallback",
  "retrying",
  "delivered",
  "dead_letter",
]);

export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;

export const OutboxRecordSchema = z.object({
  outboxId: z.string().min(1),
  tableName: z.literal(R22_F13_OUTBOX_TABLE),
  contractId: z.literal(R22_F13_CONTRACT_ID),
  tenantId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  workflowTarget: z.string().min(1),
  envelope: CloudEventV1EnvelopeSchema,
  status: OutboxStatusSchema,
  attempts: z.number().int().min(0),
  maxAttempts: z.number().int().min(1).max(20),
  baseBackoffMs: z.number().int().min(10).max(60_000),
  nextRetryAt: IsoTimestampSchema.optional(),
  lastAttemptAt: IsoTimestampSchema.optional(),
  deliveredAt: IsoTimestampSchema.optional(),
  deadLetteredAt: IsoTimestampSchema.optional(),
  lastError: z.string().optional(),
  enqueueLatencyMs: z.number().min(0),
  slaMet: z.boolean(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type OutboxRecord = z.infer<typeof OutboxRecordSchema>;

export const DeliveryReceiptSchema = z.object({
  receiptId: z.string().min(1),
  outboxId: z.string().min(1),
  eventId: z.string().min(1),
  tenantId: z.string().min(1),
  workflowTarget: z.string().min(1),
  workflowExecutionId: z.string().min(1),
  busResponseStatus: z.number().int().min(100).max(599),
  deliveredAt: IsoTimestampSchema,
  attemptNumber: z.number().int().min(1),
});

export type DeliveryReceipt = z.infer<typeof DeliveryReceiptSchema>;

export const EnqueueWorkflowEventRequestSchema = z
  .object({
    action: z.literal("enqueue").default("enqueue"),
    tenantId: z.string().trim().min(1, "tenantId is required").max(128),
    idempotencyKey: z.string().trim().min(1, "idempotencyKey is required").max(256),
    workflowTarget: z.string().trim().min(1, "workflowTarget is required").max(256),
    envelope: CloudEventV1EnvelopeSchema,
    maxAttempts: z.number().int().min(1).max(20).optional(),
    baseBackoffMs: z.number().int().min(10).max(60_000).optional(),
    immediateDispatch: z.boolean().optional(),
  })
  .strict();

export type EnqueueWorkflowEventRequest = z.infer<typeof EnqueueWorkflowEventRequestSchema>;

export const DispatchBatchRequestSchema = z
  .object({
    action: z.literal("dispatch_batch"),
    tenantId: z.string().trim().min(1, "tenantId is required").max(128),
    batchSize: z.number().int().min(1).max(100).default(25),
    includeFallback: z.boolean().default(true),
  })
  .strict();

export type DispatchBatchRequest = z.infer<typeof DispatchBatchRequestSchema>;

export const ReplayDeadLetterRequestSchema = z
  .object({
    action: z.literal("replay_dlq"),
    tenantId: z.string().trim().min(1, "tenantId is required").max(128),
    outboxId: z.string().trim().min(1, "outboxId is required").max(256),
    immediateDispatch: z.boolean().default(true),
  })
  .strict();

export type ReplayDeadLetterRequest = z.infer<typeof ReplayDeadLetterRequestSchema>;

export const BridgeActionRequestSchema = z.discriminatedUnion("action", [
  EnqueueWorkflowEventRequestSchema,
  DispatchBatchRequestSchema,
  ReplayDeadLetterRequestSchema,
]);

export type BridgeActionRequest = z.infer<typeof BridgeActionRequestSchema>;

export interface EnvelopeValidationResult {
  valid: boolean;
  envelope?: CloudEventV1Envelope;
  errors: string[];
}

export function validateCloudEventEnvelope(input: unknown): EnvelopeValidationResult {
  const parsed = CloudEventV1EnvelopeSchema.safeParse(input);
  if (parsed.success) {
    return {
      valid: true,
      envelope: parsed.data,
      errors: [],
    };
  }

  return {
    valid: false,
    errors: parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "envelope";
      return `${path}: ${issue.message}`;
    }),
  };
}

export function computeExponentialBackoffMs(
  attemptNumber: number,
  baseBackoffMs: number = R22_F13_DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs: number = R22_F13_MAX_BACKOFF_MS
): number {
  const safeAttempt = Math.max(1, Math.floor(attemptNumber));
  const safeBase = Math.max(10, Math.floor(baseBackoffMs));
  const rawDelay = safeBase * 2 ** (safeAttempt - 1);
  return Math.min(rawDelay, maxBackoffMs);
}

export interface BridgeCloudEventParams {
  id: string;
  tenantId: string;
  time: string;
  subject: string;
  correlationId?: string;
  data: Record<string, unknown>;
}

export function buildBridgeCloudEvent(params: BridgeCloudEventParams): CloudEventV1Envelope {
  return CloudEventV1EnvelopeSchema.parse({
    specversion: "1.0",
    id: params.id,
    source: "/meridian/fmgmake/r22-f13/r03-cloudevents-bridge",
    type: R22_F13_CLOUDEVENT_TYPE,
    time: params.time,
    datacontenttype: "application/json",
    tenantid: params.tenantId,
    subject: params.subject,
    dataschema: `urn:meridian:contracts:${R22_F13_CONTRACT_ID.toLowerCase()}:${R22_F13_CONTRACT_VERSION}`,
    correlationid: params.correlationId,
    data: params.data,
  });
}
