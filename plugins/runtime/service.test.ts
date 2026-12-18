import { describe, expect, it } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  FEATURE_ID,
  RuntimeServiceError,
  STORAGE_MODEL,
  SandboxedPluginRuntimeService,
  buildPluginSignaturePayload,
  computeFnv1aChecksum,
} from "./index";
import type { ActorContext, PluginInstallInput } from "./index";

const tenantAAdmin: ActorContext = {
  actorId: "actor-a-1",
  tenantId: "tenant-alpha",
  roles: ["admin"],
};

const tenantAViewer: ActorContext = {
  actorId: "actor-a-viewer",
  tenantId: "tenant-alpha",
  roles: ["viewer"],
};

const tenantBAdmin: ActorContext = {
  actorId: "actor-b-1",
  tenantId: "tenant-beta",
  roles: ["admin"],
};

function createSampleManifest(overrides: Partial<PluginInstallInput> = {}): PluginInstallInput {
  return {
    pluginId: "ext.response.normalizer",
    name: "Response Normalizer",
    version: "1.2.0",
    publisher: "Acme Marketplace",
    trustTier: "third_party",
    sourceBundle: "export function onSubmit(ctx) { return ctx.payload; }",
    capabilities: ["survey:read", "response:transform"],
    hooks: ["response.on_submit", "response.post_transform"],
    budget: { maxCpuMs: 100, maxMemoryMb: 64, timeoutMs: 300 },
    ...overrides,
  };
}

describe("SandboxedPluginRuntimeService (R22-F32)", () => {
  it("computes deterministic FNV-1a checksums and rejects tampered manifests", () => {
    const service = new SandboxedPluginRuntimeService();
    const manifest = createSampleManifest();
    const expected = computeFnv1aChecksum(buildPluginSignaturePayload(manifest));

    expect(expected).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(computeFnv1aChecksum(buildPluginSignaturePayload(manifest))).toBe(expected);

    const installed = service.installPlugin(tenantAAdmin, {
      ...manifest,
      expectedChecksum: expected,
    });
    expect(installed.plugin.checksum).toBe(expected);
    expect(installed.plugin.signatureVerified).toBe(true);
    expect(installed.plugin.storageModel).toBe(STORAGE_MODEL);
    expect(installed.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);

    expect(() =>
      service.installPlugin(tenantAAdmin, {
        ...manifest,
        pluginId: "ext.tampered.plugin",
        expectedChecksum: "fnv1a-00000000",
      })
    ).toThrowError(RuntimeServiceError);
  });

  it("enforces sandbox static scanning, install/disable/revoke lifecycle, and sorted listing", () => {
    const service = new SandboxedPluginRuntimeService();

    expect(() =>
      service.installPlugin(
        tenantAAdmin,
        createSampleManifest({
          pluginId: "ext.malicious",
          sourceBundle: "const secret = process.env.API_KEY;",
        })
      )
    ).toThrowError(/SANDBOX_VIOLATION|forbidden sandbox escape/i);

    service.installPlugin(tenantAAdmin, createSampleManifest({ pluginId: "ext.zeta" }));
    service.installPlugin(tenantAAdmin, createSampleManifest({ pluginId: "ext.alpha" }));

    const listed = service.listPlugins(tenantAViewer);
    expect(listed.map((p) => p.pluginId)).toEqual(["ext.alpha", "ext.zeta"]);

    const disabled = service.setPluginEnabled(tenantAAdmin, "ext.alpha", false);
    expect(disabled.plugin.status).toBe("disabled");

    const revoked = service.revokePlugin(tenantAAdmin, "ext.alpha");
    expect(revoked.plugin.status).toBe("revoked");
    expect(revoked.plugin.revokedBy).toBe(tenantAAdmin.actorId);

    const overview = service.getOverview(tenantAViewer);
    expect(overview.telemetry.featureId).toBe(FEATURE_ID);
    expect(overview.telemetry.totalInstalled).toBe(2);
    expect(overview.telemetry.enabledCount).toBe(1);
    expect(overview.telemetry.revokedCount).toBe(1);
  });

  it("enforces explicit capability grants during hook execution", () => {
    const service = new SandboxedPluginRuntimeService();
    service.installPlugin(tenantAAdmin, createSampleManifest());

    const inputPayload = { answer: "yes", score: 5 };
    const allowed = service.executeHook(tenantAAdmin, {
      pluginId: "ext.response.normalizer",
      hookPoint: "response.on_submit",
      requiredCapability: "response:transform",
      payload: inputPayload,
    });
    expect(allowed.outcome).toBe("executed");
    expect(allowed.sandboxIsolated).toBe(true);
    expect(allowed.outputPayload["_sandbox"]).toBeDefined();
    expect(inputPayload).toEqual({ answer: "yes", score: 5 });

    const blocked = service.executeHook(tenantAAdmin, {
      pluginId: "ext.response.normalizer",
      hookPoint: "response.on_submit",
      requiredCapability: "webhook:emit",
      payload: inputPayload,
    });
    expect(blocked.outcome).toBe("blocked_capability");
    expect(blocked.outputPayload).toEqual(inputPayload);

    const overview = service.getOverview(tenantAAdmin);
    expect(overview.telemetry.capabilityViolationCount).toBe(1);
  });

  it("enforces CPU, memory, and timeout budgets during hook execution", () => {
    const service = new SandboxedPluginRuntimeService();
    service.installPlugin(
      tenantAAdmin,
      createSampleManifest({
        budget: { maxCpuMs: 50, maxMemoryMb: 32, timeoutMs: 200 },
      })
    );

    const result = service.executeHook(tenantAAdmin, {
      pluginId: "ext.response.normalizer",
      hookPoint: "response.on_submit",
      requiredCapability: "response:transform",
      payload: { responseId: "r-1" },
      simulatedCpuMs: 120,
      simulatedMemoryMb: 64,
      simulatedDurationMs: 450,
    });

    expect(result.outcome).toBe("blocked_budget");
    expect(result.reason).toContain("CPU 120ms exceeded budget 50ms");
    expect(result.reason).toContain("Memory 64MB exceeded budget 32MB");
    expect(result.reason).toContain("Duration 450ms exceeded timeout 200ms");
    expect(result.outputPayload).toEqual({ responseId: "r-1" });

    const overview = service.getOverview(tenantAAdmin);
    expect(overview.telemetry.budgetViolationCount).toBe(1);
  });

  it("activates [SES-2] degraded mode to bypass untrusted third-party hooks with safe passthrough while keeping first-party hooks active", () => {
    const service = new SandboxedPluginRuntimeService();
    service.installPlugin(
      tenantAAdmin,
      createSampleManifest({
        pluginId: "ext.thirdparty.hook",
        trustTier: "third_party",
      })
    );
    service.installPlugin(
      tenantAAdmin,
      createSampleManifest({
        pluginId: "ext.firstparty.core",
        trustTier: "first_party",
      })
    );

    const degradedState = service.setDegradedMode(tenantAAdmin, {
      degraded: true,
      reason: "Incident drill SES-2",
    });
    expect(degradedState.degradedMode).toBe(true);

    const thirdPartyResult = service.executeHook(tenantAAdmin, {
      pluginId: "ext.thirdparty.hook",
      hookPoint: "response.on_submit",
      requiredCapability: "response:transform",
      payload: { intact: true },
    });
    expect(thirdPartyResult.outcome).toBe("degraded_passthrough");
    expect(thirdPartyResult.degradedMode).toBe(true);
    expect(thirdPartyResult.outputPayload).toEqual({ intact: true });
    expect(thirdPartyResult.metrics.cpuMs).toBe(0);

    const firstPartyResult = service.executeHook(tenantAAdmin, {
      pluginId: "ext.firstparty.core",
      hookPoint: "response.on_submit",
      requiredCapability: "response:transform",
      payload: { intact: true },
    });
    expect(firstPartyResult.outcome).toBe("executed");
    expect(firstPartyResult.outputPayload["_sandbox"]).toBeDefined();

    const overview = service.getOverview(tenantAAdmin);
    expect(overview.telemetry.degradedMode).toBe(true);
    expect(overview.telemetry.degradedPassthroughCount).toBe(1);
  });

  it("enforces [SES-1] ReBAC role checks and cross-tenant IDOR isolation", () => {
    const service = new SandboxedPluginRuntimeService();
    service.installPlugin(tenantAAdmin, createSampleManifest({ pluginId: "ext.tenant-a.only" }));

    expect(() => service.installPlugin(tenantAViewer, createSampleManifest())).toThrowError(
      RuntimeServiceError
    );

    try {
      service.executeHook(tenantBAdmin, {
        pluginId: "ext.tenant-a.only",
        hookPoint: "response.on_submit",
        requiredCapability: "response:transform",
        payload: {},
      });
      expect.unreachable("Expected cross-tenant hook execution to fail");
    } catch (err) {
      expect(err).toBeInstanceOf(RuntimeServiceError);
      if (err instanceof RuntimeServiceError) {
        expect(err.statusCode).toBe(403);
        expect(err.code).toBe("CROSS_TENANT_FORBIDDEN");
      }
    }

    try {
      service.revokePlugin(tenantBAdmin, "ext.tenant-a.only");
      expect.unreachable("Expected cross-tenant revoke to fail");
    } catch (err) {
      expect(err).toBeInstanceOf(RuntimeServiceError);
      if (err instanceof RuntimeServiceError) {
        expect(err.statusCode).toBe(403);
        expect(err.code).toBe("CROSS_TENANT_FORBIDDEN");
      }
    }
  });
});
