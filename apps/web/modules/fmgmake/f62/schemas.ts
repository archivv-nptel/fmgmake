import { z } from "zod";

export const Batch13ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).max(128).optional(),
  id: z.string().trim().min(1).max(128).optional(),
});

export const ReviewNudgeCreateSchema = z.object({
  campaignKey: z.string().trim().min(2).max(120),
  targetPlatform: z.enum(["g2", "trustpilot", "app_store", "google_play"]),
  productSlug: z.string().trim().min(2).max(120),
  promptCopy: z.string().trim().min(10).max(500),
  gatedToPromotersOnly: z.boolean().default(false),
});

export const LongitudinalDiffCreateSchema = z.object({
  patientKey: z.string().trim().min(2).max(120),
  instrument: z.enum(["PHQ-9", "GAD-7", "NPS", "CSAT"]),
  baselineScore: z.number().finite().min(0).max(100),
  day30Score: z.number().finite().min(0).max(100).nullable().optional(),
  day90Score: z.number().finite().min(0).max(100).nullable().optional(),
  clinicianNotes: z.string().max(4000).default(""),
  hipaaBaaSigned: z.boolean().default(true),
});

export const ExperimentStratifiedCreateSchema = z.object({
  experimentKey: z.string().trim().min(2).max(120),
  arms: z.array(z.string().trim().min(1).max(64)).min(2).max(10),
  targetQuotaPerArm: z.number().int().min(1).max(100_000),
  r16Available: z.boolean().default(true),
  assignments: z
    .array(
      z.object({
        respondentId: z.string().trim().min(1).max(120),
        r16VariantHash: z.string().trim().min(1).max(128).optional(),
        arm: z.string().trim().min(1).max(64).optional(),
      })
    )
    .min(1)
    .max(2000),
});

export const ClosedLoopSlaCreateSchema = z.object({
  respondentId: z.string().trim().min(2).max(120),
  r21TicketId: z.string().trim().min(2).max(120),
  assigneeId: z.string().trim().min(2).max(120),
  ticketStatus: z.enum(["open", "in_progress", "closed"]),
  detractorComment: z.string().trim().min(2).max(2000),
  slaHours: z.number().int().min(1).max(168).default(24),
  triggerResurvey: z.boolean().default(true),
  nowIso: z.string().datetime().optional(),
});

export const GitopsQuestionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  type: z.enum(["text", "rating", "nps", "single_select", "multi_select"]),
  label: z.string().trim().min(2).max(240),
  required: z.boolean().default(false),
});

export const SurveyGitopsCreateSchema = z.object({
  surveySlug: z.string().trim().min(2).max(120),
  schemaVersion: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/, "Must be semver (e.g. 2.0.0)"),
  migrationVersion: z.string().trim().min(2).max(80).optional(),
  previousQuestions: z.array(GitopsQuestionSchema).default([]),
  nextQuestions: z.array(GitopsQuestionSchema).min(1).max(100),
});

export const Batch13DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export type ReviewNudgeCreateInput = z.infer<typeof ReviewNudgeCreateSchema>;
export type LongitudinalDiffCreateInput = z.infer<typeof LongitudinalDiffCreateSchema>;
export type ExperimentStratifiedCreateInput = z.infer<typeof ExperimentStratifiedCreateSchema>;
export type ClosedLoopSlaCreateInput = z.infer<typeof ClosedLoopSlaCreateSchema>;
export type SurveyGitopsCreateInput = z.infer<typeof SurveyGitopsCreateSchema>;
