import { describe, expect, test } from "vitest";
import { z } from "zod";
import { DELETE, GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/adaptive-conversational-form-mode";

const sessionEnvelopeSchema = z.object({
  data: z.object({
    sessionId: z.string(),
    fsmState: z.string(),
    activeSlotKey: z.string().nullable(),
    telemetry: z.object({
      completionPercentage: z.number(),
      validParseRate: z.number(),
    }),
  }),
});

const turnEnvelopeSchema = z.object({
  data: z.object({
    fallbackTriggered: z.boolean(),
    session: z.object({
      sessionId: z.string(),
      fsmState: z.string(),
    }),
  }),
});

const exportEnvelopeSchema = z.object({
  data: z.object({
    contractVersion: z.string(),
    completionPercentage: z.number(),
    validParseRate: z.number(),
    values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  }),
});

function makeHeaders(tenantId: string, actorId: string, roles: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": actorId,
    "x-actor-roles": roles,
  };
}

describe("Adaptive Conversational Form Mode API route (R22-F45)", () => {
  test("creates a session via POST and retrieves it via GET", async () => {
    const headers = makeHeaders("tenant_route_1", "user_owner", "owner");
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "create_session",
          formId: "route_form_1",
          slots: [
            {
              key: "email",
              label: "Email",
              prompt: "Your email?",
              type: "email",
              required: true,
            },
          ],
        }),
      })
    );

    expect(createRes.status).toBe(201);
    const created = sessionEnvelopeSchema.parse(await createRes.json());
    expect(created.data.sessionId).toMatch(/^cfs_/);
    expect(created.data.fsmState).toBe("collecting");

    const getRes = await GET(
      new Request(`${BASE_URL}?sessionId=${created.data.sessionId}`, {
        method: "GET",
        headers,
      })
    );
    expect(getRes.status).toBe(200);
    const fetched = sessionEnvelopeSchema.parse(await getRes.json());
    expect(fetched.data.sessionId).toBe(created.data.sessionId);
  });

  test("enforces 2-turn clarification cap and resolves via structured widget", async () => {
    const headers = makeHeaders("tenant_route_2", "user_owner", "owner");
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "create_session",
          formId: "cap_form",
          slots: [
            {
              key: "age",
              label: "Age",
              prompt: "Your age?",
              type: "number",
              required: true,
              min: 18,
            },
          ],
        }),
      })
    );
    const created = sessionEnvelopeSchema.parse(await createRes.json());
    const sessionId = created.data.sessionId;

    const fail1 = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "submit_turn",
          sessionId,
          userMessage: "not-a-number",
        }),
      })
    );
    expect(fail1.status).toBe(200);
    const fail1Body = turnEnvelopeSchema.parse(await fail1.json());
    expect(fail1Body.data.fallbackTriggered).toBe(false);

    const fail2 = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "submit_turn",
          sessionId,
          userMessage: "10",
        }),
      })
    );
    expect(fail2.status).toBe(200);
    const fail2Body = turnEnvelopeSchema.parse(await fail2.json());
    expect(fail2Body.data.fallbackTriggered).toBe(true);
    expect(fail2Body.data.session.fsmState).toBe("fallback_required");

    const resolveRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "resolve_fallback",
          sessionId,
          slotKey: "age",
          resolution: "widget_submit",
          value: 25,
        }),
      })
    );
    expect(resolveRes.status).toBe(200);
    const resolved = sessionEnvelopeSchema.parse(await resolveRes.json());
    expect(resolved.data.fsmState).toBe("completed");
    expect(resolved.data.telemetry.completionPercentage).toBe(100);
  });

  test("exports structured JSON with R38 contract and telemetry via GET", async () => {
    const headers = makeHeaders("tenant_route_3", "user_owner", "owner");
    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "create_session",
          formId: "export_form",
          slots: [
            {
              key: "subscribed",
              label: "Subscribed",
              prompt: "Subscribe?",
              type: "boolean",
              required: true,
            },
          ],
        }),
      })
    );
    const created = sessionEnvelopeSchema.parse(await createRes.json());

    await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "submit_turn",
          sessionId: created.data.sessionId,
          userMessage: "true",
        }),
      })
    );

    const exportRes = await GET(
      new Request(`${BASE_URL}?sessionId=${created.data.sessionId}&export=json`, { method: "GET", headers })
    );
    expect(exportRes.status).toBe(200);
    const exported = exportEnvelopeSchema.parse(await exportRes.json());
    expect(exported.data.contractVersion).toBe("r38.v1");
    expect(exported.data.completionPercentage).toBe(100);
    expect(exported.data.validParseRate).toBe(100);
    expect(exported.data.values).toEqual({ subscribed: true });
  });

  test("rejects missing actor headers with 401 and invalid zod body with 400", async () => {
    const unauthRes = await GET(new Request(BASE_URL, { method: "GET" }));
    expect(unauthRes.status).toBe(401);

    const badBodyRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: makeHeaders("tenant_route_4", "user_1", "owner"),
        body: JSON.stringify({
          action: "create_session",
          formId: "",
          slots: [],
        }),
      })
    );
    expect(badBodyRes.status).toBe(400);
  });

  test("blocks cross-tenant access with 403 and supports authorized DELETE", async () => {
    const ownerHeaders = makeHeaders("tenant_route_5", "owner_a", "owner");
    const otherTenantHeaders = makeHeaders("tenant_route_other", "owner_b", "owner");

    const createRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          action: "create_session",
          formId: "delete_form",
          slots: [
            {
              key: "note",
              label: "Note",
              prompt: "Add a note",
              type: "text",
              required: true,
            },
          ],
        }),
      })
    );
    const created = sessionEnvelopeSchema.parse(await createRes.json());

    const crossTenantRes = await GET(
      new Request(`${BASE_URL}?sessionId=${created.data.sessionId}`, {
        method: "GET",
        headers: otherTenantHeaders,
      })
    );
    expect(crossTenantRes.status).toBe(403);

    const deleteRes = await DELETE(
      new Request(`${BASE_URL}?sessionId=${created.data.sessionId}`, {
        method: "DELETE",
        headers: ownerHeaders,
      })
    );
    expect(deleteRes.status).toBe(200);

    const afterDeleteRes = await GET(
      new Request(`${BASE_URL}?sessionId=${created.data.sessionId}`, {
        method: "GET",
        headers: ownerHeaders,
      })
    );
    expect(afterDeleteRes.status).toBe(404);
  });
});
