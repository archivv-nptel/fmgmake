import { z } from "zod";
import { OrganizationAccessType } from "@formbricks/types/api-key";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { authorizeRebac } from "@/app/api/v3/rebac-executions/operations";
import { commitTuple, tupleReader } from "@/modules/fmgmake/f01/runtime";
import { RebacPatchSchema, RebacRelationSchema, RebacWriteSchema } from "@/modules/fmgmake/f01/schemas";

const query = z.strictObject({
  tenantId: z.string().min(1).max(128).optional(),
  workspaceId: z.string().min(1).max(128).optional(),
});
const id = z.string().min(1).max(128);
const target = query.extend({
  id: id.optional(),
  objectId: id.optional(),
  subjectId: id.optional(),
  objectType: id.optional(),
  subjectType: id.optional(),
  relation: RebacRelationSchema.optional(),
});
const config = { auth: "both", allowOrganizationOnlyApiKey: true, bodyLimitBytes: 4096 } as const;
const receipt = z
  .string()
  .regex(/^[a-zA-Z0-9_.:-]{1,256}$/)
  .nullable();
const json = (body: unknown, status = 200, replay = false) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", ...(replay ? { "x-idempotency-replay": "true" } : {}) },
  });
const forbidden = () => json({ code: "FORBIDDEN" }, 403);
const invalid = () => json({ code: "INVALID_INPUT" }, 400);
const missing = () => json({ code: "NOT_FOUND" }, 404);
const respond = ({ body, status, replayed }: Awaited<ReturnType<typeof commitTuple>>) =>
  json(body, status, replayed);
function scopedHeaders(req: Request, workspaceId?: string) {
  const headers = new Headers(req.headers);
  if (workspaceId) headers.set("x-workspace-id", workspaceId);
  return headers;
}
export const GET = withV3ApiWrapper({
  ...config,
  schemas: {
    query: target.extend({
      limit: z.coerce.number().int().min(1).max(100).optional(),
      cursor: id.optional(),
    }),
  },
  handler: async (ctx) => {
    const q = ctx.parsedInput.query;
    const tenantId = await authorizeRebac(
      { ...ctx, headers: scopedHeaders(ctx.req, q.workspaceId) },
      OrganizationAccessType.Read
    );
    if (!tenantId || (q.tenantId && q.tenantId !== tenantId)) return forbidden();
    const reader = tupleReader();
    if (q.id) {
      const item = await reader.getTupleById(tenantId, q.id);
      return item ? json({ tenantId, item }) : missing();
    }
    if (q.objectId) {
      const actor = ctx.authentication;
      if (!actor) return forbidden();
      const subjectId = q.subjectId ?? ("apiKeyId" in actor ? "apikey:" + actor.apiKeyId : actor.user.id);
      const allowed = await reader.checkPermission({
        tenantId,
        objectId: q.objectId,
        objectType: q.objectType ?? "survey",
        subjectId,
        subjectType: q.subjectType ?? "user",
        requiredRelation: q.relation ?? "viewer",
      });
      return json({ tenantId, allowed });
    }
    return json({ tenantId, ...(await reader.listTuples(tenantId, { limit: q.limit, cursor: q.cursor })) });
  },
});
const write = { ...config, action: "updated", targetType: "organization" } as const;
export const POST = withV3ApiWrapper({
  ...write,
  schemas: { query, body: RebacWriteSchema },
  handler: async (ctx) => {
    const { body, query: q } = ctx.parsedInput;
    const tenant = await authorizeRebac(
      { ...ctx, headers: scopedHeaders(ctx.req, q.workspaceId) },
      OrganizationAccessType.Write
    );
    if (!tenant || (body.tenantId && body.tenantId !== tenant) || (q.tenantId && q.tenantId !== tenant))
      return forbidden();
    const key = receipt.safeParse(ctx.req.headers.get("idempotency-key"));
    if (!key.success) return invalid();
    return respond(await commitTuple(tenant, key.data, { action: "create", data: body }));
  },
});
export const PATCH = withV3ApiWrapper({
  ...write,
  schemas: { query, body: RebacPatchSchema },
  handler: async (ctx) => {
    const { body, query: q } = ctx.parsedInput;
    const tenant = await authorizeRebac(
      { ...ctx, headers: scopedHeaders(ctx.req, q.workspaceId) },
      OrganizationAccessType.Write
    );
    if (!tenant || (body.tenantId && body.tenantId !== tenant) || (q.tenantId && q.tenantId !== tenant))
      return forbidden();
    const key = receipt.safeParse(ctx.req.headers.get("idempotency-key"));
    if (!key.success) return invalid();
    return respond(await commitTuple(tenant, key.data, { action: "patch", data: body }));
  },
});
export const DELETE = withV3ApiWrapper({
  ...write,
  schemas: { query: target },
  handler: async (ctx) => {
    const q = ctx.parsedInput.query;
    const tenant = await authorizeRebac(
      { ...ctx, headers: scopedHeaders(ctx.req, q.workspaceId) },
      OrganizationAccessType.Write
    );
    if (!tenant || (q.tenantId && q.tenantId !== tenant)) return forbidden();
    const key = receipt.safeParse(ctx.req.headers.get("idempotency-key"));
    if (!key.success) return invalid();
    if (q.id) return respond(await commitTuple(tenant, key.data, { action: "delete", data: { id: q.id } }));
    if (!q.objectId || !q.subjectId) return invalid();
    return respond(
      await commitTuple(tenant, key.data, {
        action: "delete",
        data: {
          objectType: q.objectType ?? "survey",
          objectId: q.objectId,
          subjectType: q.subjectType ?? "user",
          subjectId: q.subjectId,
          relation: q.relation ?? "viewer",
        },
      })
    );
  },
});
