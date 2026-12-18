import { z } from "zod";

export const CONTRACT_ID = "OWN-14" as const;
export const CONTRACT_VERSION = "contracts.telemetry.otel.v1" as const;
export const FEATURE_ID = "R22-F11" as const;
export const OWNER_SERVICE = "R07" as const;
export const SLO_WINDOW_TABLE = "fmgmake_telemetry_slo_windows_f11" as const;
export const CLOUD_EVENT_TYPE = "com.meridian.r22.r07_telemetry_error_usage_metering_hook.v1" as const;
export const CLOUD_EVENT_SPEC_VERSION = "1.0" as const;
export const CLOUD_EVENT_SOURCE = "/fmgmake/r22-f11/r07-telemetry-otel" as const;
export const MAX_CPU_OVERHEAD_PERCENT = 1.5 as const;

export const telemetryKindSchema = z.enum(["span", "error", "usage_metering"]);
export type TelemetryKind = z.infer<typeof telemetryKindSchema>;

export const traceStatusSchema = z.enum(["ok", "error", "unset"]);
export type TraceStatus = z.infer<typeof traceStatusSchema>;

export const samplingReasonSchema = z.enum([
  "error_trace_preserved",
  "high_latency_preserved",
  "cost_anomaly_preserved",
  "head_sampled",
  "head_dropped",
  "cpu_budget_shed",
]);
export type SamplingReason = z.infer<typeof samplingReasonSchema>;

export const collectorStatusSchema = z.enum(["healthy", "degraded_fallback"]);
export type CollectorStatus = z.infer<typeof collectorStatusSchema>;

export const adaptiveSamplingPolicySchema = z.object({
  headSampleRate: z.number().min(0).max(1).default(0.1),
  highLatencyThresholdMs: z.number().positive().default(1000),
  costAnomalyThresholdUsd: z.number().positive().default(5),
  preserveErrorTraces: z.literal(true).default(true),
  preserveHighLatencyTraces: z.literal(true).default(true),
  preserveCostAnomalies: z.literal(true).default(true),
  maxCpuOverheadPercent: z
    .number()
    .positive()
    .max(MAX_CPU_OVERHEAD_PERCENT)
    .default(MAX_CPU_OVERHEAD_PERCENT),
});
export type AdaptiveSamplingPolicy = z.infer<typeof adaptiveSamplingPolicySchema>;
export type AdaptiveSamplingPolicyInput = z.input<typeof adaptiveSamplingPolicySchema>;

export const telemetryAttributeValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export const telemetrySpanSchema = z.object({
  traceId: z.string().min(8).max(128),
  spanId: z.string().min(4).max(64),
  parentSpanId: z.string().min(4).max(64).optional(),
  operationName: z.string().min(1).max(256),
  serviceName: z.string().min(1).max(128),
  status: traceStatusSchema,
  durationMs: z.number().nonnegative(),
  startedAt: z.iso.datetime(),
  attributes: z.record(z.string(), telemetryAttributeValueSchema).default({}),
});
export type TelemetrySpan = z.infer<typeof telemetrySpanSchema>;

export const telemetryErrorEventSchema = z.object({
  errorCode: z.string().min(1).max(128),
  errorType: z.string().min(1).max(128),
  message: z.string().min(1).max(2048),
  severity: z.enum(["low", "medium", "high", "critical"]).default("high"),
  fingerprint: z.string().min(1).max(256).optional(),
  stackHash: z.string().min(1).max(128).optional(),
  retryable: z.boolean().default(false),
});
export type TelemetryErrorEvent = z.infer<typeof telemetryErrorEventSchema>;

export const usageMeteringUnitSchema = z.enum([
  "requests",
  "tokens",
  "compute_ms",
  "storage_bytes",
  "events",
  "usd",
]);

export const usageMeteringRecordSchema = z.object({
  meterName: z.string().min(1).max(128),
  unit: usageMeteringUnitSchema,
  quantity: z.number().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().default(0),
  costAnomalyFlag: z.boolean().default(false),
  billingPeriod: z.string().min(4).max(32).optional(),
});
export type UsageMeteringRecord = z.infer<typeof usageMeteringRecordSchema>;

export const telemetryIngestPayloadSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION).default(CONTRACT_VERSION),
    tenantId: z.string().min(1).max(128),
    kind: telemetryKindSchema,
    traceId: z.string().min(8).max(128),
    span: telemetrySpanSchema.optional(),
    errorEvent: telemetryErrorEventSchema.optional(),
    usageMeter: usageMeteringRecordSchema.optional(),
    samplingPolicy: adaptiveSamplingPolicySchema.partial().optional(),
    instrumentationCpuOverheadPercent: z.number().min(0).max(100).optional(),
    occurredAt: z.iso.datetime().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.kind === "span" && !data.span) {
      ctx.addIssue({
        code: "custom",
        path: ["span"],
        message: "span payload is required when kind is 'span'",
      });
    }
    if (data.kind === "error" && !data.errorEvent) {
      ctx.addIssue({
        code: "custom",
        path: ["errorEvent"],
        message: "errorEvent payload is required when kind is 'error'",
      });
    }
    if (data.kind === "usage_metering" && !data.usageMeter) {
      ctx.addIssue({
        code: "custom",
        path: ["usageMeter"],
        message: "usageMeter payload is required when kind is 'usage_metering'",
      });
    }
    if (data.span && data.span.traceId !== data.traceId) {
      ctx.addIssue({
        code: "custom",
        path: ["span", "traceId"],
        message: "span.traceId must match top-level traceId",
      });
    }
  });
export type TelemetryIngestPayload = z.infer<typeof telemetryIngestPayloadSchema>;
export type TelemetryIngestPayloadInput = z.input<typeof telemetryIngestPayloadSchema>;

export const sloWindowQuerySchema = z
  .object({
    tenantId: z.string().min(1).max(128),
    windowMinutes: z.coerce.number().int().min(1).max(1440).default(60),
    serviceName: z.string().min(1).max(128).optional(),
    includeHealth: z.boolean().default(true),
  })
  .strict();
export type SloWindowQuery = z.infer<typeof sloWindowQuerySchema>;

export const sloWindowRecordSchema = z.object({
  table: z.literal(SLO_WINDOW_TABLE),
  windowId: z.string().min(1),
  tenantId: z.string().min(1),
  windowMinutes: z.number().int().positive(),
  windowStart: z.iso.datetime(),
  windowEnd: z.iso.datetime(),
  totalEvents: z.number().int().nonnegative(),
  sampledEvents: z.number().int().nonnegative(),
  droppedEvents: z.number().int().nonnegative(),
  shedEvents: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  errorRate: z.number().min(0).max(1),
  highLatencyCount: z.number().int().nonnegative(),
  costAnomalyCount: z.number().int().nonnegative(),
  latencyMs: z.object({
    p50: z.number().nonnegative(),
    p95: z.number().nonnegative(),
    p99: z.number().nonnegative(),
  }),
  usageTotals: z.object({
    totalQuantity: z.number().nonnegative(),
    totalEstimatedCostUsd: z.number().nonnegative(),
    byMeter: z.record(z.string(), z.number().nonnegative()),
  }),
  cpuOverhead: z.object({
    currentPercent: z.number().nonnegative(),
    maxBudgetPercent: z.number().positive(),
    withinBudget: z.boolean(),
    circuitBreakerOpen: z.boolean(),
  }),
  collectorStatus: collectorStatusSchema,
  fallbackBufferedCount: z.number().int().nonnegative(),
});
export type SloWindowRecord = z.infer<typeof sloWindowRecordSchema>;

export const cloudEventDataSchema = z.object({
  contractId: z.literal(CONTRACT_ID),
  contractVersion: z.literal(CONTRACT_VERSION),
  featureId: z.literal(FEATURE_ID),
  owner: z.literal(OWNER_SERVICE),
  tenantId: z.string().min(1),
  traceId: z.string().min(8),
  kind: telemetryKindSchema,
  sampled: z.boolean(),
  samplingReason: samplingReasonSchema,
  collectorStatus: collectorStatusSchema,
  fallbackBuffered: z.boolean(),
  cpuOverheadPercent: z.number().nonnegative(),
});

export const cloudEventEnvelopeSchema = z
  .object({
    specversion: z.literal(CLOUD_EVENT_SPEC_VERSION),
    id: z.string().min(1),
    source: z.literal(CLOUD_EVENT_SOURCE),
    type: z.literal(CLOUD_EVENT_TYPE),
    datacontenttype: z.literal("application/json"),
    time: z.iso.datetime(),
    subject: z.string().min(1),
    tenantid: z.string().min(1),
    correlationid: z.string().min(1),
    data: cloudEventDataSchema,
  })
  .strict();
export type TelemetryCloudEvent = z.infer<typeof cloudEventEnvelopeSchema>;
