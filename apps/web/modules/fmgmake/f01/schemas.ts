import { z } from "zod";

export const RebacRelationSchema = z.enum(["viewer", "editor", "admin", "owner"]);

export const RebacWriteSchema = z.strictObject({
  tenantId: z.string().min(1).max(128).optional(),
  objectType: z.string().min(1).max(64),
  objectId: z.string().min(1).max(128),
  relation: RebacRelationSchema,
  subjectType: z.string().min(1).max(64),
  subjectId: z.string().min(1).max(128),
});

export const RebacPatchSchema = z.strictObject({
  tenantId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128),
  relation: RebacRelationSchema,
});
