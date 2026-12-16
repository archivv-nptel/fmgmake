import { describe, expect, test } from "vitest";
import {
  ALLOWED_OPENMLS_CIPHERSUITES,
  type AuditChainEntry,
  type BranchingRuleNode,
  ConditionalEvaluationRequestSchema,
  DagBoundaryViolationError,
  DagCycleError,
  F05_CONTRACT_VERSION,
  F05_GENESIS_AUDIT_HASH,
  FailClosedBoundaryError,
  OpenMlsDowngradeError,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  createAuditChainEntry,
  evaluateConditionalDag,
  evaluatePredicate,
  hmacSha256Hex,
  sha256Hex,
  validateAndToposortRuleDag,
  verifyAuditChain,
} from "../../../../../../../../core/conditional/conditional_branching_hidden_fields_schema";

function makeRule(overrides: Partial<BranchingRuleNode> & { readonly nodeId: string }): BranchingRuleNode {
  return {
    nodeId: overrides.nodeId,
    priority: overrides.priority ?? 100,
    dependsOn: overrides.dependsOn ?? [],
    predicates: overrides.predicates ?? [],
    matchMode: overrides.matchMode ?? "all",
    targetQuestionId: overrides.targetQuestionId ?? null,
    hiddenFieldActions: overrides.hiddenFieldActions ?? [],
    failClosed: overrides.failClosed ?? true,
  };
}

describe("R22-F05 Schema, Pure-TS Cryptography, DAG Evaluator & Fail-Closed Hidden Fields", () => {
  test("computes NIST FIPS 180-4 SHA-256 and RFC 2104 HMAC-SHA256 deterministically without node:crypto", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");

    // RFC 4231 Test Case 2: Key = "Jefe", Data = "what do ya want for nothing?"
    expect(hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    );

    const a = canonicalJsonStringify({ z: 1, a: [true, { y: "2", x: "1" }] });
    const b = canonicalJsonStringify({ a: [true, { x: "1", y: "2" }], z: 1 });
    expect(a).toBe(b);

    const checksum = computeAuditChecksum({
      id: "f05_rec_1",
      tenant_id: "tenant_a",
      idempotency_key: "idem_1",
      status: "COMPLETED",
      payload_json: a,
    });
    expect(checksum).toMatch(/^[a-f0-9]{64}$/);
  });

  test("enforces OpenMLS ciphersuite allowlist and rejects downgrade attempts", () => {
    for (const suite of ALLOWED_OPENMLS_CIPHERSUITES) {
      expect(() =>
        assertValidOpenMlsContext({
          groupId: "grp_f05_valid",
          epoch: 2,
          ciphersuite: suite,
          keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
        })
      ).not.toThrow();
    }

    expect(() => assertValidOpenMlsContext(undefined)).not.toThrow();

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_f05_downgrade",
        epoch: 1,
        ciphersuite: "MLS_64_EXPORT_RC4_MD5_DOWNGRADE",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);
  });

  test("topologically sorts diamond DAGs deterministically and rejects cycles, duplicates, and missing deps", () => {
    const diamond = [
      makeRule({ nodeId: "node_d", priority: 40, dependsOn: ["node_b", "node_c"] }),
      makeRule({ nodeId: "node_c", priority: 30, dependsOn: ["node_a"] }),
      makeRule({ nodeId: "node_b", priority: 20, dependsOn: ["node_a"] }),
      makeRule({ nodeId: "node_a", priority: 10, dependsOn: [] }),
    ];

    const sorted = validateAndToposortRuleDag(diamond);
    expect(sorted.map((r) => r.nodeId)).toEqual(["node_a", "node_b", "node_c", "node_d"]);

    // Cycle detection
    const cyclic = [
      makeRule({ nodeId: "cycle_a", dependsOn: ["cycle_c"] }),
      makeRule({ nodeId: "cycle_b", dependsOn: ["cycle_a"] }),
      makeRule({ nodeId: "cycle_c", dependsOn: ["cycle_b"] }),
    ];
    expect(() => validateAndToposortRuleDag(cyclic)).toThrow(DagCycleError);

    // Unknown dependency
    const unknownDep = [makeRule({ nodeId: "orphan", dependsOn: ["ghost_node"] })];
    expect(() => validateAndToposortRuleDag(unknownDep)).toThrow(DagBoundaryViolationError);

    // Duplicate nodeId
    const duplicate = [makeRule({ nodeId: "dup_1" }), makeRule({ nodeId: "dup_1" })];
    expect(() => validateAndToposortRuleDag(duplicate)).toThrow(DagBoundaryViolationError);
  });

  test("evaluates all conditional predicate operators including safe regex and ReDoS guard", () => {
    const ctx = {
      score: 9,
      plan: "enterprise",
      email: "user@meridian.dev",
      emptyStr: "",
      missingNull: null,
    };

    expect(evaluatePredicate({ field: "plan", operator: "eq", value: "enterprise" }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "plan", operator: "neq", value: "free" }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "score", operator: "gt", value: 8 }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "score", operator: "gte", value: 9 }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "score", operator: "lt", value: 10 }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "score", operator: "lte", value: 9 }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "email", operator: "contains", value: "@meridian" }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "plan", operator: "in", value: ["pro", "enterprise"] }, ctx)).toBe(
      true
    );
    expect(evaluatePredicate({ field: "score", operator: "exists", value: true }, ctx)).toBe(true);
    expect(evaluatePredicate({ field: "emptyStr", operator: "exists", value: false }, ctx)).toBe(true);
    expect(
      evaluatePredicate({ field: "email", operator: "regex", value: "^[a-z]+@meridian\\.dev$" }, ctx)
    ).toBe(true);

    // Unsafe nested quantifier regex fails closed (returns false)
    expect(evaluatePredicate({ field: "email", operator: "regex", value: "(a+)+$" }, ctx)).toBe(false);
    // Invalid regex syntax fails closed
    expect(evaluatePredicate({ field: "email", operator: "regex", value: "[unclosed" }, ctx)).toBe(false);
    // Type mismatch on numeric comparison returns false
    expect(evaluatePredicate({ field: "plan", operator: "gt", value: 5 }, ctx)).toBe(false);
  });

  test("executes conditional branching with hidden-field injection, masking, scrubbing, and fail-closed boundaries", () => {
    const req = ConditionalEvaluationRequestSchema.parse({
      schemaVersion: F05_CONTRACT_VERSION,
      ruleSetId: "rs_enterprise_routing",
      surveyId: "surv_q1",
      currentNodeId: "q_nps",
      answers: { nps: 10, region: "EMEA" },
      incomingHiddenFields: {
        utm_source: "partner",
        forbidden_token: "leak_me",
        customer_email: "alice@example.com",
      },
      hiddenFieldPolicy: {
        allowedKeys: ["utm_source", "segment_tier", "customer_email", "pii_note"],
        denyKeys: ["forbidden_token", "internal_secret"],
        scrubPiiOnExternalRoute: true,
        strictBoundaryEnforcement: true,
      },
      rules: [
        {
          nodeId: "r_segment",
          priority: 10,
          dependsOn: [],
          predicates: [{ field: "nps", operator: "gte", value: 9 }],
          matchMode: "all",
          targetQuestionId: "q_promoter_followup",
          hiddenFieldActions: [
            { key: "segment_tier", mode: "inject", value: "vip_promoter", classification: "internal" },
            { key: "customer_email", mode: "mask", classification: "pii" },
            { key: "pii_note", mode: "inject", value: "sensitive_ssn", classification: "pii" },
          ],
          failClosed: true,
        },
        {
          nodeId: "r_scrub_utm",
          priority: 20,
          dependsOn: ["r_segment"],
          predicates: [
            { field: "segment_tier", operator: "eq", value: "vip_promoter" },
            { field: "region", operator: "eq", value: "APAC" },
          ],
          matchMode: "any",
          targetQuestionId: "q_secondary",
          hiddenFieldActions: [{ key: "utm_source", mode: "scrub", classification: "public" }],
          failClosed: true,
        },
      ],
    });

    const outcome = evaluateConditionalDag(req);
    expect(outcome.topologicalOrder).toEqual(["r_segment", "r_scrub_utm"]);
    expect(outcome.matchedRuleIds).toEqual(["r_segment", "r_scrub_utm"]);
    expect(outcome.nextQuestionId).toBe("q_promoter_followup");
    expect(outcome.resolvedHiddenFields.segment_tier).toBe("vip_promoter");
    expect(outcome.resolvedHiddenFields.forbidden_token).toBeUndefined();
    expect(outcome.resolvedHiddenFields.utm_source).toBeUndefined();
    expect(outcome.resolvedHiddenFields.pii_note).toBeUndefined();
    expect(String(outcome.resolvedHiddenFields.customer_email)).toMatch(/^masked_[a-f0-9]{12}$/);
    expect(outcome.scrubbedKeys).toContain("forbidden_token");
    expect(outcome.scrubbedKeys).toContain("utm_source");
    expect(outcome.scrubbedKeys).toContain("pii_note");
    expect(outcome.maskedKeys).toEqual(["customer_email"]);
    expect(outcome.injectedKeys).toEqual(["segment_tier"]);
    expect(outcome.evaluationDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  test("throws FailClosedBoundaryError when strict boundary rule injects a denied or out-of-allowlist hidden field", () => {
    const deniedInjectionReq = ConditionalEvaluationRequestSchema.parse({
      schemaVersion: F05_CONTRACT_VERSION,
      ruleSetId: "rs_strict_deny",
      surveyId: "surv_sec",
      currentNodeId: "q1",
      answers: { flag: true },
      hiddenFieldPolicy: {
        allowedKeys: ["safe_key"],
        denyKeys: ["secret_key"],
        scrubPiiOnExternalRoute: true,
        strictBoundaryEnforcement: true,
      },
      rules: [
        {
          nodeId: "r_bad",
          priority: 1,
          predicates: [{ field: "flag", operator: "eq", value: true }],
          hiddenFieldActions: [{ key: "secret_key", mode: "inject", value: "exfil" }],
          failClosed: true,
        },
      ],
    });

    expect(() => evaluateConditionalDag(deniedInjectionReq)).toThrow(FailClosedBoundaryError);

    const outOfAllowlistReq = ConditionalEvaluationRequestSchema.parse({
      schemaVersion: F05_CONTRACT_VERSION,
      ruleSetId: "rs_strict_allow",
      surveyId: "surv_sec",
      currentNodeId: "q1",
      answers: { flag: true },
      hiddenFieldPolicy: {
        allowedKeys: ["safe_key"],
        denyKeys: [],
        scrubPiiOnExternalRoute: true,
        strictBoundaryEnforcement: true,
      },
      rules: [
        {
          nodeId: "r_unlisted",
          priority: 1,
          predicates: [{ field: "flag", operator: "eq", value: true }],
          hiddenFieldActions: [{ key: "unlisted_key", mode: "inject", value: "nope" }],
          failClosed: true,
        },
      ],
    });

    expect(() => evaluateConditionalDag(outOfAllowlistReq)).toThrow(FailClosedBoundaryError);
  });

  test("verifies tamper-evident cryptographic audit chain and detects any mutation", () => {
    const secret = "test_signing_secret_f05";
    const entry1 = createAuditChainEntry({
      sequence: 1,
      tenantId: "tenant_alpha",
      ruleSetId: "rs_1",
      previousHash: F05_GENESIS_AUDIT_HASH,
      payloadDigest: sha256Hex("payload_1"),
      keyId: "key_v1",
      signingSecret: secret,
      timestampIso: "2026-12-16T10:00:00.000Z",
    });
    const entry2 = createAuditChainEntry({
      sequence: 2,
      tenantId: "tenant_alpha",
      ruleSetId: "rs_2",
      previousHash: entry1.entryHash,
      payloadDigest: sha256Hex("payload_2"),
      keyId: "key_v1",
      signingSecret: secret,
      timestampIso: "2026-12-16T10:01:00.000Z",
    });

    const validResult = verifyAuditChain([entry1, entry2], secret);
    expect(validResult.valid).toBe(true);
    expect(validResult.verifiedCount).toBe(2);
    expect(validResult.headHash).toBe(entry2.entryHash);

    // Tampered payloadDigest
    const tamperedPayload: AuditChainEntry[] = [entry1, { ...entry2, payloadDigest: sha256Hex("forged") }];
    const badPayload = verifyAuditChain(tamperedPayload, secret);
    expect(badPayload.valid).toBe(false);
    expect(badPayload.brokenIndex).toBe(1);
    expect(badPayload.reason).toBe("entry_hash_mismatch");

    // Tampered signature
    const tamperedSig: AuditChainEntry[] = [entry1, { ...entry2, signature: "a".repeat(64) }];
    const badSig = verifyAuditChain(tamperedSig, secret);
    expect(badSig.valid).toBe(false);
    expect(badSig.reason).toBe("signature_mismatch");

    // Broken previousHash link
    const brokenLink: AuditChainEntry[] = [entry1, { ...entry2, previousHash: "b".repeat(64) }];
    const badLink = verifyAuditChain(brokenLink, secret);
    expect(badLink.valid).toBe(false);
    expect(badLink.reason).toBe("previous_hash_mismatch");
  });
});
