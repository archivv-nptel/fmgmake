import {
  type CapabilityValidationResult,
  type CloudEventEnvelope,
  type McpToolDefinition,
  type McpToolInvocationRecord,
  type R22CapabilityToken,
  R22_F12_CLOUDEVENT_TYPE,
} from "./typed_mcp_server_tool_schema_contract_schema";

export interface McpToolRegistry {
  registerTool(definition: McpToolDefinition): void;
  getTool(toolName: string): McpToolDefinition | undefined;
  listTools(): readonly McpToolDefinition[];
}

export interface CapabilityTokenStore {
  registerToken(token: R22CapabilityToken): void;
  revokeToken(tokenId: string): boolean;
  getToken(tokenId: string): R22CapabilityToken | undefined;
  validateToken(
    tokenId: string | undefined,
    expectedTenantId: string,
    requiredScope: string,
    nowMs: number
  ): CapabilityValidationResult;
}

export interface McpInvocationRepository {
  create(record: McpToolInvocationRecord): McpToolInvocationRecord;
  getById(invocationId: string): McpToolInvocationRecord | undefined;
  listByTenant(tenantId: string): readonly McpToolInvocationRecord[];
  update(record: McpToolInvocationRecord): McpToolInvocationRecord;
}

export interface McpGatewayExecutionResult {
  readonly output: Readonly<Record<string, unknown>>;
  readonly executedAt: string;
}

export interface McpGatewayExecutor {
  isAvailable(): boolean;
  setAvailable(available: boolean): void;
  execute(
    tool: McpToolDefinition,
    args: Readonly<Record<string, unknown>>,
    tenantId: string,
    actorId: string
  ): Promise<McpGatewayExecutionResult>;
}

export interface CloudEventPublisher {
  publish(event: CloudEventEnvelope): void;
  listEvents(): readonly CloudEventEnvelope[];
  clear(): void;
}

export class McpGatewayUnavailableError extends Error {
  public readonly code = "GATEWAY_UNAVAILABLE" as const;

  public constructor(message = "MCP gateway backend is temporarily unavailable.") {
    super(message);
    this.name = "McpGatewayUnavailableError";
  }
}

export class InMemoryMcpToolRegistry implements McpToolRegistry {
  private readonly tools = new Map<string, McpToolDefinition>();

  public constructor(initialTools: readonly McpToolDefinition[] = []) {
    for (const tool of initialTools) {
      this.tools.set(tool.toolName, tool);
    }
  }

  public registerTool(definition: McpToolDefinition): void {
    this.tools.set(definition.toolName, definition);
  }

  public getTool(toolName: string): McpToolDefinition | undefined {
    return this.tools.get(toolName);
  }

  public listTools(): readonly McpToolDefinition[] {
    return Array.from(this.tools.values());
  }
}

function matchesScope(grantedScopes: readonly string[], requiredScope: string): boolean {
  for (const scope of grantedScopes) {
    if (scope === "*" || scope === "mcp:*" || scope === requiredScope) {
      return true;
    }
    if (scope.endsWith(":*")) {
      const prefix = scope.slice(0, -1);
      if (requiredScope.startsWith(prefix)) {
        return true;
      }
    }
  }
  return false;
}

export class InMemoryCapabilityTokenStore implements CapabilityTokenStore {
  private readonly tokens = new Map<string, R22CapabilityToken>();

  public constructor(initialTokens: readonly R22CapabilityToken[] = []) {
    for (const token of initialTokens) {
      this.tokens.set(token.tokenId, token);
    }
  }

  public registerToken(token: R22CapabilityToken): void {
    this.tokens.set(token.tokenId, token);
  }

  public revokeToken(tokenId: string): boolean {
    const existing = this.tokens.get(tokenId);
    if (!existing) {
      return false;
    }
    this.tokens.set(tokenId, { ...existing, revoked: true });
    return true;
  }

  public getToken(tokenId: string): R22CapabilityToken | undefined {
    return this.tokens.get(tokenId);
  }

  public validateToken(
    tokenId: string | undefined,
    expectedTenantId: string,
    requiredScope: string,
    nowMs: number
  ): CapabilityValidationResult {
    if (!tokenId || tokenId.trim().length === 0) {
      return { valid: false, reason: "TOKEN_MISSING" };
    }

    const token = this.tokens.get(tokenId);
    if (!token) {
      return { valid: false, reason: "TOKEN_NOT_FOUND" };
    }

    if (token.tenantId !== expectedTenantId) {
      return { valid: false, reason: "TENANT_MISMATCH", token };
    }

    if (token.revoked) {
      return { valid: false, reason: "TOKEN_REVOKED", token };
    }

    const expiresAtMs = Date.parse(token.expiresAt);
    if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
      return { valid: false, reason: "TOKEN_EXPIRED", token };
    }

    if (!matchesScope(token.scopes, requiredScope)) {
      return { valid: false, reason: "SCOPE_DENIED", token };
    }

    return { valid: true, token };
  }
}

export class InMemoryMcpInvocationRepository implements McpInvocationRepository {
  private readonly records = new Map<string, McpToolInvocationRecord>();

  public create(record: McpToolInvocationRecord): McpToolInvocationRecord {
    this.records.set(record.invocationId, record);
    return record;
  }

  public getById(invocationId: string): McpToolInvocationRecord | undefined {
    return this.records.get(invocationId);
  }

  public listByTenant(tenantId: string): readonly McpToolInvocationRecord[] {
    const result: McpToolInvocationRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenantId === tenantId) {
        result.push(record);
      }
    }
    return result;
  }

  public update(record: McpToolInvocationRecord): McpToolInvocationRecord {
    this.records.set(record.invocationId, record);
    return record;
  }
}

export class InMemoryMcpGatewayExecutor implements McpGatewayExecutor {
  private available = true;

  public isAvailable(): boolean {
    return this.available;
  }

  public setAvailable(available: boolean): void {
    this.available = available;
  }

  public execute(
    tool: McpToolDefinition,
    args: Readonly<Record<string, unknown>>,
    tenantId: string,
    actorId: string
  ): Promise<McpGatewayExecutionResult> {
    if (!this.available) {
      return Promise.reject(new McpGatewayUnavailableError());
    }

    return Promise.resolve({
      executedAt: new Date().toISOString(),
      output: {
        toolName: tool.toolName,
        toolVersion: tool.version,
        tenantId,
        actorId,
        acceptedArguments: args,
        executionStatus: "ok",
      },
    });
  }
}

export class InMemoryCloudEventPublisher implements CloudEventPublisher {
  private readonly events: CloudEventEnvelope[] = [];

  public publish(event: CloudEventEnvelope): void {
    if (event.type !== R22_F12_CLOUDEVENT_TYPE) {
      throw new Error(`Unexpected CloudEvent type: ${String(event.type)}`);
    }
    this.events.push(event);
  }

  public listEvents(): readonly CloudEventEnvelope[] {
    return [...this.events];
  }

  public clear(): void {
    this.events.length = 0;
  }
}

export const DEFAULT_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    toolName: "forms.read_schema",
    version: "1.0.0",
    description: "Read a typed form schema definition for a tenant workspace.",
    requiredScope: "mcp:forms:read",
    requiresHitlApproval: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId"],
      properties: {
        formId: {
          type: "string",
          minLength: 3,
          maxLength: 64,
          description: "Unique form identifier.",
        },
        includeDrafts: {
          type: "boolean",
          description: "Include unpublished draft fields.",
        },
        maxFields: {
          type: "integer",
          minimum: 1,
          maximum: 500,
          description: "Maximum fields to return.",
        },
      },
    },
  },
  {
    toolName: "forms.publish_release",
    version: "1.0.0",
    description: "Publish a production form release (requires HITL approval).",
    requiredScope: "mcp:forms:publish",
    requiresHitlApproval: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["formId", "channel", "rolloutPercent"],
      properties: {
        formId: {
          type: "string",
          minLength: 3,
          maxLength: 64,
        },
        channel: {
          type: "string",
          enum: ["canary", "staging", "production"],
        },
        rolloutPercent: {
          type: "integer",
          minimum: 1,
          maximum: 100,
        },
        changeNote: {
          type: "string",
          maxLength: 240,
        },
      },
    },
  },
];

export interface McpGatewayAdapterBundle {
  readonly registry: McpToolRegistry;
  readonly tokenStore: CapabilityTokenStore;
  readonly repository: McpInvocationRepository;
  readonly executor: McpGatewayExecutor;
  readonly eventPublisher: CloudEventPublisher;
}

export function createDefaultMcpGatewayAdapterBundle(): McpGatewayAdapterBundle {
  return {
    registry: new InMemoryMcpToolRegistry(DEFAULT_MCP_TOOLS),
    tokenStore: new InMemoryCapabilityTokenStore(),
    repository: new InMemoryMcpInvocationRepository(),
    executor: new InMemoryMcpGatewayExecutor(),
    eventPublisher: new InMemoryCloudEventPublisher(),
  };
}
