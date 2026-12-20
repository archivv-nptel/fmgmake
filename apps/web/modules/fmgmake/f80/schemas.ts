import { z } from "zod";

export const FatigueWindowCreateSchema = z.object({
  respondentKey: z.string().trim().min(2).max(120),
  optedOut: z.boolean().default(false),
  surveysSentLast30d: z.number().int().min(0).max(200).default(0),
  hoursSinceLastSurvey: z.number().min(0).max(10_000).nullable().default(null),
  r07ActiveHoursUtc: z.array(z.number().int().min(0).max(23)).max(24).default([]),
  historicalResponseRate: z.number().min(0).max(1).nullable().default(null),
});

export const FatigueWindowUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  optedOut: z.boolean(),
});

export const MobileSdkReleaseCreateSchema = z.object({
  releaseKey: z.string().trim().min(2).max(120),
  platform: z.enum(["ios_swift", "android_kotlin"]),
  sdkVersion: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/, "Must be semver"),
  bundleSizeKb: z.number().min(1).max(500),
  crashFreeRate: z.number().min(0).max(100),
  offlineQueueEnabled: z.boolean().default(true),
});

export const MobileSdkReleaseUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  bundleSizeKb: z.number().min(1).max(500),
  crashFreeRate: z.number().min(0).max(100),
});

export const UnifiedXmSyncCreateSchema = z.object({
  syncKey: z.string().trim().min(2).max(120),
  pillar: z.enum(["P1_PRODUCT", "P6_FINOPS", "P7_CLINICAL"]),
  eventType: z
    .string()
    .trim()
    .regex(/^r22\.[a-z0-9_.-]+$/, "Event type must use r22.* CloudEvents namespace"),
  targets: z
    .array(z.enum(["R07", "R16", "R21", "R26", "R33", "R37"]))
    .min(1)
    .max(6),
  partnerAvailable: z.boolean().default(true),
  hipaaEnforced: z.boolean().default(false),
  rebacVerified: z.boolean().default(true),
});

export const UnifiedXmSyncUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  partnerAvailable: z.boolean(),
});

export const OpenWeightModelCreateSchema = z.object({
  profileKey: z.string().trim().min(2).max(120),
  tier: z.enum(["budget_a40", "balanced_l40s", "enterprise_h100"]),
  modelId: z.string().trim().min(2).max(120),
  monthlyResponses: z.number().int().min(1_000).max(100_000_000).default(100_000),
});

export const OpenWeightModelUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  tier: z.enum(["budget_a40", "balanced_l40s", "enterprise_h100"]),
});

export const AutonomousNlRunCreateSchema = z.object({
  runKey: z.string().trim().min(2).max(120),
  nlBrief: z.string().trim().min(10).max(2000),
  requestedTools: z
    .array(
      z.enum([
        "compile_survey_schema",
        "import_qsf_qualtrics",
        "localize_survey_multilang",
        "synthesize_verbatim_themes",
        "enforce_rebac_visibility",
      ])
    )
    .min(1)
    .max(5),
  authzedRebacStrict: z.boolean().default(true),
  piiScrubVerbatims: z.boolean().default(true),
  maxSurveyFrequencyDays: z.number().int().min(1).max(365).default(30),
});

export const AutonomousNlRunUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  action: z.enum(["approve_hitl", "rollback"]),
});

export const Batch16DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export type FatigueWindowCreateInput = z.infer<typeof FatigueWindowCreateSchema>;
export type MobileSdkReleaseCreateInput = z.infer<typeof MobileSdkReleaseCreateSchema>;
export type UnifiedXmSyncCreateInput = z.infer<typeof UnifiedXmSyncCreateSchema>;
export type OpenWeightModelCreateInput = z.infer<typeof OpenWeightModelCreateSchema>;
export type AutonomousNlRunCreateInput = z.infer<typeof AutonomousNlRunCreateSchema>;
