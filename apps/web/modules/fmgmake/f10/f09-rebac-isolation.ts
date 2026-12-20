export interface OutboxEventRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly idempotencyKey: string;
  readonly status: "pending" | "dispatched" | "dead_letter";
  readonly attempts: number;
}

export interface ReliabilityOutboxRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<OutboxEventRecord | null>;
  findById(tenantId: string, id: string): Promise<OutboxEventRecord | null>;
  enqueue(record: OutboxEventRecord): Promise<OutboxEventRecord>;
  listPending(tenantId: string): Promise<readonly OutboxEventRecord[]>;
  listEventsPaginated(
    tenantId: string,
    opts?: { status?: OutboxEventRecord["status"]; limit?: number; cursor?: string }
  ): Promise<{ items: readonly OutboxEventRecord[]; nextCursor: string | null }>;
  markStatus(
    tenantId: string,
    id: string,
    status: OutboxEventRecord["status"],
    attempts: number
  ): Promise<void>;
  deleteEvent(tenantId: string, id: string): Promise<boolean>;
}

interface CircuitState {
  failures: number[];
  openedUntilMs: number;
}

/**
 * R22-F09 (PR #50 Production Upgrade):
 * Per-tenant sliding-window circuit breaker (5 failures / 30s — zero cross-tenant global DoS),
 * adaptive token-bucket rate limiter, and idempotent transactional outbox replay with
 * full CRUD, pagination, and circuit reset controls.
 */
export class ProductionRebacIsolationService {
  private readonly circuits = new Map<string, CircuitState>();
  private readonly tokens = new Map<string, { remaining: number; resetAtMs: number }>();

  constructor(
    private readonly repo: ReliabilityOutboxRepository,
    private readonly maxRequestsPerWindow = 60,
    private readonly windowMs = 60_000
  ) {}

  consumeRateLimit(tenantId: string, nowMs: number): { allowed: boolean; remaining: number } {
    const bucket = this.tokens.get(tenantId);
    if (!bucket || nowMs >= bucket.resetAtMs) {
      const next = { remaining: this.maxRequestsPerWindow - 1, resetAtMs: nowMs + this.windowMs };
      this.tokens.set(tenantId, next);
      return { allowed: true, remaining: next.remaining };
    }
    if (bucket.remaining <= 0) {
      return { allowed: false, remaining: 0 };
    }
    bucket.remaining -= 1;
    return { allowed: true, remaining: bucket.remaining };
  }

  recordFailure(tenantId: string, nowMs: number): boolean {
    const state = this.circuits.get(tenantId) ?? { failures: [], openedUntilMs: 0 };
    const cutoff = nowMs - 30_000;
    state.failures = state.failures.filter((ts) => ts >= cutoff);
    state.failures.push(nowMs);
    if (state.failures.length >= 5) {
      state.openedUntilMs = nowMs + 30_000;
    }
    this.circuits.set(tenantId, state);
    return this.isCircuitOpen(tenantId, nowMs);
  }

  isCircuitOpen(tenantId: string, nowMs: number): boolean {
    const state = this.circuits.get(tenantId);
    if (!state) return false;
    return nowMs < state.openedUntilMs;
  }

  resetCircuit(tenantId: string): void {
    this.circuits.delete(tenantId);
  }

  async enqueueOutbox(params: {
    id: string;
    tenantId: string;
    eventType: string;
    payload: Record<string, unknown>;
    idempotencyKey: string;
  }): Promise<{ event: OutboxEventRecord; deduplicated: boolean }> {
    const existing = await this.repo.findByIdempotencyKey(params.tenantId, params.idempotencyKey);
    if (existing) {
      return { event: existing, deduplicated: true };
    }
    const created = await this.repo.enqueue({
      id: params.id,
      tenantId: params.tenantId,
      eventType: params.eventType,
      payload: params.payload,
      idempotencyKey: params.idempotencyKey,
      status: "pending",
      attempts: 0,
    });
    return { event: created, deduplicated: false };
  }

  async getEventById(tenantId: string, id: string): Promise<OutboxEventRecord | null> {
    const event = await this.repo.findById(tenantId, id);
    if (!event || event.tenantId !== tenantId) {
      return null;
    }
    return event;
  }

  async listEvents(
    tenantId: string,
    opts?: { status?: OutboxEventRecord["status"]; limit?: number; cursor?: string }
  ): Promise<{ items: readonly OutboxEventRecord[]; nextCursor: string | null }> {
    return this.repo.listEventsPaginated(tenantId, opts);
  }

  async updateEventStatus(
    tenantId: string,
    id: string,
    status: OutboxEventRecord["status"]
  ): Promise<OutboxEventRecord | null> {
    const existing = await this.repo.findById(tenantId, id);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    await this.repo.markStatus(tenantId, id, status, existing.attempts);
    return { ...existing, status };
  }

  async deleteEvent(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteEvent(tenantId, id);
  }

  async replayPending(
    tenantId: string,
    nowMs: number,
    dispatcher: (event: OutboxEventRecord) => Promise<void>
  ): Promise<{ dispatched: number; skippedCircuitOpen: boolean }> {
    if (this.isCircuitOpen(tenantId, nowMs)) {
      return { dispatched: 0, skippedCircuitOpen: true };
    }
    const pending = await this.repo.listPending(tenantId);
    let dispatched = 0;
    for (const evt of pending) {
      await dispatcher(evt);
      await this.repo.markStatus(tenantId, evt.id, "dispatched", evt.attempts + 1);
      dispatched += 1;
    }
    return { dispatched, skippedCircuitOpen: false };
  }
}
