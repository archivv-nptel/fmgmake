import { describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_SOURCE,
  CLOUD_EVENT_SPEC_VERSION,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_VERSION,
  FEATURE_ID,
  MAX_CPU_OVERHEAD_PERCENT,
  OWNER_SERVICE,
  SLO_WINDOW_TABLE,
  adaptiveSamplingPolicySchema,
  cloudEventEnvelopeSchema,
  sloWindowQuerySchema,
  telemetryIngestPayloadSchema,
} from "../../../../../../../../telemetry/otel/r07_telemetry_error_usage_metering_hook_schema";

describe("OWN-14 (contracts.telemetry.otel.v1) schema & CloudEvent [SES-3] contract", () => {
  test("exports canonical OWN-14 and CloudEvent contract constants", () => {
    expect(CONTRACT_ID).toBe("OWN-14");
    expect(CONTRACT_VERSION).toBe("contracts.telemetry.otel.v1");
    expect(FEATURE_ID).toBe("R22-F11");
    expect(OWNER_SERVICE).toBe("R07");
    expect(SLO_WINDOW_TABLE).toBe("fmgmake_telemetry_slo_windows_f11");
    expect(CLOUD_EVENT_TYPE).toBe("com.meridian.r22.r07_telemetry_error_usage_metering_hook.v1");
    expect(MAX_CPU_OVERHEAD_PERCENT).toBe(1.5);
  });

  test("validates a compliant span telemetry payload", () => {
    const parsed = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "span",
      traceId: "trace-12345678",
      span: {
        traceId: "trace-12345678",
        spanId: "span-0001",
        operationName: "POST /api/v2/workflows/run",
        serviceName: "fmgmake-web",
        status: "ok",
        durationMs: 120,
        startedAt: "2026-12-17T10:00:00.000Z",
        attributes: { "http.status_code": 200, cached: false },
      },
    });

    expect(parsed.contractVersion).toBe(CONTRACT_VERSION);
    expect(parsed.span?.serviceName).toBe("fmgmake-web");
  });

  test("validates error and usage_metering payloads", () => {
    const errPayload = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "error",
      traceId: "trace-err-0001",
      errorEvent: {
        errorCode: "DB_TIMEOUT",
        errorType: "DatabaseError",
        message: "Connection timed out after 3000ms",
        severity: "critical",
      },
    });
    expect(errPayload.errorEvent?.retryable).toBe(false);

    const usagePayload = telemetryIngestPayloadSchema.parse({
      tenantId: "tenant-alpha",
      kind: "usage_metering",
      traceId: "trace-use-0001",
      usageMeter: {
        meterName: "llm_tokens",
        unit: "tokens",
        quantity: 25000,
        estimatedCostUsd: 0.75,
      },
    });
    expect(usagePayload.usageMeter?.costAnomalyFlag).toBe(false);
  });

  test("rejects payloads missing required kind-specific sub-objects or with mismatched traceId", () => {
    expect(
      telemetryIngestPayloadSchema.safeParse({
        tenantId: "tenant-alpha",
        kind: "span",
        traceId: "trace-12345678",
      }).success
    ).toBe(false);

    expect(
      telemetryIngestPayloadSchema.safeParse({
        tenantId: "tenant-alpha",
        kind: "error",
        traceId: "trace-12345678",
      }).success
    ).toBe(false);

    expect(
      telemetryIngestPayloadSchema.safeParse({
        tenantId: "tenant-alpha",
        kind: "usage_metering",
        traceId: "trace-12345678",
      }).success
    ).toBe(false);

    const mismatch = telemetryIngestPayloadSchema.safeParse({
      tenantId: "tenant-alpha",
      kind: "span",
      traceId: "trace-aaaaaaaa",
      span: {
        traceId: "trace-bbbbbbbb",
        spanId: "span-0001",
        operationName: "op",
        serviceName: "svc",
        status: "ok",
        durationMs: 10,
        startedAt: "2026-12-17T10:00:00.000Z",
      },
    });
    expect(mismatch.success).toBe(false);
  });

  test("rejects unknown top-level keys, wrong contractVersion, and CPU budget above 1.5%", () => {
    expect(
      telemetryIngestPayloadSchema.safeParse({
        contractVersion: "contracts.telemetry.otel.v999",
        tenantId: "tenant-alpha",
        kind: "error",
        traceId: "trace-err-9999",
        errorEvent: { errorCode: "E1", errorType: "Err", message: "boom" },
      }).success
    ).toBe(false);

    expect(
      telemetryIngestPayloadSchema.safeParse({
        tenantId: "tenant-alpha",
        kind: "error",
        traceId: "trace-err-9999",
        errorEvent: { errorCode: "E1", errorType: "Err", message: "boom" },
        unexpectedField: true,
      }).success
    ).toBe(false);

    expect(
      adaptiveSamplingPolicySchema.safeParse({
        maxCpuOverheadPercent: 2.0,
      }).success
    ).toBe(false);

    expect(
      adaptiveSamplingPolicySchema.safeParse({
        preserveErrorTraces: false,
      }).success
    ).toBe(false);
  });

  test("validates SLO window query defaults and bounds", () => {
    const parsed = sloWindowQuerySchema.parse({ tenantId: "tenant-alpha", windowMinutes: "15" });
    expect(parsed.windowMinutes).toBe(15);
    expect(parsed.includeHealth).toBe(true);

    expect(sloWindowQuerySchema.safeParse({ tenantId: "tenant-alpha", windowMinutes: 0 }).success).toBe(
      false
    );
    expect(sloWindowQuerySchema.safeParse({ tenantId: "tenant-alpha", windowMinutes: 2000 }).success).toBe(
      false
    );
  });

  test("validates [SES-3] CloudEvent envelope strictly", () => {
    const validEvent = cloudEventEnvelopeSchema.parse({
      specversion: CLOUD_EVENT_SPEC_VERSION,
      id: "evt_1234",
      source: CLOUD_EVENT_SOURCE,
      type: CLOUD_EVENT_TYPE,
      datacontenttype: "application/json",
      time: "2026-12-17T10:00:00.000Z",
      subject: "tenant-alpha/span/trace-12345678",
      tenantid: "tenant-alpha",
      correlationid: "corr-1234",
      data: {
        contractId: CONTRACT_ID,
        contractVersion: CONTRACT_VERSION,
        featureId: FEATURE_ID,
        owner: OWNER_SERVICE,
        tenantId: "tenant-alpha",
        traceId: "trace-12345678",
        kind: "span",
        sampled: true,
        samplingReason: "head_sampled",
        collectorStatus: "healthy",
        fallbackBuffered: false,
        cpuOverheadPercent: 0.4,
      },
    });
    expect(validEvent.type).toBe(CLOUD_EVENT_TYPE);

    expect(
      cloudEventEnvelopeSchema.safeParse({
        ...validEvent,
        type: "com.meridian.r22.wrong_event.v1",
      }).success
    ).toBe(false);
  });
});
