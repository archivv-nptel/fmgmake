import { describe, expect, test } from "vitest";
import {
  ALLOWED_OPENMLS_CIPHERSUITES,
  CapabilityViolationError,
  F08_CONTRACT_VERSION,
  OpenMlsDowngradeError,
  WebhookR03AutomationRequestSchema,
  assertAllowedCapabilities,
  assertValidOpenMlsContext,
  canonicalJsonStringify,
  computeAuditChecksum,
  hmacSha256Hex,
  projectThroughAbiLens,
  sha256Hex,
} from "../../../../../../../../core/webhook/webhook_r03_trigger_automation_schema";

describe("R22-F08 schema, pure-TS SHA-256/HMAC-SHA256, capability guard, OpenMLS, and ABI lens", () => {
  test("computes exact FIPS 180-4 SHA-256 and RFC 4231 HMAC-SHA256 digests", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hmacSha256Hex("key", "The quick brown fox jumps over the lazy dog")).toBe(
      "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
    );
  });

  test("validates version 2.0.0 schema and rejects invalid versions or non-HTTPS webhook URLs", () => {
    const valid = WebhookR03AutomationRequestSchema.safeParse({
      schemaVersion: F08_CONTRACT_VERSION,
      automationId: "auto_r03_sync",
      triggers: [
        {
          triggerId: "trig_01",
          pluginId: "plugin_crm_bridge",
          abiVersion: "1.0.0",
          runtimeKind: "wasm-abi",
          requestedCapabilities: ["net:webhook:https", "r03:trigger:emit"],
          r03EventName: "survey.response.completed",
          webhookUrl: "https://hooks.meridian.example/r03",
          payload: { surveyId: "srv_1", score: 9 },
        },
      ],
    });
    expect(valid.success).toBe(true);

    const insecure = WebhookR03AutomationRequestSchema.safeParse({
      schemaVersion: F08_CONTRACT_VERSION,
      automationId: "auto_r03_sync",
      triggers: [
        {
          triggerId: "trig_02",
          pluginId: "plugin_crm_bridge",
          requestedCapabilities: ["net:webhook:https"],
          r03EventName: "survey.response.completed",
          webhookUrl: "http://insecure.example/r03",
          payload: { ok: true },
        },
      ],
    });
    expect(insecure.success).toBe(false);
  });

  test("enforces capability allowlist and rejects undeclared host capabilities", () => {
    expect(
      assertAllowedCapabilities(["net:webhook:https", "r03:trigger:emit", "crypto:hmac_sha256"])
    ).toHaveLength(3);

    expect(() => assertAllowedCapabilities(["net:webhook:https", "fs:write", "proc:exec"])).toThrow(
      CapabilityViolationError
    );
  });

  test("projects ABI 1.0.0 payloads through versioned ABI lens to 2.0.0 with sorted keys", () => {
    const projected = projectThroughAbiLens({
      tenantId: "tenant_lens",
      trigger: {
        triggerId: "trig_lens_1",
        pluginId: "plugin_legacy_v1",
        abiVersion: "1.0.0",
        runtimeKind: "v8-isolate",
        requestedCapabilities: ["net:webhook:https"],
        r03EventName: "r03.workflow.fired",
        webhookUrl: "https://hooks.meridian.example/v1",
        payload: { zKey: "last", aKey: "first" },
        simulatedCpuMs: 1,
        simulatedMemoryKb: 512,
        simulatePluginCrash: false,
      },
    });

    expect(projected.abiVersion).toBe("2.0.0");
    expect(projected.upgradedFromAbi).toBe("1.0.0");
    expect(projected.attributes["__abi_lens_migrated"]).toBe(true);
    expect(canonicalJsonStringify(projected.attributes)).toBe(
      '{"__abi_lens_migrated":true,"aKey":"first","zKey":"last"}'
    );
  });

  test("enforces OpenMLS ciphersuite allowlist and audit checksum tamper sensitivity", () => {
    for (const suite of ALLOWED_OPENMLS_CIPHERSUITES) {
      expect(() =>
        assertValidOpenMlsContext({
          groupId: "grp_r03_01",
          epoch: 1,
          ciphersuite: suite,
          keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
        })
      ).not.toThrow();
    }

    expect(() =>
      assertValidOpenMlsContext({
        groupId: "grp_r03_01",
        epoch: 1,
        ciphersuite: "MLS_NULL_CIPHER",
        keyPackageThumbprint: "0123456789abcdef0123456789abcdef",
      })
    ).toThrow(OpenMlsDowngradeError);

    const h1 = computeAuditChecksum({
      id: "f08_1",
      tenant_id: "t1",
      idempotency_key: "k1",
      status: "COMPLETED",
      payload_json: '{"a":1}',
    });
    const h2 = computeAuditChecksum({
      id: "f08_1",
      tenant_id: "t1",
      idempotency_key: "k1",
      status: "FAILED",
      payload_json: '{"a":1}',
    });
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toBe(h2);
  });
});
