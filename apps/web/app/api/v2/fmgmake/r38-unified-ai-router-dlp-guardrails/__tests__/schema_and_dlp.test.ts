/**
 * R22-F10: Schema, Pure-TS FIPS 180-4 SHA-256 & DLP Guardrails Unit Tests
 * Part of #7 (R22-F10)
 */
import { describe, expect, test } from "vitest";
import {
  applyDlpGuardrails,
  isValidLuhn,
  scanAndSanitizeText,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_adapter";
import {
  DlpViolationError,
  OPENMLS_ALLOWED_CIPHERSUITES,
  R22_F10_CLOUDEVENT_TYPE,
  R22_F10_CONTRACT_ID,
  R22_F10_ENTITY_NAME,
  R22_F10_FEATURE_ID,
  RouterRequestSchema,
  canonicalJsonStringify,
  sha256Bytes,
  sha256Hex,
} from "../../../../../../../../ai/router/r38_unified_ai_router_dlp_guardrails_schema";

describe("R22-F10 FIPS 180-4 pure-TS SHA-256 and canonical JSON", () => {
  test("matches NIST FIPS 180-4 test vectors without relying on node:crypto", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    expect(sha256Bytes(new Uint8Array([97, 98, 99]))).toHaveLength(32);
  });

  test("canonicalJsonStringify produces deterministic key ordering", () => {
    const first = canonicalJsonStringify({ b: 2, a: { z: true, y: [3, 1] } });
    const second = canonicalJsonStringify({ a: { y: [3, 1], z: true }, b: 2 });
    expect(first).toBe(second);
    expect(sha256Hex(first)).toBe(sha256Hex(second));
  });

  test("exports required R22-F10 constants and OpenMLS allowlist", () => {
    expect(R22_F10_FEATURE_ID).toBe("R22-F10");
    expect(R22_F10_CONTRACT_ID).toBe("contracts.ai.router.openai.v1");
    expect(R22_F10_ENTITY_NAME).toBe("fmgmake_ai_routing_traces_f10");
    expect(R22_F10_CLOUDEVENT_TYPE).toBe("com.meridian.r22.r38_unified_ai_router_dlp_guardrails.v1");
    expect(OPENMLS_ALLOWED_CIPHERSUITES).toHaveLength(5);
  });
});

describe("R22-F10 RouterRequestSchema validation", () => {
  test("accepts prompt-only and messages-only payloads with defaults", () => {
    const promptResult = RouterRequestSchema.safeParse({ prompt: "Summarize quarterly churn." });
    expect(promptResult.success).toBe(true);
    if (promptResult.success) {
      expect(promptResult.data.routingProfile).toBe("balanced");
      expect(promptResult.data.dlpMode).toBe("redact");
      expect(promptResult.data.subjectId).toBe("system");
    }

    const messagesResult = RouterRequestSchema.safeParse({
      messages: [{ role: "user", content: "List top retention drivers." }],
      routingProfile: "lowest_cost",
      dlpMode: "block",
    });
    expect(messagesResult.success).toBe(true);
  });

  test("rejects payloads missing both prompt and messages", () => {
    const invalid = RouterRequestSchema.safeParse({ routingProfile: "balanced" });
    expect(invalid.success).toBe(false);
  });
});

describe("R22-F10 DLP guardrails (EMAIL, SSN, CREDIT_CARD, API_KEY, IPV4)", () => {
  test("validates Luhn checksums accurately for credit card PAN detection", () => {
    expect(isValidLuhn("4111-1111-1111-1111")).toBe(true);
    expect(isValidLuhn("4532 0151 1283 0366")).toBe(true);
    expect(isValidLuhn("4111-1111-1111-1112")).toBe(false);
    expect(isValidLuhn("1234567890")).toBe(false);
  });

  test("redacts all five sensitive entity categories and records exact counts", () => {
    const text = [
      "Contact alice.smith@example.com or backup bob@corp.io.",
      "SSN: 123-45-6789.",
      "Card: 4111-1111-1111-1111 and non-card 9999999999999999.",
      "Key: sk-liveSecretToken1234567890 and Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.",
      "Origin IP: 192.168.10.42.",
    ].join(" ");

    const result = scanAndSanitizeText(text);
    expect(result.findingsByKind.EMAIL).toBe(2);
    expect(result.findingsByKind.SSN).toBe(1);
    expect(result.findingsByKind.CREDIT_CARD).toBe(1);
    expect(result.findingsByKind.API_KEY).toBe(2);
    expect(result.findingsByKind.IPV4).toBe(1);
    expect(result.totalFindings).toBe(7);

    expect(result.sanitizedText).toContain("[REDACTED_EMAIL]");
    expect(result.sanitizedText).toContain("[REDACTED_SSN]");
    expect(result.sanitizedText).toContain("[REDACTED_CREDIT_CARD]");
    expect(result.sanitizedText).toContain("[REDACTED_API_KEY]");
    expect(result.sanitizedText).toContain("[REDACTED_IPV4]");
    expect(result.sanitizedText).not.toContain("alice.smith@example.com");
    expect(result.sanitizedText).not.toContain("123-45-6789");
    expect(result.sanitizedText).not.toContain("4111-1111-1111-1111");
    expect(result.sanitizedText).not.toContain("sk-liveSecretToken1234567890");
    expect(result.sanitizedText).not.toContain("192.168.10.42");
  });

  test("redacts prompt, context, and messages in redact mode", () => {
    const parsed = RouterRequestSchema.parse({
      prompt: "Email user@meridian.dev",
      context: "Server 10.0.0.15",
      messages: [{ role: "user", content: "SSN is 987-65-4321" }],
      dlpMode: "redact",
    });

    const dlp = applyDlpGuardrails(parsed);
    expect(dlp.report.mode).toBe("redact");
    expect(dlp.report.hasViolations).toBe(true);
    expect(dlp.report.totalFindings).toBe(3);
    expect(dlp.report.redactedCount).toBe(3);
    expect(dlp.sanitizedPrompt).toBe("Email [REDACTED_EMAIL]");
    expect(dlp.sanitizedContext).toBe("Server [REDACTED_IPV4]");
    expect(dlp.sanitizedMessages?.[0]?.content).toBe("SSN is [REDACTED_SSN]");
  });

  test("throws DlpViolationError (HTTP 422) in block mode without leaking raw PII", () => {
    const parsed = RouterRequestSchema.parse({
      prompt: "My AWS key is AKIAIOSFODNN7EXAMPLE",
      dlpMode: "block",
    });

    let caught: unknown;
    try {
      applyDlpGuardrails(parsed);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DlpViolationError);
    if (caught instanceof DlpViolationError) {
      expect(caught.httpStatus).toBe(422);
      expect(caught.report.mode).toBe("block");
      expect(caught.report.totalFindings).toBe(1);
      expect(caught.report.findingsByKind.API_KEY).toBe(1);
      expect(caught.message).not.toContain("AKIAIOSFODNN7EXAMPLE");
    }
  });

  test("passes clean requests in block mode with zero violations", () => {
    const parsed = RouterRequestSchema.parse({
      prompt: "Explain Pareto optimality in multi-objective routing.",
      dlpMode: "block",
    });
    const dlp = applyDlpGuardrails(parsed);
    expect(dlp.report.hasViolations).toBe(false);
    expect(dlp.report.totalFindings).toBe(0);
    expect(dlp.report.redactedCount).toBe(0);
  });
});
