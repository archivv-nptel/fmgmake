import { z } from "zod";

export const PerfBenchmarkInputSchema = z.object({
  cacheKey: z.string().trim().min(1).max(160),
  baselineP95Ms: z.number().int().min(1).max(300_000),
  optimizedP95Ms: z.number().int().min(1).max(300_000),
  coalescedRequests: z.number().int().min(0).max(100_000).default(1),
  cacheHit: z.boolean().default(true),
});

export const CrdtDeltaSyncSchema = z.object({
  documentId: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(0).max(1_000_000).optional(),
  delta: z.record(z.string(), z.unknown()),
  activeEditors: z.number().int().min(1).max(500).default(1),
});

export const ReportScheduleCreateSchema = z.object({
  dashboardId: z.string().trim().min(1).max(128),
  scheduleName: z.string().trim().min(1).max(160),
  cronExpr: z.string().trim().min(5).max(64).default("0 9 * * 1"),
  embedTtlSeconds: z.number().int().min(60).max(3600).default(900),
});

export const ReportScheduleStatusSchema = z.object({
  scheduleId: z.string().trim().min(1).max(128),
  status: z.enum(["active", "paused"]),
});

export const PdfExportJobCreateSchema = z.object({
  templateId: z.string().trim().min(1).max(128),
  format: z.enum(["pdf/a", "pdf"]).default("pdf/a"),
  title: z.string().trim().min(1).max(200),
  brandColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "brandColor must be a 6-digit hex color")
    .default("#0f172a"),
  data: z.record(z.string(), z.unknown()),
});

export const FeatureFlagEvalSchema = z.object({
  flagKey: z.string().trim().min(1).max(120),
  subjectId: z.string().trim().min(1).max(128),
  rolloutPct: z.number().int().min(0).max(100).default(50),
  overrideVariant: z.enum(["on", "off"]).optional(),
});

export const DegradedToggleSchema = z.object({
  degraded: z.boolean(),
});

export type PerfBenchmarkInput = z.infer<typeof PerfBenchmarkInputSchema>;
export type CrdtDeltaSyncInput = z.infer<typeof CrdtDeltaSyncSchema>;
export type ReportScheduleCreateInput = z.infer<typeof ReportScheduleCreateSchema>;
export type PdfExportJobCreateInput = z.infer<typeof PdfExportJobCreateSchema>;
export type FeatureFlagEvalInput = z.infer<typeof FeatureFlagEvalSchema>;
