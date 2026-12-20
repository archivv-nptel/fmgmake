import { z } from "zod";

export const ApiKeyGrantCreateSchema = z.object({
  grantName: z.string().trim().min(1).max(120),
  scopes: z.array(z.string().trim().min(1).max(64)).min(1).max(20),
  sdkTarget: z.enum(["typescript", "python", "go"]).default("typescript"),
  contractVer: z.literal("v1.0.0").default("v1.0.0"),
});

export const ApiKeyGrantRevokeSchema = z.object({
  grantId: z.string().trim().min(1).max(128),
  revoked: z.literal(true),
});

export const PartitionPlanSchema = z.object({
  tableName: z.string().trim().min(1).max(120),
  rangeWindow: z.string().regex(/^\d{4}-\d{2}$/, "rangeWindow must be YYYY-MM"),
  bucketCount: z.number().int().min(1).max(256).default(16),
  objectStorePrefix: z.string().trim().min(5).max(240).default("s3://fmgmake-backups"),
  estimatedRows: z.number().int().min(0).max(500_000_000).default(0),
});

export const PartitionStatusUpdateSchema = z.object({
  partitionId: z.string().trim().min(1).max(128),
  status: z.enum(["active", "archived", "restoring"]),
});

export const E2eeVaultSealSchema = z.object({
  action: z.literal("seal"),
  vaultItemKey: z.string().trim().min(1).max(128),
  relation: z.enum(["owner", "decryptor", "auditor"]),
  sensitivePayload: z.string().min(1).max(16_000),
});

export const E2eeVaultUnsealSchema = z.object({
  action: z.literal("unseal"),
  vaultItemKey: z.string().trim().min(1).max(128),
  relation: z.enum(["owner", "decryptor", "auditor"]),
});

export const E2eeVaultPostSchema = z.discriminatedUnion("action", [
  E2eeVaultSealSchema,
  E2eeVaultUnsealSchema,
]);

export const OnboardingAdvanceSchema = z.object({
  userId: z.string().trim().min(1).max(128),
  targetStep: z.enum(["welcome", "template_selected", "source_imported", "published"]),
  selectedTemplateId: z.string().trim().min(1).max(120).optional(),
  importSource: z.enum(["typeform", "google_forms", "csv_json"]).optional(),
  importItems: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(300),
        type: z.enum(["text", "rating", "choice", "nps"]).default("text"),
      })
    )
    .max(200)
    .optional(),
});

export const BillingMeterInputSchema = z.object({
  billingWindow: z.string().regex(/^\d{4}-\d{2}$/, "billingWindow must be YYYY-MM"),
  planTier: z.enum(["free", "pro", "team", "enterprise"]).default("free"),
  unitsDelta: z.number().int().min(1).max(10_000_000),
  stripeCustomerId: z.string().trim().min(3).max(128).optional(),
  stripeWebhookSignature: z.string().trim().min(16).max(256).optional(),
});

export const BillingPlanChangeSchema = z.object({
  billingWindow: z.string().regex(/^\d{4}-\d{2}$/, "billingWindow must be YYYY-MM"),
  planTier: z.enum(["free", "pro", "team", "enterprise"]),
});

export const DegradedToggleSchema = z.object({
  degraded: z.boolean(),
});

export type ApiKeyGrantCreateInput = z.infer<typeof ApiKeyGrantCreateSchema>;
export type PartitionPlanInput = z.infer<typeof PartitionPlanSchema>;
export type PartitionStatusUpdateInput = z.infer<typeof PartitionStatusUpdateSchema>;
export type E2eeVaultSealInput = z.infer<typeof E2eeVaultSealSchema>;
export type E2eeVaultUnsealInput = z.infer<typeof E2eeVaultUnsealSchema>;
export type OnboardingAdvanceInput = z.infer<typeof OnboardingAdvanceSchema>;
export type BillingMeterInput = z.infer<typeof BillingMeterInputSchema>;
export type BillingPlanChangeInput = z.infer<typeof BillingPlanChangeSchema>;
