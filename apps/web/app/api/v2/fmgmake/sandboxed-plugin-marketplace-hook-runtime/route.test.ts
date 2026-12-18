import { describe, expect, test } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  FEATURE_ID,
  SandboxedPluginRuntimeService,
  buildPluginSignaturePayload,
  computeFnv1aChecksum,
} from "../../../../../../../plugins/runtime/index";
import { handleDelete, handleGet, handlePost } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/sandboxed-plugin-marketplace-hook-runtime";

function authHeaders(tenantId: string, roles = "admin", actorId = "actor-1"): HeadersInit {
  return {
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": roles,
  };
}

describe("R22-F32 API route & handlers", () => {
  test("returns 401 when actor authentication headers are missing or invalid", async () => {
    const service = new SandboxedPluginRuntimeService();

    const getRes = handleGet(new Request(BASE_URL, { method: "GET" }), service);
    expect(getRes.status).toBe(401);

    const postRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_degraded_mode", degraded: true }),
      }),
      service
    );
    expect(postRes.status).toBe(401);

    const invalidRoleRes = handleDelete(
      new Request(`${BASE_URL}?pluginId=ext.demo`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "superuser"),
      }),
      service
    );
    expect(invalidRoleRes.status).toBe(401);
  });

  test("returns 403 on cross-tenant IDOR attempts via query, body, or foreign pluginId", async () => {
    const service = new SandboxedPluginRuntimeService();

    const installRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "admin", "actor-a"),
        body: JSON.stringify({
          action: "install",
          pluginId: "ext.alpha.secret",
          name: "Alpha Secret Hook",
          version: "1.0.0",
          publisher: "Alpha Corp",
          trustTier: "third_party",
          sourceBundle: "export const run = (p) => p;",
          capabilities: ["survey:read"],
          hooks: ["survey.before_render"],
        }),
      }),
      service
    );
    expect(installRes.status).toBe(201);

    const queryIdor = handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-alpha`, {
        method: "GET",
        headers: authHeaders("tenant-beta", "viewer", "actor-b"),
      }),
      service
    );
    expect(queryIdor.status).toBe(403);

    const bodyIdor = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-beta", "admin", "actor-b"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          tenantId: "tenant-alpha",
          degraded: true,
        }),
      }),
      service
    );
    expect(bodyIdor.status).toBe(403);

    const pluginIdorExec = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-beta", "admin", "actor-b"),
        body: JSON.stringify({
          action: "execute_hook",
          pluginId: "ext.alpha.secret",
          hookPoint: "survey.before_render",
          requiredCapability: "survey:read",
          payload: { surveyId: "s-1" },
        }),
      }),
      service
    );
    expect(pluginIdorExec.status).toBe(403);

    const pluginIdorDelete = handleDelete(
      new Request(`${BASE_URL}?pluginId=ext.alpha.secret`, {
        method: "DELETE",
        headers: authHeaders("tenant-beta", "admin", "actor-b"),
      }),
      service
    );
    expect(pluginIdorDelete.status).toBe(403);
  });

  test("returns 400 on schema validation errors, malformed JSON, and missing DELETE pluginId", async () => {
    const service = new SandboxedPluginRuntimeService();

    const badJson = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "admin"),
        body: "{not-valid-json",
      }),
      service
    );
    expect(badJson.status).toBe(400);

    const badSchema = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "admin"),
        body: JSON.stringify({
          action: "install",
          pluginId: "BAD ID WITH SPACES",
          version: "not-semver",
        }),
      }),
      service
    );
    expect(badSchema.status).toBe(400);

    const missingPluginId = handleDelete(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "admin"),
      }),
      service
    );
    expect(missingPluginId.status).toBe(400);
  });

  test("supports happy-path install, GET overview/telemetry, hook execution, and DELETE revoke", async () => {
    const service = new SandboxedPluginRuntimeService();
    const sourceBundle = "export const transform = (x) => x;";
    const expectedChecksum = computeFnv1aChecksum(
      buildPluginSignaturePayload({
        pluginId: "ext.webhook.enricher",
        version: "2.0.1",
        publisher: "Meridian Verified",
        sourceBundle,
      })
    );

    const installRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "operator", "op-1"),
        body: JSON.stringify({
          action: "install",
          pluginId: "ext.webhook.enricher",
          name: "Webhook Enricher",
          version: "2.0.1",
          publisher: "Meridian Verified",
          trustTier: "verified_marketplace",
          sourceBundle,
          expectedChecksum,
          capabilities: ["response:transform", "webhook:emit"],
          hooks: ["response.on_submit", "webhook.before_emit"],
        }),
      }),
      service
    );
    expect(installRes.status).toBe(201);
    const installedBody = (await installRes.json()) as {
      plugin: { pluginId: string; checksum: string };
      cloudEvent: { type: string };
    };
    expect(installedBody.plugin.pluginId).toBe("ext.webhook.enricher");
    expect(installedBody.plugin.checksum).toBe(expectedChecksum);
    expect(installedBody.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);

    const execRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-alpha", "operator", "op-1"),
        body: JSON.stringify({
          action: "execute_hook",
          pluginId: "ext.webhook.enricher",
          hookPoint: "webhook.before_emit",
          requiredCapability: "webhook:emit",
          payload: { submissionId: "sub-42" },
        }),
      }),
      service
    );
    expect(execRes.status).toBe(200);
    const execBody = (await execRes.json()) as {
      outcome: string;
      sandboxIsolated: boolean;
      outputPayload: Record<string, unknown>;
    };
    expect(execBody.outcome).toBe("executed");
    expect(execBody.sandboxIsolated).toBe(true);
    expect(execBody.outputPayload["submissionId"]).toBe("sub-42");

    const overviewRes = handleGet(
      new Request(BASE_URL, {
        method: "GET",
        headers: authHeaders("tenant-alpha", "viewer", "viewer-1"),
      }),
      service
    );
    expect(overviewRes.status).toBe(200);
    const overviewBody = (await overviewRes.json()) as {
      plugins: { pluginId: string }[];
      telemetry: { featureId: string; executionsTotal: number };
    };
    expect(overviewBody.plugins).toHaveLength(1);
    expect(overviewBody.telemetry.featureId).toBe(FEATURE_ID);
    expect(overviewBody.telemetry.executionsTotal).toBe(1);

    const deleteRes = handleDelete(
      new Request(`${BASE_URL}?pluginId=ext.webhook.enricher`, {
        method: "DELETE",
        headers: authHeaders("tenant-alpha", "admin", "admin-1"),
      }),
      service
    );
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as {
      plugin: { status: string };
    };
    expect(deleteBody.plugin.status).toBe("revoked");
  });

  test("executes [SES-2] degraded fallback drill blocking third-party hooks with safe no-op passthrough", async () => {
    const service = new SandboxedPluginRuntimeService();

    const installRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-gamma", "admin"),
        body: JSON.stringify({
          action: "install",
          pluginId: "ext.untrusted.panel",
          name: "Untrusted Panel",
          version: "0.9.0",
          publisher: "Community Author",
          trustTier: "third_party",
          sourceBundle: "export const panel = () => ({});",
          capabilities: ["ui:panel"],
          hooks: ["ui.panel_hydrate"],
        }),
      }),
      service
    );
    expect(installRes.status).toBe(201);

    const degradeRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-gamma", "admin"),
        body: JSON.stringify({
          action: "set_degraded_mode",
          degraded: true,
          reason: "SES-2 circuit breaker tripped",
        }),
      }),
      service
    );
    expect(degradeRes.status).toBe(200);

    const hookRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-gamma", "operator"),
        body: JSON.stringify({
          action: "execute_hook",
          pluginId: "ext.untrusted.panel",
          hookPoint: "ui.panel_hydrate",
          requiredCapability: "ui:panel",
          payload: { panelKey: "summary" },
        }),
      }),
      service
    );
    expect(hookRes.status).toBe(200);
    const hookBody = (await hookRes.json()) as {
      outcome: string;
      degradedMode: boolean;
      outputPayload: Record<string, unknown>;
    };
    expect(hookBody.outcome).toBe("degraded_passthrough");
    expect(hookBody.degradedMode).toBe(true);
    expect(hookBody.outputPayload).toEqual({ panelKey: "summary" });
  });

  test("exposes Next.js route.ts GET, POST, and DELETE delegations cleanly", async () => {
    const getRes = GET(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_degraded_mode", degraded: false }),
      })
    );
    expect(postRes.status).toBe(401);

    const delRes = DELETE(new Request(BASE_URL, { method: "DELETE" }));
    expect(delRes.status).toBe(401);
  });
});
