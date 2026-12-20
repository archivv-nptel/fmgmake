import { z } from "zod";

export const AmpVotePostSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  pollId: z.string().min(1).max(128),
  optionId: z.string().min(1).max(128),
  voterId: z.string().min(1).max(128),
  voteToken: z.string().min(1).max(256).optional(),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

export const AmpVotePatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  optionId: z.string().min(1).max(128),
});

export const ConsentPostSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  rawSubjectId: z.string().min(1).max(256),
  policyVersion: z.string().min(1).max(64),
  status: z.enum(["granted", "revoked"]).default("granted"),
  metadata: z.record(z.string(), z.string()).default({}),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

export const ConsentPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  status: z.enum(["granted", "revoked"]),
});

export const WebhookPostSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  targetUrl: z.string().url().max(1024),
  eventTypes: z.array(z.string().min(1).max(128)).min(1),
  signingSecret: z.string().min(16).max(256),
  secretKeyId: z.string().min(1).max(64),
});

export const WebhookPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128),
  targetUrl: z.string().url().max(1024).optional(),
  eventTypes: z.array(z.string().min(1).max(128)).min(1).optional(),
  active: z.boolean().optional(),
});

export const RebacOutboxPostSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  eventType: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

export const RebacOutboxPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  id: z.string().min(1).max(128).optional(),
  status: z.enum(["pending", "dispatched", "dead_letter"]).optional(),
  resetCircuit: z.boolean().optional(),
});

export const AiRouterPostSchema = z.object({
  tenantId: z.string().min(1).optional(),
  traceId: z.string().min(1).max(128).optional(),
  prompt: z.string().min(1).max(16000),
  estimatedTokens: z.number().int().min(1).max(200000).optional(),
  priority: z.enum(["cost", "balanced", "quality"]).default("balanced"),
});

export const AiRouterPatchSchema = z.object({
  tenantId: z.string().min(1).optional(),
  monthlyLimit: z.number().int().min(100).max(100_000_000),
});
