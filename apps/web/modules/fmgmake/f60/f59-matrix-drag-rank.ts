import { sha256Hex } from "../crypto";
import type { MatrixDragBlockCreateInput } from "./schemas";

export const MOBILE_STACK_BREAKPOINT_PX = 640;

export class MatrixDragValidationError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "MatrixDragValidationError";
    this.statusCode = statusCode;
  }
}

export interface RankedItemAggregate {
  readonly itemId: string;
  readonly averageRank: number;
  readonly bordaPoints: number;
}

export interface MatrixDragEvaluation {
  readonly renderMode: "stack_card_mobile" | "grid_desktop";
  readonly wcagLevel: "WCAG_2_2_AA";
  readonly ariaKeyboardReady: boolean;
  readonly aggregates: readonly RankedItemAggregate[];
  readonly digestSha256: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.blocks.matrix_drag.scored.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly blockKey: string;
      readonly renderMode: string;
      readonly topItemId: string;
    };
  };
}

export async function evaluateMatrixDragBlock(
  tenantId: string,
  input: MatrixDragBlockCreateInput
): Promise<MatrixDragEvaluation> {
  const validItems = new Set(input.items);
  if (validItems.size !== input.items.length) {
    throw new MatrixDragValidationError("Duplicate item IDs are not allowed in block definition", 400);
  }

  const rankSums = new Map<string, number>();
  const bordaSums = new Map<string, number>();
  for (const item of input.items) {
    rankSums.set(item, 0);
    bordaSums.set(item, 0);
  }

  const itemCount = input.items.length;
  for (const sub of input.submissions) {
    const seen = new Set<string>();
    for (let idx = 0; idx < sub.orderedItemIds.length; idx += 1) {
      const itemId = sub.orderedItemIds[idx];
      if (!validItems.has(itemId)) {
        throw new MatrixDragValidationError(`Unknown item '${itemId}' submitted by ${sub.respondentId}`, 400);
      }
      if (seen.has(itemId)) {
        throw new MatrixDragValidationError(
          `Duplicate rank for item '${itemId}' submitted by ${sub.respondentId}`,
          400
        );
      }
      seen.add(itemId);
      rankSums.set(itemId, (rankSums.get(itemId) ?? 0) + (idx + 1));
      bordaSums.set(itemId, (bordaSums.get(itemId) ?? 0) + (itemCount - idx));
    }
  }

  const subCount = input.submissions.length;
  const aggregates: RankedItemAggregate[] = input.items
    .map((itemId) => ({
      itemId,
      averageRank: Number(((rankSums.get(itemId) ?? 0) / subCount).toFixed(2)),
      bordaPoints: bordaSums.get(itemId) ?? 0,
    }))
    .sort((a, b) => b.bordaPoints - a.bordaPoints);

  const renderMode = input.viewportWidth < MOBILE_STACK_BREAKPOINT_PX ? "stack_card_mobile" : "grid_desktop";
  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      blockKey: input.blockKey,
      renderMode,
      aggregates,
    })
  );

  return {
    renderMode,
    wcagLevel: "WCAG_2_2_AA",
    ariaKeyboardReady: true,
    aggregates,
    digestSha256,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.blocks.matrix_drag.scored.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f59`,
      id: `mtx-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        blockKey: input.blockKey,
        renderMode,
        topItemId: aggregates[0].itemId,
      },
    },
  };
}
