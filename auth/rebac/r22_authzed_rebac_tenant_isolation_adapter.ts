import {
  F09_CIRCUIT_FAILURE_THRESHOLD,
  F09_CIRCUIT_WINDOW_MS,
  F09_FALLBACK_BUDGET_MS,
  type RebacCheckDecision,
  type RebacCheckItem,
  TenantRateLimitExceededError,
  canonicalJsonStringify,
  sha256Hex,
} from "./r22_authzed_rebac_tenant_isolation_schema";

export type SlidingCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class AuthzedShardUnavailableError extends Error {
  public readonly code = "OWN19_AUTHZED_SHARD_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "AuthzedShardUnavailableError";
  }
}

export interface AuthzedRebacGrpcClientLike {
  checkPermission(params: {
    readonly tenantId: string;
    readonly check: RebacCheckItem;
    readonly correlationId: string;
  }): Promise<boolean>;
  replayOutboxEntry?(entry: TransactionalOutboxEntry): Promise<void>;
}

export interface TransactionalOutboxEntry {
  readonly outboxId: string;
  readonly tenantId: string;
  readonly shardId: string;
  readonly checkId: string;
  readonly subjectRef: string;
  readonly resourceRef: string;
  readonly permission: string;
  readonly enqueuedAtMs: number;
  readonly status: "PENDING" | "REPLAYED";
  readonly checksum: string;
}

interface TenantTokenBucket {
  tokens: number;
  lastRefillMs: number;
  adaptiveFactor: number;
}

interface SlidingWindowCircuit {
  state: SlidingCircuitState;
  failureTimestampsMs: number[];
  openedAtMs: number;
}

export interface RebacTenantIsolationAdapterConfig {
  readonly grpcClient?: AuthzedRebacGrpcClientLike;
  readonly bucketCapacity?: number;
  readonly refillTokensPerSec?: number;
  readonly failureThreshold?: number;
  readonly slidingWindowMs?: number;
  readonly openWindowMs?: number;
  readonly callTimeoutMs?: number;
  readonly now?: () => number;
}

export class AuthzedRebacTenantIsolationAdapter {
  private readonly grpcClient?: AuthzedRebacGrpcClientLike;
  private readonly bucketCapacity: number;
  private readonly refillTokensPerSec: number;
  private readonly failureThreshold: number;
  private readonly slidingWindowMs: number;
  private readonly openWindowMs: number;
  private readonly callTimeoutMs: number;
  private readonly now: () => number;

  private readonly buckets = new Map<string, TenantTokenBucket>();
  private readonly shardCircuits = new Map<string, SlidingWindowCircuit>();
  private readonly outbox: TransactionalOutboxEntry[] = [];
  private readonly replayedOutboxIds = new Set<string>();
  private totalRequests = 0;
  private successfulRequests = 0;

  constructor(config: RebacTenantIsolationAdapterConfig = {}) {
    this.grpcClient = config.grpcClient;
    this.bucketCapacity = config.bucketCapacity ?? 250;
    this.refillTokensPerSec = config.refillTokensPerSec ?? 100;
    this.failureThreshold = config.failureThreshold ?? F09_CIRCUIT_FAILURE_THRESHOLD;
    this.slidingWindowMs = config.slidingWindowMs ?? F09_CIRCUIT_WINDOW_MS;
    this.openWindowMs = config.openWindowMs ?? F09_CIRCUIT_WINDOW_MS;
    this.callTimeoutMs = Math.min(config.callTimeoutMs ?? 180, F09_FALLBACK_BUDGET_MS - 100);
    this.now = config.now ?? (() => Date.now());
  }

  public getObservedAvailability(): number {
    if (this.totalRequests === 0) {
      return 1;
    }
    return this.successfulRequests / this.totalRequests;
  }

  public getShardCircuitState(shardId: string): SlidingCircuitState {
    const circuit = this.shardCircuits.get(shardId);
    if (!circuit) {
      return "CLOSED";
    }
    if (circuit.state === "OPEN" && this.now() - circuit.openedAtMs >= this.openWindowMs) {
      circuit.state = "HALF_OPEN";
    }
    return circuit.state;
  }

  public countOpenShardCircuits(): number {
    let count = 0;
    for (const shardId of this.shardCircuits.keys()) {
      if (this.getShardCircuitState(shardId) === "OPEN") {
        count += 1;
      }
    }
    return count;
  }

  public getOutboxForTenant(tenantId: string): readonly TransactionalOutboxEntry[] {
    return this.outbox.filter((entry) => entry.tenantId === tenantId);
  }

  public consumeAdaptiveRateLimit(tenantId: string, cost: number): void {
    const currentMs = this.now();
    const bucket = this.buckets.get(tenantId) ?? {
      tokens: this.bucketCapacity,
      lastRefillMs: currentMs,
      adaptiveFactor: 1,
    };

    const elapsedSec = Math.max(0, (currentMs - bucket.lastRefillMs) / 1000);
    const effectiveRate = this.refillTokensPerSec * bucket.adaptiveFactor;
    const effectiveCapacity = Math.max(1, Math.floor(this.bucketCapacity * bucket.adaptiveFactor));
    bucket.tokens = Math.min(effectiveCapacity, bucket.tokens + elapsedSec * effectiveRate);
    bucket.lastRefillMs = currentMs;

    if (bucket.tokens < cost) {
      const deficit = cost - bucket.tokens;
      const retryAfterMs = Math.max(10, Math.ceil((deficit / Math.max(1, effectiveRate)) * 1000));
      this.buckets.set(tenantId, bucket);
      throw new TenantRateLimitExceededError(tenantId, retryAfterMs);
    }

    bucket.tokens -= cost;
    this.buckets.set(tenantId, bucket);
  }

  public async evaluateRebacCheck(params: {
    readonly tenantId: string;
    readonly check: RebacCheckItem;
    readonly correlationId: string;
  }): Promise<RebacCheckDecision> {
    const startedAt = this.now();
    this.totalRequests += 1;

    if (params.check.resourceTenantId !== params.tenantId) {
      this.successfulRequests += 1;
      return {
        checkId: params.check.checkId,
        shardId: params.check.shardId,
        allowed: false,
        decisionSource: "TENANT_ISOLATION_DENY",
        circuitState: this.getShardCircuitState(params.check.shardId),
        degraded: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        outboxEnqueued: false,
        reason: "cross_tenant_resource_denied",
      };
    }

    const circuitState = this.getShardCircuitState(params.check.shardId);
    if (!this.grpcClient || circuitState === "OPEN") {
      this.enqueueOutbox(params.tenantId, params.check);
      this.adjustAdaptiveFactor(params.tenantId, false);
      this.successfulRequests += 1;
      return {
        checkId: params.check.checkId,
        shardId: params.check.shardId,
        allowed: params.check.permission === "read",
        decisionSource: "SES2_FALLBACK_CACHE",
        circuitState,
        degraded: true,
        latencyMs: Math.max(0, this.now() - startedAt),
        outboxEnqueued: true,
        reason: !this.grpcClient ? "authzed_client_unconfigured" : "sliding_window_circuit_open",
      };
    }

    try {
      const allowed = await this.withTimeout(this.grpcClient.checkPermission(params), this.callTimeoutMs);
      this.recordShardSuccess(params.check.shardId);
      this.adjustAdaptiveFactor(params.tenantId, true);
      this.successfulRequests += 1;
      return {
        checkId: params.check.checkId,
        shardId: params.check.shardId,
        allowed,
        decisionSource: "AUTHZED_GRPC",
        circuitState: this.getShardCircuitState(params.check.shardId),
        degraded: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        outboxEnqueued: false,
      };
    } catch {
      this.recordShardFailure(params.check.shardId);
      this.adjustAdaptiveFactor(params.tenantId, false);
      this.enqueueOutbox(params.tenantId, params.check);
      this.successfulRequests += 1;
      return {
        checkId: params.check.checkId,
        shardId: params.check.shardId,
        allowed: params.check.permission === "read",
        decisionSource: "SES2_FALLBACK_CACHE",
        circuitState: this.getShardCircuitState(params.check.shardId),
        degraded: true,
        latencyMs: Math.max(0, this.now() - startedAt),
        outboxEnqueued: true,
        reason: "authzed_grpc_degraded_fallback",
      };
    }
  }

  public async replayPendingOutbox(tenantId: string): Promise<number> {
    if (!this.grpcClient?.replayOutboxEntry) {
      return 0;
    }
    let replayedCount = 0;
    for (let i = 0; i < this.outbox.length; i += 1) {
      const entry = this.outbox[i];
      if (
        entry.tenantId !== tenantId ||
        entry.status !== "PENDING" ||
        this.replayedOutboxIds.has(entry.outboxId)
      ) {
        continue;
      }
      if (this.getShardCircuitState(entry.shardId) === "OPEN") {
        continue;
      }
      try {
        await this.withTimeout(this.grpcClient.replayOutboxEntry(entry), this.callTimeoutMs);
        this.replayedOutboxIds.add(entry.outboxId);
        this.outbox[i] = { ...entry, status: "REPLAYED" };
        replayedCount += 1;
      } catch {
        this.recordShardFailure(entry.shardId);
      }
    }
    return replayedCount;
  }

  private adjustAdaptiveFactor(tenantId: string, healthy: boolean): void {
    const bucket = this.buckets.get(tenantId);
    if (!bucket) {
      return;
    }
    if (healthy) {
      bucket.adaptiveFactor = Math.min(1, Number((bucket.adaptiveFactor + 0.1).toFixed(2)));
    } else {
      bucket.adaptiveFactor = Math.max(0.25, Number((bucket.adaptiveFactor * 0.75).toFixed(2)));
    }
  }

  private recordShardSuccess(shardId: string): void {
    this.shardCircuits.set(shardId, {
      state: "CLOSED",
      failureTimestampsMs: [],
      openedAtMs: 0,
    });
  }

  private recordShardFailure(shardId: string): void {
    const currentMs = this.now();
    const existing = this.shardCircuits.get(shardId) ?? {
      state: "CLOSED" as SlidingCircuitState,
      failureTimestampsMs: [],
      openedAtMs: 0,
    };
    const cutoff = currentMs - this.slidingWindowMs;
    const recentFailures = existing.failureTimestampsMs.filter((ts) => ts >= cutoff);
    recentFailures.push(currentMs);

    existing.failureTimestampsMs = recentFailures;
    if (existing.state === "HALF_OPEN" || recentFailures.length >= this.failureThreshold) {
      existing.state = "OPEN";
      existing.openedAtMs = currentMs;
    }
    this.shardCircuits.set(shardId, existing);
  }

  private enqueueOutbox(tenantId: string, check: RebacCheckItem): void {
    const enqueuedAtMs = this.now();
    const outboxId = `obx_${this.outbox.length + 1}_${check.checkId}`;
    const subjectRef = `${check.subjectType}:${check.subjectId}`;
    const resourceRef = `${check.resourceType}:${check.resourceId}`;
    const checksum = sha256Hex(
      canonicalJsonStringify({
        outboxId,
        tenantId,
        shardId: check.shardId,
        checkId: check.checkId,
        subjectRef,
        resourceRef,
        permission: check.permission,
        enqueuedAtMs,
      })
    );
    this.outbox.push({
      outboxId,
      tenantId,
      shardId: check.shardId,
      checkId: check.checkId,
      subjectRef,
      resourceRef,
      permission: check.permission,
      enqueuedAtMs,
      status: "PENDING",
      checksum,
    });
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new AuthzedShardUnavailableError(`Authzed shard timed out after ${timeoutMs}ms`));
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
