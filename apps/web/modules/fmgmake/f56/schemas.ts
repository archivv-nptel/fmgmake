import { z } from "zod";

export const Batch12ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().trim().min(1).max(128).optional(),
  id: z.string().trim().min(1).max(128).optional(),
});

export const CustomDomainHubCreateSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/, "Invalid custom domain hostname"),
  brandName: z.string().trim().min(2).max(120),
  hidePlatformBranding: z.boolean().default(true),
  dnsCnameVerified: z.boolean().default(false),
});

export const AnomalySpikeCreateSchema = z.object({
  metricKey: z.string().trim().min(2).max(120),
  sampleCount: z.number().int().min(0).max(1_000_000),
  baselineMean: z.number().finite(),
  baselineStdDev: z.number().finite().gt(0),
  currentScore: z.number().finite(),
  zThreshold: z.number().finite().min(1).max(6).default(2.5),
  deployVersion: z.string().trim().min(1).max(80).default("unknown"),
});

export const VocSourceChannelEnum = z.enum([
  "app_store",
  "google_play",
  "g2",
  "trustpilot",
  "capterra",
  "zendesk",
  "intercom",
  "slack",
  "hubspot",
  "salesforce",
  "r21_ticket",
  "email",
]);

export const VocIngestCreateSchema = z.object({
  sourceChannel: VocSourceChannelEnum,
  externalId: z.string().trim().min(1).max(160),
  rawPayload: z.record(z.string(), z.unknown()),
});

export const MatrixDragBlockCreateSchema = z.object({
  blockKey: z.string().trim().min(2).max(120),
  blockType: z.enum(["matrix", "drag_rank"]),
  viewportWidth: z.number().int().min(280).max(4096).default(1280),
  items: z.array(z.string().trim().min(1).max(120)).min(2).max(20),
  submissions: z
    .array(
      z.object({
        respondentId: z.string().trim().min(1).max(120),
        orderedItemIds: z.array(z.string().trim().min(1).max(120)).min(2).max(20),
      })
    )
    .min(1)
    .max(500),
});

export const PaymentDepositCreateSchema = z
  .object({
    submissionKey: z.string().trim().min(2).max(120),
    currency: z.string().trim().min(3).max(8).default("USD"),
    amountCents: z.number().int().min(100).max(50_000_000),
    depositPercent: z.number().int().min(10).max(100).default(100),
    conditionMet: z.boolean().default(true),
    paymentStatus: z.enum(["pending_handoff", "paid", "abandoned"]).default("pending_handoff"),
    returnBaseUrl: z.string().url().default("https://forms.fmgmake.app/resume"),
  })
  .passthrough();

export const Batch12DeleteSchema = z.object({
  id: z.string().trim().min(1).max(120),
});

export type CustomDomainHubCreateInput = z.infer<typeof CustomDomainHubCreateSchema>;
export type AnomalySpikeCreateInput = z.infer<typeof AnomalySpikeCreateSchema>;
export type VocIngestCreateInput = z.infer<typeof VocIngestCreateSchema>;
export type MatrixDragBlockCreateInput = z.infer<typeof MatrixDragBlockCreateSchema>;
export type PaymentDepositCreateInput = z.infer<typeof PaymentDepositCreateSchema>;
