import { describe, expect, test } from "vitest";
import { OPENAPI_V1_CONTRACT_ID } from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_adapter";
import {
  CLOUDEVENT_TYPE,
  GATEWAY_AUTH_SLA_MS,
  STORAGE_MODEL,
} from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import type { RebacActorContext } from "../../../../../../../../sdk/v1/frozen_v1_0_openapi_grpc_typed_client_sdks_schema";
import { createFrozenSdkRouteRuntime } from "../handlers";

const ADMIN_ACTOR: RebacActorContext = {
  tenantId: "tenant-alpha",
  principalId: "admin-1",
  roles: ["sdk_admin"],
};

describe("R22-F16 fmgmake_api_key_grants_f16 lifecycle, <15ms SLA telemetry, and [SES-2] fallback", () => {
  test("manages scoped API key issuance, gateway validation, scope enforcement, and revocation", async () => {
    let currentTimeMs = Date.parse("2026-12-17T10:00:00.000Z");
    const runtime = createFrozenSdkRouteRuntime({
      clock: () => new Date(currentTimeMs),
      keyGenerator: () => "fmgk_v1_deterministic_test_key_0001",
    });

    const issued = await runtime.service.issueApiKeyGrant(ADMIN_ACTOR, {
      action: "issue_api_key_grant",
      tenantId: "tenant-alpha",
      principalId: "svc-pipeline",
      scopes: ["contracts:read", "sdk:generate"],
      ttlSeconds: 3600,
    });

    expect(issued.grant.storageModel).toBe(STORAGE_MODEL);
    expect(issued.grant.status).toBe("active");
    expect(issued.grant.scopes).toHaveLength(2);
    expect(issued.plaintextKey).toBe("fmgk_v1_deterministic_test_key_0001");

    const okValidation = await runtime.service.validateGatewayKey(ADMIN_ACTOR, {
      action: "validate_gateway_key",
      tenantId: "tenant-alpha",
      apiKey: issued.plaintextKey,
      requiredScope: "sdk:generate",
    });
    expect(okValidation.authorized).toBe(true);
    expect(okValidation.grantId).toBe(issued.grant.grantId);
    expect(okValidation.reason).toBeNull();
    expect(okValidation.telemetry.slaBudgetMs).toBe(GATEWAY_AUTH_SLA_MS);
    expect(okValidation.telemetry.withinSla).toBe(true);

    const missingScope = await runtime.service.validateGatewayKey(ADMIN_ACTOR, {
      action: "validate_gateway_key",
      tenantId: "tenant-alpha",
      apiKey: issued.plaintextKey,
      requiredScope: "grants:manage",
    });
    expect(missingScope.authorized).toBe(false);
    expect(missingScope.reason).toBe("missing_scope:grants:manage");

    const revoked = await runtime.service.revokeApiKeyGrant(ADMIN_ACTOR, {
      action: "revoke_api_key_grant",
      tenantId: "tenant-alpha",
      grantId: issued.grant.grantId,
      reason: "key_rotation",
    });
    expect(revoked.grant.status).toBe("revoked");
    expect(revoked.grant.revokedBy).toBe("admin-1");
    expect(revoked.grant.revokeReason).toBe("key_rotation");

    const afterRevoke = await runtime.service.validateGatewayKey(ADMIN_ACTOR, {
      action: "validate_gateway_key",
      tenantId: "tenant-alpha",
      apiKey: issued.plaintextKey,
      requiredScope: "contracts:read",
    });
    expect(afterRevoke.authorized).toBe(false);
    expect(afterRevoke.reason).toBe("grant_revoked");

    const events = runtime.eventPublisher.listEvents();
    expect(events).toHaveLength(5);
    expect(events[0]?.type).toBe(CLOUDEVENT_TYPE);
    expect(events[0]?.data.eventKind).toBe("api_key_grant.issued");
    expect(events[3]?.data.eventKind).toBe("api_key_grant.revoked");

    // Advance clock past TTL to verify expiry handling on a fresh key
    const secondRuntime = createFrozenSdkRouteRuntime({
      clock: () => new Date(currentTimeMs),
      keyGenerator: () => "fmgk_v1_expiring_test_key_0002",
    });
    const expiringGrant = await secondRuntime.service.issueApiKeyGrant(ADMIN_ACTOR, {
      action: "issue_api_key_grant",
      tenantId: "tenant-alpha",
      principalId: "svc-ephemeral",
      scopes: ["contracts:read"],
      ttlSeconds: 60,
    });
    currentTimeMs += 61_000;
    const expiredCheck = await secondRuntime.service.validateGatewayKey(ADMIN_ACTOR, {
      action: "validate_gateway_key",
      tenantId: "tenant-alpha",
      apiKey: expiringGrant.plaintextKey,
      requiredScope: "contracts:read",
    });
    expect(expiredCheck.authorized).toBe(false);
    expect(expiredCheck.reason).toBe("grant_expired");
  });

  test("records <15ms gateway SLA breach telemetry when latency exceeds budget", async () => {
    const ticks = [100, 108, 121];
    let tickIndex = 0;
    const runtime = createFrozenSdkRouteRuntime({
      nowMs: () => {
        const value = ticks[tickIndex] ?? 121;
        tickIndex += 1;
        return value;
      },
    });

    const validation = await runtime.service.validateGatewayKey(ADMIN_ACTOR, {
      action: "validate_gateway_key",
      tenantId: "tenant-alpha",
      apiKey: "fmgk_v1_nonexistent",
      requiredScope: "contracts:read",
    });

    expect(validation.authorized).toBe(false);
    expect(validation.telemetry.authLatencyMs).toBe(8);
    expect(validation.telemetry.validationLatencyMs).toBe(13);
    expect(validation.telemetry.totalLatencyMs).toBe(21);
    expect(validation.telemetry.slaBudgetMs).toBe(15);
    expect(validation.telemetry.withinSla).toBe(false);
  });

  test("[SES-2] falls back gracefully to canonical frozen manifests when SDK/registry backend is unavailable", async () => {
    const runtime = createFrozenSdkRouteRuntime();
    runtime.registry.setBackendAvailable(false);

    const overview = await runtime.service.getRegistryOverview(ADMIN_ACTOR, "tenant-alpha");
    expect(overview.degradedMode).toBe(true);
    expect(overview.fallbackReason).toContain("unavailable");
    expect(overview.manifests).toHaveLength(2);

    const sdkResult = await runtime.service.generateSdkDescriptor(ADMIN_ACTOR, {
      action: "generate_sdk_descriptor",
      tenantId: "tenant-alpha",
      contractId: OPENAPI_V1_CONTRACT_ID,
      language: "typescript",
    });
    expect(sdkResult.degradedMode).toBe(true);
    expect(sdkResult.descriptor.degradedMode).toBe(true);
    expect(sdkResult.descriptor.fallbackReason).toContain("unavailable");

    const events = runtime.eventPublisher.listEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.data.degradedMode).toBe(true);
  });
});
