import { describe, expect, test, vi } from "vitest";
import { InAppMicroSurveyAdapter } from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_adapter";
import {
  F02CloudEventSchema,
  F02_CLOUDEVENT_TYPE,
  FMGMAKE_CORE_F02_STATE_SQL_DDL,
  FmgmakeCoreF02StateSchema,
  InAppMicroSurveyRequestSchema,
  OWN19_CONTRACT_ID,
  OpenMlsDowngradeError,
  SES3_OTEL_RING_BUFFER_CAPACITY,
  Ses2ErrorEnvelopeSchema,
  canonicalizeJson,
  computeAuditChecksum,
  extractCipherSuiteStrengthBits,
  sha256Hex,
  validateOpenMlsNoDowngrade,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_schema";
import {
  ChecksumMismatchError,
  DEFAULT_F02_FEATURE_FLAGS,
  IdempotencyConflictError,
  InAppBehavioralMicroSurveysService,
  InMemoryF02StateStore,
  OtelSpanRingBuffer,
  SchemaValidationError,
  TenantIsolationError,
  runZeroCopyBackpressurePipeline,
} from "../../../../../../../../core/in-app/in_app_behavioral_micro_surveys_service";

vi.unmock("crypto");
vi.unmock("node:crypto");

const VALID_TREE_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function makeOpenMlsRoom(tenantId = "tenant_a", overrides: Record<string, unknown> = {}) {
  return {
    roomId: "room_f02_001",
    tenantId,
    groupId: "mls_grp_f02_001",
    epoch: 5,
    cipherSuite: "MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448" as const,
    securityMode: "e2ee_mls_ratchet" as const,
    treeHashSha256: VALID_TREE_HASH,
    allowDowngrade: false as const,
    memberCount: 4,
    ...overrides,
  };
}

describe("R22-F02 Schema, Zero-Copy Streaming Pipeline, State Machine & [SES-3]", () => {
  test("validates v1 request schemas, CloudEvent, Ses2ErrorEnvelope, and fmgmake_core_f02_state_f02 DDL", () => {
    const req = InAppMicroSurveyRequestSchema.safeParse({
      schemaVersion: "v1",
      tenant_id: "tenant_a",
      payload: {
        operation: "evaluate_triggers",
        events: [
          {
            eventId: "ev_1",
            userId: "usr_1",
            eventName: "checkout_completed",
            timestamp: "2026-12-16T00:00:00.000Z",
            attributes: { plan: "pro" },
          },
        ],
        rules: [
          {
            surveyId: "srv_nps_1",
            triggerEvent: "checkout_completed",
            cooldownSeconds: 3600,
            samplingRate: 1,
            priority: 100,
            segmentFilter: { plan: "pro" },
          },
        ],
      },
    });
    expect(req.success).toBe(true);

    expect(InAppMicroSurveyRequestSchema.safeParse({ schemaVersion: "v2", tenant_id: "t" }).success).toBe(
      false
    );

    const checksum = computeAuditChecksum({
      tenantId: "tenant_a",
      idempotencyKey: "idem-1",
      status: "COMPLETED",
      payloadJson: canonicalizeJson({ b: 2, a: 1 }),
    });
    const checksumReordered = computeAuditChecksum({
      tenantId: "tenant_a",
      idempotencyKey: "idem-1",
      status: "COMPLETED",
      payloadJson: canonicalizeJson({ a: 1, b: 2 }),
    });
    expect(checksum).toBe(checksumReordered);
    expect(checksum).toHaveLength(64);

    expect(
      FmgmakeCoreF02StateSchema.safeParse({
        id: "f02_state_1",
        tenant_id: "tenant_a",
        idempotency_key: "idem-1",
        status: "COMPLETED",
        payload_json: "{}",
        audit_checksum: checksum,
      }).success
    ).toBe(true);

    expect(FMGMAKE_CORE_F02_STATE_SQL_DDL).toContain("fmgmake_core_f02_state_f02");
    expect(FMGMAKE_CORE_F02_STATE_SQL_DDL).toContain("audit_checksum");

    expect(
      F02CloudEventSchema.safeParse({
        specversion: "1.0",
        id: "evt_1",
        source: "urn:meridian:R22:R22-F02",
        type: F02_CLOUDEVENT_TYPE,
        datacontenttype: "application/json",
        time: new Date().toISOString(),
        subject: "tenant_a/evaluate_triggers/f02_1",
        tenantid: "tenant_a",
        correlationid: "corr_1",
        auditchecksum: checksum,
        data: { contractId: OWN19_CONTRACT_ID },
      }).success
    ).toBe(true);

    expect(
      Ses2ErrorEnvelopeSchema.safeParse({
        code: "OWN19_PROVIDER_UNAVAILABLE",
        retryable: true,
        degraded_fallback_used: false,
        correlation_id: "corr_1",
      }).success
    ).toBe(true);
  });

  test("executes zero-copy streaming pipeline with adaptive backpressure and deterministic SHA-256", async () => {
    const chunks = Array.from({ length: 12 }, (_, idx) => {
      const payload = `behavioral-event-frame-${idx}-${"x".repeat(512)}`;
      return {
        sequence: 11 - idx, // intentionally out of order to verify deterministic sorting
        encoding: "utf8" as const,
        payload,
        expectedSha256: sha256Hex(payload),
      };
    });

    const progressEvents: number[] = [];
    const res1 = await runZeroCopyBackpressurePipeline({
      batchId: "batch_zero_copy_1",
      chunks,
      highWaterMark: 3,
      workerConcurrency: 2,
      sliceSizeBytes: 128,
      onProgress: (p) => progressEvents.push(p.sequence),
    });

    const res2 = await runZeroCopyBackpressurePipeline({
      batchId: "batch_zero_copy_1",
      chunks: [...chunks].reverse(),
      highWaterMark: 3,
      workerConcurrency: 2,
      sliceSizeBytes: 128,
    });

    expect(res1.totalChunks).toBe(12);
    expect(res1.totalZeroCopySlices).toBeGreaterThan(12);
    expect(res1.peakInFlightCredits).toBeLessThanOrEqual(3);
    expect(res1.backpressurePauses).toBeGreaterThan(0);
    expect(res1.batchChecksumSha256).toBe(res2.batchChecksumSha256);
    expect(progressEvents).toHaveLength(12);

    // Corrupted checksum fails with ChecksumMismatchError
    await expect(
      runZeroCopyBackpressurePipeline({
        batchId: "batch_bad",
        chunks: [{ sequence: 0, encoding: "utf8", payload: "tampered", expectedSha256: "0".repeat(64) }],
        highWaterMark: 2,
        workerConcurrency: 1,
        sliceSizeBytes: 64,
      })
    ).rejects.toThrow(ChecksumMismatchError);
  });

  test("enforces OpenMLS no-downgrade across mode, allowDowngrade, epoch, and AEAD cipher bits", () => {
    expect(extractCipherSuiteStrengthBits("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519")).toBe(128);
    expect(extractCipherSuiteStrengthBits("MLS_256_DHKEMX448_AES256GCM_SHA512_Ed448")).toBe(256);
    expect(extractCipherSuiteStrengthBits("plaintext_none")).toBe(0);

    const existing = makeOpenMlsRoom("tenant_a", { epoch: 5 });
    const valid = validateOpenMlsNoDowngrade(existing);
    expect(valid.valid).toBe(true);
    expect(valid.downgradeAttempted).toBe(false);

    // 1. allowDowngrade: true
    expect(() => validateOpenMlsNoDowngrade(makeOpenMlsRoom("tenant_a", { allowDowngrade: true }))).toThrow(
      OpenMlsDowngradeError
    );
    // 2. plaintext mode
    expect(() =>
      validateOpenMlsNoDowngrade(makeOpenMlsRoom("tenant_a", { securityMode: "plaintext" }))
    ).toThrow(OpenMlsDowngradeError);
    // 3. epoch rollback
    expect(() => validateOpenMlsNoDowngrade(makeOpenMlsRoom("tenant_a", { epoch: 4 }), existing)).toThrow(
      OpenMlsDowngradeError
    );
    // 4. cipher-suite 256 -> 128 downgrade (must NOT be fooled by SHA256 suffix)
    expect(() =>
      validateOpenMlsNoDowngrade(
        makeOpenMlsRoom("tenant_a", {
          epoch: 6,
          cipherSuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        }),
        existing
      )
    ).toThrow(OpenMlsDowngradeError);
  });

  test("enforces tenant isolation, idempotency replay/conflict, OTel 1000-event ring buffer, and static flags", async () => {
    const adapter = new InAppMicroSurveyAdapter({ standaloneLocalOnly: true });
    const store = new InMemoryF02StateStore();
    const spanBuffer = new OtelSpanRingBuffer(SES3_OTEL_RING_BUFFER_CAPACITY);
    const service = new InAppBehavioralMicroSurveysService({ adapter, store, spanBuffer });

    expect(service.getFeatureFlags()).toEqual(DEFAULT_F02_FEATURE_FLAGS);
    expect(Object.isFrozen(service.getFeatureFlags())).toBe(true);

    const rawBody = {
      schemaVersion: "v1",
      tenant_id: "tenant_a",
      payload: {
        operation: "submit_micro_response",
        surveyId: "srv_1",
        userId: "usr_1",
        answers: { nps: 9, comment: "Fast!" },
      },
    };

    const r1 = await service.execute({
      authenticatedTenantId: "tenant_a",
      idempotencyKey: "idem-svc-1",
      rawBody,
    });
    expect(r1.httpStatus).toBe(200);
    expect(r1.replayed).toBe(false);
    expect(r1.cloudEvent.type).toBe(F02_CLOUDEVENT_TYPE);

    const r2 = await service.execute({
      authenticatedTenantId: "tenant_a",
      idempotencyKey: "idem-svc-1",
      rawBody,
    });
    expect(r2.replayed).toBe(true);
    expect(r2.state.audit_checksum).toBe(r1.state.audit_checksum);

    // Payload mismatch -> IdempotencyConflictError
    await expect(
      service.execute({
        authenticatedTenantId: "tenant_a",
        idempotencyKey: "idem-svc-1",
        rawBody: {
          ...rawBody,
          payload: { ...rawBody.payload, answers: { nps: 1 } },
        },
      })
    ).rejects.toThrow(IdempotencyConflictError);

    // Cross-tenant read -> TenantIsolationError
    await expect(service.getStateById("tenant_b", r1.state.id)).rejects.toThrow(TenantIsolationError);

    // Invalid key -> SchemaValidationError
    await expect(
      service.execute({ authenticatedTenantId: "tenant_a", idempotencyKey: "", rawBody })
    ).rejects.toThrow(SchemaValidationError);

    // OTel 1000-event ring buffer overflow check
    const ring = new OtelSpanRingBuffer(1000);
    for (let i = 0; i < 1025; i += 1) {
      ring.record({
        spanId: `sp_${i}`,
        traceId: `tr_${i}`,
        name: "f02.test",
        tenantId: "tenant_a",
        status: "OK",
        durationMs: 1,
        timestamp: new Date().toISOString(),
        attributes: { idx: i },
      });
    }
    expect(ring.capacity()).toBe(1000);
    expect(ring.size()).toBe(1000);
    expect(ring.droppedCount()).toBe(25);
    expect(ring.snapshot()[0]?.spanId).toBe("sp_25");
  });
});
