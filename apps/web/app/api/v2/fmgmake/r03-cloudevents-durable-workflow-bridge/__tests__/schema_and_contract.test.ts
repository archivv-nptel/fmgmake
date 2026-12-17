import { describe, expect, test } from "vitest";
import {
  BridgeActionRequestSchema,
  CloudEventV1EnvelopeSchema,
  R22_F13_CLOUDEVENT_TYPE,
  R22_F13_CONTRACT_ID,
  R22_F13_CONTRACT_VERSION,
  R22_F13_ENQUEUE_SLA_MS,
  R22_F13_FEATURE_ID,
  R22_F13_MAX_BACKOFF_MS,
  R22_F13_OUTBOX_TABLE,
  buildBridgeCloudEvent,
  computeExponentialBackoffMs,
  validateCloudEventEnvelope,
} from "../../../../../../../../integrations/n8n/r03_cloudevents_durable_workflow_bridge_schema";

describe("R22-F13 OWN-05 CloudEvents v1.0 schema and contract", () => {
  test("exposes expected contract, table, SLA, and CloudEvent constants", () => {
    expect(R22_F13_FEATURE_ID).toBe("R22-F13");
    expect(R22_F13_CONTRACT_ID).toBe("OWN-05");
    expect(R22_F13_CONTRACT_VERSION).toBe("contracts.workflow.cloudevents.v1");
    expect(R22_F13_CLOUDEVENT_TYPE).toBe("com.meridian.r22.r03_cloudevents_durable_workflow_bridge.v1");
    expect(R22_F13_OUTBOX_TABLE).toBe("fmgmake_cloudevents_outbox_f13");
    expect(R22_F13_ENQUEUE_SLA_MS).toBe(50);
  });

  test("accepts a valid strict CloudEvents v1.0 OWN-05 envelope", () => {
    const result = validateCloudEventEnvelope({
      specversion: "1.0",
      id: "evt_01J9ABC123",
      source: "/meridian/surveys/response-submitted",
      type: "com.meridian.survey.response.submitted.v1",
      time: "2026-12-17T18:00:00.000Z",
      datacontenttype: "application/json",
      tenantid: "tenant_alpha",
      subject: "survey_42",
      correlationid: "corr_9988",
      data: {
        surveyId: "survey_42",
        responseId: "resp_101",
      },
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.envelope?.specversion).toBe("1.0");
    expect(result.envelope?.tenantid).toBe("tenant_alpha");
  });

  test("rejects non-1.0 specversion, invalid timestamp, missing tenantid, and unknown fields", () => {
    const invalidVersion = validateCloudEventEnvelope({
      specversion: "0.3",
      id: "evt_bad_ver",
      source: "/meridian/test",
      type: "com.meridian.test.v1",
      time: "2026-12-17T18:00:00Z",
      datacontenttype: "application/json",
      tenantid: "tenant_alpha",
      data: {},
    });
    expect(invalidVersion.valid).toBe(false);
    expect(invalidVersion.errors.some((err) => err.includes("specversion"))).toBe(true);

    const invalidTimeAndTenant = validateCloudEventEnvelope({
      specversion: "1.0",
      id: "evt_bad_fields",
      source: "/meridian/test",
      type: "com.meridian.test.v1",
      time: "not-a-timestamp",
      datacontenttype: "application/json",
      tenantid: "",
      data: {},
      unexpectedField: "should-fail-strict",
    });
    expect(invalidTimeAndTenant.valid).toBe(false);
    expect(invalidTimeAndTenant.errors.length).toBeGreaterThanOrEqual(2);
  });

  test("computes bounded exponential backoff delays monotonically", () => {
    expect(computeExponentialBackoffMs(1, 500)).toBe(500);
    expect(computeExponentialBackoffMs(2, 500)).toBe(1_000);
    expect(computeExponentialBackoffMs(3, 500)).toBe(2_000);
    expect(computeExponentialBackoffMs(4, 500)).toBe(4_000);
    expect(computeExponentialBackoffMs(10, 500)).toBe(R22_F13_MAX_BACKOFF_MS);
  });

  test("builds valid [SES-3] bridge CloudEvents with OWN-05 metadata", () => {
    const event = buildBridgeCloudEvent({
      id: "ce_f13_1",
      tenantId: "tenant_alpha",
      time: "2026-12-17T18:05:00.000Z",
      subject: "outbox/obx_1/delivered",
      correlationId: "corr_1",
      data: {
        outboxId: "obx_1",
        lifecycle: "delivered",
      },
    });

    expect(() => CloudEventV1EnvelopeSchema.parse(event)).not.toThrow();
    expect(event.type).toBe(R22_F13_CLOUDEVENT_TYPE);
    expect(event.tenantid).toBe("tenant_alpha");
    expect(event.dataschema).toContain("own-05");
  });

  test("validates discriminated bridge action requests", () => {
    const dispatchReq = BridgeActionRequestSchema.safeParse({
      action: "dispatch_batch",
      tenantId: "tenant_alpha",
      batchSize: 10,
      includeFallback: true,
    });
    expect(dispatchReq.success).toBe(true);

    const replayReq = BridgeActionRequestSchema.safeParse({
      action: "replay_dlq",
      tenantId: "tenant_alpha",
      outboxId: "obx_dlq_1",
    });
    expect(replayReq.success).toBe(true);
  });
});
