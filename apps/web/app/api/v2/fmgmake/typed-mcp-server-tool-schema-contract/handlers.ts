import {
  type McpActorContext,
  R22_F12_CONTRACT_ID,
  R22_F12_CONTRACT_NAME,
  parseHitlTransitionPayload,
  parseInvokeRequestPayload,
} from "../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_schema";
import {
  type McpServiceResult,
  TypedMcpServerToolSchemaContractService,
} from "../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_service";

let activeService = new TypedMcpServerToolSchemaContractService();

export function getMcpGatewayService(): TypedMcpServerToolSchemaContractService {
  return activeService;
}

export function setMcpGatewayServiceForTests(service: TypedMcpServerToolSchemaContractService): void {
  activeService = service;
}

export function resetMcpGatewayServiceForTests(): TypedMcpServerToolSchemaContractService {
  activeService = new TypedMcpServerToolSchemaContractService();
  return activeService;
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: {
      "x-mcp-contract-id": R22_F12_CONTRACT_ID,
      "x-mcp-contract-name": R22_F12_CONTRACT_NAME,
    },
  });
}

function extractBearerToken(authHeader: string | null): string | undefined {
  if (!authHeader) {
    return undefined;
  }
  const trimmed = authHeader.trim();
  if (trimmed.toLowerCase().startsWith("bearer ")) {
    const token = trimmed.slice(7).trim();
    return token.length > 0 ? token : undefined;
  }
  return undefined;
}

export function extractActorContext(request: Request): McpActorContext | null {
  const tenantId = request.headers.get("x-tenant-id")?.trim();
  const actorId = request.headers.get("x-actor-id")?.trim();
  if (!tenantId || !actorId) {
    return null;
  }

  const headerToken = request.headers.get("x-capability-token")?.trim();
  const bearerToken = extractBearerToken(request.headers.get("authorization"));
  const capabilityTokenId = headerToken && headerToken.length > 0 ? headerToken : bearerToken;

  const rawRoles = request.headers.get("x-actor-roles")?.trim();
  const roles = rawRoles
    ? rawRoles
        .split(",")
        .map((role) => role.trim())
        .filter((role) => role.length > 0)
    : undefined;

  return {
    tenantId,
    actorId,
    capabilityTokenId,
    roles,
  };
}

function formatServiceResult<TData>(result: McpServiceResult<TData>): Response {
  if (result.ok) {
    return jsonResponse({ ok: true, data: result.data }, result.httpStatus);
  }
  return jsonResponse(
    {
      ok: false,
      error: {
        code: result.code,
        message: result.message,
        details: result.details,
      },
    },
    result.httpStatus
  );
}

export interface McpGatewayRouteHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
}

export function createMcpGatewayHandlers(
  getService: () => TypedMcpServerToolSchemaContractService = getMcpGatewayService
): McpGatewayRouteHandlers {
  const handleGet = (request: Request): Promise<Response> => {
    const service = getService();
    const url = new URL(request.url);
    const invocationId = url.searchParams.get("invocationId")?.trim();
    const view = url.searchParams.get("view")?.trim();

    if (invocationId) {
      const actor = extractActorContext(request);
      if (!actor) {
        return Promise.resolve(
          jsonResponse(
            {
              ok: false,
              error: {
                code: "UNAUTHORIZED",
                message: "Headers 'x-tenant-id' and 'x-actor-id' are required.",
              },
            },
            401
          )
        );
      }
      return Promise.resolve(formatServiceResult(service.getInvocation(invocationId, actor)));
    }

    if (view === "invocations") {
      const actor = extractActorContext(request);
      if (!actor) {
        return Promise.resolve(
          jsonResponse(
            {
              ok: false,
              error: {
                code: "UNAUTHORIZED",
                message: "Headers 'x-tenant-id' and 'x-actor-id' are required.",
              },
            },
            401
          )
        );
      }
      const requestedTenantId = url.searchParams.get("tenantId")?.trim() ?? actor.tenantId;
      return Promise.resolve(formatServiceResult(service.listInvocations(requestedTenantId, actor)));
    }

    return Promise.resolve(jsonResponse({ ok: true, data: service.getContractDiscovery() }, 200));
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const actor = extractActorContext(request);
    if (!actor) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "UNAUTHORIZED",
            message: "Headers 'x-tenant-id' and 'x-actor-id' are required.",
          },
        },
        401
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: "Request body must be valid JSON.",
          },
        },
        400
      );
    }

    const bodyObj =
      typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    if (!bodyObj) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: "Request body must be a JSON object.",
          },
        },
        400
      );
    }

    const action = typeof bodyObj["action"] === "string" ? bodyObj["action"].trim() : "invoke";
    const service = getService();

    if (action === "approve" || action === "reject" || action === "execute") {
      const decisionMap = {
        approve: "approved",
        reject: "rejected",
        execute: "executed",
      } as const;
      const parsed = parseHitlTransitionPayload(bodyObj, decisionMap[action]);
      if (!parsed.ok) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "INVALID_REQUEST",
              message: parsed.error,
            },
          },
          400
        );
      }
      const result = await service.transitionHitlApproval(parsed.data, actor);
      return formatServiceResult(result);
    }

    if (action === "invoke") {
      const parsed = parseInvokeRequestPayload(bodyObj, actor.tenantId);
      if (!parsed.ok) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "INVALID_REQUEST",
              message: parsed.error,
            },
          },
          400
        );
      }
      const result = await service.invokeTool(parsed.data, actor);
      return formatServiceResult(result);
    }

    return jsonResponse(
      {
        ok: false,
        error: {
          code: "INVALID_REQUEST",
          message: `Unsupported action "${action}". Expected 'invoke', 'approve', 'reject', or 'execute'.`,
        },
      },
      400
    );
  };

  return { handleGet, handlePost };
}

const defaultHandlers = createMcpGatewayHandlers(getMcpGatewayService);

export function handleGet(request: Request): Promise<Response> {
  return defaultHandlers.handleGet(request);
}

export function handlePost(request: Request): Promise<Response> {
  return defaultHandlers.handlePost(request);
}
