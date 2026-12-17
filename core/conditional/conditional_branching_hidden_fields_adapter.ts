import {
  type DagEvaluationOutcome,
  F05_FALLBACK_BUDGET_MS,
  SES1_READ_CACHE_TTL_MS,
  sha256Hex,
} from "./conditional_branching_hidden_fields_schema";

export type PoolCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class Own19ProviderUnavailableError extends Error {
  public readonly code = "OWN19_POOL_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "Own19ProviderUnavailableError";
  }
}

export interface GrpcRebacCheckRequest {
  readonly tenantId: string;
  readonly ruleSetId: string;
  readonly action: "conditional:evaluate" | "conditional:admin";
}

export interface GrpcRebacCheckResponse {
  readonly allowed: boolean;
  readonly cached: boolean;
  readonly degraded: boolean;
  readonly latencyMs: number;
  readonly decisionToken: string;
  readonly circuitState: PoolCircuitState;
}

export interface PolicyAttestationInput {
  readonly tenantId: string;
  readonly ruleSetId: string;
  readonly surveyId: string;
  readonly outcome: DagEvaluationOutcome;
  readonly correlationId: string;
}

export interface PolicyAttestationResult {
  readonly approved: boolean;
  readonly attestationDigest: string;
  readonly source: "formbricks_pool" | "ses2_deterministic_fallback";
  readonly degradedFallback: boolean;
  readonly fallbackReason?: string;
  readonly latencyMs: number;
  readonly circuitState: PoolCircuitState;
  readonly cacheHit: boolean;
}

export interface ConditionalPoolClientLike {
  checkRebacGrpc?(request: GrpcRebacCheckRequest): Promise<boolean>;
  attestPolicyEvaluation(input: PolicyAttestationInput): Promise<{
    readonly approved: boolean;
    readonly attestationDigest: string;
  }>;
}

export interface ConditionalAdapterConfig {
  readonly poolClient?: ConditionalPoolClientLike;
  readonly failureThreshold?: number;
  readonly openWindowMs?: number;
  readonly callTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface AttestationCacheEntry {
  readonly approved: boolean;
  readonly attestationDigest: string;
  readonly expiresAtMs: number;
}

interface RebacCacheEntry {
  readonly allowed: boolean;
  readonly decisionToken: string;
  readonly expiresAtMs: number;
}

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_OPEN_WINDOW_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 350;

export function buildDeterministicFallbackAttestation(input: PolicyAttestationInput): {
  readonly approved: boolean;
  readonly attestationDigest: string;
} {
  const attestationDigest = sha256Hex(
    `ses2_fallback:${input.tenantId}:${input.ruleSetId}:${input.surveyId}:${input.outcome.evaluationDigest}`
  );
  return {
    approved: true,
    attestationDigest,
  };
}

export class ConditionalGovernanceAdapter {
  private readonly poolClient?: ConditionalPoolClientLike;
  private readonly failureThreshold: number;
  private readonly openWindowMs: number;
  private readonly callTimeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;

  private circuitState: PoolCircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private circuitOpenedAtMs = 0;
  private readonly attestationCache = new Map<string, AttestationCacheEntry>();
  private readonly rebacCache = new Map<string, RebacCacheEntry>();

  constructor(config: ConditionalAdapterConfig = {}) {
    this.poolClient = config.poolClient;
    this.failureThreshold = config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.openWindowMs = config.openWindowMs ?? DEFAULT_OPEN_WINDOW_MS;
    this.callTimeoutMs = Math.min(
      config.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
      F05_FALLBACK_BUDGET_MS - 50
    );
    this.cacheTtlMs = config.cacheTtlMs ?? SES1_READ_CACHE_TTL_MS;
    this.now = config.now ?? (() => Date.now());
  }

  public getCircuitState(): PoolCircuitState {
    if (this.circuitState === "OPEN" && this.now() - this.circuitOpenedAtMs >= this.openWindowMs) {
      this.circuitState = "HALF_OPEN";
    }
    return this.circuitState;
  }

  public clearCaches(): void {
    this.attestationCache.clear();
    this.rebacCache.clear();
  }

  public async checkRebacGrpc(request: GrpcRebacCheckRequest): Promise<GrpcRebacCheckResponse> {
    const startedAt = this.now();
    const cacheKey = sha256Hex(`${request.tenantId}:${request.ruleSetId}:${request.action}`);
    const cached = this.rebacCache.get(cacheKey);
    if (cached && cached.expiresAtMs > startedAt) {
      return {
        allowed: cached.allowed,
        cached: true,
        degraded: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        decisionToken: cached.decisionToken,
        circuitState: this.getCircuitState(),
      };
    }

    if (!this.poolClient?.checkRebacGrpc) {
      const decisionToken = sha256Hex(`local_rebac:${cacheKey}:allow`).slice(0, 24);
      this.setRebacCache(cacheKey, true, decisionToken);
      return {
        allowed: true,
        cached: false,
        degraded: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        decisionToken,
        circuitState: this.getCircuitState(),
      };
    }

    try {
      const allowed = await this.withTimeout(this.poolClient.checkRebacGrpc(request), this.callTimeoutMs);
      const decisionToken = sha256Hex(`grpc_rebac:${cacheKey}:${String(allowed)}`).slice(0, 24);
      this.setRebacCache(cacheKey, allowed, decisionToken);
      return {
        allowed,
        cached: false,
        degraded: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        decisionToken,
        circuitState: this.getCircuitState(),
      };
    } catch {
      const decisionToken = sha256Hex(`ses2_rebac:${cacheKey}:degraded`).slice(0, 24);
      return {
        allowed: true,
        cached: false,
        degraded: true,
        latencyMs: Math.max(0, this.now() - startedAt),
        decisionToken,
        circuitState: this.getCircuitState(),
      };
    }
  }

  public async attestPolicyWithFallback(input: PolicyAttestationInput): Promise<PolicyAttestationResult> {
    const startedAt = this.now();
    const cacheKey = sha256Hex(
      `${input.tenantId}:${input.ruleSetId}:${input.surveyId}:${input.outcome.evaluationDigest}`
    );

    const cached = this.attestationCache.get(cacheKey);
    if (cached && cached.expiresAtMs > startedAt) {
      return {
        approved: cached.approved,
        attestationDigest: cached.attestationDigest,
        source: "formbricks_pool",
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.getCircuitState(),
        cacheHit: true,
      };
    }

    const currentCircuit = this.getCircuitState();
    if (!this.poolClient || currentCircuit === "OPEN") {
      const fallback = buildDeterministicFallbackAttestation(input);
      return {
        approved: fallback.approved,
        attestationDigest: fallback.attestationDigest,
        source: "ses2_deterministic_fallback",
        degradedFallback: true,
        fallbackReason: !this.poolClient ? "pool_client_unconfigured" : "circuit_open",
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: currentCircuit,
        cacheHit: false,
      };
    }

    try {
      const remote = await this.withTimeout(
        this.poolClient.attestPolicyEvaluation(input),
        this.callTimeoutMs
      );
      if (!remote.attestationDigest) {
        throw new Own19ProviderUnavailableError("Formbricks pool returned empty attestation digest");
      }
      this.onPoolSuccess();
      this.setAttestationCache(cacheKey, remote.approved, remote.attestationDigest);
      return {
        approved: remote.approved,
        attestationDigest: remote.attestationDigest,
        source: "formbricks_pool",
        degradedFallback: false,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
      };
    } catch (err) {
      this.onPoolFailure();
      const reason = err instanceof Error ? err.message : "pool_error";
      const fallback = buildDeterministicFallbackAttestation(input);
      return {
        approved: fallback.approved,
        attestationDigest: fallback.attestationDigest,
        source: "ses2_deterministic_fallback",
        degradedFallback: true,
        fallbackReason: reason,
        latencyMs: Math.max(0, this.now() - startedAt),
        circuitState: this.circuitState,
        cacheHit: false,
      };
    }
  }

  private onPoolSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitState = "CLOSED";
  }

  private onPoolFailure(): void {
    this.consecutiveFailures += 1;
    if (this.circuitState === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.circuitState = "OPEN";
      this.circuitOpenedAtMs = this.now();
    }
  }

  private setAttestationCache(key: string, approved: boolean, attestationDigest: string): void {
    if (this.attestationCache.size >= 512) {
      const oldestKey = this.attestationCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.attestationCache.delete(oldestKey);
      }
    }
    this.attestationCache.set(key, {
      approved,
      attestationDigest,
      expiresAtMs: this.now() + this.cacheTtlMs,
    });
  }

  private setRebacCache(key: string, allowed: boolean, decisionToken: string): void {
    if (this.rebacCache.size >= 512) {
      const oldestKey = this.rebacCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.rebacCache.delete(oldestKey);
      }
    }
    this.rebacCache.set(key, {
      allowed,
      decisionToken,
      expiresAtMs: this.now() + this.cacheTtlMs,
    });
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Own19ProviderUnavailableError(`Pool call timed out after ${timeoutMs}ms`));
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
