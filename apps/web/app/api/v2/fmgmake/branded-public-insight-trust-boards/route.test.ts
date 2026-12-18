import { describe, expect, test } from "vitest";
import { createPublicInsightBoardService } from "../../../../../../../core/public-insight-boards";
import { createBoardRouteHandlers } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "http://localhost/api/v2/fmgmake/branded-public-insight-trust-boards";

function buildPostRequest(payload: unknown): Request {
  return new Request(BASE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("branded-public-insight-trust-boards API route (R22-F72)", () => {
  test("POST create_board creates a branded board and GET fetches its state", async () => {
    const handlers = createBoardRouteHandlers(
      createPublicInsightBoardService({
        now: () => new Date("2026-12-18T14:00:00.000Z"),
      })
    );

    const createRes = await handlers.handlePost(
      buildPostRequest({
        action: "create_board",
        tenantId: "tenant-api-1",
        boardId: "trust-board-1",
        actorId: "admin-1",
        brand: {
          slug: "fmgmake-trust",
          brandTitle: "FMGMake You Said, We Did",
          accentColor: "#1D4ED8",
          logoUrl: "https://cdn.example.com/logo.png",
        },
      })
    );

    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as {
      ok: boolean;
      data: { boardId: string; status: string };
    };
    expect(createJson.ok).toBe(true);
    expect(createJson.data.boardId).toBe("trust-board-1");
    expect(createJson.data.status).toBe("draft");

    const getRes = await handlers.handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-api-1&boardId=trust-board-1`)
    );
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      data: { canPublish: boolean; pendingSensitiveCount: number };
    };
    expect(getJson.ok).toBe(true);
    expect(getJson.data.canPublish).toBe(false);
    expect(getJson.data.pendingSensitiveCount).toBe(0);
  });

  test("POST add_insight_item scrubs PII and stages sensitive quotes as pending_review", async () => {
    const handlers = createBoardRouteHandlers();

    await handlers.handlePost(
      buildPostRequest({
        action: "create_board",
        tenantId: "tenant-api-2",
        boardId: "board-pii",
        actorId: "pm-1",
        brand: {
          slug: "pii-board",
          brandTitle: "Zero PII Board",
          accentColor: "#047857",
        },
      })
    );

    const addRes = await handlers.handlePost(
      buildPostRequest({
        action: "add_insight_item",
        tenantId: "tenant-api-2",
        boardId: "board-pii",
        itemId: "quote-1",
        themeId: "voc-auth",
        themeTitle: "SSO Login Reliability",
        youSaidVerbatim: "User sam@corp.io at 10.20.30.40 called 555-867-5309 after SSO failure.",
        weDidSummary: "Added automatic SAML token refresh and fallback.",
        sensitive: true,
        flaggedReason: "Enterprise outage quote",
      })
    );

    expect(addRes.status).toBe(201);
    const addJson = (await addRes.json()) as {
      ok: boolean;
      data: {
        status: string;
        youSaid: string;
        piiRedactionCount: number;
      };
    };
    expect(addJson.ok).toBe(true);
    expect(addJson.data.status).toBe("pending_review");
    expect(addJson.data.piiRedactionCount).toBe(3);
    expect(addJson.data.youSaid).toBe(
      "User [REDACTED_EMAIL] at [REDACTED_IP] called [REDACTED_PHONE] after SSO failure."
    );
  });

  test("POST publish_board blocks unapproved sensitive quotes and succeeds after approve_item", async () => {
    const handlers = createBoardRouteHandlers();

    await handlers.handlePost(
      buildPostRequest({
        action: "create_board",
        tenantId: "tenant-api-3",
        boardId: "board-gate",
        actorId: "pm-1",
        brand: {
          slug: "gate-board",
          brandTitle: "Approval Gate Board",
          accentColor: "#7C3AED",
        },
      })
    );

    await handlers.handlePost(
      buildPostRequest({
        action: "add_insight_item",
        tenantId: "tenant-api-3",
        boardId: "board-gate",
        itemId: "quote-sensitive",
        themeId: "voc-sec",
        themeTitle: "Audit Logs",
        youSaidVerbatim: "We needed SOC2 audit log exports.",
        weDidSummary: "Shipped immutable JSONL audit log downloads.",
        sensitive: true,
      })
    );

    const blockedRes = await handlers.handlePost(
      buildPostRequest({
        action: "publish_board",
        tenantId: "tenant-api-3",
        boardId: "board-gate",
        publisherId: "pm-1",
      })
    );
    expect(blockedRes.status).toBe(409);

    const approveRes = await handlers.handlePost(
      buildPostRequest({
        action: "approve_item",
        tenantId: "tenant-api-3",
        boardId: "board-gate",
        itemId: "quote-sensitive",
        reviewerId: "trust-lead",
        decision: "approve",
      })
    );
    expect(approveRes.status).toBe(200);

    const publishRes = await handlers.handlePost(
      buildPostRequest({
        action: "publish_board",
        tenantId: "tenant-api-3",
        boardId: "board-gate",
        publisherId: "pm-1",
      })
    );
    expect(publishRes.status).toBe(200);
    const publishJson = (await publishRes.json()) as {
      ok: boolean;
      data: {
        changelogExport: {
          schemaVersion: string;
          snapshotHash: string;
          entryCount: number;
        };
      };
    };
    expect(publishJson.ok).toBe(true);
    expect(publishJson.data.changelogExport.schemaVersion).toBe("r05.changelog.v1");
    expect(publishJson.data.changelogExport.snapshotHash).toMatch(/^fnv1a-[0-9a-f]{8}$/);
    expect(publishJson.data.changelogExport.entryCount).toBe(1);
  });

  test("GET enforces tenant isolation and serves public export view after publishing", async () => {
    const handlers = createBoardRouteHandlers();

    await handlers.handlePost(
      buildPostRequest({
        action: "create_board",
        tenantId: "tenant-iso-a",
        boardId: "board-iso",
        actorId: "pm-a",
        brand: {
          slug: "iso-board",
          brandTitle: "Isolated Board",
          accentColor: "#DC2626",
        },
      })
    );
    await handlers.handlePost(
      buildPostRequest({
        action: "add_insight_item",
        tenantId: "tenant-iso-a",
        boardId: "board-iso",
        themeId: "voc-1",
        themeTitle: "Dark Mode",
        youSaidVerbatim: "Please add dark mode.",
        weDidSummary: "Launched system-aware dark mode.",
      })
    );
    await handlers.handlePost(
      buildPostRequest({
        action: "publish_board",
        tenantId: "tenant-iso-a",
        boardId: "board-iso",
        publisherId: "pm-a",
      })
    );

    const crossTenantRes = await handlers.handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-iso-b&boardId=board-iso&view=public`)
    );
    expect(crossTenantRes.status).toBe(404);

    const publicRes = await handlers.handleGet(
      new Request(`${BASE_URL}?tenantId=tenant-iso-a&boardId=board-iso&view=public`)
    );
    expect(publicRes.status).toBe(200);
    const publicJson = (await publicRes.json()) as {
      ok: boolean;
      data: { slug: string; entryCount: number };
    };
    expect(publicJson.ok).toBe(true);
    expect(publicJson.data.slug).toBe("iso-board");
    expect(publicJson.data.entryCount).toBe(1);
  });

  test("POST rejects unknown actions and malformed JSON with 400 status", async () => {
    const unknownActionRes = await POST(
      buildPostRequest({
        action: "delete_everything",
        tenantId: "tenant-bad",
      })
    );
    expect(unknownActionRes.status).toBe(400);

    const malformedRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      })
    );
    expect(malformedRes.status).toBe(400);
  });

  test("GET returns 400 when tenantId or boardId query parameters are missing", async () => {
    const missingBoardRes = await GET(new Request(`${BASE_URL}?tenantId=tenant-only`));
    expect(missingBoardRes.status).toBe(400);

    const missingTenantRes = await GET(new Request(`${BASE_URL}?boardId=board-only`));
    expect(missingTenantRes.status).toBe(400);
  });
});
