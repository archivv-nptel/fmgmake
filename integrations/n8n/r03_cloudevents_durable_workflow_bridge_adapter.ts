import { randomUUID } from "node:crypto";
import type {
  CloudEventV1Envelope,
  DeliveryReceipt,
  OutboxRecord,
  OutboxStatus,
} from "./r03_cloudevents_durable_workflow_bridge_schema";

export interface WorkflowBusDispatchInput {
  outboxId: string;
  tenantId: string;
  workflowTarget: string;
  idempotencyKey: string;
  envelope: CloudEventV1Envelope;
}

export interface WorkflowBusDispatchResult {
  ok: boolean;
  statusCode: number;
  workflowExecutionId?: string;
  retryable: boolean;
  errorMessage?: string;
}

export interface R03WorkflowBusTransport {
  isAvailable(): Promise<boolean>;
  dispatch(input: WorkflowBusDispatchInput): Promise<WorkflowBusDispatchResult>;
}

export interface HttpR03WorkflowBusConfig {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpR03WorkflowBusTransport implements R03WorkflowBusTransport {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: HttpR03WorkflowBusConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 5_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  public async isAvailable(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {};
      if (this.apiKey) {
        headers["x-n8n-api-key"] = this.apiKey;
      }
      const response = await this.fetchImpl(`${this.baseUrl}/healthz`, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  public async dispatch(input: WorkflowBusDispatchInput): Promise<WorkflowBusDispatchResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/cloudevents+json",
        "x-idempotency-key": input.idempotencyKey,
        "x-tenant-id": input.tenantId,
      };
      if (this.apiKey) {
        headers["x-n8n-api-key"] = this.apiKey;
      }

      const targetPath = input.workflowTarget.replace(/^\/+/, "");
      const response = await this.fetchImpl(`${this.baseUrl}/webhook/${targetPath}`, {
        method: "POST",
        headers,
        body: JSON.stringify(input.envelope),
        signal: controller.signal,
      });

      if (response.ok) {
        let executionId = `r03_exec_${randomUUID()}`;
        try {
          const parsed: unknown = await response.json();
          if (typeof parsed === "object" && parsed !== null && "executionId" in parsed) {
            const parsedExecutionId = Reflect.get(parsed, "executionId");
            if (typeof parsedExecutionId === "string" && parsedExecutionId.length > 0) {
              executionId = parsedExecutionId;
            }
          }
        } catch {
          // Non-JSON 2xx response from n8n webhook still yields a durable local execution reference.
        }
        return {
          ok: true,
          statusCode: response.status,
          workflowExecutionId: executionId,
          retryable: false,
        };
      }

      const retryable = response.status === 429 || response.status >= 500;
      return {
        ok: false,
        statusCode: response.status,
        retryable,
        errorMessage: `R03 workflow bus returned HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        ok: false,
        statusCode: 503,
        retryable: true,
        errorMessage: error instanceof Error ? error.message : "R03 workflow bus unreachable",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface InMemoryDispatchFailureRule {
  failCount: number;
  statusCode: number;
  retryable: boolean;
  errorMessage: string;
}

export class InMemoryR03WorkflowBusTransport implements R03WorkflowBusTransport {
  private available = true;
  private failureRule: InMemoryDispatchFailureRule | null = null;
  private remainingFailures = 0;
  private readonly dispatched: WorkflowBusDispatchInput[] = [];

  public setAvailable(available: boolean): void {
    this.available = available;
  }

  public setFailureRule(rule: InMemoryDispatchFailureRule | null): void {
    this.failureRule = rule;
    this.remainingFailures = rule ? rule.failCount : 0;
  }

  public getDispatchedEvents(): readonly WorkflowBusDispatchInput[] {
    return [...this.dispatched];
  }

  public reset(): void {
    this.available = true;
    this.failureRule = null;
    this.remainingFailures = 0;
    this.dispatched.length = 0;
  }

  public isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }

  public dispatch(input: WorkflowBusDispatchInput): Promise<WorkflowBusDispatchResult> {
    if (!this.available) {
      return Promise.resolve({
        ok: false,
        statusCode: 503,
        retryable: true,
        errorMessage: "R03 workflow bus is unavailable",
      });
    }

    if (this.failureRule && this.remainingFailures > 0) {
      this.remainingFailures -= 1;
      return Promise.resolve({
        ok: false,
        statusCode: this.failureRule.statusCode,
        retryable: this.failureRule.retryable,
        errorMessage: this.failureRule.errorMessage,
      });
    }

    this.dispatched.push(input);
    return Promise.resolve({
      ok: true,
      statusCode: 202,
      workflowExecutionId: `r03_exec_${this.dispatched.length}_${input.outboxId.slice(0, 8)}`,
      retryable: false,
    });
  }
}

export interface AtomicInsertResult {
  record: OutboxRecord;
  created: boolean;
}

export interface CloudeventsOutboxStore {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<OutboxRecord | null>;
  findById(outboxId: string): Promise<OutboxRecord | null>;
  insertAtomic(record: OutboxRecord): Promise<AtomicInsertResult>;
  updateRecord(record: OutboxRecord): Promise<OutboxRecord>;
  listByTenant(tenantId: string, status?: OutboxStatus): Promise<OutboxRecord[]>;
  listDispatchable(
    tenantId: string,
    nowIso: string,
    limit: number,
    includeFallback: boolean
  ): Promise<OutboxRecord[]>;
  saveReceipt(receipt: DeliveryReceipt): Promise<DeliveryReceipt>;
  getReceiptByOutboxId(outboxId: string): Promise<DeliveryReceipt | null>;
  listReceiptsByTenant(tenantId: string): Promise<DeliveryReceipt[]>;
}

export class InMemoryCloudeventsOutboxStore implements CloudeventsOutboxStore {
  private readonly recordsById = new Map<string, OutboxRecord>();
  private readonly idByTenantIdempotencyKey = new Map<string, string>();
  private readonly receiptsByOutboxId = new Map<string, DeliveryReceipt>();

  private static makeIdempotencyCompositeKey(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  public findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<OutboxRecord | null> {
    const compositeKey = InMemoryCloudeventsOutboxStore.makeIdempotencyCompositeKey(tenantId, idempotencyKey);
    const outboxId = this.idByTenantIdempotencyKey.get(compositeKey);
    if (!outboxId) {
      return Promise.resolve(null);
    }
    const found = this.recordsById.get(outboxId);
    return Promise.resolve(found ? structuredClone(found) : null);
  }

  public findById(outboxId: string): Promise<OutboxRecord | null> {
    const found = this.recordsById.get(outboxId);
    return Promise.resolve(found ? structuredClone(found) : null);
  }

  public insertAtomic(record: OutboxRecord): Promise<AtomicInsertResult> {
    const compositeKey = InMemoryCloudeventsOutboxStore.makeIdempotencyCompositeKey(
      record.tenantId,
      record.idempotencyKey
    );
    const existingId = this.idByTenantIdempotencyKey.get(compositeKey);
    if (existingId) {
      const existing = this.recordsById.get(existingId);
      if (existing) {
        return Promise.resolve({
          record: structuredClone(existing),
          created: false,
        });
      }
    }

    const cloned = structuredClone(record);
    this.recordsById.set(cloned.outboxId, cloned);
    this.idByTenantIdempotencyKey.set(compositeKey, cloned.outboxId);
    return Promise.resolve({
      record: structuredClone(cloned),
      created: true,
    });
  }

  public updateRecord(record: OutboxRecord): Promise<OutboxRecord> {
    const cloned = structuredClone(record);
    this.recordsById.set(cloned.outboxId, cloned);
    return Promise.resolve(structuredClone(cloned));
  }

  public listByTenant(tenantId: string, status?: OutboxStatus): Promise<OutboxRecord[]> {
    const results: OutboxRecord[] = [];
    for (const record of this.recordsById.values()) {
      if (record.tenantId !== tenantId) {
        continue;
      }
      if (status && record.status !== status) {
        continue;
      }
      results.push(structuredClone(record));
    }
    results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return Promise.resolve(results);
  }

  public listDispatchable(
    tenantId: string,
    nowIso: string,
    limit: number,
    includeFallback: boolean
  ): Promise<OutboxRecord[]> {
    const nowMs = Date.parse(nowIso);
    const results: OutboxRecord[] = [];

    for (const record of this.recordsById.values()) {
      if (record.tenantId !== tenantId) {
        continue;
      }
      const eligibleStatus =
        record.status === "pending" ||
        record.status === "retrying" ||
        (includeFallback && record.status === "queued_fallback");

      if (!eligibleStatus) {
        continue;
      }

      if (record.nextRetryAt && Date.parse(record.nextRetryAt) > nowMs) {
        continue;
      }

      results.push(structuredClone(record));
    }

    results.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return Promise.resolve(results.slice(0, limit));
  }

  public saveReceipt(receipt: DeliveryReceipt): Promise<DeliveryReceipt> {
    const cloned = structuredClone(receipt);
    this.receiptsByOutboxId.set(cloned.outboxId, cloned);
    return Promise.resolve(structuredClone(cloned));
  }

  public getReceiptByOutboxId(outboxId: string): Promise<DeliveryReceipt | null> {
    const found = this.receiptsByOutboxId.get(outboxId);
    return Promise.resolve(found ? structuredClone(found) : null);
  }

  public listReceiptsByTenant(tenantId: string): Promise<DeliveryReceipt[]> {
    const receipts: DeliveryReceipt[] = [];
    for (const receipt of this.receiptsByOutboxId.values()) {
      if (receipt.tenantId === tenantId) {
        receipts.push(structuredClone(receipt));
      }
    }
    receipts.sort((a, b) => a.deliveredAt.localeCompare(b.deliveredAt));
    return Promise.resolve(receipts);
  }

  public reset(): void {
    this.recordsById.clear();
    this.idByTenantIdempotencyKey.clear();
    this.receiptsByOutboxId.clear();
  }
}
