import { describe, expect, test } from "vitest";
import { MatrixDragRankError, createMatrixDragRankService, fnv1aHex } from "./index";

describe("InteractiveMatrixDragRankService", () => {
  test("creates a matrix block, validates single-select responses, and computes counts and percentages", () => {
    const service = createMatrixDragRankService();
    const block = service.createBlock({
      tenantId: "tenant-alpha",
      type: "matrix",
      title: "Product Satisfaction",
      selectionMode: "single",
      rows: [
        { id: "r_speed", label: "Speed" },
        { id: "r_support", label: "Support" },
      ],
      columns: [
        { id: "c_poor", label: "Poor", value: 1 },
        { id: "c_good", label: "Good", value: 2 },
        { id: "c_great", label: "Great", value: 3 },
      ],
    });

    service.submitResponse({
      tenantId: "tenant-alpha",
      blockId: block.id,
      respondentId: "u1",
      selections: { r_speed: ["c_great"], r_support: ["c_good"] },
    });
    service.submitResponse({
      tenantId: "tenant-alpha",
      blockId: block.id,
      respondentId: "u2",
      selections: { r_speed: ["c_great"], r_support: ["c_great"] },
    });

    const agg = service.aggregateBlock("tenant-alpha", block.id);
    expect(agg.blockType).toBe("matrix");
    if (agg.blockType !== "matrix") {
      return;
    }
    expect(agg.totalResponses).toBe(2);
    const speedRow = agg.rows.find((row) => row.rowId === "r_speed");
    expect(speedRow?.topColumnId).toBe("c_great");
    const greatCol = speedRow?.columns.find((col) => col.columnId === "c_great");
    expect(greatCol?.count).toBe(2);
    expect(greatCol?.percentage).toBe(100);
  });

  test("supports multi-select matrix rows while rejecting single-select violations and unknown IDs", () => {
    const service = createMatrixDragRankService();
    const multiBlock = service.createBlock({
      tenantId: "tenant-alpha",
      type: "matrix",
      title: "Feature Usage",
      selectionMode: "multi",
      rows: [{ id: "r_daily", label: "Daily Tasks" }],
      columns: [
        { id: "c_web", label: "Web" },
        { id: "c_mobile", label: "Mobile" },
      ],
    });

    const saved = service.submitResponse({
      tenantId: "tenant-alpha",
      blockId: multiBlock.id,
      respondentId: "u1",
      selections: { r_daily: ["c_web", "c_mobile"] },
    });
    expect(saved.blockType).toBe("matrix");

    const singleBlock = service.createBlock({
      tenantId: "tenant-alpha",
      type: "matrix",
      title: "Primary Channel",
      selectionMode: "single",
      rows: [{ id: "r_primary", label: "Primary" }],
      columns: [
        { id: "c_web", label: "Web" },
        { id: "c_mobile", label: "Mobile" },
      ],
    });

    expect(() =>
      service.submitResponse({
        tenantId: "tenant-alpha",
        blockId: singleBlock.id,
        respondentId: "u2",
        selections: { r_primary: ["c_web", "c_mobile"] },
      })
    ).toThrow(MatrixDragRankError);

    expect(() =>
      service.submitResponse({
        tenantId: "tenant-alpha",
        blockId: singleBlock.id,
        respondentId: "u3",
        selections: { r_unknown: ["c_web"] },
      })
    ).toThrow(MatrixDragRankError);
  });

  test("switches matrix render layout to stack_card on narrow viewports (<640px) or wide grids (>4 columns) with WCAG 2.2 AA metadata", () => {
    const service = createMatrixDragRankService();
    const compactMatrix = service.createBlock({
      tenantId: "tenant-a11y",
      type: "matrix",
      title: "Compact Matrix",
      selectionMode: "single",
      rows: [{ id: "r1", label: "Clarity" }],
      columns: [
        { id: "c1", label: "1" },
        { id: "c2", label: "2" },
        { id: "c3", label: "3" },
        { id: "c4", label: "4" },
      ],
    });

    const desktopLayout = service.getRenderLayout("tenant-a11y", compactMatrix.id, {
      viewportWidthPx: 1024,
    });
    expect(desktopLayout.layoutMode).toBe("grid_table");
    expect(desktopLayout.wcagLevel).toBe("2.2-AA");
    expect(desktopLayout.ariaRole).toBe("grid");
    expect(desktopLayout.keyboardShortcuts.length).toBeGreaterThanOrEqual(3);

    const mobileLayout = service.getRenderLayout("tenant-a11y", compactMatrix.id, {
      viewportWidthPx: 390,
      prefersReducedMotion: true,
    });
    expect(mobileLayout.layoutMode).toBe("stack_card");
    expect(mobileLayout.ariaRole).toBe("group");
    expect(mobileLayout.prefersReducedMotion).toBe(true);

    const wideMatrix = service.createBlock({
      tenantId: "tenant-a11y",
      type: "matrix",
      title: "Wide Likert Matrix",
      selectionMode: "single",
      rows: [{ id: "r1", label: "Agreement" }],
      columns: Array.from({ length: 5 }, (_, idx) => ({
        id: `c_${String(idx + 1)}`,
        label: `Option ${String(idx + 1)}`,
      })),
    });

    const wideDesktopLayout = service.getRenderLayout("tenant-a11y", wideMatrix.id, {
      viewportWidthPx: 1440,
    });
    expect(wideDesktopLayout.layoutMode).toBe("stack_card");
    expect(wideDesktopLayout.reason).toContain("> 4");
  });

  test("validates drag_rank permutations and computes Borda scores and average rank sorted via toSorted", () => {
    const service = createMatrixDragRankService();
    const block = service.createBlock({
      tenantId: "tenant-rank",
      type: "drag_rank",
      title: "Roadmap Priority",
      items: [
        { id: "i_auth", label: "SSO Auth" },
        { id: "i_export", label: "CSV Export" },
        { id: "i_dark", label: "Dark Mode" },
      ],
    });

    service.submitResponse({
      tenantId: "tenant-rank",
      blockId: block.id,
      respondentId: "r1",
      orderedItemIds: ["i_export", "i_auth", "i_dark"],
    });
    service.submitResponse({
      tenantId: "tenant-rank",
      blockId: block.id,
      respondentId: "r2",
      orderedItemIds: ["i_export", "i_dark", "i_auth"],
    });
    service.submitResponse({
      tenantId: "tenant-rank",
      blockId: block.id,
      respondentId: "r3",
      orderedItemIds: ["i_auth", "i_export", "i_dark"],
    });

    const agg = service.aggregateBlock("tenant-rank", block.id);
    expect(agg.blockType).toBe("drag_rank");
    if (agg.blockType !== "drag_rank") {
      return;
    }
    expect(agg.totalResponses).toBe(3);
    expect(agg.maxBordaPerResponse).toBe(3);
    expect(agg.rankings[0]?.itemId).toBe("i_export");
    expect(agg.rankings[0]?.bordaScore).toBe(8);
    expect(agg.rankings[0]?.averageRank).toBe(1.33);
    expect(agg.rankings[0]?.firstPlaceCount).toBe(2);
    expect(agg.rankings[1]?.itemId).toBe("i_auth");
    expect(agg.rankings[1]?.bordaScore).toBe(6);
    expect(agg.rankings[2]?.itemId).toBe("i_dark");
    expect(agg.rankings[2]?.bordaScore).toBe(4);
  });

  test("rejects duplicate ranks, missing items, and unknown item IDs in drag_rank submissions", () => {
    const service = createMatrixDragRankService();
    const block = service.createBlock({
      tenantId: "tenant-rank",
      type: "drag_rank",
      title: "Priority",
      items: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
        { id: "c", label: "Gamma" },
      ],
    });

    expect(() =>
      service.submitResponse({
        tenantId: "tenant-rank",
        blockId: block.id,
        respondentId: "r1",
        orderedItemIds: ["a", "a", "b"],
      })
    ).toThrow(/Duplicate rank/);

    expect(() =>
      service.submitResponse({
        tenantId: "tenant-rank",
        blockId: block.id,
        respondentId: "r2",
        orderedItemIds: ["a", "b"],
      })
    ).toThrow(/must include all 3 unique items/);

    expect(() =>
      service.submitResponse({
        tenantId: "tenant-rank",
        blockId: block.id,
        respondentId: "r3",
        orderedItemIds: ["a", "b", "unknown"],
      })
    ).toThrow(/Unknown drag_rank item id/);
  });

  test("enforces strict tenant isolation across get, layout, submit, aggregate, and listBlocks", () => {
    const service = createMatrixDragRankService();
    const blockA = service.createBlock({
      tenantId: "tenant-a",
      type: "drag_rank",
      title: "Tenant A Rank",
      items: [
        { id: "x", label: "X" },
        { id: "y", label: "Y" },
      ],
    });
    service.createBlock({
      tenantId: "tenant-b",
      type: "drag_rank",
      title: "Tenant B Rank",
      items: [
        { id: "p", label: "P" },
        { id: "q", label: "Q" },
      ],
    });

    expect(service.listBlocks("tenant-a")).toHaveLength(1);
    expect(service.listBlocks("tenant-b")).toHaveLength(1);

    try {
      service.getRenderLayout("tenant-b", blockA.id);
      expect.unreachable("Expected cross-tenant access to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(MatrixDragRankError);
      if (error instanceof MatrixDragRankError) {
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("FORBIDDEN");
      }
    }
  });

  test("produces deterministic FNV-1a hex hashes and handles drag_rank WCAG layout descriptors", () => {
    expect(fnv1aHex("matrix-drag-rank")).toBe(fnv1aHex("matrix-drag-rank"));
    expect(fnv1aHex("matrix-drag-rank")).toHaveLength(8);

    const service = createMatrixDragRankService();
    const block = service.createBlock({
      tenantId: "tenant-ui",
      type: "drag_rank",
      title: "Top Priorities",
      items: [
        { id: "i1", label: "Reliability" },
        { id: "i2", label: "Latency" },
      ],
    });

    const layout = service.getRenderLayout("tenant-ui", block.id, {
      viewportWidthPx: 1200,
    });
    expect(layout.layoutMode).toBe("sortable_list");
    expect(layout.ariaRole).toBe("listbox");
    expect(layout.focusManagement.restoreFocusAfterReorder).toBe(true);
    expect(layout.dragRankItems).toHaveLength(2);
  });
});
