import { beforeEach, describe, expect, test } from "vitest";
import { resetDefaultMatrixDragRankService } from "./handlers";
import { GET, POST } from "./route";

const BASE_URL = "https://example.test/api/v2/fmgmake/interactive-matrix-drag-rank-blocks";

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

describe("interactive-matrix-drag-rank-blocks API route", () => {
  beforeEach(() => {
    resetDefaultMatrixDragRankService();
  });

  test("returns 401 when x-tenant-id header is missing on GET or POST", async () => {
    const getRes = await GET(makeGet());
    expect(getRes.status).toBe(401);

    const postRes = await POST(
      makeJsonPost({
        action: "create_block",
        type: "drag_rank",
        title: "Unauthorized",
        items: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      })
    );
    expect(postRes.status).toBe(401);
  });

  test("creates a matrix block, returns mobile stack_card WCAG layout, submits responses, and aggregates counts", async () => {
    const createRes = await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "matrix",
          title: "Service Quality",
          selectionMode: "single",
          rows: [{ id: "r1", label: "Responsiveness" }],
          columns: [
            { id: "c1", label: "Low" },
            { id: "c2", label: "High" },
          ],
        },
        "tenant-1"
      )
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { block: { id: string } };
    const blockId = created.block.id;

    const layoutRes = await GET(
      makeGet(`?action=layout&blockId=${encodeURIComponent(blockId)}&viewportWidthPx=375`, "tenant-1")
    );
    expect(layoutRes.status).toBe(200);
    const layoutJson = (await layoutRes.json()) as {
      layout: { layoutMode: string; wcagLevel: string; ariaRole: string };
    };
    expect(layoutJson.layout.layoutMode).toBe("stack_card");
    expect(layoutJson.layout.wcagLevel).toBe("2.2-AA");
    expect(layoutJson.layout.ariaRole).toBe("group");

    const submitRes = await POST(
      makeJsonPost(
        {
          action: "submit_response",
          blockId,
          respondentId: "resp-1",
          selections: { r1: ["c2"] },
        },
        "tenant-1"
      )
    );
    expect(submitRes.status).toBe(201);

    const aggRes = await GET(makeGet(`?action=aggregate&blockId=${encodeURIComponent(blockId)}`, "tenant-1"));
    expect(aggRes.status).toBe(200);
    const aggJson = (await aggRes.json()) as {
      aggregation: {
        totalResponses: number;
        rows: { rowId: string; topColumnId: string }[];
      };
    };
    expect(aggJson.aggregation.totalResponses).toBe(1);
    expect(aggJson.aggregation.rows[0]?.topColumnId).toBe("c2");
  });

  test("creates a drag_rank block, submits permutations, and returns Borda-sorted aggregation", async () => {
    const createRes = await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "drag_rank",
          title: "Feature Rank",
          items: [
            { id: "f1", label: "Search" },
            { id: "f2", label: "Offline" },
            { id: "f3", label: "Themes" },
          ],
        },
        "tenant-2"
      )
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { block: { id: string } };
    const blockId = created.block.id;

    const sub1 = await POST(
      makeJsonPost(
        {
          action: "submit_response",
          blockId,
          respondentId: "u1",
          orderedItemIds: ["f2", "f1", "f3"],
        },
        "tenant-2"
      )
    );
    expect(sub1.status).toBe(201);

    const aggRes = await POST(makeJsonPost({ action: "aggregate", blockId }, "tenant-2"));
    expect(aggRes.status).toBe(200);
    const aggJson = (await aggRes.json()) as {
      aggregation: {
        rankings: { itemId: string; bordaScore: number; finalRank: number }[];
      };
    };
    expect(aggJson.aggregation.rankings[0]?.itemId).toBe("f2");
    expect(aggJson.aggregation.rankings[0]?.bordaScore).toBe(3);
    expect(aggJson.aggregation.rankings[0]?.finalRank).toBe(1);
  });

  test("enforces 403 cross-tenant isolation on GET and POST operations", async () => {
    const createRes = await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "drag_rank",
          title: "Private Rank",
          items: [
            { id: "i1", label: "One" },
            { id: "i2", label: "Two" },
          ],
        },
        "tenant-owner"
      )
    );
    const created = (await createRes.json()) as { block: { id: string } };
    const blockId = created.block.id;

    const crossGet = await GET(
      makeGet(`?action=aggregate&blockId=${encodeURIComponent(blockId)}`, "tenant-other")
    );
    expect(crossGet.status).toBe(403);

    const crossPost = await POST(
      makeJsonPost(
        {
          action: "submit_response",
          blockId,
          respondentId: "intruder",
          orderedItemIds: ["i1", "i2"],
        },
        "tenant-other"
      )
    );
    expect(crossPost.status).toBe(403);
  });

  test("returns 400 on duplicate drag_rank entries, invalid JSON, or unsupported actions", async () => {
    const createRes = await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "drag_rank",
          title: "Rank Validation",
          items: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
        "tenant-val"
      )
    );
    const created = (await createRes.json()) as { block: { id: string } };

    const dupRes = await POST(
      makeJsonPost(
        {
          action: "submit_response",
          blockId: created.block.id,
          respondentId: "u1",
          orderedItemIds: ["a", "a"],
        },
        "tenant-val"
      )
    );
    expect(dupRes.status).toBe(400);

    const badActionRes = await POST(makeJsonPost({ action: "delete_all" }, "tenant-val"));
    expect(badActionRes.status).toBe(400);

    const invalidJsonRes = await POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-val",
        },
        body: "{not-json",
      })
    );
    expect(invalidJsonRes.status).toBe(400);
  });

  test("lists only blocks belonging to the authenticated tenant with optional type filter", async () => {
    await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "drag_rank",
          title: "T1 Rank",
          items: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
        "tenant-list-1"
      )
    );
    await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "matrix",
          title: "T1 Matrix",
          selectionMode: "multi",
          rows: [{ id: "r1", label: "Row 1" }],
          columns: [{ id: "c1", label: "Col 1" }],
        },
        "tenant-list-1"
      )
    );
    await POST(
      makeJsonPost(
        {
          action: "create_block",
          type: "drag_rank",
          title: "T2 Rank",
          items: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
        "tenant-list-2"
      )
    );

    const allT1 = await GET(makeGet("", "tenant-list-1"));
    expect(allT1.status).toBe(200);
    const allT1Json = (await allT1.json()) as { blocks: { title: string }[] };
    expect(allT1Json.blocks).toHaveLength(2);

    const filteredT1 = await GET(makeGet("?type=matrix", "tenant-list-1"));
    expect(filteredT1.status).toBe(200);
    const filteredT1Json = (await filteredT1.json()) as {
      blocks: { type: string }[];
    };
    expect(filteredT1Json.blocks).toHaveLength(1);
    expect(filteredT1Json.blocks[0]?.type).toBe("matrix");
  });
});
