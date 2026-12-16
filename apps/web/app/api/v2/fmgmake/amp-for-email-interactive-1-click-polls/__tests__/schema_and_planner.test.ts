import { describe, expect, test } from "vitest";
import {
  ALLOWED_OPENMLS_CIPHERSUITES,
  AmpPollQueryRequestSchema,
  F06_CONTRACT_VERSION,
  F06_MEMORY_CEILING_BYTES,
  InvalidCursorError,
  OpenMlsDowngradeError,
  assertValidOpenMlsContext,
  buildCostBasedQueryPlan,
  canonicalJsonStringify,
  computeAuditChecksum,
  computeReciprocalRankFusion,
  createBitset,
  decodePaginationCursor,
  encodePaginationCursor,
  evaluateMemoryCeiling,
  extractSetBits,
  hasBit,
  intersectBitsets,
  popcountBitset,
  setBit,
  sha256Hex,
} from "../../../../../../../../core/amp-for-email/amp_for_email_interactive_1_click_polls_schema";

describe("R22-F06 schema, FIPS 180-4 SHA-256, bitmap, RRF, planner, memory guard & cursor", () => {
  test("computes exact FIPS 180-4 SHA-256 digests without relying on node:crypto", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const left = canonicalJsonStringify({ b: 2, a: [1, { y: true, x: null }], skip: undefined });
    const right = canonicalJsonStringify({ a: [1, { x: null, y: true }], b: 2 });
    expect(left).toBe(right);
  });

  test("computes deterministic audit checksum and validates OpenMLS ciphersuite allowlist", () => {
    const checksumA = computeAuditChecksum({
      id: "qry_f06_001",
      tenant_id: "tenant_alpha",
      idempotency_key: "idem_001",
      status: "COMPLETED",
      payload_json: '{"ok":true}',
    });
    const checksumB = computeAuditChecksum({
      id: "qry_f06_001",
      tenant_id: "tenant_alpha",
      idempotency_key: "idem_001",
      status: "COMPLETED",
      payload_json: '{"ok":true}',
    });
    expect(checksumA).toHaveLength(64);
    expect(checksumA).toBe(checksumB);

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_amp_01",
        epoch: 3,
        ciphersuite: ALLOWED_OPENMLS_CIPHERSUITES[0],
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).not.toThrow();

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_amp_01",
        epoch: 3,
        ciphersuite: "MLS_64_WEAK_RC4_MD5",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);
  });

  test("validates versioned 2.0.0 request schema and rejects unsupported versions", () => {
    const valid = AmpPollQueryRequestSchema.safeParse({
      schemaVersion: F06_CONTRACT_VERSION,
      pollId: "poll_q1_launch",
      queryText: "enterprise amp gmail votes",
    });
    expect(valid.success).toBe(true);

    const invalid = AmpPollQueryRequestSchema.safeParse({
      schemaVersion: "1.0.0",
      pollId: "poll_q1_launch",
      queryText: "enterprise amp gmail votes",
    });
    expect(invalid.success).toBe(false);
  });

  test("intersects Uint32Array pre-filter bitsets and extracts set bit indices accurately", () => {
    const b1 = createBitset(128);
    const b2 = createBitset(128);
    for (const idx of [0, 5, 31, 32, 63, 64, 99, 127]) {
      setBit(b1, idx);
    }
    for (const idx of [5, 32, 64, 100, 127]) {
      setBit(b2, idx);
    }
    // Out-of-bounds / negative indices are safely ignored
    setBit(b1, -1);
    setBit(b1, 500);
    expect(hasBit(b1, -1)).toBe(false);
    expect(hasBit(b1, 500)).toBe(false);
    expect(hasBit(b1, 32)).toBe(true);

    const intersected = intersectBitsets([b1, b2]);
    expect(popcountBitset(intersected)).toBe(4);
    expect(extractSetBits(intersected)).toEqual([5, 32, 64, 127]);
    expect(intersectBitsets([])).toHaveLength(0);
  });

  test("computes Reciprocal Rank Fusion 1 / (k + rank) with deterministic tie-breaking", () => {
    const fused = computeReciprocalRankFusion(
      [
        {
          source: "amp_email_votes",
          weight: 1,
          items: [
            { docId: "doc_b", rank: 1 },
            { docId: "doc_a", rank: 2 },
          ],
        },
        {
          source: "formbricks_responses",
          weight: 1,
          items: [
            { docId: "doc_a", rank: 1 },
            { docId: "doc_b", rank: 2 },
            { docId: "doc_c", rank: 3 },
          ],
        },
      ],
      60
    );

    expect(fused).toHaveLength(3);
    // doc_a and doc_b tie at 1/61 + 1/62; deterministic ascending docId puts doc_a first
    expect(fused[0].docId).toBe("doc_a");
    expect(fused[1].docId).toBe("doc_b");
    expect(fused[2].docId).toBe("doc_c");
    const expectedTieScore = Number((1 / 61 + 1 / 62).toFixed(8));
    expect(fused[0].score).toBe(expectedTieScore);
    expect(fused[0].sourceRanks).toEqual({ amp_email_votes: 2, formbricks_responses: 1 });
  });

  test("builds cost-based query plan with predicate pushdown and scan strategy selection", () => {
    const plan = buildCostBasedQueryPlan({
      pollId: "poll_01",
      sources: ["amp_email_votes", "crm_contact_segments", "campaign_events"],
      predicates: [
        { field: "poll_id", operator: "eq", value: "poll_01" },
        { field: "channel", operator: "eq", value: "amp_gmail" },
        { field: "segment_id", operator: "eq", value: "enterprise" },
      ],
      sourceRowCounts: {
        amp_email_votes: 1000,
        crm_contact_segments: 500,
        campaign_events: 2000,
      },
    });

    expect(plan.steps).toHaveLength(3);
    expect(plan.pushdownPredicateCount).toBeGreaterThanOrEqual(4);
    expect(plan.residualPredicateCount).toBeGreaterThanOrEqual(1);

    const ampStep = plan.steps.find((s) => s.source === "amp_email_votes");
    expect(ampStep?.scanStrategy).toBe("bitmap_prefilter_index");
    expect(ampStep?.pushedPredicates).toHaveLength(2);
    expect(ampStep?.residualPredicates).toHaveLength(1);

    // Steps must be sorted by ascending estimatedCost
    for (let i = 1; i < plan.steps.length; i += 1) {
      expect(plan.steps[i].estimatedCost).toBeGreaterThanOrEqual(plan.steps[i - 1].estimatedCost);
    }
  });

  test("enforces 512 MB per-query memory ceiling with spill-to-disk flag", () => {
    const underBudget = evaluateMemoryCeiling({
      bitmapBytes: 4096,
      candidateCount: 500,
      simulatedWorkingSetMb: 10,
    });
    expect(underBudget.ceilingBytes).toBe(F06_MEMORY_CEILING_BYTES);
    expect(underBudget.spilledToDisk).toBe(false);
    expect(underBudget.spillPartitionCount).toBe(0);

    const overBudget = evaluateMemoryCeiling({
      bitmapBytes: 65_536,
      candidateCount: 10_000,
      simulatedWorkingSetMb: 520,
    });
    expect(overBudget.spilledToDisk).toBe(true);
    expect(overBudget.spillPartitionCount).toBeGreaterThanOrEqual(4);
    expect(overBudget.residentBytes).toBeLessThanOrEqual(F06_MEMORY_CEILING_BYTES);
  });

  test("encodes, verifies, and rejects tampered pagination cursors", () => {
    const cursor = encodePaginationCursor({
      offset: 25,
      limit: 25,
      queryChecksum: "0123456789abcdef0123456789abcdef",
      lastDocId: "doc_poll_01_25",
    });
    const decoded = decodePaginationCursor(cursor);
    expect(decoded.offset).toBe(25);
    expect(decoded.limit).toBe(25);
    expect(decoded.lastDocId).toBe("doc_poll_01_25");

    // Tamper with payload inside base64url envelope
    const rawObj = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      p: { offset: number };
      s: string;
    };
    rawObj.p.offset = 999;
    const tampered = Buffer.from(JSON.stringify(rawObj), "utf8").toString("base64url");
    expect(() => decodePaginationCursor(tampered)).toThrow(InvalidCursorError);
    expect(() => decodePaginationCursor("not-valid-json!!!")).toThrow(InvalidCursorError);
  });
});
