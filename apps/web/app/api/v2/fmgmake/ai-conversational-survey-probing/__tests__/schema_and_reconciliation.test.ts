import { describe, expect, test } from "vitest";
import {
  BinaryFrameIntegrityError,
  F03_CONTRACT_VERSION,
  OpenMlsDowngradeError,
  type ProbingDeltaOperation,
  assertValidOpenMlsContext,
  compareVectorClocks,
  decodeWsBinaryFrame,
  encodeWsBinaryFrame,
  mergeVectorClocks,
} from "../../../../../../../../core/ai/ai_conversational_survey_probing_schema";
import { AiConversationalSurveyProbingService } from "../../../../../../../../core/ai/ai_conversational_survey_probing_service";

describe("R22-F03 Schema, Binary Framing & Conflict-Free Delta Reconciliation", () => {
  test("encodes and decodes WebSocket binary frames with zero-copy payload and rejects tampered frames", () => {
    const payload = new TextEncoder().encode(JSON.stringify({ session: "sess_1", clock: 7 }));
    const raw = encodeWsBinaryFrame({
      frameType: "SNAPSHOT",
      sequence: 42,
      lamportClock: 7,
      payload,
    });

    const decoded = decodeWsBinaryFrame(raw);
    expect(decoded.frameType).toBe("SNAPSHOT");
    expect(decoded.sequence).toBe(42);
    expect(decoded.lamportClock).toBe(7);
    expect(new TextDecoder().decode(decoded.payload)).toBe(JSON.stringify({ session: "sess_1", clock: 7 }));
    expect(decoded.checksumHex).toMatch(/^[a-f0-9]{64}$/);

    // Tamper one byte in payload -> checksum mismatch
    const tampered = new Uint8Array(raw);
    tampered[20] ^= 0xff;
    expect(() => decodeWsBinaryFrame(tampered)).toThrow(BinaryFrameIntegrityError);

    // Truncated frame -> integrity error
    expect(() => decodeWsBinaryFrame(raw.subarray(0, 10))).toThrow(BinaryFrameIntegrityError);

    // Corrupt magic header -> integrity error
    const badMagic = new Uint8Array(raw);
    badMagic[0] = 0x00;
    expect(() => decodeWsBinaryFrame(badMagic)).toThrow(BinaryFrameIntegrityError);
  });

  test("enforces OpenMLS ciphersuite allowlist and rejects downgrade attempts", () => {
    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_probing_01",
        epoch: 3,
        ciphersuite: "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).not.toThrow();

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_probing_01",
        epoch: 3,
        ciphersuite: "TLS_RSA_WITH_NULL_MD5",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);
  });

  test("merges and compares vector clocks accurately across concurrent nodes", () => {
    const a = { nodeA: 2, nodeB: 1 };
    const b = { nodeA: 2, nodeB: 3 };
    const c = { nodeA: 3, nodeB: 2 };

    expect(compareVectorClocks(a, b)).toBe("before");
    expect(compareVectorClocks(b, a)).toBe("after");
    expect(compareVectorClocks(a, { nodeA: 2, nodeB: 1 })).toBe("equal");
    expect(compareVectorClocks(b, c)).toBe("concurrent");
    expect(mergeVectorClocks(b, c)).toEqual({ nodeA: 3, nodeB: 3 });
  });

  test("converges to identical canonical state and SHA-256 checksum regardless of delta delivery order", async () => {
    const deltasOrderA: ProbingDeltaOperation[] = [
      {
        opId: "op_1",
        nodeId: "node_alpha",
        lamportClock: 1,
        vectorClock: { node_alpha: 1 },
        fieldPath: "q1.sentiment",
        value: "neutral",
        deleted: false,
      },
      {
        opId: "op_2",
        nodeId: "node_beta",
        lamportClock: 2,
        vectorClock: { node_alpha: 1, node_beta: 2 },
        fieldPath: "q1.sentiment",
        value: "frustrated",
        deleted: false,
      },
      {
        opId: "op_3",
        nodeId: "node_gamma",
        lamportClock: 2,
        vectorClock: { node_gamma: 2 },
        fieldPath: "q1.sentiment",
        value: "very_frustrated",
        deleted: false,
      },
      {
        opId: "op_4",
        nodeId: "node_alpha",
        lamportClock: 3,
        vectorClock: { node_alpha: 3 },
        fieldPath: "q2.topic",
        value: "checkout_latency",
        deleted: false,
      },
    ];

    const deltasOrderB = [...deltasOrderA].reverse();

    const svcA = new AiConversationalSurveyProbingService();
    const svcB = new AiConversationalSurveyProbingService();

    const resA = await svcA.executeProbingSync({
      tenantId: "tenant_conv",
      idempotencyKey: "idem_conv_a",
      correlationId: "corr_a",
      rawPayload: {
        schemaVersion: F03_CONTRACT_VERSION,
        sessionId: "sess_conv_01",
        surveyId: "surv_01",
        respondentPrompt: "Checkout took too long on mobile",
        deltas: deltasOrderA,
      },
    });

    const resB = await svcB.executeProbingSync({
      tenantId: "tenant_conv",
      idempotencyKey: "idem_conv_b",
      correlationId: "corr_b",
      rawPayload: {
        schemaVersion: F03_CONTRACT_VERSION,
        sessionId: "sess_conv_01",
        surveyId: "surv_01",
        respondentPrompt: "Checkout took too long on mobile",
        deltas: deltasOrderB,
      },
    });

    expect(resA.snapshot.snapshotChecksum).toBe(resB.snapshot.snapshotChecksum);
    // Deterministic tie-breaker: lamportClock 2, node_gamma > node_beta
    expect(resA.snapshot.fields["q1.sentiment"]?.value).toBe("very_frustrated");
    expect(resB.snapshot.fields["q1.sentiment"]?.value).toBe("very_frustrated");
    expect(resA.snapshot.fields["q2.topic"]?.value).toBe("checkout_latency");
  });

  test("compacts large delta logs deterministically and serves fast reconnect delta catch-up", async () => {
    const svc = new AiConversationalSurveyProbingService();
    const deltas: ProbingDeltaOperation[] = Array.from({ length: 80 }, (_, idx) => ({
      opId: `op_${String(idx + 1).padStart(3, "0")}`,
      nodeId: idx % 2 === 0 ? "node_1" : "node_2",
      lamportClock: idx + 1,
      vectorClock: { [idx % 2 === 0 ? "node_1" : "node_2"]: idx + 1 },
      fieldPath: `answer.step_${idx % 10}`,
      value: `val_${idx + 1}`,
      deleted: false,
    }));

    await svc.executeProbingSync({
      tenantId: "tenant_compact",
      idempotencyKey: "idem_compact_1",
      correlationId: "corr_compact",
      rawPayload: {
        schemaVersion: F03_CONTRACT_VERSION,
        sessionId: "sess_compact_01",
        surveyId: "surv_compact",
        respondentPrompt: "Multi-step survey response",
        deltas,
      },
    });

    // Reconnect from before compaction watermark -> full snapshot required
    const fullCatchUp = svc.getReconnectCatchUp({
      tenantId: "tenant_compact",
      sessionId: "sess_compact_01",
      sinceLamportClock: 5,
    });
    expect(fullCatchUp.fullSnapshotRequired).toBe(true);
    expect(fullCatchUp.snapshot.compactionWatermark).toBeGreaterThan(0);
    expect(fullCatchUp.catchUpLatencyMs).toBeLessThan(250);

    // Reconnect from recent clock -> incremental delta catch-up
    const deltaCatchUp = svc.getReconnectCatchUp({
      tenantId: "tenant_compact",
      sessionId: "sess_compact_01",
      sinceLamportClock: 75,
    });
    expect(deltaCatchUp.fullSnapshotRequired).toBe(false);
    expect(deltaCatchUp.missingDeltas).toHaveLength(5);
    expect(deltaCatchUp.catchUpLatencyMs).toBeLessThan(250);

    // Verify embedded WebSocket binary frame decodes cleanly
    const decoded = decodeWsBinaryFrame(Buffer.from(deltaCatchUp.wsBinaryFrameBase64, "base64"));
    expect(decoded.frameType).toBe("CATCHUP_ACK");
  });
});
