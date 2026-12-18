export type BlockType = "matrix" | "drag_rank";

export type MatrixSelectionMode = "single" | "multi";

export type RenderLayoutMode = "grid_table" | "stack_card" | "sortable_list";

export type MatrixDragRankErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION_ERROR";

export interface MatrixRowOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface MatrixColumnOption {
  readonly id: string;
  readonly label: string;
  readonly value?: number;
}

export interface DragRankItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface MatrixBlock {
  readonly id: string;
  readonly tenantId: string;
  readonly type: "matrix";
  readonly title: string;
  readonly description?: string;
  readonly selectionMode: MatrixSelectionMode;
  readonly requiredRows: boolean;
  readonly rows: readonly MatrixRowOption[];
  readonly columns: readonly MatrixColumnOption[];
  readonly createdAt: string;
}

export interface DragRankBlock {
  readonly id: string;
  readonly tenantId: string;
  readonly type: "drag_rank";
  readonly title: string;
  readonly description?: string;
  readonly items: readonly DragRankItem[];
  readonly createdAt: string;
}

export type InteractiveBlock = MatrixBlock | DragRankBlock;

export interface CreateMatrixBlockInput {
  readonly tenantId: string;
  readonly type: "matrix";
  readonly title: string;
  readonly description?: string;
  readonly selectionMode: MatrixSelectionMode;
  readonly requiredRows?: boolean;
  readonly rows: readonly MatrixRowOption[];
  readonly columns: readonly MatrixColumnOption[];
}

export interface CreateDragRankBlockInput {
  readonly tenantId: string;
  readonly type: "drag_rank";
  readonly title: string;
  readonly description?: string;
  readonly items: readonly DragRankItem[];
}

export type CreateBlockInput = CreateMatrixBlockInput | CreateDragRankBlockInput;

export interface ListBlocksFilter {
  readonly type?: BlockType;
}

export interface RenderLayoutOptions {
  readonly viewportWidthPx?: number;
  readonly prefersReducedMotion?: boolean;
}

export interface KeyboardShortcut {
  readonly key: string;
  readonly action: string;
  readonly announcement: string;
}

export interface FocusManagementConfig {
  readonly rovingTabIndex: boolean;
  readonly restoreFocusAfterReorder: boolean;
  readonly focusIndicatorContrastMin: number;
}

export interface RenderMatrixRowDescriptor {
  readonly rowId: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly inputType: "radio" | "checkbox";
  readonly columns: readonly {
    readonly columnId: string;
    readonly label: string;
    readonly ariaLabel: string;
  }[];
}

export interface RenderDragRankItemDescriptor {
  readonly itemId: string;
  readonly label: string;
  readonly defaultPosition: number;
  readonly ariaLabel: string;
  readonly moveUpAriaLabel: string;
  readonly moveDownAriaLabel: string;
}

export interface RenderLayoutDescriptor {
  readonly blockId: string;
  readonly blockType: BlockType;
  readonly wcagLevel: "2.2-AA";
  readonly layoutMode: RenderLayoutMode;
  readonly reason: string;
  readonly viewportWidthPx: number;
  readonly prefersReducedMotion: boolean;
  readonly ariaRole: "grid" | "group" | "listbox";
  readonly ariaLabel: string;
  readonly ariaLiveRegion: "polite";
  readonly minTouchTargetPx: number;
  readonly focusManagement: FocusManagementConfig;
  readonly keyboardShortcuts: readonly KeyboardShortcut[];
  readonly screenReaderInstructions: string;
  readonly matrixRows?: readonly RenderMatrixRowDescriptor[];
  readonly dragRankItems?: readonly RenderDragRankItemDescriptor[];
}

export interface SubmitMatrixResponseInput {
  readonly tenantId: string;
  readonly blockId: string;
  readonly respondentId: string;
  readonly selections: Readonly<Record<string, readonly string[]>>;
}

export interface SubmitDragRankResponseInput {
  readonly tenantId: string;
  readonly blockId: string;
  readonly respondentId: string;
  readonly orderedItemIds: readonly string[];
}

export type SubmitResponseInput = SubmitMatrixResponseInput | SubmitDragRankResponseInput;

export interface MatrixResponseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly blockId: string;
  readonly blockType: "matrix";
  readonly respondentId: string;
  readonly selections: Readonly<Record<string, readonly string[]>>;
  readonly submittedAt: string;
}

export interface DragRankResponseRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly blockId: string;
  readonly blockType: "drag_rank";
  readonly respondentId: string;
  readonly orderedItemIds: readonly string[];
  readonly submittedAt: string;
}

export type BlockResponseRecord = MatrixResponseRecord | DragRankResponseRecord;

export interface MatrixColumnAggregate {
  readonly columnId: string;
  readonly label: string;
  readonly count: number;
  readonly percentage: number;
}

export interface MatrixRowAggregate {
  readonly rowId: string;
  readonly label: string;
  readonly totalSelections: number;
  readonly topColumnId: string | null;
  readonly columns: readonly MatrixColumnAggregate[];
}

export interface MatrixAggregationResult {
  readonly blockId: string;
  readonly blockType: "matrix";
  readonly totalResponses: number;
  readonly rows: readonly MatrixRowAggregate[];
}

export interface DragRankItemAggregate {
  readonly itemId: string;
  readonly label: string;
  readonly finalRank: number;
  readonly bordaScore: number;
  readonly averageRank: number;
  readonly firstPlaceCount: number;
  readonly rankDistribution: Readonly<Record<string, number>>;
}

export interface DragRankAggregationResult {
  readonly blockId: string;
  readonly blockType: "drag_rank";
  readonly totalResponses: number;
  readonly maxBordaPerResponse: number;
  readonly rankings: readonly DragRankItemAggregate[];
}

export type BlockAggregationResult = MatrixAggregationResult | DragRankAggregationResult;
