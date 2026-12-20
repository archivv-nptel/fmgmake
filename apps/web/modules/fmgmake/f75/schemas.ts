import { z } from "zod";

export const TranslationQaCreateSchema = z.object({
  surveyLocaleKey: z.string().trim().min(2).max(120),
  sourceLocale: z.string().trim().min(2).max(16).default("en-US"),
  targetLocale: z.string().trim().min(2).max(16),
  sourceText: z.string().trim().min(3).max(2000),
  backTranslatedText: z.string().trim().min(3).max(2000),
  lockedLikertGlossary: z.array(z.string().trim().min(1).max(80)).default([]),
});

export const TranslationQaUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  backTranslatedText: z.string().trim().min(3).max(2000),
  lockedLikertGlossary: z.array(z.string().trim().min(1).max(80)).optional(),
});

export const TrustBoardItemSchema = z.object({
  theme: z.string().trim().min(2).max(120),
  actionTaken: z.string().trim().min(2).max(400),
  quote: z.string().trim().min(2).max(600),
  sensitive: z.boolean().default(false),
  manuallyApproved: z.boolean().default(false),
});

export const TrustBoardCreateSchema = z.object({
  boardSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "Invalid board slug"),
  title: z.string().trim().min(2).max(160),
  items: z.array(TrustBoardItemSchema).min(1).max(50),
});

export const TrustBoardUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().min(2).max(160).optional(),
  items: z.array(TrustBoardItemSchema).min(1).max(50),
});

export const QrSpikeBufferCreateSchema = z.object({
  eventKey: z.string().trim().min(2).max(120),
  submissions: z
    .array(
      z.object({
        scanId: z.string().trim().min(1).max(120),
        payload: z.record(z.string(), z.unknown()),
      })
    )
    .min(1)
    .max(500),
  queueLagMs: z.number().int().min(0).max(60_000).default(0),
});

export const QrSpikeBufferUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  queueLagMs: z.number().int().min(0).max(60_000),
  acknowledgeFlush: z.boolean().default(true),
});

export const AirGapBundleCreateSchema = z.object({
  bundleKey: z.string().trim().min(2).max(120),
  helmChartVersion: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/, "Must be semver"),
  localR38Endpoint: z.string().trim().min(4).max(240),
  offlineSpicedbEnabled: z.boolean().default(true),
  licensePayload: z.string().trim().min(4).max(500),
  providedLicenseSignature: z.string().trim().min(16).max(256).optional(),
});

export const AirGapBundleUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  helmChartVersion: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/, "Must be semver"),
  localR38Endpoint: z.string().trim().min(4).max(240),
  offlineSpicedbEnabled: z.boolean().default(true),
  licensePayload: z.string().trim().min(4).max(500),
  providedLicenseSignature: z.string().trim().min(16).max(256).optional(),
});

export const DsarRespondentRecordSchema = z.object({
  table: z.string().trim().min(2).max(120),
  recordId: z.string().trim().min(1).max(120),
  payload: z.record(z.string(), z.unknown()),
});

export const DsarErasureCreateSchema = z.object({
  requestKey: z.string().trim().min(2).max(120),
  regulation: z.enum(["GDPR_ART_17", "CCPA_DELETE"]),
  respondentIdentifier: z.string().trim().min(3).max(200),
  targetTables: z
    .array(z.string().trim().min(2).max(120))
    .min(1)
    .max(30)
    .default(["responses", "nested_json_answers", "r26_profiles", "r21_tickets"]),
  respondentRecords: z.array(DsarRespondentRecordSchema).max(500).default([]),
  preserveKAnonAggregates: z.boolean().default(true),
});

export const DsarErasureUpdateSchema = z.object({
  id: z.string().trim().min(1).max(120),
  attestationConfirmed: z.boolean(),
});

export const Batch15DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export type TranslationQaCreateInput = z.infer<typeof TranslationQaCreateSchema>;
export type TranslationQaUpdateInput = z.infer<typeof TranslationQaUpdateSchema>;
export type TrustBoardCreateInput = z.infer<typeof TrustBoardCreateSchema>;
export type TrustBoardUpdateInput = z.infer<typeof TrustBoardUpdateSchema>;
export type QrSpikeBufferCreateInput = z.infer<typeof QrSpikeBufferCreateSchema>;
export type QrSpikeBufferUpdateInput = z.infer<typeof QrSpikeBufferUpdateSchema>;
export type AirGapBundleCreateInput = z.infer<typeof AirGapBundleCreateSchema>;
export type AirGapBundleUpdateInput = z.infer<typeof AirGapBundleUpdateSchema>;
export type DsarErasureCreateInput = z.infer<typeof DsarErasureCreateSchema>;
export type DsarErasureUpdateInput = z.infer<typeof DsarErasureUpdateSchema>;
