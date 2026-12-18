import {
  CLOUD_EVENT_TYPE,
  CONTRACT_TIER,
  CONTRACT_VERSION,
  DEFAULT_RESOURCE_BUDGET,
  FEATURE_ID,
  HookExecutionInputSchema,
  PluginInstallInputSchema,
  STORAGE_MODEL,
  SetDegradedModeInputSchema,
} from "./types";
import type {
  ActorContext,
  CloudEventEnvelope,
  DegradedModeState,
  HookExecutionInput,
  HookExecutionResult,
  InstalledExtensionRecord,
  PluginInstallInput,
  PluginMutationResult,
  ResourceBudget,
  RuntimeOverview,
  RuntimeTelemetry,
  SetDegradedModeInput,
} from "./types";

const FORBIDDEN_SANDBOX_TOKENS = [
  "process.env",
  "child_process",
  "globalThis.process",
  "require('fs')",
  'require("fs")',
  "eval(",
  "new Function(",
] as const;

export type RuntimeErrorStatus = 400 | 401 | 403 | 404 | 409 | 422;

export class RuntimeServiceError extends Error {
  readonly statusCode: RuntimeErrorStatus;
  readonly code: string;

  constructor(statusCode: RuntimeErrorStatus, code: string, message: string) {
    super(message);
    this.name = "RuntimeServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface TenantRuntimeCounters {
  executionsTotal: number;
  degradedPassthroughCount: number;
  budgetViolationCount: number;
  capabilityViolationCount: number;
  cloudEventsEmitted: number;
}

interface TenantDegradedConfig {
  degradedMode: boolean;
  reason?: string;
}

/**
 * Pure-TypeScript deterministic 32-bit FNV-1a checksum (no Node crypto dependency).
 */
export function computeFnv1aChecksum(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  return `fnv1a-${hex}`;
}

export function buildPluginSignaturePayload(input: {
  pluginId: string;
  version: string;
  publisher: string;
  sourceBundle: string;
}): string {
  return `${input.pluginId}@${input.version}:${input.publisher}:${input.sourceBundle}`;
}

function hasWriteRole(actor: ActorContext): boolean {
  return actor.roles.includes("admin") || actor.roles.includes("operator");
}

function detectSandboxEscapeToken(sourceBundle: string): string | undefined {
  for (const token of FORBIDDEN_SANDBOX_TOKENS) {
    if (sourceBundle.includes(token)) {
      return token;
    }
  }
  return undefined;
}

function dedupeSorted<T extends string>(items: readonly T[]): T[] {
  return [...new Set(items)].toSorted((a, b) => a.localeCompare(b));
}

function clonePayload(payload: Record<string, unknown>): Record<string, unknown> {
  return { ...payload };
}

export class SandboxedPluginRuntimeService {
  private readonly extensions = new Map<string, InstalledExtensionRecord>();
  private readonly pluginOwners = new Map<string, Set<string>>();
  private readonly degradedByTenant = new Map<string, TenantDegradedConfig>();
  private readonly countersByTenant = new Map<string, TenantRuntimeCounters>();
  private readonly eventsByTenant = new Map<string, CloudEventEnvelope<Record<string, unknown>>[]>();
  private sequence = 0;

  private compositeKey(tenantId: string, pluginId: string): string {
    return `${tenantId}::${pluginId}`;
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${String(this.sequence).padStart(6, "0")}`;
  }

  private getCounters(tenantId: string): TenantRuntimeCounters {
    const existing = this.countersByTenant.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created: TenantRuntimeCounters = {
      executionsTotal: 0,
      degradedPassthroughCount: 0,
      budgetViolationCount: 0,
      capabilityViolationCount: 0,
      cloudEventsEmitted: 0,
    };
    this.countersByTenant.set(tenantId, created);
    return created;
  }

  private emitCloudEvent(
    tenantId: string,
    subject: string,
    data: Record<string, unknown>
  ): CloudEventEnvelope<Record<string, unknown>> {
    const event: CloudEventEnvelope<Record<string, unknown>> = {
      specversion: "1.0",
      id: this.nextId("evt"),
      type: CLOUD_EVENT_TYPE,
      source: `/fmgmake/${FEATURE_ID.toLowerCase()}/runtime`,
      subject,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      tenantid: tenantId,
      data,
    };
    const counters = this.getCounters(tenantId);
    counters.cloudEventsEmitted += 1;

    const list = this.eventsByTenant.get(tenantId) ?? [];
    list.push(event);
    if (list.length > 50) {
      list.shift();
    }
    this.eventsByTenant.set(tenantId, list);
    return event;
  }

  private assertWriteAccess(actor: ActorContext): void {
    if (!hasWriteRole(actor)) {
      throw new RuntimeServiceError(
        403,
        "INSUFFICIENT_ROLE",
        "Actor role does not permit mutating plugin runtime state."
      );
    }
  }

  private resolveTenantPluginOrThrow(actor: ActorContext, pluginId: string): InstalledExtensionRecord {
    const ownKey = this.compositeKey(actor.tenantId, pluginId);
    const ownRecord = this.extensions.get(ownKey);
    if (ownRecord !== undefined) {
      return ownRecord;
    }

    const owners = this.pluginOwners.get(pluginId);
    if (owners !== undefined && owners.size > 0 && !owners.has(actor.tenantId)) {
      throw new RuntimeServiceError(
        403,
        "CROSS_TENANT_FORBIDDEN",
        `Plugin "${pluginId}" belongs to a different tenant.`
      );
    }

    throw new RuntimeServiceError(
      404,
      "PLUGIN_NOT_FOUND",
      `Plugin "${pluginId}" is not installed for tenant "${actor.tenantId}".`
    );
  }

  installPlugin(actor: ActorContext, rawInput: PluginInstallInput): PluginMutationResult {
    this.assertWriteAccess(actor);

    const parsed = PluginInstallInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RuntimeServiceError(
        400,
        "INVALID_PLUGIN_MANIFEST",
        parsed.error.issues.map((issue) => issue.message).join("; ")
      );
    }
    const input = parsed.data;

    const forbiddenToken = detectSandboxEscapeToken(input.sourceBundle);
    if (forbiddenToken !== undefined) {
      throw new RuntimeServiceError(
        422,
        "SANDBOX_VIOLATION",
        `Plugin source bundle contains forbidden sandbox escape token "${forbiddenToken}".`
      );
    }

    const checksum = computeFnv1aChecksum(
      buildPluginSignaturePayload({
        pluginId: input.pluginId,
        version: input.version,
        publisher: input.publisher,
        sourceBundle: input.sourceBundle,
      })
    );

    if (input.expectedChecksum !== undefined && input.expectedChecksum !== checksum) {
      throw new RuntimeServiceError(
        400,
        "CHECKSUM_MISMATCH",
        `Expected checksum "${input.expectedChecksum}" did not match computed "${checksum}".`
      );
    }

    const budget: ResourceBudget = {
      maxCpuMs: input.budget?.maxCpuMs ?? DEFAULT_RESOURCE_BUDGET.maxCpuMs,
      maxMemoryMb: input.budget?.maxMemoryMb ?? DEFAULT_RESOURCE_BUDGET.maxMemoryMb,
      timeoutMs: input.budget?.timeoutMs ?? DEFAULT_RESOURCE_BUDGET.timeoutMs,
    };

    const now = new Date().toISOString();
    const record: InstalledExtensionRecord = {
      storageModel: STORAGE_MODEL,
      pluginId: input.pluginId,
      tenantId: actor.tenantId,
      name: input.name,
      version: input.version,
      publisher: input.publisher,
      trustTier: input.trustTier,
      status: input.enabled === false ? "disabled" : "enabled",
      checksum,
      signatureVerified: true,
      capabilities: dedupeSorted(input.capabilities),
      hooks: dedupeSorted(input.hooks),
      budget,
      installedBy: actor.actorId,
      installedAt: now,
      updatedAt: now,
    };

    this.extensions.set(this.compositeKey(actor.tenantId, input.pluginId), record);
    const owners = this.pluginOwners.get(input.pluginId) ?? new Set<string>();
    owners.add(actor.tenantId);
    this.pluginOwners.set(input.pluginId, owners);

    const cloudEvent = this.emitCloudEvent(actor.tenantId, `plugin/${record.pluginId}/installed`, {
      action: "install",
      pluginId: record.pluginId,
      version: record.version,
      trustTier: record.trustTier,
      checksum: record.checksum,
      capabilities: record.capabilities,
      actorId: actor.actorId,
    });

    return { plugin: record, cloudEvent };
  }

  setPluginEnabled(actor: ActorContext, pluginId: string, enabled: boolean): PluginMutationResult {
    this.assertWriteAccess(actor);
    const existing = this.resolveTenantPluginOrThrow(actor, pluginId);
    if (existing.status === "revoked") {
      throw new RuntimeServiceError(
        409,
        "PLUGIN_REVOKED",
        `Plugin "${pluginId}" has been revoked and cannot be re-enabled without reinstalling.`
      );
    }

    const updated: InstalledExtensionRecord = {
      ...existing,
      status: enabled ? "enabled" : "disabled",
      updatedAt: new Date().toISOString(),
    };
    this.extensions.set(this.compositeKey(actor.tenantId, pluginId), updated);

    const cloudEvent = this.emitCloudEvent(
      actor.tenantId,
      `plugin/${pluginId}/${enabled ? "enabled" : "disabled"}`,
      {
        action: enabled ? "enable" : "disable",
        pluginId,
        actorId: actor.actorId,
      }
    );

    return { plugin: updated, cloudEvent };
  }

  revokePlugin(actor: ActorContext, pluginId: string): PluginMutationResult {
    this.assertWriteAccess(actor);
    const existing = this.resolveTenantPluginOrThrow(actor, pluginId);
    const now = new Date().toISOString();

    const revoked: InstalledExtensionRecord = {
      ...existing,
      status: "revoked",
      updatedAt: now,
      revokedAt: now,
      revokedBy: actor.actorId,
    };
    this.extensions.set(this.compositeKey(actor.tenantId, pluginId), revoked);

    const cloudEvent = this.emitCloudEvent(actor.tenantId, `plugin/${pluginId}/revoked`, {
      action: "revoke",
      pluginId,
      actorId: actor.actorId,
      revokedAt: now,
    });

    return { plugin: revoked, cloudEvent };
  }

  setDegradedMode(actor: ActorContext, rawInput: SetDegradedModeInput): DegradedModeState {
    this.assertWriteAccess(actor);
    const parsed = SetDegradedModeInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RuntimeServiceError(
        400,
        "INVALID_DEGRADED_MODE_INPUT",
        parsed.error.issues.map((issue) => issue.message).join("; ")
      );
    }

    const { degraded, reason } = parsed.data;
    const config: TenantDegradedConfig = {
      degradedMode: degraded,
      ...(reason !== undefined ? { reason } : {}),
    };
    this.degradedByTenant.set(actor.tenantId, config);

    const updatedAt = new Date().toISOString();
    const cloudEvent = this.emitCloudEvent(
      actor.tenantId,
      `runtime/degraded-mode/${degraded ? "enabled" : "disabled"}`,
      {
        action: "set_degraded_mode",
        degradedMode: degraded,
        reason: reason ?? null,
        actorId: actor.actorId,
      }
    );

    return {
      tenantId: actor.tenantId,
      degradedMode: degraded,
      ...(reason !== undefined ? { reason } : {}),
      updatedBy: actor.actorId,
      updatedAt,
      cloudEvent,
    };
  }

  executeHook(actor: ActorContext, rawInput: HookExecutionInput): HookExecutionResult {
    this.assertWriteAccess(actor);
    const parsed = HookExecutionInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RuntimeServiceError(
        400,
        "INVALID_HOOK_EXECUTION_INPUT",
        parsed.error.issues.map((issue) => issue.message).join("; ")
      );
    }
    const input = parsed.data;
    const plugin = this.resolveTenantPluginOrThrow(actor, input.pluginId);

    if (plugin.status !== "enabled") {
      throw new RuntimeServiceError(
        409,
        "PLUGIN_NOT_ACTIVE",
        `Plugin "${plugin.pluginId}" is currently "${plugin.status}".`
      );
    }

    if (!plugin.hooks.includes(input.hookPoint)) {
      throw new RuntimeServiceError(
        400,
        "HOOK_NOT_REGISTERED",
        `Plugin "${plugin.pluginId}" does not subscribe to hook "${input.hookPoint}".`
      );
    }

    const counters = this.getCounters(actor.tenantId);
    counters.executionsTotal += 1;

    const executionId = this.nextId("exec");
    const degradedConfig = this.degradedByTenant.get(actor.tenantId);
    const isDegraded = degradedConfig?.degradedMode ?? false;

    const cpuMs = input.simulatedCpuMs ?? 12;
    const memoryMb = input.simulatedMemoryMb ?? 16;
    const durationMs = input.simulatedDurationMs ?? 24;
    const metrics = { cpuMs, memoryMb, durationMs };

    if (!plugin.capabilities.includes(input.requiredCapability)) {
      counters.capabilityViolationCount += 1;
      const reason = `Missing required capability "${input.requiredCapability}".`;
      const cloudEvent = this.emitCloudEvent(
        actor.tenantId,
        `hook/${plugin.pluginId}/${input.hookPoint}/blocked-capability`,
        {
          executionId,
          pluginId: plugin.pluginId,
          hookPoint: input.hookPoint,
          requiredCapability: input.requiredCapability,
          outcome: "blocked_capability",
        }
      );
      return {
        executionId,
        pluginId: plugin.pluginId,
        tenantId: actor.tenantId,
        hookPoint: input.hookPoint,
        outcome: "blocked_capability",
        degradedMode: isDegraded,
        sandboxIsolated: true,
        outputPayload: clonePayload(input.payload),
        metrics,
        reason,
        cloudEvent,
      };
    }

    // [SES-2] Degraded/fallback mode: block untrusted third-party hooks and run safe built-in no-op passthrough
    if (isDegraded && plugin.trustTier === "third_party") {
      counters.degradedPassthroughCount += 1;
      const reason =
        degradedConfig?.reason ??
        "Degraded mode active: untrusted third-party hooks bypassed with safe built-in no-op passthrough.";
      const cloudEvent = this.emitCloudEvent(
        actor.tenantId,
        `hook/${plugin.pluginId}/${input.hookPoint}/degraded-passthrough`,
        {
          executionId,
          pluginId: plugin.pluginId,
          hookPoint: input.hookPoint,
          trustTier: plugin.trustTier,
          outcome: "degraded_passthrough",
        }
      );
      return {
        executionId,
        pluginId: plugin.pluginId,
        tenantId: actor.tenantId,
        hookPoint: input.hookPoint,
        outcome: "degraded_passthrough",
        degradedMode: true,
        sandboxIsolated: true,
        outputPayload: clonePayload(input.payload),
        metrics: { cpuMs: 0, memoryMb: 0, durationMs: 1 },
        reason,
        cloudEvent,
      };
    }

    // Enforce CPU, memory, and timeout budgets
    const violations: string[] = [];
    if (cpuMs > plugin.budget.maxCpuMs) {
      violations.push(`CPU ${String(cpuMs)}ms exceeded budget ${String(plugin.budget.maxCpuMs)}ms`);
    }
    if (memoryMb > plugin.budget.maxMemoryMb) {
      violations.push(`Memory ${String(memoryMb)}MB exceeded budget ${String(plugin.budget.maxMemoryMb)}MB`);
    }
    if (durationMs > plugin.budget.timeoutMs) {
      violations.push(
        `Duration ${String(durationMs)}ms exceeded timeout ${String(plugin.budget.timeoutMs)}ms`
      );
    }

    if (violations.length > 0) {
      counters.budgetViolationCount += 1;
      const reason = violations.join("; ");
      const cloudEvent = this.emitCloudEvent(
        actor.tenantId,
        `hook/${plugin.pluginId}/${input.hookPoint}/blocked-budget`,
        {
          executionId,
          pluginId: plugin.pluginId,
          hookPoint: input.hookPoint,
          metrics,
          budget: plugin.budget,
          outcome: "blocked_budget",
        }
      );
      return {
        executionId,
        pluginId: plugin.pluginId,
        tenantId: actor.tenantId,
        hookPoint: input.hookPoint,
        outcome: "blocked_budget",
        degradedMode: isDegraded,
        sandboxIsolated: true,
        outputPayload: clonePayload(input.payload),
        metrics,
        reason,
        cloudEvent,
      };
    }

    const outputPayload: Record<string, unknown> = {
      ...clonePayload(input.payload),
      _sandbox: {
        executionId,
        pluginId: plugin.pluginId,
        version: plugin.version,
        hookPoint: input.hookPoint,
        capability: input.requiredCapability,
        checksum: plugin.checksum,
        isolated: true,
      },
    };

    const cloudEvent = this.emitCloudEvent(
      actor.tenantId,
      `hook/${plugin.pluginId}/${input.hookPoint}/executed`,
      {
        executionId,
        pluginId: plugin.pluginId,
        hookPoint: input.hookPoint,
        capability: input.requiredCapability,
        metrics,
        outcome: "executed",
      }
    );

    return {
      executionId,
      pluginId: plugin.pluginId,
      tenantId: actor.tenantId,
      hookPoint: input.hookPoint,
      outcome: "executed",
      degradedMode: isDegraded,
      sandboxIsolated: true,
      outputPayload,
      metrics,
      cloudEvent,
    };
  }

  listPlugins(actor: ActorContext): InstalledExtensionRecord[] {
    const items: InstalledExtensionRecord[] = [];
    for (const record of this.extensions.values()) {
      if (record.tenantId === actor.tenantId) {
        items.push(record);
      }
    }
    return items.toSorted((a, b) => a.pluginId.localeCompare(b.pluginId));
  }

  getOverview(actor: ActorContext): RuntimeOverview {
    const plugins = this.listPlugins(actor);
    const counters = this.getCounters(actor.tenantId);
    const degradedConfig = this.degradedByTenant.get(actor.tenantId);

    const enabledCount = plugins.filter((p) => p.status === "enabled").length;
    const revokedCount = plugins.filter((p) => p.status === "revoked").length;

    const telemetry: RuntimeTelemetry = {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      contractVersion: CONTRACT_VERSION,
      storageModel: STORAGE_MODEL,
      degradedMode: degradedConfig?.degradedMode ?? false,
      ...(degradedConfig?.reason !== undefined ? { degradedReason: degradedConfig.reason } : {}),
      totalInstalled: plugins.length,
      enabledCount,
      revokedCount,
      executionsTotal: counters.executionsTotal,
      degradedPassthroughCount: counters.degradedPassthroughCount,
      budgetViolationCount: counters.budgetViolationCount,
      capabilityViolationCount: counters.capabilityViolationCount,
      cloudEventsEmitted: counters.cloudEventsEmitted,
    };

    const recentEvents = [...(this.eventsByTenant.get(actor.tenantId) ?? [])];

    return {
      tenantId: actor.tenantId,
      plugins,
      telemetry,
      recentEvents,
    };
  }
}

export const defaultPluginRuntimeService = new SandboxedPluginRuntimeService();
