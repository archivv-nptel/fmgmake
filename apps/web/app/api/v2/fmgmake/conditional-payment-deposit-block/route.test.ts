import { describe, expect, test } from "vitest";
import { GET, POST } from "./route";

const BASE_URL = "https://app.fmgmake.internal/api/v2/fmgmake/conditional-payment-deposit-block";

function makeJsonPost(body: unknown, tenantId?: string): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(BASE_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function makeGet(query = "", tenantId?: string): Request {
  const headers: Record<string, string> = {};
  if (tenantId !== undefined) {
    headers["x-tenant-id"] = tenantId;
  }
  return new Request(`${BASE_URL}${query}`, {
    method: "GET",
    headers,
  });
}

describe("conditional-payment-deposit-block route", () => {
  test("returns 401 when x-tenant-id header is missing on GET and POST", async () => {
    const getRes = GET(makeGet());
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      makeJsonPost({
        action: "configure",
        blockId: "blk-unauth",
        formId: "form-unauth",
        currency: "USD",
        baseAmountCents: 1000,
        depositPercentage: 50,
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("configures a payment block and initiates a zero-PCI conditional deposit checkout", async () => {
    const tenant = "tenant-route-checkout";
    const configRes = await POST(
      makeJsonPost(
        {
          action: "configure",
          blockId: "blk-route-1",
          formId: "form-route-1",
          currency: "USD",
          baseAmountCents: 20000,
          depositPercentage: 25,
          addons: [
            {
              id: "express",
              label: "Express Setup",
              fieldKey: "express",
              operator: "truthy",
              amountCents: 4000,
            },
          ],
        },
        tenant
      )
    );
    expect(configRes.status).toBe(201);

    const checkoutRes = await POST(
      makeJsonPost(
        {
          action: "checkout",
          blockId: "blk-route-1",
          submissionId: "sub-route-1",
          answers: { express: true },
        },
        tenant
      )
    );
    expect(checkoutRes.status).toBe(201);

    const checkoutJson = (await checkoutRes.json()) as {
      session: {
        totalAmountCents: number;
        depositAmountCents: number;
        pciScopeOnR22: string;
        handoffUrl: string;
        idempotencyKey: string;
      };
    };

    expect(checkoutJson.session.totalAmountCents).toBe(24000);
    expect(checkoutJson.session.depositAmountCents).toBe(6000);
    expect(checkoutJson.session.pciScopeOnR22).toBe("none");
    expect(checkoutJson.session.handoffUrl).toContain("idempotency_key=");
    expect(checkoutJson.session.idempotencyKey).toMatch(/^idem_[0-9a-f]{16}$/);
  });

  test("rejects raw card PAN/CVV fields on POST with 400 PCI_VIOLATION", async () => {
    const tenant = "tenant-route-pci";
    const res = await POST(
      makeJsonPost(
        {
          action: "checkout",
          blockId: "blk-pci",
          submissionId: "sub-pci",
          answers: { cvv: "999" },
        },
        tenant
      )
    );

    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("PCI_VIOLATION");
  });

  test("transitions session to abandoned with signed resume link and retrieves via GET", async () => {
    const tenant = "tenant-route-abandon";

    await POST(
      makeJsonPost(
        {
          action: "configure",
          blockId: "blk-abandon-route",
          formId: "form-abandon-route",
          currency: "USD",
          baseAmountCents: 30000,
          depositPercentage: 50,
        },
        tenant
      )
    );

    const checkoutRes = await POST(
      makeJsonPost(
        {
          action: "checkout",
          blockId: "blk-abandon-route",
          submissionId: "sub-abandon-route",
          answers: {},
        },
        tenant
      )
    );
    const created = (await checkoutRes.json()) as {
      session: { checkoutSessionId: string };
    };
    const sessionId = created.session.checkoutSessionId;

    const updateRes = await POST(
      makeJsonPost(
        {
          action: "update_status",
          checkoutSessionId: sessionId,
          status: "abandoned",
          reason: "user_closed_tab",
        },
        tenant
      )
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      session: { status: string; resumeToken?: string; resumeUrl?: string };
    };
    expect(updated.session.status).toBe("abandoned");
    expect(updated.session.resumeToken).toBeDefined();
    expect(updated.session.resumeUrl).toContain("token=");

    const getOneRes = GET(makeGet(`?sessionId=${encodeURIComponent(sessionId)}`, tenant));
    expect(getOneRes.status).toBe(200);

    const listRes = GET(makeGet("?status=abandoned", tenant));
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as {
      sessions: readonly { checkoutSessionId: string }[];
    };
    expect(listed.sessions.map((item) => item.checkoutSessionId)).toContain(sessionId);
  });

  test("enforces cross-tenant isolation with 403 on GET and POST", async () => {
    const ownerTenant = "tenant-owner-iso";
    const otherTenant = "tenant-intruder-iso";

    await POST(
      makeJsonPost(
        {
          action: "configure",
          blockId: "blk-iso-route",
          formId: "form-iso-route",
          currency: "USD",
          baseAmountCents: 15000,
          depositPercentage: 20,
        },
        ownerTenant
      )
    );

    const checkoutRes = await POST(
      makeJsonPost(
        {
          action: "checkout",
          blockId: "blk-iso-route",
          submissionId: "sub-iso-route",
          answers: {},
        },
        ownerTenant
      )
    );
    const created = (await checkoutRes.json()) as {
      session: { checkoutSessionId: string };
    };
    const sessionId = created.session.checkoutSessionId;

    const crossGet = GET(makeGet(`?sessionId=${encodeURIComponent(sessionId)}`, otherTenant));
    expect(crossGet.status).toBe(403);

    const crossUpdate = await POST(
      makeJsonPost(
        {
          action: "update_status",
          checkoutSessionId: sessionId,
          status: "completed",
        },
        otherTenant
      )
    );
    expect(crossUpdate.status).toBe(403);
  });

  test("returns 400 on unsupported action or invalid JSON body", async () => {
    const tenant = "tenant-route-bad";

    const unsupportedRes = await POST(makeJsonPost({ action: "unknown_action" }, tenant));
    expect(unsupportedRes.status).toBe(400);

    const badJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenant,
        },
        body: "{not-valid-json",
      })
    );
    expect(badJsonRes.status).toBe(400);
  });
});
