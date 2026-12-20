import { z } from "zod";

export const PipingMathCreateSchema = z.object({
  formulaKey: z.string().trim().min(2).max(120),
  expression: z.string().trim().min(1).max(400),
  pipedTemplate: z.string().trim().min(1).max(1000),
  numericVars: z.record(z.string(), z.number().finite()).default({}),
  textVars: z.record(z.string(), z.string().max(400)).default({}),
});

export const MediaConsentCreateSchema = z.object({
  clipKey: z.string().trim().min(2).max(120),
  mediaType: z.enum(["audio", "video"]),
  fileSizeBytes: z.number().int().min(1).max(500_000_000),
  resolutionHeight: z.number().int().min(144).max(4320).optional(),
  consentGranted: z.boolean(),
  consentText: z.string().trim().min(5).max(500).default("I consent to recording and transcription."),
  transcriptPreview: z.string().max(4000).default(""),
});

export const LegalFormLockCreateSchema = z.object({
  formKey: z.string().trim().min(2).max(120),
  targetState: z.enum(["draft", "in_review", "locked"]),
  hotfixFastTrack: z.boolean().default(false),
  schemaPayload: z.record(z.string(), z.unknown()),
});

export const AgencySubOrgCreateSchema = z.object({
  subOrgSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "Invalid sub-org slug"),
  clientBrandName: z.string().trim().min(2).max(120),
  delegatedAdminEmail: z.string().trim().email(),
  whiteLabelDomain: z.string().trim().min(4).max(160),
});

export const ResponseQuotaCreateSchema = z.object({
  quotaKey: z.string().trim().min(2).max(120),
  maxQuota: z.number().int().min(1).max(1_000_000),
  redirectUrl: z.string().url(),
  incrementBy: z.number().int().min(1).max(10).default(1),
});

export const Batch14DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export const Batch14ListQuerySchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().trim().min(1).max(120).optional(),
});

export type PipingMathCreateInput = z.infer<typeof PipingMathCreateSchema>;
export type MediaConsentCreateInput = z.infer<typeof MediaConsentCreateSchema>;
export type LegalFormLockCreateInput = z.infer<typeof LegalFormLockCreateSchema>;
export type AgencySubOrgCreateInput = z.infer<typeof AgencySubOrgCreateSchema>;
export type ResponseQuotaCreateInput = z.infer<typeof ResponseQuotaCreateSchema>;
export type Batch14ListQuery = z.infer<typeof Batch14ListQuerySchema>;
