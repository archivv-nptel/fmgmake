import { z } from "zod";

export const BATCH10_CONTRACTS = {
  f46: {
    featureId: "R22-F46",
    contractOwner: "Issue-8",
    contractVersion: "internal.esign.v1",
    cloudEventType: "com.meridian.r22.r33_cryptographic_intake_to_e_sign.v1",
    routeSlug: "r33-cryptographic-intake-to-e-sign",
    tableName: "fmgmake_esign_envelopes_f46",
    slaDesc: "< 3s form-to-sign with multi-signer SHA-256 seal",
  },
  f47: {
    featureId: "R22-F47",
    contractOwner: "Issue-8",
    contractVersion: "internal.ocr.v1",
    cloudEventType: "com.meridian.r22.ocr_document_upload_auto_prefill.v1",
    routeSlug: "ocr-document-upload-auto-prefill",
    tableName: "fmgmake_ocr_prefill_jobs_f47",
    slaDesc: "10 MiB payload cap, ephemeral scan wipe, verify highlights",
  },
  f48: {
    featureId: "R22-F48",
    contractOwner: "Issue-8",
    contractVersion: "internal.b2b.v1",
    cloudEventType: "com.meridian.r22.account_level_b2b_health_rollups.v1",
    routeSlug: "account-level-b2b-health-rollups",
    tableName: "fmgmake_b2b_health_rollups_f48",
    slaDesc: "Account-weighted VoC rollup with domain auto-match",
  },
  f49: {
    featureId: "R22-F49",
    contractOwner: "Issue-8",
    contractVersion: "internal.ex.v1",
    cloudEventType: "com.meridian.r22.employee_360_pulse_ex_suite.v1",
    routeSlug: "employee-360-pulse-ex-suite",
    tableName: "fmgmake_ex_pulse_rollups_f49",
    slaDesc: "Strict k >= 5 anonymity with parent rollup and AES-256-GCM notes",
  },
  f50: {
    featureId: "R22-F50",
    contractOwner: "Issue-8",
    contractVersion: "internal.research.v1",
    cloudEventType: "com.meridian.r22.maxdiff_conjoint_pricing_research.v1",
    routeSlug: "maxdiff-conjoint-pricing-research",
    tableName: "fmgmake_maxdiff_studies_f50",
    slaDesc: "< 2s utility score calc with 8-task fatigue cap",
  },
} as const;

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: TData;
}

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128).optional(),
});

export const f46EsignInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  formId: z.string().min(2).max(128),
  submissionId: z.string().min(2).max(128),
  documentContent: z.string().min(4).max(32_768),
  complianceProfile: z.enum(["eidas", "esign", "hipaa"]).default("esign"),
  signers: z
    .array(
      z.object({
        name: z.string().min(2).max(120),
        email: z.string().email().max(320),
        role: z.enum(["signer", "approver", "witness"]).default("signer"),
      })
    )
    .min(1)
    .max(10),
  simulateR33Degraded: z.boolean().optional(),
});

export type F46EsignInput = z.infer<typeof f46EsignInputSchema>;

export const f47OcrPrefillInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  documentName: z.string().min(1).max(255),
  mimeType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
  payloadBase64: z.string().min(4).max(14_000_000),
  candidateFields: z
    .array(
      z.object({
        fieldKey: z.string().min(1).max(80),
        value: z.string().max(500),
        confidence: z.number().min(0).max(1),
      })
    )
    .min(1)
    .max(40),
  simulateOcrDegraded: z.boolean().optional(),
});

export type F47OcrPrefillInput = z.infer<typeof f47OcrPrefillInputSchema>;

export const f48B2bHealthInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  accountId: z.string().min(2).max(128).optional(),
  respondentEmail: z.string().email().max(320),
  responses: z
    .array(
      z.object({
        npsScore: z.number().int().min(0).max(10),
        seatWeight: z.number().min(0.1).max(1000).default(1),
      })
    )
    .min(1)
    .max(200),
});

export type F48B2bHealthInput = z.infer<typeof f48B2bHealthInputSchema>;

export const f49ExPulseInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  teamUnitId: z.string().min(2).max(128),
  parentUnitId: z.string().min(2).max(128),
  respondentCount: z.number().int().min(1).max(50_000),
  scores: z.array(z.number().min(1).max(5)).min(1).max(500),
  feedbackNotes: z.string().min(1).max(4_000),
});

export type F49ExPulseInput = z.infer<typeof f49ExPulseInputSchema>;

export const f50MaxDiffInputSchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  studyId: z.string().min(2).max(128),
  features: z.array(z.string().min(2).max(80)).min(3).max(20),
  tasks: z
    .array(
      z.object({
        bestFeature: z.string().min(2).max(80),
        worstFeature: z.string().min(2).max(80),
      })
    )
    .min(1)
    .max(8),
});

export type F50MaxDiffInput = z.infer<typeof f50MaxDiffInputSchema>;
