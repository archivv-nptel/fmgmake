import { describe, expect, test } from "vitest";
import {
  GRPC_V1_CONTRACT_ID,
  OPENAPI_V1_CONTRACT_ID,
  createCanonicalFrozenManifests,
} from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";
import {
  API_TIER,
  CLOUDEVENT_TYPE,
  CONTRACT_NAMESPACE,
  CONTRACT_TIER,
  FEATURE_ID,
  FROZEN_CONTRACT_VERSION,
  GATEWAY_AUTH_SLA_MS,
  STORAGE_MODEL,
  buildSdkPackageName,
  computeSha256Hex,
  parseActionRequest,
  verifyManifestDigest,
} from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import type { RebacActorContext } from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import { createFrozenSdkRouteRuntime } from "../handlers";

const TENANT_ACTOR: RebacActorContext = {
  tenantId: "tenant-alpha",
  principalId: "user-architect",
  roles: ["admin"],
};

describe("R22-F16 frozen v1.0 contract schema, SHA-256 immutability, and SDK descriptors", () => {
  test("exposes canonical R22-F16 contract, storage model, SLA, and CloudEvent constants", () => {
    expect(FEATURE_ID).toBe("R22-F16");
    expect(CONTRACT_NAMESPACE).toBe("internal.core.v1");
    expect(CONTRACT_TIER).toBe("Core-Unique");
    expect(API_TIER).toBe("L1");
    expect(STORAGE_MODEL).toBe("fmgmake_api_key_grants_f16");
    expect(CLOUDEVENT_TYPE).toBe("com.meridian.r22.frozen_v1_0_openapi_grpc_typed_client_sdks.v1");
    expect(FROZEN_CONTRACT_VERSION).toBe("1.0.0");
    expect(GATEWAY_AUTH_SLA_MS).toBe(15);
  });

  test("verifies SHA-256 immutability lock on canonical OpenAPI and gRPC v1.0 manifests", () => {
    const manifests = createCanonicalFrozenManifests();
    expect(manifests).toHaveLength(2);

    for (const manifest of manifests) {
      expect(manifest.immutable).toBe(true);
      expect(manifest.version).toBe("1.0.0");
      expect(manifest.namespace).toBe("internal.core.v1");
      const verified = verifyManifestDigest(manifest);
      expect(verified.valid).toBe(true);
      expect(verified.computedSha256).toBe(manifest.sha256Digest);

      const tampered = {
        ...manifest,
        schemaPayload: `${manifest.schemaPayload}\n// mutated`,
      };
      const tamperedCheck = verifyManifestDigest(tampered);
      expect(tamperedCheck.valid).toBe(false);
    }
  });

  test("generates deterministic schema-first SDK descriptors for TypeScript, Python, and Go", async () => {
    const runtime = createFrozenSdkRouteRuntime({
      clock: () => new Date("2026-12-17T12:00:00.000Z"),
    });

    const tsResult = await runtime.service.generateSdkDescriptor(TENANT_ACTOR, {
      action: "generate_sdk_descriptor",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
      language: "typescript",
    });
    const pyResult = await runtime.service.generateSdkDescriptor(TENANT_ACTOR, {
      action: "generate_sdk_descriptor",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
      language: "python",
    });
    const goResult = await runtime.service.generateSdkDescriptor(TENANT_ACTOR, {
      action: "generate_sdk_descriptor",
      tenantId: "tenant-alpha",
      contractId: GRPC_V1_CONTRACT_ID,
      language: "go",
    });

    expect(tsResult.degradedMode).toBe(false);
    expect(tsResult.descriptor.packageName).toBe(buildSdkPackageName("typescript"));
    expect(tsResult.descriptor.entryPoint).toBe("dist/index.d.ts");

    expect(pyResult.descriptor.packageName).toBe(buildSdkPackageName("python"));
    expect(pyResult.descriptor.entryPoint).toBe("meridian_internal_core_v1_sdk/__init__.py");

    expect(goResult.descriptor.packageName).toBe(buildSdkPackageName("go"));
    expect(goResult.descriptor.entryPoint).toBe("client.go");

    const emittedEvents = runtime.eventPublisher.listEvents();
    expect(emittedEvents).toHaveLength(3);
    for (const evt of emittedEvents) {
      expect(evt.type).toBe(CLOUDEVENT_TYPE);
      expect(evt.data.eventKind).toBe("sdk.descriptor_generated");
      expect(evt.data.degradedMode).toBe(false);
    }
  });

  test("verifies contract via service and emits CloudEvent on match and mismatch", async () => {
    const runtime = createFrozenSdkRouteRuntime();
    const matchRes = await runtime.service.verifyContract(TENANT_ACTOR, {
      action: "verify_contract",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
    });
    expect(matchRes.verification.valid).toBe(true);

    const mismatchRes = await runtime.service.verifyContract(TENANT_ACTOR, {
      action: "verify_contract",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
      expectedSha256: computeSha256Hex("wrong-digest"),
    });
    expect(mismatchRes.verification.valid).toBe(false);

    const events = runtime.eventPublisher.listEvents();
    expect(events).toHaveLength(2);
    expect(events[0]?.data.eventKind).toBe("contract.verified");
    expect(events[1]?.data.eventKind).toBe("contract.integrity_mismatch");
  });

  test("validates action payloads strictly with zero unsafe casts", () => {
    const invalidRoot = parseActionRequest("not-an-object");
    expect(invalidRoot.ok).toBe(false);

    const invalidLang = parseActionRequest({
      action: "generate_sdk_descriptor",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
      language: "rust",
    });
    expect(invalidLang.ok).toBe(false);

    const invalidScope = parseActionRequest({
      action: "issue_api_key_grant",
      tenantId: "tenant-alpha",
      principalId: "svc-ci",
      scopes: ["root:wildcard"],
    });
    expect(invalidScope.ok).toBe(false);

    const validGrant = parseActionRequest({
      action: "issue_api_key_grant",
      tenantId: "tenant-alpha",
      principalId: "svc-ci",
      scopes: ["contracts:read", "sdk:generate", "contracts:read"],
      ttlSeconds: 3600,
    });
    expect(validGrant.ok).toBe(true);
    if (validGrant.ok && validGrant.value.action === "issue_api_key_grant") {
      expect(validGrant.value.scopes).toHaveLength(2);
      expect(validGrant.value.ttlSeconds).toBe(3600);
    }
  });
});
