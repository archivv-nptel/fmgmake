import { MatrixDragRankError, createMatrixDragRankService } from "../../../../../../../core/matrix-drag-rank";
import type {
  BlockType,
  CreateBlockInput,
  DragRankItem,
  InteractiveMatrixDragRankService,
  MatrixColumnOption,
  MatrixRowOption,
  MatrixSelectionMode,
  SubmitResponseInput,
} from "../../../../../../../core/matrix-drag-rank";

let defaultService = createMatrixDragRankService();

export function getDefaultMatrixDragRankService(): InteractiveMatrixDragRankService {
  return defaultService;
}

export function resetDefaultMatrixDragRankService(): void {
  defaultService = createMatrixDragRankService();
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function extractTenantId(request: Request): string | null {
  const raw = request.headers.get("x-tenant-id");
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBlockType(value: unknown): BlockType | undefined {
  if (value === "matrix" || value === "drag_rank") {
    return value;
  }
  return undefined;
}

function parseSelectionMode(value: unknown): MatrixSelectionMode {
  if (value === "single" || value === "multi") {
    return value;
  }
  throw new MatrixDragRankError("VALIDATION_ERROR", 'selectionMode must be "single" or "multi"', 400);
}

function parseMatrixRows(value: unknown): MatrixRowOption[] {
  if (!Array.isArray(value)) {
    throw new MatrixDragRankError("VALIDATION_ERROR", "rows must be an array", 400);
  }
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") {
      throw new MatrixDragRankError(
        "VALIDATION_ERROR",
        "Each matrix row must include string id and label",
        400
      );
    }
    return {
      id: entry.id,
      label: entry.label,
      description: typeof entry.description === "string" ? entry.description : undefined,
    };
  });
}

function parseMatrixColumns(value: unknown): MatrixColumnOption[] {
  if (!Array.isArray(value)) {
    throw new MatrixDragRankError("VALIDATION_ERROR", "columns must be an array", 400);
  }
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") {
      throw new MatrixDragRankError(
        "VALIDATION_ERROR",
        "Each matrix column must include string id and label",
        400
      );
    }
    return {
      id: entry.id,
      label: entry.label,
      value: typeof entry.value === "number" ? entry.value : undefined,
    };
  });
}

function parseDragRankItems(value: unknown): DragRankItem[] {
  if (!Array.isArray(value)) {
    throw new MatrixDragRankError("VALIDATION_ERROR", "items must be an array", 400);
  }
  return value.map((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") {
      throw new MatrixDragRankError(
        "VALIDATION_ERROR",
        "Each drag_rank item must include string id and label",
        400
      );
    }
    return {
      id: entry.id,
      label: entry.label,
      description: typeof entry.description === "string" ? entry.description : undefined,
    };
  });
}

function parseCreateBlockInput(tenantId: string, payload: Record<string, unknown>): CreateBlockInput {
  const blockType = parseBlockType(payload.type);
  const title = typeof payload.title === "string" ? payload.title : "";
  const description = typeof payload.description === "string" ? payload.description : undefined;

  switch (blockType) {
    case "matrix": {
      return {
        tenantId,
        type: "matrix",
        title,
        description,
        selectionMode: parseSelectionMode(payload.selectionMode),
        requiredRows: typeof payload.requiredRows === "boolean" ? payload.requiredRows : undefined,
        rows: parseMatrixRows(payload.rows),
        columns: parseMatrixColumns(payload.columns),
      };
    }
    case "drag_rank": {
      return {
        tenantId,
        type: "drag_rank",
        title,
        description,
        items: parseDragRankItems(payload.items),
      };
    }
    default: {
      throw new MatrixDragRankError("VALIDATION_ERROR", 'type must be "matrix" or "drag_rank"', 400);
    }
  }
}

function parseSubmitResponseInput(tenantId: string, payload: Record<string, unknown>): SubmitResponseInput {
  const blockId = typeof payload.blockId === "string" ? payload.blockId : "";
  const respondentId = typeof payload.respondentId === "string" ? payload.respondentId : "";

  if (isRecord(payload.selections)) {
    const selections: Record<string, readonly string[]> = {};
    for (const [rowId, cols] of Object.entries(payload.selections)) {
      if (!Array.isArray(cols) || !cols.every((item) => typeof item === "string")) {
        throw new MatrixDragRankError(
          "VALIDATION_ERROR",
          `Selections for row "${rowId}" must be an array of strings`,
          400
        );
      }
      selections[rowId] = cols;
    }
    return {
      tenantId,
      blockId,
      respondentId,
      selections,
    };
  }

  if (
    Array.isArray(payload.orderedItemIds) &&
    payload.orderedItemIds.every((item) => typeof item === "string")
  ) {
    return {
      tenantId,
      blockId,
      respondentId,
      orderedItemIds: payload.orderedItemIds,
    };
  }

  throw new MatrixDragRankError(
    "VALIDATION_ERROR",
    "submit_response requires either selections or orderedItemIds",
    400
  );
}

function handleError(error: unknown): Response {
  if (error instanceof MatrixDragRankError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.statusCode
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing matrix/drag-rank request",
      },
    },
    500
  );
}

export async function handleGet(
  request: Request,
  service: InteractiveMatrixDragRankService = defaultService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Missing required x-tenant-id header",
        },
      },
      401
    );
  }

  try {
    const url = new URL(request.url);
    const action = url.searchParams.get("action") ?? "list";
    const blockId = url.searchParams.get("blockId");

    if (!blockId) {
      const typeParam = url.searchParams.get("type");
      const parsedType = parseBlockType(typeParam);
      if (typeParam && !parsedType) {
        throw new MatrixDragRankError(
          "VALIDATION_ERROR",
          'type query parameter must be "matrix" or "drag_rank"',
          400
        );
      }
      const blocks = service.listBlocks(tenantId, parsedType ? { type: parsedType } : undefined);
      return jsonResponse({ blocks }, 200);
    }

    switch (action) {
      case "layout": {
        const viewportRaw = url.searchParams.get("viewportWidthPx");
        const viewportWidthPx = viewportRaw !== null ? Number(viewportRaw) : undefined;
        const prefersReducedMotion = url.searchParams.get("prefersReducedMotion") === "true";
        const layout = service.getRenderLayout(tenantId, blockId, {
          viewportWidthPx,
          prefersReducedMotion,
        });
        return jsonResponse({ layout }, 200);
      }
      case "aggregate": {
        const aggregation = service.aggregateBlock(tenantId, blockId);
        return jsonResponse({ aggregation }, 200);
      }
      case "get":
      case "list": {
        const block = service.getBlock(tenantId, blockId);
        return jsonResponse({ block }, 200);
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", `Unsupported GET action "${action}"`, 400);
      }
    }
  } catch (error: unknown) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  service: InteractiveMatrixDragRankService = defaultService
): Promise<Response> {
  const tenantId = extractTenantId(request);
  if (!tenantId) {
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Missing required x-tenant-id header",
        },
      },
      401
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request body must be valid JSON",
        },
      },
      400
    );
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request body must be a JSON object",
        },
      },
      400
    );
  }

  try {
    const action = typeof parsedBody.action === "string" ? parsedBody.action : "create_block";

    switch (action) {
      case "create_block": {
        const input = parseCreateBlockInput(tenantId, parsedBody);
        const block = service.createBlock(input);
        return jsonResponse({ block }, 201);
      }
      case "submit_response": {
        const input = parseSubmitResponseInput(tenantId, parsedBody);
        const response = service.submitResponse(input);
        return jsonResponse({ response }, 201);
      }
      case "render_layout": {
        const blockId = typeof parsedBody.blockId === "string" ? parsedBody.blockId : "";
        const viewportWidthPx =
          typeof parsedBody.viewportWidthPx === "number" ? parsedBody.viewportWidthPx : undefined;
        const prefersReducedMotion =
          typeof parsedBody.prefersReducedMotion === "boolean" ? parsedBody.prefersReducedMotion : undefined;
        const layout = service.getRenderLayout(tenantId, blockId, {
          viewportWidthPx,
          prefersReducedMotion,
        });
        return jsonResponse({ layout }, 200);
      }
      case "aggregate": {
        const blockId = typeof parsedBody.blockId === "string" ? parsedBody.blockId : "";
        const aggregation = service.aggregateBlock(tenantId, blockId);
        return jsonResponse({ aggregation }, 200);
      }
      default: {
        throw new MatrixDragRankError("VALIDATION_ERROR", `Unsupported POST action "${action}"`, 400);
      }
    }
  } catch (error: unknown) {
    return handleError(error);
  }
}
