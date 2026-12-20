import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import { type CloudEventEnqueueInput, type CloudEventTransitionInput } from "./schemas";

export const F13_CLOUDEVENT_TYPE = "com.meridian.r22.r03_cloudevents_durable_workflow_bridge.v1";

export interface CloudEventOutboxRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly eventType: string;
  readonly source: string;
  readonly subject: string;
  readonly payloadJson: string;
  readonly signatureHmac: string;
  readonly status: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: Date;
  readonly lastError: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CloudEventOutboxRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<CloudEventOutboxRecord | null>;
  findById(tenantId: string, id: string): Promise<CloudEventOutboxRecord | null>;
  create(
    data: Omit<CloudEventOutboxRecord, "id" | "createdAt" | "updatedAt">
  ): Promise<CloudEventOutboxRecord>;
  list(tenantId: string, status?: string, limit?: number): Promise<CloudEventOutboxRecord[]>;
  updateTransition(
    tenantId: string,
    id: string,
    patch: { status: string; attempts: number; nextAttemptAt: Date; lastError: string | null }
  ): Promise<CloudEventOutboxRecord | null>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

export class CloudEventBridgeError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export class ProductionCloudEventsBridgeService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: CloudEventOutboxRepository,
    private readonly signingSecret: string
  ) {}

  setDegraded(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async enqueue(
    tenantId: string,
    input: CloudEventEnqueueInput
  ): Promise<{ record: CloudEventOutboxRecord; deduplicated: boolean; degraded: boolean }> {
    const existing = await this.repo.findByIdempotencyKey(tenantId, input.idempotencyKey);
    if (existing) {
      return { record: existing, deduplicated: true, degraded: this.isDegraded(tenantId) };
    }

    const payloadJson = JSON.stringify(input.payload);
    const canonical = `${tenantId}:${input.idempotencyKey}:${input.eventType}:${input.subject}:${payloadJson}`;
    const hmacKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    const signatureHmac = await signHmacSha256(hmacKey, canonical);
    const degraded = this.isDegraded(tenantId);

    const record = await this.repo.create({
      tenantId,
      idempotencyKey: input.idempotencyKey,
      eventType: input.eventType,
      source: input.source,
      subject: input.subject,
      payloadJson,
      signatureHmac,
      status: "pending",
      attempts: 0,
      maxAttempts: input.maxAttempts,
      nextAttemptAt: degraded ? new Date(Date.now() + 60_000) : new Date(),
      lastError: degraded ? "Queued in durable outbox while bridge is degraded" : null,
    });

    return { record, deduplicated: false, degraded };
  }

  async transition(tenantId: string, input: CloudEventTransitionInput): Promise<CloudEventOutboxRecord> {
    const existing = await this.repo.findById(tenantId, input.outboxId);
    if (!existing) {
      throw new CloudEventBridgeError(404, "OUTBOX_NOT_FOUND", "Outbox event not found for tenant");
    }

    if (existing.status === "acked" || existing.status === "dlq") {
      throw new CloudEventBridgeError(
        409,
        "TERMINAL_OUTBOX_STATE",
        `Event is already in terminal state '${existing.status}'`
      );
    }

    if (input.action === "poll") {
      if (this.isDegraded(tenantId)) {
        throw new CloudEventBridgeError(
          503,
          "BRIDGE_DEGRADED",
          "Outbound polling paused while tenant bridge is degraded"
        );
      }
      const updated = await this.repo.updateTransition(tenantId, existing.id, {
        status: "dispatched",
        attempts: existing.attempts + 1,
        nextAttemptAt: new Date(),
        lastError: null,
      });
      if (!updated) {
        throw new CloudEventBridgeError(404, "OUTBOX_NOT_FOUND", "Outbox record missing");
      }
      return updated;
    }

    if (input.action === "ack") {
      const updated = await this.repo.updateTransition(tenantId, existing.id, {
        status: "acked",
        attempts: existing.attempts,
        nextAttemptAt: new Date(),
        lastError: null,
      });
      if (!updated) {
        throw new CloudEventBridgeError(404, "OUTBOX_NOT_FOUND", "Outbox record missing");
      }
      return updated;
    }

    const nextAttempts = existing.attempts + 1;
    const exhausted = nextAttempts >= existing.maxAttempts;
    const backoffMs = Math.min(300_000, 1000 * 2 ** nextAttempts);
    const updated = await this.repo.updateTransition(tenantId, existing.id, {
      status: exhausted ? "dlq" : "pending",
      attempts: nextAttempts,
      nextAttemptAt: new Date(Date.now() + backoffMs),
      lastError: input.errorMessage ?? "Downstream workflow bridge delivery failed",
    });
    if (!updated) {
      throw new CloudEventBridgeError(404, "OUTBOX_NOT_FOUND", "Outbox record missing");
    }
    return updated;
  }

  async getOutboxById(tenantId: string, id: string): Promise<CloudEventOutboxRecord | null> {
    return this.repo.findById(tenantId, id);
  }

  async listOutbox(
    tenantId: string,
    status?: string
  ): Promise<{ degraded: boolean; records: CloudEventOutboxRecord[] }> {
    const records = await this.repo.list(tenantId, status, 100);
    return { degraded: this.isDegraded(tenantId), records };
  }

  async deleteOutbox(tenantId: string, id: string): Promise<boolean> {
    return this.repo.deleteById(tenantId, id);
  }
}
