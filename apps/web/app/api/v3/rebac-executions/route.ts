import { zCreateRebacExecutionV3Body, zGetRebacExecutionV3Query } from "@formbricks/api-v3-schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { ZV3EmptyQuery } from "@/app/api/v3/lib/schemas";
import { createExecution, readExecution } from "./operations";

export const GET = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  schemas: { query: zGetRebacExecutionV3Query.strict() },
  handler: ({ authentication, requestId, instance, parsedInput, req }) =>
    readExecution({
      authentication,
      requestId,
      instance,
      id: parsedInput.query.id,
      headers: req.headers,
    }),
});

export const POST = withV3ApiWrapper({
  auth: "both",
  allowOrganizationOnlyApiKey: true,
  action: "updated",
  targetType: "organization",
  schemas: { body: zCreateRebacExecutionV3Body, query: ZV3EmptyQuery },
  handler: ({ authentication, auditLog, requestId, instance, parsedInput, req }) =>
    createExecution({
      authentication,
      requestId,
      instance,
      auditLog,
      body: parsedInput.body,
      headers: req.headers,
      idempotencyKey: req.headers.get("idempotency-key"),
      stream: req.headers.get("accept")?.includes("text/event-stream"),
    }),
});
