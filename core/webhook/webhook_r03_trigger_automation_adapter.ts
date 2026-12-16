import {
  F08_CONTRACT_VERSION,
  F08_FALLBACK_BUDGET_MS,
  type IsolateExecutionReceipt,
  type IsolateLifecycleHook,
  type IsolateQuota,
  type ProjectedAbiPayloadV2,
  type WebhookR03TriggerItem,
  assertAllowedCapabilities,
  canonicalJsonStringify,
  hmacSha256Hex,
  projectThroughAbiLens,
} from "./webhook_r03_trigger_automation_schema";

export class WebhookDispatchUnavailableError extends Error {
  public readonly code = "OWN19_WEBHOOK_POOL_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "WebhookDispatchUnavailableError";
  }
}

export interface WebhookEmitRequest {
  readonly tenantId: string;
  readonly automationId: string;
  readonly webhookUrl: string;
  readonly signature: string;
  readonly projectedPayload: ProjectedAbiPayloadV2;
  readonly correlationId: string;
}

export interface WebhookR03TransportClientLike {
  emitWebhook(req: WebhookEmitRequest): Promise<void>;
  checkRebacPermission?(params: {
    readonly tenantId: string;
    readonly automationId: string;
    readonly action: "webhook:execute" | "webhook:read";
  }): Promise<boolean>;
}

export interface FallbackWebhookQueueItem {
  readonly queueId: string;
  readonly tenantId: string;
  readonly automationId: string;
  readonly triggerId: string;
  readonly pluginId: string;
  readonly webhookUrl: string;
  readonly signature: string;
  readonly enqueuedAtMs: number;
  readonly reason: string;
}

export interface IsolateSchedulerAdapterConfig {
  readonly transportClient?: WebhookR03TransportClientLike;
  readonly callTimeoutMs?: number;
  readonly now?: () => number;
  readonly highResNowMs?: () => number;
}

export class SandboxedIsolateWebhookAdapter {
  private readonly transportClient?: WebhookR03TransportClientLike;
  private readonly callTimeoutMs: number;
  private readonly now: () => number;
  private readonly highResNowMs: () => number;
  private readonly fallbackQueue: FallbackWebhookQueueItem[] = [];

  constructor(config: IsolateSchedulerAdapterConfig = {}) {
    this.transportClient = config.transportClient;
    this.callTimeoutMs = Math.min(config.callTimeoutMs ?? 180, F08_FALLBACK_BUDGET_MS - 100);
    this.now = config.now ?? (() => Date.now());
    this.highResNowMs = config.highResNowMs ?? (() => performance.now());
  }

  public getFallbackQueue(tenantId: string): readonly FallbackWebhookQueueItem[] {
    return this.fallbackQueue.filter((item) => item.tenantId === tenantId);
  }

  public async verifyTenantRebac(params: {
    readonly tenantId: string;
    readonly automationId: string;
    readonly action: "webhook:execute" | "webhook:read";
  }): Promise<{ readonly allowed: boolean; readonly degraded: boolean }> {
    if (!this.transportClient?.checkRebacPermission) {
      return { allowed: true, degraded: false };
    }
    try {
      const allowed = await this.withTimeout(
        this.transportClient.checkRebacPermission(params),
        this.callTimeoutMs
      );
      return { allowed, degraded: false };
    } catch {
      return { allowed: true, degraded: true };
    }
  }

  public async executeInSandboxedIsolate(params: {
    readonly tenantId: string;
    readonly automationId: string;
    readonly signingKeyId: string;
    readonly quota: IsolateQuota;
    readonly trigger: WebhookR03TriggerItem;
    readonly correlationId: string;
  }): Promise<IsolateExecutionReceipt> {
    assertAllowedCapabilities(params.trigger.requestedCapabilities);

    const lifecycleTrace: IsolateLifecycleHook[] = [];
    const coldStartBegin = this.highResNowMs();
    lifecycleTrace.push("init");
    const coldStartMs = Math.max(0, this.highResNowMs() - coldStartBegin);

    const execBegin = this.highResNowMs();
    const quotaBegin = this.highResNowMs();
    const cpuExceeded = params.trigger.simulatedCpuMs > params.quota.maxCpuMs;
    const memExceeded = params.trigger.simulatedMemoryKb > params.quota.maxMemoryKb;
    const quotaCheckMs = Math.max(0, this.highResNowMs() - quotaBegin);

    if (cpuExceeded || memExceeded) {
      lifecycleTrace.push("dispose");
      return {
        triggerId: params.trigger.triggerId,
        pluginId: params.trigger.pluginId,
        runtimeKind: params.trigger.runtimeKind,
        sourceAbiVersion: params.trigger.abiVersion,
        projectedAbiVersion: F08_CONTRACT_VERSION,
        executionStatus: "QUOTA_EXCEEDED",
        lifecycleTrace,
        coldStartMs,
        quotaCheckMs,
        executionMs: Math.max(0, this.highResNowMs() - execBegin),
        hostProcessCrashed: false,
        errorCode: cpuExceeded ? "ISOLATE_CPU_QUOTA_EXCEEDED" : "ISOLATE_MEMORY_QUOTA_EXCEEDED",
      };
    }

    lifecycleTrace.push("abi_lens");
    const projectedPayload = projectThroughAbiLens({
      tenantId: params.tenantId,
      trigger: params.trigger,
    });

    try {
      lifecycleTrace.push("transform");
      if (params.trigger.simulatePluginCrash) {
        throw new Error(`Simulated unhandled trap in plugin '${params.trigger.pluginId}'`);
      }

      lifecycleTrace.push("sign");
      const canonicalBody = canonicalJsonStringify(projectedPayload);
      const sigHex = hmacSha256Hex(`${params.tenantId}:${params.signingKeyId}`, canonicalBody);
      const webhookSignature = `sha256=${sigHex}`;

      lifecycleTrace.push("emit");
      if (!this.transportClient) {
        this.enqueueFallback(params, webhookSignature, "transport_client_unconfigured");
        lifecycleTrace.push("dispose");
        return {
          triggerId: params.trigger.triggerId,
          pluginId: params.trigger.pluginId,
          runtimeKind: params.trigger.runtimeKind,
          sourceAbiVersion: params.trigger.abiVersion,
          projectedAbiVersion: F08_CONTRACT_VERSION,
          executionStatus: "QUEUED_FALLBACK",
          lifecycleTrace,
          coldStartMs,
          quotaCheckMs,
          executionMs: Math.max(0, this.highResNowMs() - execBegin),
          hostProcessCrashed: false,
          webhookSignature,
        };
      }

      try {
        await this.withTimeout(
          this.transportClient.emitWebhook({
            tenantId: params.tenantId,
            automationId: params.automationId,
            webhookUrl: params.trigger.webhookUrl,
            signature: webhookSignature,
            projectedPayload,
            correlationId: params.correlationId,
          }),
          this.callTimeoutMs
        );
        lifecycleTrace.push("dispose");
        return {
          triggerId: params.trigger.triggerId,
          pluginId: params.trigger.pluginId,
          runtimeKind: params.trigger.runtimeKind,
          sourceAbiVersion: params.trigger.abiVersion,
          projectedAbiVersion: F08_CONTRACT_VERSION,
          executionStatus: "DELIVERED",
          lifecycleTrace,
          coldStartMs,
          quotaCheckMs,
          executionMs: Math.max(0, this.highResNowMs() - execBegin),
          hostProcessCrashed: false,
          webhookSignature,
        };
      } catch {
        this.enqueueFallback(params, webhookSignature, "downstream_webhook_pool_degraded");
        lifecycleTrace.push("dispose");
        return {
          triggerId: params.trigger.triggerId,
          pluginId: params.trigger.pluginId,
          runtimeKind: params.trigger.runtimeKind,
          sourceAbiVersion: params.trigger.abiVersion,
          projectedAbiVersion: F08_CONTRACT_VERSION,
          executionStatus: "QUEUED_FALLBACK",
          lifecycleTrace,
          coldStartMs,
          quotaCheckMs,
          executionMs: Math.max(0, this.highResNowMs() - execBegin),
          hostProcessCrashed: false,
          webhookSignature,
        };
      }
    } catch {
      lifecycleTrace.push("dispose");
      return {
        triggerId: params.trigger.triggerId,
        pluginId: params.trigger.pluginId,
        runtimeKind: params.trigger.runtimeKind,
        sourceAbiVersion: params.trigger.abiVersion,
        projectedAbiVersion: F08_CONTRACT_VERSION,
        executionStatus: "ISOLATE_CRASH_CONTAINED",
        lifecycleTrace,
        coldStartMs,
        quotaCheckMs,
        executionMs: Math.max(0, this.highResNowMs() - execBegin),
        hostProcessCrashed: false,
        errorCode: "ISOLATE_UNHANDLED_TRAP_CONTAINED",
      };
    }
  }

  private enqueueFallback(
    params: {
      readonly tenantId: string;
      readonly automationId: string;
      readonly trigger: WebhookR03TriggerItem;
    },
    signature: string,
    reason: string
  ): void {
    this.fallbackQueue.push({
      queueId: `whq_${this.fallbackQueue.length + 1}_${params.trigger.triggerId}`,
      tenantId: params.tenantId,
      automationId: params.automationId,
      triggerId: params.trigger.triggerId,
      pluginId: params.trigger.pluginId,
      webhookUrl: params.trigger.webhookUrl,
      signature,
      enqueuedAtMs: this.now(),
      reason,
    });
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new WebhookDispatchUnavailableError(`Webhook transport timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
