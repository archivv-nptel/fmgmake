import { z } from "zod";

export const TelemetryRecordInputSchema = z.object({
  serviceName: z.string().trim().min(1).max(120),
  traceId: z.string().trim().min(4).max(128),
  latencyMs: z.number().int().min(0).max(3_600_000),
  isError: z.boolean().default(false),
  costUsdMicros: z.number().int().min(0).max(1_000_000_000).default(0),
  headSampleRate: z.number().min(0).max(1).default(0.1),
  highLatencyThresholdMs: z.number().int().min(1).max(3_600_000).default(500),
  costAnomalyThresholdMicros: z.number().int().min(1).max(1_000_000_000).default(50_000),
});

export const McpInvokeInputSchema = z.object({
  toolName: z.string().trim().min(1).max(120),
  schemaVersion: z.string().trim().min(1).max(32).default("contracts.mcp.gateway.v1"),
  input: z.record(z.string(), z.unknown()),
  capabilityToken: z.string().trim().min(16).max(256),
  requiresApproval: z.boolean().default(false),
});

export const McpApprovalDecisionSchema = z.object({
  invocationId: z.string().trim().min(1).max(128),
  decision: z.enum(["approved", "rejected"]),
});

export const CloudEventEnqueueSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(128),
  eventType: z
    .string()
    .trim()
    .min(3)
    .max(160)
    .default("com.meridian.r22.r03_cloudevents_durable_workflow_bridge.v1"),
  source: z.string().trim().min(1).max(160).default("urn:fmgmake:r03-bridge"),
  subject: z.string().trim().min(1).max(160),
  payload: z.record(z.string(), z.unknown()),
  maxAttempts: z.number().int().min(1).max(10).default(3),
});

export const CloudEventTransitionSchema = z.object({
  outboxId: z.string().trim().min(1).max(128),
  action: z.enum(["poll", "ack", "fail"]),
  errorMessage: z.string().trim().max(500).optional(),
});

export const SearchIndexDocumentSchema = z.object({
  action: z.literal("index"),
  indexName: z.string().trim().min(1).max(120),
  externalDocId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  content: z.string().trim().min(1).max(20_000),
  embedding: z.array(z.number().finite()).min(2).max(256),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const SearchHybridQuerySchema = z.object({
  action: z.literal("search"),
  indexName: z.string().trim().min(1).max(120),
  queryText: z.string().trim().min(1).max(500),
  queryEmbedding: z.array(z.number().finite()).min(2).max(256).optional(),
  topK: z.number().int().min(1).max(50).default(10),
  rrfK: z.number().int().min(1).max(200).default(60),
});

export const SearchPostBodySchema = z.discriminatedUnion("action", [
  SearchIndexDocumentSchema,
  SearchHybridQuerySchema,
]);

export const CiEndpointContractSchema = z.object({
  path: z.string().trim().min(1).max(200),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  requiredFields: z.array(z.string().trim().min(1)).default([]),
  responseStatus: z.number().int().min(100).max(599),
});

export const CiQualityRunSchema = z.object({
  pipelineRef: z.string().trim().min(1).max(160),
  baselineContracts: z.array(CiEndpointContractSchema).min(1).max(100),
  candidateContracts: z.array(CiEndpointContractSchema).min(1).max(100),
  idorProbes: z
    .array(
      z.object({
        probeId: z.string().trim().min(1).max(80),
        expectedStatus: z.number().int().min(400).max(499),
        actualStatus: z.number().int().min(100).max(599),
      })
    )
    .min(1)
    .max(100),
  loadP95Ms: z.number().int().min(0).max(3_600_000),
  latencySamples: z.array(z.number().int().min(0).max(3_600_000)).min(1).max(1000).optional(),
  slaTargetMs: z.number().int().min(1).max(3_600_000).default(480_000),
});

export const DegradedToggleSchema = z.object({
  degraded: z.boolean(),
});

export type TelemetryRecordInput = z.infer<typeof TelemetryRecordInputSchema>;
export type McpInvokeInput = z.infer<typeof McpInvokeInputSchema>;
export type McpApprovalDecision = z.infer<typeof McpApprovalDecisionSchema>;
export type CloudEventEnqueueInput = z.infer<typeof CloudEventEnqueueSchema>;
export type CloudEventTransitionInput = z.infer<typeof CloudEventTransitionSchema>;
export type SearchIndexDocumentInput = z.infer<typeof SearchIndexDocumentSchema>;
export type SearchHybridQueryInput = z.infer<typeof SearchHybridQuerySchema>;
export type CiQualityRunInput = z.infer<typeof CiQualityRunSchema>;
