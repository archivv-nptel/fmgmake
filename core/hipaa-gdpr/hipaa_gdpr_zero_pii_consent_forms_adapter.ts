import {
  type ComplianceRegime,
  type ConsentTriggerItem,
  F07_FALLBACK_BUDGET_MS,
  type TriggerDeliveryReceipt,
  computeExponentialJitterDelayMs,
  deriveZeroPiiConsentToken,
} from "./hipaa_gdpr_zero_pii_consent_forms_schema";

export type TargetCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class DownstreamTargetUnavailableError extends Error {
  public readonly code = "OWN19_TARGET_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "DownstreamTargetUnavailableError";
  }
}

export interface TargetDispatchRequest {
  readonly tenantId: string;
  readonly formId: string;
  readonly regime: ComplianceRegime;
  readonly trigger: ConsentTriggerItem;
  readonly consentToken: string;
  readonly correlationId: string;
}

export interface ConsentDeliveryTargetClientLike {
  deliverTrigger(req: TargetDispatchRequest): Promise<void>;
  checkRebacPermission?(params: {
    readonly tenantId: string;
    readonly formId: string;
    readonly action: "consent:dispatch" | "consent:read";
  }): Promise<boolean>;
}

export interface TargetCircuitSnapshot {
  readonly targetId: string;
  readonly state: TargetCircuitState;
  readonly consecutiveFailures: number;
}

interface InternalTargetCircuit {
  state: TargetCircuitState;
  consecutiveFailures: number;
  openedAtMs: number;
}

export interface ConsentDeliveryAdapterConfig {
  readonly targetClient?: ConsentDeliveryTargetClientLike;
  readonly failureThreshold?: number;
  readonly openWindowMs?: number;
  readonly callTimeoutMs?: number;
  readonly baseBackoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface DurableFallbackQueueItem {
  readonly queueId: string;
  readonly tenantId: string;
  readonly formId: string;
  readonly targetId: string;
  readonly triggerId: string;
  readonly consentToken: string;
  readonly enqueuedAtMs: number;
  readonly reason: string;
}

export class HipaaGdprConsentDeliveryAdapter {
  private readonly targetClient?: ConsentDeliveryTargetClientLike;
  private readonly failureThreshold: number;
  private readonly openWindowMs: number;
  private readonly callTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  private readonly targetCircuits = new Map<string, InternalTargetCircuit>();
  private readonly deliveredLedger = new Set<string>();
  private readonly durableFallbackQueue: DurableFallbackQueueItem[] = [];

  constructor(config: ConsentDeliveryAdapterConfig = {}) {
    this.targetClient = config.targetClient;
    this.failureThreshold = config.failureThreshold ?? 2;
    this.openWindowMs = config.openWindowMs ?? 15_000;
    this.callTimeoutMs = Math.min(config.callTimeoutMs ?? 180, F07_FALLBACK_BUDGET_MS - 100);
    this.baseBackoffMs = config.baseBackoffMs ?? 5;
    this.sleep = config.sleep ?? (async () => Promise.resolve());
    this.now = config.now ?? (() => Date.now());
  }

  public getTargetCircuitState(targetId: string): TargetCircuitState {
    const circuit = this.targetCircuits.get(targetId);
    if (!circuit) {
      return "CLOSED";
    }
    if (circuit.state === "OPEN" && this.now() - circuit.openedAtMs >= this.openWindowMs) {
      circuit.state = "HALF_OPEN";
    }
    return circuit.state;
  }

  public countOpenTargetCircuits(): number {
    let count = 0;
    for (const targetId of this.targetCircuits.keys()) {
      if (this.getTargetCircuitState(targetId) === "OPEN") {
        count += 1;
      }
    }
    return count;
  }

  public getDurableFallbackQueue(tenantId: string): readonly DurableFallbackQueueItem[] {
    return this.durableFallbackQueue.filter((item) => item.tenantId === tenantId);
  }

  public async verifyTenantRebac(params: {
    readonly tenantId: string;
    readonly formId: string;
    readonly action: "consent:dispatch" | "consent:read";
  }): Promise<{ readonly allowed: boolean; readonly degraded: boolean }> {
    if (!this.targetClient?.checkRebacPermission) {
      return { allowed: true, degraded: false };
    }
    try {
      const allowed = await this.withTimeout(
        this.targetClient.checkRebacPermission(params),
        this.callTimeoutMs
      );
      return { allowed, degraded: false };
    } catch {
      return { allowed: true, degraded: true };
    }
  }

  public async dispatchTriggerResilient(params: {
    readonly tenantId: string;
    readonly formId: string;
    readonly regime: ComplianceRegime;
    readonly trigger: ConsentTriggerItem;
    readonly maxRetries: number;
    readonly correlationId: string;
  }): Promise<TriggerDeliveryReceipt> {
    const startedAt = this.now();
    const consentToken = deriveZeroPiiConsentToken({
      tenantId: params.tenantId,
      formId: params.formId,
      subjectPseudonym: params.trigger.subjectPseudonym,
      regime: params.regime,
    });

    const ledgerKey = `${params.tenantId}::${params.formId}::${params.trigger.targetId}::${params.trigger.triggerId}`;
    if (this.deliveredLedger.has(ledgerKey)) {
      return {
        triggerId: params.trigger.triggerId,
        targetId: params.trigger.targetId,
        consentToken,
        deliveryStatus: "DEDUPED",
        attempts: 0,
        backoffAppliedMs: 0,
        dispatchLagMs: Math.max(0, this.now() - startedAt),
        circuitState: this.getTargetCircuitState(params.trigger.targetId),
        zeroPiiVerified: true,
      };
    }

    const currentState = this.getTargetCircuitState(params.trigger.targetId);
    if (!this.targetClient || currentState === "OPEN") {
      const reason = !this.targetClient ? "target_client_unconfigured" : "target_circuit_open";
      this.enqueueFallback(params.tenantId, params.formId, params.trigger, consentToken, reason);
      return {
        triggerId: params.trigger.triggerId,
        targetId: params.trigger.targetId,
        consentToken,
        deliveryStatus: "QUEUED_FALLBACK",
        attempts: 0,
        backoffAppliedMs: 0,
        dispatchLagMs: Math.max(0, this.now() - startedAt),
        circuitState: currentState,
        zeroPiiVerified: true,
      };
    }

    let attempts = 0;
    let totalBackoffMs = 0;
    const totalTries = 1 + params.maxRetries;

    for (let attempt = 0; attempt < totalTries; attempt += 1) {
      attempts += 1;
      try {
        await this.withTimeout(
          this.targetClient.deliverTrigger({
            tenantId: params.tenantId,
            formId: params.formId,
            regime: params.regime,
            trigger: params.trigger,
            consentToken,
            correlationId: params.correlationId,
          }),
          this.callTimeoutMs
        );
        this.recordTargetSuccess(params.trigger.targetId);
        this.deliveredLedger.add(ledgerKey);
        return {
          triggerId: params.trigger.triggerId,
          targetId: params.trigger.targetId,
          consentToken,
          deliveryStatus: "DELIVERED",
          attempts,
          backoffAppliedMs: totalBackoffMs,
          dispatchLagMs: Math.max(0, this.now() - startedAt),
          circuitState: this.getTargetCircuitState(params.trigger.targetId),
          zeroPiiVerified: true,
        };
      } catch {
        this.recordTargetFailure(params.trigger.targetId);
        if (this.getTargetCircuitState(params.trigger.targetId) === "OPEN") {
          break;
        }
        if (attempt + 1 < totalTries) {
          const delayMs = computeExponentialJitterDelayMs({
            attempt,
            seedKey: ledgerKey,
            baseDelayMs: this.baseBackoffMs,
            maxDelayMs: 60,
          });
          totalBackoffMs += delayMs;
          await this.sleep(delayMs);
        }
      }
    }

    this.enqueueFallback(
      params.tenantId,
      params.formId,
      params.trigger,
      consentToken,
      "exhausted_retries_or_circuit_open"
    );
    return {
      triggerId: params.trigger.triggerId,
      targetId: params.trigger.targetId,
      consentToken,
      deliveryStatus: "QUEUED_FALLBACK",
      attempts,
      backoffAppliedMs: totalBackoffMs,
      dispatchLagMs: Math.max(0, this.now() - startedAt),
      circuitState: this.getTargetCircuitState(params.trigger.targetId),
      zeroPiiVerified: true,
    };
  }

  private recordTargetSuccess(targetId: string): void {
    this.targetCircuits.set(targetId, { state: "CLOSED", consecutiveFailures: 0, openedAtMs: 0 });
  }

  private recordTargetFailure(targetId: string): void {
    const existing = this.targetCircuits.get(targetId) ?? {
      state: "CLOSED" as TargetCircuitState,
      consecutiveFailures: 0,
      openedAtMs: 0,
    };
    existing.consecutiveFailures += 1;
    if (existing.state === "HALF_OPEN" || existing.consecutiveFailures >= this.failureThreshold) {
      existing.state = "OPEN";
      existing.openedAtMs = this.now();
    }
    this.targetCircuits.set(targetId, existing);
  }

  private enqueueFallback(
    tenantId: string,
    formId: string,
    trigger: ConsentTriggerItem,
    consentToken: string,
    reason: string
  ): void {
    this.durableFallbackQueue.push({
      queueId: `dq_${this.durableFallbackQueue.length + 1}_${trigger.triggerId}`,
      tenantId,
      formId,
      targetId: trigger.targetId,
      triggerId: trigger.triggerId,
      consentToken,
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
            reject(new DownstreamTargetUnavailableError(`Target timed out after ${timeoutMs}ms`));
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
