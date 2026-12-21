import "server-only";
import { zCreateRebacExecutionV3Headers, zRebacExecution } from "@formbricks/api-v3-schemas";
import { OrganizationAccessType } from "@formbricks/types/api-key";
import {
  problemBadRequest,
  problemConflict,
  problemForbidden,
  problemNotFound,
  problemServiceUnavailable,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { hasOrganizationIdAndAccess } from "@/modules/api/v2/organizations/[organizationId]/lib/utils";
import { organizationForWorkspace } from "@/modules/rebac/access";
import { getRebacRuntime } from "@/modules/rebac/runtime";
import type { FmgmakeCoreF01StateRecord } from "../../../../../../core/shared/contracts/own19_rebac_openmls_v1";
import { SharedRebacRequestSchema } from "../../../../../../core/shared/shared_authzed_spicedb_rebac_service_schema";
import {
  type F01ExecutionInput,
  IdempotencyConflictError,
  SchemaValidationError,
  TenantIsolationError,
} from "../../../../../../core/shared/shared_authzed_spicedb_rebac_service_service";

type TContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  headers?: Headers;
};

export const authorizeRebac = async (
  { authentication, headers }: TContext,
  access: OrganizationAccessType
) => {
  if (!authentication) return null;
  const tenant =
    "apiKeyId" in authentication
      ? authentication.organizationId
      : await organizationForWorkspace(authentication.user.id, headers?.get("x-workspace-id"));
  if (!tenant) return null;
  if (!("apiKeyId" in authentication) && (headers?.has("authorization") || headers?.has("x-api-key")))
    return null;
  if (
    headers &&
    ((headers.has("x-api-key") && headers.has("authorization")) ||
      ["x-tenant-id", "x-authenticated-tenant-id", "x-meridian-tenant-id", "x-resource-tenant-id"].some(
        (header) => headers.has(header) && headers.get(header) !== tenant
      ))
  )
    return null;
  if (!("apiKeyId" in authentication)) return tenant;
  return (await hasOrganizationIdAndAccess(tenant, authentication, access)) ? tenant : null;
};

const present = (state: FmgmakeCoreF01StateRecord, replayed: boolean) => {
  const { result, degradedFallbackUsed } = JSON.parse(state.payload_json);
  return zRebacExecution.parse({
    id: state.id,
    status: state.status,
    auditChecksum: state.audit_checksum,
    replayed,
    degradedFallbackUsed,
    result,
  });
};

const problem = (error: unknown, { requestId, instance }: TContext) => {
  if (error instanceof IdempotencyConflictError)
    return problemConflict(requestId, "The execution key is reserved or the checkpoint is invalid", instance);
  if (error instanceof TenantIsolationError) return problemForbidden(requestId, undefined, instance);
  if (error instanceof SchemaValidationError)
    return problemBadRequest(requestId, "Invalid operation or consistency mode", { instance });
  return problemServiceUnavailable(requestId, "Execution store unavailable", instance);
};

export const readExecution = async (context: TContext & { id: string }) => {
  const { requestId, instance, id } = context;
  const tenant = await authorizeRebac(context, OrganizationAccessType.Read);
  if (!tenant) return problemForbidden(requestId, undefined, instance);
  try {
    const record = await getRebacRuntime().service.getStateForTenant(tenant, { id });
    return record
      ? successResponse(present(record, false), { requestId })
      : problemNotFound(requestId, "ReBAC execution", id, instance);
  } catch (error) {
    return problem(error, context);
  }
};

const progress = (input: F01ExecutionInput, requestId: string) => {
  const frames = getRebacRuntime().service.streamExecution(input);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await frames.next();
        if (done) controller.close();
        else
          controller.enqueue(
            encoder.encode("event: " + value.event + "\ndata: " + JSON.stringify(value.data) + "\n\n")
          );
      } catch {
        controller.enqueue(encoder.encode('event: error\ndata: {"code":"execution_failed"}\n\n'));
        controller.close();
      }
    },
    async cancel() {
      await frames.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "private, no-store, no-transform",
      "x-request-id": requestId,
    },
  });
};

export const createExecution = async (
  context: TContext & {
    body: unknown;
    idempotencyKey: string | null;
    stream?: boolean;
    auditLog?: TV3AuditLog;
  }
) => {
  const { requestId, instance, auditLog, idempotencyKey } = context;
  const tenant = await authorizeRebac(context, OrganizationAccessType.Write);
  if (!tenant) return problemForbidden(requestId, undefined, instance);
  if (
    !idempotencyKey ||
    !zCreateRebacExecutionV3Headers.safeParse({ "Idempotency-Key": idempotencyKey }).success
  )
    return problemBadRequest(requestId, "A valid Idempotency-Key is required", { instance });
  if (auditLog) {
    auditLog.organizationId = tenant;
    auditLog.targetId = tenant;
  }
  const parsed = SharedRebacRequestSchema.safeParse({
    ...(typeof context.body === "object" ? context.body : {}),
    tenant_id: tenant,
  });
  if (!parsed.success) return problemBadRequest(requestId, "Invalid ReBAC request", { instance });
  const payload = parsed.data.payload;
  const attachedRoom = "openMls" in payload ? payload.openMls : undefined;
  const room = payload.operation === "validate_e2ee_room" ? payload.room : attachedRoom;
  if (room && room.tenantId !== tenant) return problemForbidden(requestId, undefined, instance);
  const input = {
    authenticatedTenantId: tenant,
    idempotencyKey,
    rawBody: parsed.data,
    correlationId: requestId,
  };
  if (context.stream) return progress(input, requestId);
  try {
    const execution = await getRebacRuntime().service.execute(input);
    if (execution.httpStatus >= 500)
      return problemServiceUnavailable(requestId, "Authorization service unavailable", instance);
    if (execution.httpStatus >= 400)
      return problemUnprocessableContent(requestId, "The policy or room metadata was rejected", { instance });
    return successResponse(present(execution.state, execution.replayed), { requestId });
  } catch (error) {
    return problem(error, context);
  }
};
