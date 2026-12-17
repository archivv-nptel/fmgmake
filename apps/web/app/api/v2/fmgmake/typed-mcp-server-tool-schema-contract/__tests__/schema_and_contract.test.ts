import { describe, expect, test } from "vitest";
import {
  type McpToolJsonSchema,
  R22_F12_CLOUDEVENT_TYPE,
  R22_F12_CONTRACT_ID,
  R22_F12_CONTRACT_NAME,
  R22_F12_FEATURE_ID,
  R22_F12_POLICY_SLA_MS,
  R22_F12_STORAGE_MODEL,
  parseHitlTransitionPayload,
  parseInvokeRequestPayload,
  validateToolArguments,
} from "../../../../../../../../api/mcp/typed_mcp_server_tool_schema_contract_schema";

const SAMPLE_STRICT_SCHEMA: McpToolJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["formId", "channel", "rolloutPercent"],
  properties: {
    formId: {
      type: "string",
      minLength: 3,
      maxLength: 32,
    },
    channel: {
      type: "string",
      enum: ["canary", "staging", "production"],
    },
    rolloutPercent: {
      type: "integer",
      minimum: 1,
      maximum: 100,
    },
    dryRun: {
      type: "boolean",
    },
    tags: {
      type: "array",
      items: {
        type: "string",
        minLength: 2,
      },
    },
    metadata: {
      type: "object",
      additionalProperties: false,
      required: ["owner"],
      properties: {
        owner: { type: "string", minLength: 2 },
        priority: { type: "number", minimum: 0, maximum: 10 },
      },
    },
  },
};

describe("R22-F12 contract constants and strict JSON-Schema validation", () => {
  test("exports canonical OWN-20 contract, CloudEvent, storage model, and SLA metadata", () => {
    expect(R22_F12_FEATURE_ID).toBe("R22-F12");
    expect(R22_F12_CONTRACT_ID).toBe("OWN-20");
    expect(R22_F12_CONTRACT_NAME).toBe("contracts.mcp.gateway.v1");
    expect(R22_F12_CLOUDEVENT_TYPE).toBe("com.meridian.r22.typed_mcp_server_tool_schema_contract.v1");
    expect(R22_F12_STORAGE_MODEL).toBe("fmgmake_mcp_tool_invocations_f12");
    expect(R22_F12_POLICY_SLA_MS).toBe(8);
  });

  test("accepts valid strictly-typed arguments including nested objects and arrays", () => {
    const result = validateToolArguments(SAMPLE_STRICT_SCHEMA, {
      formId: "frm_101",
      channel: "production",
      rolloutPercent: 50,
      dryRun: false,
      tags: ["release", "v2"],
      metadata: {
        owner: "r22",
        priority: 7.5,
      },
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("rejects missing required keys, unknown additionalProperties, and type mismatches", () => {
    const result = validateToolArguments(SAMPLE_STRICT_SCHEMA, {
      formId: "frm_101",
      rolloutPercent: 12.5,
      unexpectedKey: true,
    });

    expect(result.valid).toBe(false);
    const codes = result.errors.map((err) => err.code);
    expect(codes).toContain("MISSING_REQUIRED");
    expect(codes).toContain("INVALID_TYPE");
    expect(codes).toContain("ADDITIONAL_PROPERTY");
  });

  test("enforces enum constraints, min/max bounds, and string minLength/maxLength", () => {
    const result = validateToolArguments(SAMPLE_STRICT_SCHEMA, {
      formId: "ab",
      channel: "invalid-channel",
      rolloutPercent: 150,
      tags: ["ok", "x"],
      metadata: {
        owner: "r22",
        priority: -1,
        extraNested: "nope",
      },
    });

    expect(result.valid).toBe(false);
    const codes = result.errors.map((err) => err.code);
    expect(codes).toContain("BELOW_MIN_LENGTH");
    expect(codes).toContain("ENUM_MISMATCH");
    expect(codes).toContain("ABOVE_MAXIMUM");
    expect(codes).toContain("BELOW_MINIMUM");
    expect(codes).toContain("ADDITIONAL_PROPERTY");
  });

  test("rejects non-object root argument payloads", () => {
    const result = validateToolArguments(SAMPLE_STRICT_SCHEMA, ["not", "an", "object"]);
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.code).toBe("INVALID_TYPE");
  });

  test("validates invoke and HITL transition request payloads", () => {
    const validInvoke = parseInvokeRequestPayload(
      {
        toolName: "forms.read_schema",
        arguments: { formId: "frm_001" },
        fallbackMode: "queue_approval",
      },
      "tenant-alpha"
    );
    expect(validInvoke.ok).toBe(true);
    if (validInvoke.ok) {
      expect(validInvoke.data.tenantId).toBe("tenant-alpha");
      expect(validInvoke.data.fallbackMode).toBe("queue_approval");
    }

    const badInvoke = parseInvokeRequestPayload({
      tenantId: "tenant-alpha",
      toolName: "forms.read_schema",
      arguments: { formId: "frm_001" },
      fallbackMode: "invalid_mode",
    });
    expect(badInvoke.ok).toBe(false);

    const validHitl = parseHitlTransitionPayload({
      invocationId: "inv_123",
      decision: "approved",
      autoExecute: true,
      reason: "Reviewed by security lead.",
    });
    expect(validHitl.ok).toBe(true);

    const badHitl = parseHitlTransitionPayload({
      invocationId: "",
      decision: "approved",
    });
    expect(badHitl.ok).toBe(false);
  });
});
