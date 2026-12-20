import { z } from "zod";

export const Batch11ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).max(128).optional(),
  id: z.string().trim().min(1).max(128).optional(),
});

export const VanWestendorpResponseSchema = z.object({
  respondentId: z.string().trim().min(1).max(120),
  tooCheap: z.number().finite().min(0),
  bargain: z.number().finite().min(0),
  expensive: z.number().finite().min(0),
  tooExpensive: z.number().finite().min(0),
});

export const VanWestendorpCreateSchema = z.object({
  studyKey: z.string().trim().min(2).max(120),
  currency: z.string().trim().min(3).max(8).default("USD"),
  responses: z.array(VanWestendorpResponseSchema).min(1).max(500),
});

export const PmfResponseEnum = z.enum([
  "very_disappointed",
  "somewhat_disappointed",
  "not_disappointed",
  "no_longer_use",
]);

export const PmfCohortCreateSchema = z.object({
  cohortKey: z.string().trim().min(2).max(120),
  productArea: z.string().trim().min(2).max(120),
  samplingSeed: z.string().trim().min(2).max(120).optional(),
  responses: z
    .array(
      z.object({
        respondentId: z.string().trim().min(1).max(120),
        answer: PmfResponseEnum,
        segment: z.string().trim().min(1).max(80).default("general"),
      })
    )
    .min(1)
    .max(1000),
});

export const ProgressiveProfileUpsertSchema = z.object({
  userId: z.string().trim().min(2).max(120),
  sessionId: z.string().trim().min(2).max(120),
  questionBank: z
    .array(
      z.object({
        questionId: z.string().trim().min(1).max(80),
        traitKey: z.string().trim().min(1).max(80),
        prompt: z.string().trim().min(2).max(240),
      })
    )
    .min(1)
    .max(50),
  submittedAnswer: z
    .object({
      questionId: z.string().trim().min(1).max(80),
      traitKey: z.string().trim().min(1).max(80),
      value: z.string().trim().min(1).max(400),
    })
    .optional(),
  consentGranted: z.boolean(),
  consentVersion: z.string().trim().min(1).max(40).default("v1.0"),
  consentPurpose: z.string().trim().min(2).max(160).default("personalization_and_onboarding"),
});

export const ChurnCancelReasonEnum = z.enum([
  "too_expensive",
  "missing_feature",
  "temporary_pause",
  "switched_competitor",
  "low_usage",
]);

export const ChurnSaveOfferCreateSchema = z.object({
  subscriptionId: z.string().trim().min(2).max(120),
  cancelReason: ChurnCancelReasonEnum,
  acceptOffer: z.boolean().default(false),
  nowIso: z.string().datetime().optional(),
});

export const PiiScrubCreateSchema = z.object({
  responseKey: z.string().trim().min(2).max(120),
  rawText: z.string().min(1).max(20000),
  reversibleEnabled: z.boolean().default(true),
  detokenize: z.boolean().default(false),
});

export const Batch11DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export type VanWestendorpCreateInput = z.infer<typeof VanWestendorpCreateSchema>;
export type PmfCohortCreateInput = z.infer<typeof PmfCohortCreateSchema>;
export type ProgressiveProfileUpsertInput = z.infer<typeof ProgressiveProfileUpsertSchema>;
export type ChurnSaveOfferCreateInput = z.infer<typeof ChurnSaveOfferCreateSchema>;
export type PiiScrubCreateInput = z.infer<typeof PiiScrubCreateSchema>;
