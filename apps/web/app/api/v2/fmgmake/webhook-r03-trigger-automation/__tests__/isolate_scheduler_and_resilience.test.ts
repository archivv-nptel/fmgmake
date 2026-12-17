import { describe, expect, test } from "vitest";
import {
  SandboxedIsolateWebhookAdapter,
  type WebhookR03TransportClientLike,
} from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_adapter";
import {
  F08_CONTRACT_VERSION,
  F08_ISOLATE_COLD_START_BUDGET_MS,
  F08_QUOTA_ENFORCEMENT_BUDGET_MS,
} from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_schema";
import {
  AuditChecksumTamperError,
  IdempotencyConflictError,
  InMemoryF08StateStore,
  RebacDeniedError,
  WebhookR03TriggerAutomationService,
  verifyF08StateRecordChecksum,
} from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_service";

describe("R22-F08 isolate scheduler, quota enforcement, crash containment, and service state machine", () => {
  test("executes deterministic lifecycle hooks with <20ms cold start and signs webhooks with HMAC-SHA256", async () => {
    const emitted: string[] = [];
    const transportClient: WebhookR03TransportClientLike = {
      async emitWebhook(req) {
        emitted.push(`${req.webhookUrl}|${req.signature}`);
      },
    };
    const adapter = new SandboxedIsolateWebhookAdapter({ transportClient });

    const receipt = await adapter.executeInSandboxedIsolate({
      tenantId: "tenant_wh_1",
      automationId: "auto_r03_1",
      signingKeyId: "hmac_k1",
      quota: { maxCpuMs: 15, maxMemoryKb: 4096 },
      correlationId: "corr_iso_01",
      trigger: {
        triggerId: "trig_ok_1",
        pluginId: "plugin_r03_dispatcher",
        abiVersion: "2.0.0",
        runtimeKind: "v8-isolate",
        requestedCapabilities: ["net:webhook:https", "r03:trigger:emit", "crypto:hmac_sha256"],
        r03EventName: "r03.trigger.matched",
        webhookUrl: "https://hooks.meridian.example/deliver",
        payload: { event: "submitted", count: 1 },
        simulatedCpuMs: 2,
        simulatedMemoryKb: 1024,
        simulatePluginCrash: false,
      },
    });

    expect(receipt.executionStatus).toBe("DELIVERED");
    expect(receipt.lifecycleTrace).toEqual(["init", "abi_lens", "transform", "sign", "emit", "dispose"]);
    expect(receipt.coldStartMs).toBeLessThan(F08_ISOLATE_COLD_START_BUDGET_MS);
    expect(receipt.quotaCheckMs).toBeLessThan(F08_QUOTA_ENFORCEMENT_BUDGET_MS);
    expect(receipt.hostProcessCrashed).toBe(false);
    expect(receipt.webhookSignature).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(emitted).toHaveLength(1);
  });

  test("enforces CPU/RAM hard quotas within 5ms and contains plugin crashes with zero host crash propagation", async () => {
    let deliveredCount = 0;
    const adapter = new SandboxedIsolateWebhookAdapter({
      transportClient: {
        async emitWebhook() {
          deliveredCount += 1;
        },
      },
    });
    const service = new WebhookR03TriggerAutomationService({ adapter });

    const result = await service.executeAutomation({
      tenantId: "tenant_isolate_safety",
      idempotencyKey: "idem_safety_01",
      correlationId: "corr_safety_01",
      rawPayload: {
        schemaVersion: F08_CONTRACT_VERSION,
        automationId: "auto_mixed_safety",
        quota: { maxCpuMs: 10, maxMemoryKb: 2048 },
        triggers: [
          {
            triggerId: "trig_cpu_over",
            pluginId: "plugin_heavy_cpu",
            requestedCapabilities: ["net:webhook:https"],
            r03EventName: "r03.batch",
            webhookUrl: "https://hooks.meridian.example/cpu",
            payload: { step: 1 },
            simulatedCpuMs: 50,
            simulatedMemoryKb: 512,
          },
          {
            triggerId: "trig_mem_over",
            pluginId: "plugin_heavy_mem",
            requestedCapabilities: ["net:webhook:https"],
            r03EventName: "r03.batch",
            webhookUrl: "https://hooks.meridian.example/mem",
            payload: { step: 2 },
            simulatedCpuMs: 2,
            simulatedMemoryKb: 8192,
          },
          {
            triggerId: "trig_crash",
            pluginId: "plugin_crashy",
            requestedCapabilities: ["net:webhook:https"],
            r03EventName: "r03.batch",
            webhookUrl: "https://hooks.meridian.example/crash",
            payload: { step: 3 },
            simulatePluginCrash: true,
          },
          {
            triggerId: "trig_healthy",
            pluginId: "plugin_healthy",
            requestedCapabilities: ["net:webhook:https"],
            r03EventName: "r03.batch",
            webhookUrl: "https://hooks.meridian.example/ok",
            payload: { step: 4 },
          },
        ],
      },
    });

    expect(result.stateRecord.status).toBe("PARTIAL_ISOLATE_FAILURE");
    expect(result.metrics.quotaExceededCount).toBe(2);
    expect(result.metrics.containedCrashCount).toBe(1);
    expect(result.metrics.deliveredCount).toBe(1);
    expect(result.metrics.maxColdStartMs).toBeLessThan(F08_ISOLATE_COLD_START_BUDGET_MS);
    expect(result.metrics.maxQuotaCheckMs).toBeLessThan(F08_QUOTA_ENFORCEMENT_BUDGET_MS);
    expect(deliveredCount).toBe(1);
    for (const receipt of result.receipts) {
      expect(receipt.hostProcessCrashed).toBe(false);
    }
  });

  test("enforces idempotency replay/conflict, ReBAC denial, and fmgmake_core_f08_state_f08 checksum tamper checks", async () => {
    const store = new InMemoryF08StateStore();
    const adapter = new SandboxedIsolateWebhookAdapter({
      transportClient: {
        async emitWebhook() {
          return;
        },
        async checkRebacPermission(p) {
          return p.automationId !== "auto_forbidden";
        },
      },
    });
    const service = new WebhookR03TriggerAutomationService({ adapter, stateStore: store });

    const payload = {
      schemaVersion: F08_CONTRACT_VERSION,
      automationId: "auto_ok",
      triggers: [
        {
          triggerId: "trig_01",
          pluginId: "plugin_r03",
          requestedCapabilities: ["net:webhook:https", "r03:trigger:emit"],
          r03EventName: "r03.sync",
          webhookUrl: "https://hooks.meridian.example/sync",
          payload: { ok: true },
        },
      ],
    };

    const first = await service.executeAutomation({
      tenantId: "tenant_f08",
      idempotencyKey: "idem_f08_01",
      correlationId: "corr_1",
      rawPayload: payload,
    });
    expect(first.replayed).toBe(false);
    expect(verifyF08StateRecordChecksum(first.stateRecord)).toBe(true);
    expect(first.cloudEvent.type).toBe("com.meridian.r22.webhook_r03_trigger_automation.v1");

    const replay = await service.executeAutomation({
      tenantId: "tenant_f08",
      idempotencyKey: "idem_f08_01",
      correlationId: "corr_2",
      rawPayload: payload,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.stateRecord.audit_checksum).toBe(first.stateRecord.audit_checksum);

    await expect(
      service.executeAutomation({
        tenantId: "tenant_f08",
        idempotencyKey: "idem_f08_01",
        correlationId: "corr_3",
        rawPayload: { ...payload, signingKeyId: "different_key" },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    await expect(
      service.executeAutomation({
        tenantId: "tenant_f08",
        idempotencyKey: "idem_f08_02",
        correlationId: "corr_4",
        rawPayload: { ...payload, automationId: "auto_forbidden" },
      })
    ).rejects.toThrow(RebacDeniedError);

    store.upsert({ ...first.stateRecord, status: "FAILED" });
    expect(() => service.listTenantStateRecords("tenant_f08")).toThrow(AuditChecksumTamperError);
  });
});
