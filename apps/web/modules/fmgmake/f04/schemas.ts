import { z } from "zod";
import { type BranchPredicate } from "./f05-branching";

export const RebacRelationSchema = z.enum(["viewer", "editor", "admin", "owner"]);

export const RebacWriteSchema = z.object({
  tenantId: z.string().min(1).optional(),
  objectType: z.string().min(1).max(64),
  objectId: z.string().min(1).max(128),
  relation: RebacRelationSchema,
  subjectType: z.string().min(1).max(64),
  subjectId: z.string().min(1).max(128),
});

export const RebacPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  relation: RebacRelationSchema,
});

export const MicroSurveyTriggerTypeSchema = z.enum([
  "page_view",
  "rage_click",
  "checkout_drop",
  "custom_event",
]);

export const MicroSurveyCreateSchema = z.object({
  action: z.literal("create"),
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  name: z.string().min(1).max(200),
  routePattern: z.string().min(1).max(512),
  triggerType: MicroSurveyTriggerTypeSchema,
  cooldownSec: z.number().int().min(0).max(31536000).default(86400),
  sampleRate: z.number().min(0).max(1).default(1),
  active: z.boolean().default(true),
});

export const MicroSurveyTriggerSchema = z.object({
  action: z.literal("evaluate").optional(),
  tenantId: z.string().min(1).optional(),
  userId: z.string().min(1).max(128),
  route: z.string().min(1).max(512),
  triggerType: MicroSurveyTriggerTypeSchema,
  nowMs: z.number().int().positive().optional(),
});

export const MicroSurveyPostSchema = z.union([MicroSurveyCreateSchema, MicroSurveyTriggerSchema]);

export const MicroSurveyPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(200).optional(),
  routePattern: z.string().min(1).max(512).optional(),
  triggerType: MicroSurveyTriggerTypeSchema.optional(),
  cooldownSec: z.number().int().min(0).max(31536000).optional(),
  sampleRate: z.number().min(0).max(1).optional(),
  active: z.boolean().optional(),
});

export const ProbingCreateSchema = z.object({
  action: z.literal("create"),
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  surveyId: z.string().min(1).max(128),
  respondentId: z.string().min(1).max(128),
});

export const ProbingTurnSchema = z.object({
  action: z.literal("turn").optional(),
  tenantId: z.string().min(1).optional(),
  sessionId: z.string().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  answerText: z.string().min(1).max(4000),
  nowMs: z.number().int().positive().optional(),
});

export const ProbingPostSchema = z.union([ProbingCreateSchema, ProbingTurnSchema]);

export const ProbingPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  status: z.enum(["active", "closed"]).optional(),
  degraded: z.boolean().optional(),
});

export const SentimentIngestSchema = z
  .object({
    tenantId: z.string().min(1).optional(),
    id: z.string().min(1).max(128).optional(),
    themeKey: z.string().min(1).max(128),
    score: z.number().min(-1).max(1).optional(),
    responseText: z.string().min(1).max(4000).optional(),
  })
  .refine((val) => val.responseText !== undefined || val.score !== undefined, {
    message: "Either responseText or score must be provided.",
  });

export const SentimentPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  fromThemeKey: z.string().min(1).max(128),
  toThemeKey: z.string().min(1).max(128),
});

export const BranchLeafOperatorSchema = z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "in"]);

export const BranchPredicateSchema: z.ZodType<BranchPredicate> = z.lazy(() =>
  z.union([
    z.object({
      field: z.string().min(1).max(128),
      operator: BranchLeafOperatorSchema,
      value: z.union([z.string(), z.number(), z.array(z.string())]),
    }),
    z.object({
      op: z.enum(["and", "or"]),
      rules: z.array(BranchPredicateSchema).min(1),
    }),
    z.object({
      op: z.literal("not"),
      rule: BranchPredicateSchema,
    }),
  ])
);

export const BranchEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  field: z.string().min(1).optional(),
  equals: z.string().optional(),
  predicate: BranchPredicateSchema.optional(),
});

export const BranchingRegisterSchema = z.object({
  tenantId: z.string().min(1).optional(),
  dagId: z.string().min(1).max(128),
  nodes: z.array(z.string().min(1)).min(1),
  edges: z.array(BranchEdgeSchema),
  hiddenFields: z.record(z.string(), z.string()).optional(),
});

export const BranchingPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  dagId: z.string().min(1).max(128),
  nodes: z.array(z.string().min(1)).min(1),
  edges: z.array(BranchEdgeSchema),
});
