import type {
  BlockAggregationResult,
  BlockResponseRecord,
  CreateBlockInput,
  CreateDragRankBlockInput,
  CreateMatrixBlockInput,
  DragRankAggregationResult,
  DragRankBlock,
  DragRankItem,
  DragRankItemAggregate,
  DragRankResponseRecord,
  InteractiveBlock,
  KeyboardShortcut,
  ListBlocksFilter,
  MatrixAggregationResult,
  MatrixBlock,
  MatrixColumnAggregate,
  MatrixColumnOption,
  MatrixDragRankErrorCode,
  MatrixResponseRecord,
  MatrixRowAggregate,
  MatrixRowOption,
  RenderDragRankItemDescriptor,
  RenderLayoutDescriptor,
  RenderLayoutMode,
  RenderLayoutOptions,
  RenderMatrixRowDescriptor,
  SubmitDragRankResponseInput,
  SubmitMatrixResponseInput,
  SubmitResponseInput,
} from "./types";

const MOBILE_BREAKPOINT_PX = 640;
const MAX_GRID_COLUMNS = 4;
const DEFAULT_VIEWPORT_WIDTH_PX = 1024;
const MIN_TOUCH_TARGET_PX = 44;
const FOCUS_CONTRAST_MIN = 3;

const MATRIX_GRID_SHORTCUTS: readonly KeyboardShortcut[] = [
  {
    key: "ArrowUp / ArrowDown",
    action: "Move focus to previous or next row",
    announcement: "Navigates vertically between matrix rows",
  },
  {
    key: "ArrowLeft / ArrowRight",
    action: "Move focus to previous or next column option",
    announcement: "Navigates horizontally across column choices",
  },
  {
    key: "Space / Enter",
    action: "Select or toggle focused matrix cell",
    announcement: "Updates selection state for the current row and column",
  },
  {
    key: "Tab / Shift+Tab",
    action: "Move focus into or out of the matrix grid",
    announcement: "Leaves the matrix grid to the next or previous form control",
  },
] as const;

const MATRIX_STACK_SHORTCUTS: readonly KeyboardShortcut[] = [
  {
    key: "Tab / Shift+Tab",
    action: "Move between stacked row cards",
    announcement: "Moves focus to the next or previous question card",
  },
  {
    key: "ArrowUp / ArrowDown",
    action: "Navigate choices within the active row card",
    announcement: "Moves between radio or checkbox choices inside the card",
  },
  {
    key: "Space / Enter",
    action: "Select or toggle focused choice",
    announcement: "Updates selection state for the current row card",
  },
] as const;

const DRAG_RANK_SHORTCUTS: readonly KeyboardShortcut[] = [
  {
    key: "Space / Enter",
    action: "Grab or drop the focused item for keyboard reordering",
    announcement: "Toggles reorder mode and announces current rank position",
  },
  {
    key: "ArrowUp / ArrowDown",
    action: "Move grabbed item up or down one rank, or navigate list items",
    announcement: "Announces new rank position out of total items",
  },
  {
    key: "Home / End",
    action: "Move grabbed item to first or last rank",
    announcement: "Announces item moved to top or bottom of the ranking",
  },
  {
    key: "Escape",
    action: "Cancel active keyboard reorder and restore original position",
    announcement: "Cancels reordering and restores prior rank",
  },
] as const;

export class MatrixDragRankError extends Error {
  readonly code: MatrixDragRankErrorCode;
  readonly statusCode: number;

  constructor(code: MatrixDragRankErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "MatrixDragRankError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

function assertNonEmptyText(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new MatrixDragRankError("VALIDATION_ERROR", `${fieldName} must be a non-empty string`, 400);
  }
  return trimmed;
}

function validateUniqueOptions<T extends { readonly id: string; readonly label: string }>(
  items: readonly T[],
  fieldName: string,
  minCount: number
): T[] {
  if (items.length < minCount) {
    throw new MatrixDragRankError(
      "VALIDATION_ERROR",
      `${fieldName} must contain at least ${String(minCount)} item(s)`,
      400
    );
  }
  const seenIds = new Set<string>();
  const normalized: T[] = [];
  for (const item of items) {
    const id = assertNonEmptyText(item.id, `${fieldName}.id`);
    const label = assertNonEmptyText(item.label, `${fieldName}.label`);
    if (seenIds.has(id)) {
      throw new MatrixDragRankError("VALIDATION_ERROR", `Duplicate id "${id}" in ${fieldName}`, 400);
    }
    seenIds.add(id);
    normalized.push({ ...item, id, label });
  }
  return normalized;
}

function isMatrixSubmitInput(input: SubmitResponseInput): input is SubmitMatrixResponseInput {
  return "selections" in input;
}

function isDragRankSubmitInput(input: SubmitResponseInput): input is SubmitDragRankResponseInput {
  return "orderedItemIds" in input;
}

export class InteractiveMatrixDragRankService {
  private readonly blocks = new Map<string, InteractiveBlock>();
  private readonly responsesByBlock = new Map<string, BlockResponseRecord[]>();
  private sequence = 0;

  createBlock(input: CreateBlockInput): InteractiveBlock {
    const tenantId = assertNonEmptyText(input.tenantId, "tenantId");
    const title = assertNonEmptyText(input.title, "title");
    const description =
      input.description !== undefined && input.description.trim().length > 0
        ? input.description.trim()
        : undefined;

    this.sequence += 1;
    const createdAt = new Date().toISOString();
    const id = `blk_${fnv1aHex(`${tenantId}:${input.type}:${title}:${String(this.sequence)}`)}_${String(this.sequence)}`;

    switch (input.type) {
      case "matrix": {
        const block = this.buildMatrixBlock(id, tenantId, title, description, createdAt, input);
        this.blocks.set(block.id, block);
        this.responsesByBlock.set(block.id, []);
        return block;
      }
      case "drag_rank": {
        const block = this.buildDragRankBlock(id, tenantId, title, description, createdAt, input);
        this.blocks.set(block.id, block);
        this.responsesByBlock.set(block.id, []);
        return block;
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", "Unsupported block type", 400);
      }
    }
  }

  getBlock(tenantId: string, blockId: string): InteractiveBlock {
    const normalizedTenantId = assertNonEmptyText(tenantId, "tenantId");
    const normalizedBlockId = assertNonEmptyText(blockId, "blockId");
    const block = this.blocks.get(normalizedBlockId);
    if (!block) {
      throw new MatrixDragRankError("NOT_FOUND", `Block "${normalizedBlockId}" was not found`, 404);
    }
    if (block.tenantId !== normalizedTenantId) {
      throw new MatrixDragRankError("FORBIDDEN", "Cross-tenant access to block is forbidden", 403);
    }
    return block;
  }

  listBlocks(tenantId: string, filter?: ListBlocksFilter): InteractiveBlock[] {
    const normalizedTenantId = assertNonEmptyText(tenantId, "tenantId");
    const matching: InteractiveBlock[] = [];
    for (const block of this.blocks.values()) {
      if (block.tenantId !== normalizedTenantId) {
        continue;
      }
      if (filter?.type && block.type !== filter.type) {
        continue;
      }
      matching.push(block);
    }
    return matching.toSorted((a, b) => a.id.localeCompare(b.id));
  }

  getRenderLayout(tenantId: string, blockId: string, options?: RenderLayoutOptions): RenderLayoutDescriptor {
    const block = this.getBlock(tenantId, blockId);
    const viewportWidthPx = options?.viewportWidthPx ?? DEFAULT_VIEWPORT_WIDTH_PX;
    if (!Number.isFinite(viewportWidthPx) || viewportWidthPx <= 0) {
      throw new MatrixDragRankError("VALIDATION_ERROR", "viewportWidthPx must be a positive number", 400);
    }
    const prefersReducedMotion = Boolean(options?.prefersReducedMotion);
    const isNarrowViewport = viewportWidthPx < MOBILE_BREAKPOINT_PX;

    switch (block.type) {
      case "matrix": {
        const isWideGrid = block.columns.length > MAX_GRID_COLUMNS;
        const useStackCard = isNarrowViewport || isWideGrid;
        const layoutMode: RenderLayoutMode = useStackCard ? "stack_card" : "grid_table";
        const reason =
          isNarrowViewport && isWideGrid
            ? `Switched to stack_card because viewport (${String(viewportWidthPx)}px < 640px) is narrow and grid has ${String(block.columns.length)} columns (> 4).`
            : isNarrowViewport
              ? `Switched to stack_card because viewport width (${String(viewportWidthPx)}px) is below 640px.`
              : isWideGrid
                ? `Switched to stack_card because matrix has ${String(block.columns.length)} columns (> 4).`
                : "Using grid_table layout for desktop viewport with 4 or fewer columns.";
        const inputType = block.selectionMode === "single" ? "radio" : "checkbox";
        const matrixRows: RenderMatrixRowDescriptor[] = block.rows.map((row) => ({
          rowId: row.id,
          label: row.label,
          ariaLabel: `${row.label} (${block.selectionMode === "single" ? "choose one" : "choose one or more"})`,
          inputType,
          columns: block.columns.map((col) => ({
            columnId: col.id,
            label: col.label,
            ariaLabel: `${row.label}: ${col.label}`,
          })),
        }));

        return {
          blockId: block.id,
          blockType: "matrix",
          wcagLevel: "2.2-AA",
          layoutMode,
          reason,
          viewportWidthPx,
          prefersReducedMotion,
          ariaRole: useStackCard ? "group" : "grid",
          ariaLabel: `${block.title} matrix question`,
          ariaLiveRegion: "polite",
          minTouchTargetPx: MIN_TOUCH_TARGET_PX,
          focusManagement: {
            rovingTabIndex: !useStackCard,
            restoreFocusAfterReorder: false,
            focusIndicatorContrastMin: FOCUS_CONTRAST_MIN,
          },
          keyboardShortcuts: useStackCard ? MATRIX_STACK_SHORTCUTS : MATRIX_GRID_SHORTCUTS,
          screenReaderInstructions: useStackCard
            ? `Stacked card matrix with ${String(block.rows.length)} rows. Navigate each card with Tab and choose options with Arrow keys and Space.`
            : `Matrix grid with ${String(block.rows.length)} rows and ${String(block.columns.length)} columns. Use Arrow keys to move cells and Space or Enter to select.`,
          matrixRows,
        };
      }
      case "drag_rank": {
        const layoutMode: RenderLayoutMode = isNarrowViewport ? "stack_card" : "sortable_list";
        const reason = isNarrowViewport
          ? `Switched to stack_card because viewport width (${String(viewportWidthPx)}px) is below 640px.`
          : "Using accessible sortable_list layout with keyboard and pointer reorder controls.";
        const dragRankItems: RenderDragRankItemDescriptor[] = block.items.map((item, index) => ({
          itemId: item.id,
          label: item.label,
          defaultPosition: index + 1,
          ariaLabel: `${item.label}, rank ${String(index + 1)} of ${String(block.items.length)}`,
          moveUpAriaLabel: `Move ${item.label} up`,
          moveDownAriaLabel: `Move ${item.label} down`,
        }));

        return {
          blockId: block.id,
          blockType: "drag_rank",
          wcagLevel: "2.2-AA",
          layoutMode,
          reason,
          viewportWidthPx,
          prefersReducedMotion,
          ariaRole: "listbox",
          ariaLabel: `${block.title} ranking list`,
          ariaLiveRegion: "polite",
          minTouchTargetPx: MIN_TOUCH_TARGET_PX,
          focusManagement: {
            rovingTabIndex: true,
            restoreFocusAfterReorder: true,
            focusIndicatorContrastMin: FOCUS_CONTRAST_MIN,
          },
          keyboardShortcuts: DRAG_RANK_SHORTCUTS,
          screenReaderInstructions: `Rank ${String(block.items.length)} items from 1 (highest) to ${String(block.items.length)} (lowest). Press Space to grab an item, ArrowUp or ArrowDown to move it, and Space again to drop.`,
          dragRankItems,
        };
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", "Unsupported block type", 400);
      }
    }
  }

  submitResponse(input: SubmitResponseInput): BlockResponseRecord {
    const block = this.getBlock(input.tenantId, input.blockId);
    const respondentId = assertNonEmptyText(input.respondentId, "respondentId");
    this.sequence += 1;
    const submittedAt = new Date().toISOString();
    const responseId = `rsp_${fnv1aHex(`${block.id}:${respondentId}:${String(this.sequence)}`)}_${String(this.sequence)}`;

    switch (block.type) {
      case "matrix": {
        if (!isMatrixSubmitInput(input)) {
          throw new MatrixDragRankError(
            "VALIDATION_ERROR",
            "Matrix block requires a selections payload",
            400
          );
        }
        const normalizedSelections = this.validateMatrixSelections(block, input.selections);
        const record: MatrixResponseRecord = {
          id: responseId,
          tenantId: block.tenantId,
          blockId: block.id,
          blockType: "matrix",
          respondentId,
          selections: normalizedSelections,
          submittedAt,
        };
        const existing = this.responsesByBlock.get(block.id) ?? [];
        existing.push(record);
        this.responsesByBlock.set(block.id, existing);
        return record;
      }
      case "drag_rank": {
        if (!isDragRankSubmitInput(input)) {
          throw new MatrixDragRankError(
            "VALIDATION_ERROR",
            "Drag-rank block requires an orderedItemIds payload",
            400
          );
        }
        const normalizedOrder = this.validateDragRankOrder(block, input.orderedItemIds);
        const record: DragRankResponseRecord = {
          id: responseId,
          tenantId: block.tenantId,
          blockId: block.id,
          blockType: "drag_rank",
          respondentId,
          orderedItemIds: normalizedOrder,
          submittedAt,
        };
        const existing = this.responsesByBlock.get(block.id) ?? [];
        existing.push(record);
        this.responsesByBlock.set(block.id, existing);
        return record;
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", "Unsupported block type", 400);
      }
    }
  }

  aggregateBlock(tenantId: string, blockId: string): BlockAggregationResult {
    const block = this.getBlock(tenantId, blockId);
    const responses = this.responsesByBlock.get(block.id) ?? [];

    switch (block.type) {
      case "matrix": {
        return this.aggregateMatrix(block, responses);
      }
      case "drag_rank": {
        return this.aggregateDragRank(block, responses);
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", "Unsupported block type", 400);
      }
    }
  }

  private buildMatrixBlock(
    id: string,
    tenantId: string,
    title: string,
    description: string | undefined,
    createdAt: string,
    input: CreateMatrixBlockInput
  ): MatrixBlock {
    if (input.selectionMode !== "single" && input.selectionMode !== "multi") {
      throw new MatrixDragRankError("VALIDATION_ERROR", 'selectionMode must be "single" or "multi"', 400);
    }
    const rows: MatrixRowOption[] = validateUniqueOptions(input.rows, "rows", 1);
    const columns: MatrixColumnOption[] = validateUniqueOptions(input.columns, "columns", 1);
    return {
      id,
      tenantId,
      type: "matrix",
      title,
      description,
      selectionMode: input.selectionMode,
      requiredRows: input.requiredRows ?? true,
      rows,
      columns,
      createdAt,
    };
  }

  private buildDragRankBlock(
    id: string,
    tenantId: string,
    title: string,
    description: string | undefined,
    createdAt: string,
    input: CreateDragRankBlockInput
  ): DragRankBlock {
    const items: DragRankItem[] = validateUniqueOptions(input.items, "items", 2);
    return {
      id,
      tenantId,
      type: "drag_rank",
      title,
      description,
      items,
      createdAt,
    };
  }

  private validateMatrixSelections(
    block: MatrixBlock,
    selections: Readonly<Record<string, readonly string[]>>
  ): Record<string, readonly string[]> {
    const validRowIds = new Set(block.rows.map((row) => row.id));
    const validColumnIds = new Set(block.columns.map((col) => col.id));
    const normalized: Record<string, readonly string[]> = {};

    for (const [rowId, columnIds] of Object.entries(selections)) {
      if (!validRowIds.has(rowId)) {
        throw new MatrixDragRankError("VALIDATION_ERROR", `Unknown matrix row id "${rowId}"`, 400);
      }
      if (!Array.isArray(columnIds)) {
        throw new MatrixDragRankError(
          "VALIDATION_ERROR",
          `Selections for row "${rowId}" must be an array of column IDs`,
          400
        );
      }
      const seenColumns = new Set<string>();
      const cleanedColumns: string[] = [];
      for (const colId of columnIds) {
        if (!validColumnIds.has(colId)) {
          throw new MatrixDragRankError(
            "VALIDATION_ERROR",
            `Unknown matrix column id "${colId}" in row "${rowId}"`,
            400
          );
        }
        if (seenColumns.has(colId)) {
          throw new MatrixDragRankError(
            "VALIDATION_ERROR",
            `Duplicate matrix column id "${colId}" in row "${rowId}"`,
            400
          );
        }
        seenColumns.add(colId);
        cleanedColumns.push(colId);
      }
      if (block.selectionMode === "single" && cleanedColumns.length > 1) {
        throw new MatrixDragRankError(
          "VALIDATION_ERROR",
          `Row "${rowId}" allows only a single selection`,
          400
        );
      }
      normalized[rowId] = cleanedColumns;
    }

    if (block.requiredRows) {
      for (const row of block.rows) {
        const selected = normalized[row.id];
        if (!selected || selected.length === 0) {
          throw new MatrixDragRankError(
            "VALIDATION_ERROR",
            `Row "${row.id}" requires at least one selection`,
            400
          );
        }
      }
    }

    return normalized;
  }

  private validateDragRankOrder(block: DragRankBlock, orderedItemIds: readonly string[]): readonly string[] {
    if (!Array.isArray(orderedItemIds)) {
      throw new MatrixDragRankError("VALIDATION_ERROR", "orderedItemIds must be an array of item IDs", 400);
    }
    const validItemIds = new Set(block.items.map((item) => item.id));
    const seen = new Set<string>();
    const cleaned: string[] = [];

    for (const itemId of orderedItemIds) {
      if (!validItemIds.has(itemId)) {
        throw new MatrixDragRankError("VALIDATION_ERROR", `Unknown drag_rank item id "${itemId}"`, 400);
      }
      if (seen.has(itemId)) {
        throw new MatrixDragRankError(
          "VALIDATION_ERROR",
          `Duplicate rank entry for item id "${itemId}"`,
          400
        );
      }
      seen.add(itemId);
      cleaned.push(itemId);
    }

    if (cleaned.length !== block.items.length) {
      throw new MatrixDragRankError(
        "VALIDATION_ERROR",
        `drag_rank submission must include all ${String(block.items.length)} unique items`,
        400
      );
    }

    return cleaned;
  }

  private aggregateMatrix(
    block: MatrixBlock,
    responses: readonly BlockResponseRecord[]
  ): MatrixAggregationResult {
    const matrixResponses = responses.filter(
      (record): record is MatrixResponseRecord => record.blockType === "matrix"
    );
    const totalResponses = matrixResponses.length;

    const rows: MatrixRowAggregate[] = block.rows.map((row) => {
      const counts = new Map<string, number>();
      for (const col of block.columns) {
        counts.set(col.id, 0);
      }
      let totalSelections = 0;

      for (const response of matrixResponses) {
        const selectedCols = response.selections[row.id] ?? [];
        for (const colId of selectedCols) {
          counts.set(colId, (counts.get(colId) ?? 0) + 1);
          totalSelections += 1;
        }
      }

      const columnOrder = new Map<string, number>();
      for (let i = 0; i < block.columns.length; i += 1) {
        const col = block.columns[i];
        if (col) {
          columnOrder.set(col.id, i);
        }
      }

      const columns: MatrixColumnAggregate[] = block.columns.map((col) => {
        const count = counts.get(col.id) ?? 0;
        const percentage = totalResponses > 0 ? roundToTwoDecimals((count / totalResponses) * 100) : 0;
        return {
          columnId: col.id,
          label: col.label,
          count,
          percentage,
        };
      });

      const rankedColumns = columns.toSorted((a, b) => {
        if (b.count !== a.count) {
          return b.count - a.count;
        }
        return (columnOrder.get(a.columnId) ?? 0) - (columnOrder.get(b.columnId) ?? 0);
      });
      const topColumn = rankedColumns[0];
      const topColumnId = topColumn && topColumn.count > 0 ? topColumn.columnId : null;

      return {
        rowId: row.id,
        label: row.label,
        totalSelections,
        topColumnId,
        columns,
      };
    });

    return {
      blockId: block.id,
      blockType: "matrix",
      totalResponses,
      rows,
    };
  }

  private aggregateDragRank(
    block: DragRankBlock,
    responses: readonly BlockResponseRecord[]
  ): DragRankAggregationResult {
    const rankResponses = responses.filter(
      (record): record is DragRankResponseRecord => record.blockType === "drag_rank"
    );
    const totalResponses = rankResponses.length;
    const itemCount = block.items.length;

    const bordaScores = new Map<string, number>();
    const rankSums = new Map<string, number>();
    const firstPlaceCounts = new Map<string, number>();
    const distributions = new Map<string, Map<number, number>>();

    for (const item of block.items) {
      bordaScores.set(item.id, 0);
      rankSums.set(item.id, 0);
      firstPlaceCounts.set(item.id, 0);
      const dist = new Map<number, number>();
      const positions = Array.from({ length: itemCount }, (_, idx) => idx + 1);
      for (const pos of positions) {
        dist.set(pos, 0);
      }
      distributions.set(item.id, dist);
    }

    for (const response of rankResponses) {
      for (let idx = 0; idx < response.orderedItemIds.length; idx += 1) {
        const itemId = response.orderedItemIds[idx];
        if (!itemId) {
          continue;
        }
        const rankPosition = idx + 1;
        const points = itemCount - idx;
        bordaScores.set(itemId, (bordaScores.get(itemId) ?? 0) + points);
        rankSums.set(itemId, (rankSums.get(itemId) ?? 0) + rankPosition);
        if (rankPosition === 1) {
          firstPlaceCounts.set(itemId, (firstPlaceCounts.get(itemId) ?? 0) + 1);
        }
        const dist = distributions.get(itemId);
        if (dist) {
          dist.set(rankPosition, (dist.get(rankPosition) ?? 0) + 1);
        }
      }
    }

    const unsorted: Omit<DragRankItemAggregate, "finalRank">[] = block.items.map((item) => {
      const bordaScore = bordaScores.get(item.id) ?? 0;
      const rankSum = rankSums.get(item.id) ?? 0;
      const averageRank = totalResponses > 0 ? roundToTwoDecimals(rankSum / totalResponses) : 0;
      const firstPlaceCount = firstPlaceCounts.get(item.id) ?? 0;
      const dist = distributions.get(item.id);
      const rankDistribution: Record<string, number> = {};
      if (dist) {
        for (const [pos, count] of dist.entries()) {
          rankDistribution[String(pos)] = count;
        }
      }
      return {
        itemId: item.id,
        label: item.label,
        bordaScore,
        averageRank,
        firstPlaceCount,
        rankDistribution,
      };
    });

    const sorted = unsorted.toSorted((a, b) => {
      if (b.bordaScore !== a.bordaScore) {
        return b.bordaScore - a.bordaScore;
      }
      if (a.averageRank !== b.averageRank) {
        return a.averageRank - b.averageRank;
      }
      return a.itemId.localeCompare(b.itemId);
    });

    const rankings: DragRankItemAggregate[] = sorted.map((entry, idx) => ({
      ...entry,
      finalRank: idx + 1,
    }));

    return {
      blockId: block.id,
      blockType: "drag_rank",
      totalResponses,
      maxBordaPerResponse: itemCount,
      rankings,
    };
  }
}

export function createMatrixDragRankService(): InteractiveMatrixDragRankService {
  return new InteractiveMatrixDragRankService();
}
