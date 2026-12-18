import { describe, expect, test } from "vitest";
import {
  R22_F33_CLOUDEVENT_TYPE,
  R22_F33_FEATURE_ID,
  createI18nComplianceService,
} from "../../../../../../../ux/i18n/index";
import { createHandlers } from "./handlers";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "https://meridian.local/api/v2/fmgmake/full-i18n-rtl-regional-compliance-pack";

function authHeaders(tenantId = "tenant-01", actorId = "actor-01"): Headers {
  return new Headers({
    "content-type": "application/json",
    "x-actor-id": actorId,
    "x-tenant-id": tenantId,
    "x-actor-roles": "i18n:admin,compliance:operator",
  });
}

describe("R22-F33 API Route Handlers", () => {
  test("returns 401 when authentication headers are missing", async () => {
    const handlers = createHandlers(createI18nComplianceService());

    const getRes = await handlers.handleGet(new Request(BASE_URL, { method: "GET" }));
    expect(getRes.status).toBe(401);

    const postRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve", locale: "en-US", region: "EU" }),
      })
    );
    expect(postRes.status).toBe(401);

    const deleteRes = await handlers.handleDelete(
      new Request(`${BASE_URL}?locale=ar-SA`, { method: "DELETE" })
    );
    expect(deleteRes.status).toBe(401);
  });

  test("blocks cross-tenant IDOR with 403 across GET, POST, and DELETE", async () => {
    const handlers = createHandlers(createI18nComplianceService());

    const getRes = await handlers.handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-victim`, {
        method: "GET",
        headers: authHeaders("tenant-attacker"),
      })
    );
    expect(getRes.status).toBe(403);

    const postRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-attacker"),
        body: JSON.stringify({
          action: "upsert_bundle",
          tenantId: "tenant-victim",
          locale: "ar-SA",
          messages: { "app.welcome": "Injected" },
        }),
      })
    );
    expect(postRes.status).toBe(403);

    const deleteRes = await handlers.handleDelete(
      new Request(`${BASE_URL}?locale=ar-SA&tenantId=tenant-victim`, {
        method: "DELETE",
        headers: authHeaders("tenant-attacker"),
      })
    );
    expect(deleteRes.status).toBe(403);
  });

  test("returns 400 on invalid POST payloads and missing DELETE locale param", async () => {
    const handlers = createHandlers(createI18nComplianceService());

    const invalidPostRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ action: "unknown_action", locale: "x" }),
      })
    );
    expect(invalidPostRes.status).toBe(400);

    const malformedJsonRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders(),
        body: "{not-valid-json",
      })
    );
    expect(malformedJsonRes.status).toBe(400);

    const missingLocaleDeleteRes = await handlers.handleDelete(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: authHeaders(),
      })
    );
    expect(missingLocaleDeleteRes.status).toBe(400);
  });

  test("upserts override bundles and resolves RTL direction with regional compliance rules", async () => {
    const handlers = createHandlers(createI18nComplianceService());

    const upsertRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-rtl"),
        body: JSON.stringify({
          action: "upsert_bundle",
          locale: "ur-PK",
          messages: {
            "app.welcome": "خوش آمدید {name}!",
          },
        }),
      })
    );
    expect(upsertRes.status).toBe(201);
    const upsertBody = (await upsertRes.json()) as {
      bundle: { direction: string; checksum: string };
      event: { type: string };
    };
    expect(upsertBody.bundle.direction).toBe("rtl");
    expect(upsertBody.bundle.checksum).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(upsertBody.event.type).toBe(R22_F33_CLOUDEVENT_TYPE);

    const resolveRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-rtl"),
        body: JSON.stringify({
          action: "resolve",
          locale: "ur-PK",
          region: "IN",
          keys: ["app.welcome", "consent.accept"],
          params: { name: "Amina" },
        }),
      })
    );
    expect(resolveRes.status).toBe(200);
    const resolvedBody = (await resolveRes.json()) as {
      featureId: string;
      direction: string;
      compliance: { framework: string; dataLocalizationRequired: boolean };
      messages: Record<string, string>;
    };
    expect(resolvedBody.featureId).toBe(R22_F33_FEATURE_ID);
    expect(resolvedBody.direction).toBe("rtl");
    expect(resolvedBody.compliance.framework).toBe("DPDP");
    expect(resolvedBody.compliance.dataLocalizationRequired).toBe(true);
    expect(resolvedBody.messages["app.welcome"]).toBe("خوش آمدید Amina!");
    expect(resolvedBody.messages["consent.accept"]).toBe("Accept");

    const listRes = await handlers.handleGet(
      new Request(`${BASE_URL}?region=IN`, {
        method: "GET",
        headers: authHeaders("tenant-rtl"),
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      bundles: readonly unknown[];
      compliance: { framework: string };
    };
    expect(listBody.bundles).toHaveLength(1);
    expect(listBody.compliance.framework).toBe("DPDP");
  });

  test("runs SES-2 degraded fallback drill and recovers cleanly", async () => {
    const handlers = createHandlers(createI18nComplianceService());

    const enableRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "toggle_degraded",
          enabled: true,
          reason: "Chaos drill: regional bundle store unavailable",
        }),
      })
    );
    expect(enableRes.status).toBe(200);

    const resolveRes = await handlers.handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-drill"),
        body: JSON.stringify({
          action: "resolve",
          locale: "ar-SA",
          region: "US-CA",
          keys: ["app.welcome"],
          params: { name: "Nadia" },
        }),
      })
    );
    expect(resolveRes.status).toBe(200);
    const body = (await resolveRes.json()) as {
      degraded: boolean;
      effectiveLocale: string;
      direction: string;
      compliance: {
        strictDegradedEnforced: boolean;
        requiresExplicitOptIn: boolean;
        allowNonEssentialCookiesByDefault: boolean;
      };
      messages: Record<string, string>;
    };
    expect(body.degraded).toBe(true);
    expect(body.effectiveLocale).toBe("en-US");
    expect(body.direction).toBe("ltr");
    expect(body.compliance.strictDegradedEnforced).toBe(true);
    expect(body.compliance.requiresExplicitOptIn).toBe(true);
    expect(body.compliance.allowNonEssentialCookiesByDefault).toBe(false);
    expect(body.messages["app.welcome"]).toBe("Welcome, Nadia!");
  });

  test("supports DELETE lifecycle and delegates cleanly through route.ts GET, POST, DELETE", async () => {
    const postRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: authHeaders("tenant-route-e2e"),
        body: JSON.stringify({
          action: "upsert_bundle",
          locale: "fr-FR",
          messages: { "app.welcome": "Bonjour {name} !" },
        }),
      })
    );
    expect(postRes.status).toBe(201);

    const getRes = await GET(
      new Request(`${BASE_URL}?region=FR`, {
        method: "GET",
        headers: authHeaders("tenant-route-e2e"),
      })
    );
    expect(getRes.status).toBe(200);

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?locale=fr-FR`, {
        method: "DELETE",
        headers: authHeaders("tenant-route-e2e"),
      })
    );
    expect(deleteRes.status).toBe(200);

    const deleteMissingRes = await DELETE(
      new Request(`${BASE_URL}?locale=fr-FR`, {
        method: "DELETE",
        headers: authHeaders("tenant-route-e2e"),
      })
    );
    expect(deleteMissingRes.status).toBe(404);
  });
});
