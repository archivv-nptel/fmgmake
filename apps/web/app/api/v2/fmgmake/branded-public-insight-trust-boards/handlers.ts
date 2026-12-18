import {
  PublicInsightBoardError,
  createPublicInsightBoardService,
} from "../../../../../../../core/public-insight-boards";
import type {
  AddInsightItemInput,
  ApprovalDecision,
  ApproveItemInput,
  BoardBrandConfig,
  CreateBoardInput,
  PublicInsightBoardService,
  PublishBoardInput,
} from "../../../../../../../core/public-insight-boards";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: JsonRecord, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new PublicInsightBoardError("INVALID_INPUT", `Missing or invalid string field "${key}"`, 400);
  }
  return value;
}

function readOptionalString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new PublicInsightBoardError("INVALID_INPUT", `Field "${key}" must be a string when provided`, 400);
  }
  return value;
}

function readOptionalBoolean(record: JsonRecord, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new PublicInsightBoardError("INVALID_INPUT", `Field "${key}" must be a boolean when provided`, 400);
  }
  return value;
}

function parseBrandConfig(record: JsonRecord): BoardBrandConfig {
  const brandValue = record.brand;
  if (!isRecord(brandValue)) {
    throw new PublicInsightBoardError("INVALID_INPUT", 'Missing or invalid object field "brand"', 400);
  }
  const slug = readRequiredString(brandValue, "slug");
  const brandTitle = readRequiredString(brandValue, "brandTitle");
  const accentColor = readRequiredString(brandValue, "accentColor");
  const logoUrl = readOptionalString(brandValue, "logoUrl");

  return {
    slug,
    brandTitle,
    accentColor,
    ...(logoUrl !== undefined ? { logoUrl } : {}),
  };
}

function parseCreateBoardInput(body: JsonRecord): CreateBoardInput {
  const tenantId = readRequiredString(body, "tenantId");
  const actorId = readRequiredString(body, "actorId");
  const boardId = readOptionalString(body, "boardId");
  const brand = parseBrandConfig(body);

  return {
    tenantId,
    actorId,
    brand,
    ...(boardId !== undefined ? { boardId } : {}),
  };
}

function parseAddInsightItemInput(body: JsonRecord): AddInsightItemInput {
  const tenantId = readRequiredString(body, "tenantId");
  const boardId = readRequiredString(body, "boardId");
  const themeId = readRequiredString(body, "themeId");
  const themeTitle = readRequiredString(body, "themeTitle");
  const youSaidVerbatim = readRequiredString(body, "youSaidVerbatim");
  const weDidSummary = readRequiredString(body, "weDidSummary");
  const itemId = readOptionalString(body, "itemId");
  const sensitive = readOptionalBoolean(body, "sensitive");
  const flaggedReason = readOptionalString(body, "flaggedReason");

  return {
    tenantId,
    boardId,
    themeId,
    themeTitle,
    youSaidVerbatim,
    weDidSummary,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(sensitive !== undefined ? { sensitive } : {}),
    ...(flaggedReason !== undefined ? { flaggedReason } : {}),
  };
}

function parseApprovalDecision(value: unknown): ApprovalDecision {
  if (value === "approve" || value === "reject") {
    return value;
  }
  throw new PublicInsightBoardError("INVALID_INPUT", 'Field "decision" must be "approve" or "reject"', 400);
}

function parseApproveItemInput(body: JsonRecord): ApproveItemInput {
  return {
    tenantId: readRequiredString(body, "tenantId"),
    boardId: readRequiredString(body, "boardId"),
    itemId: readRequiredString(body, "itemId"),
    reviewerId: readRequiredString(body, "reviewerId"),
    decision: parseApprovalDecision(body.decision),
  };
}

function parsePublishBoardInput(body: JsonRecord): PublishBoardInput {
  return {
    tenantId: readRequiredString(body, "tenantId"),
    boardId: readRequiredString(body, "boardId"),
    publisherId: readRequiredString(body, "publisherId"),
  };
}

function jsonErrorResponse(error: unknown): Response {
  if (error instanceof PublicInsightBoardError) {
    return Response.json(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.statusCode }
    );
  }
  return Response.json(
    {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected error processing public insight board request",
      },
    },
    { status: 500 }
  );
}

async function readJsonBody(request: Request): Promise<JsonRecord> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new PublicInsightBoardError("INVALID_INPUT", "Request body must be valid JSON", 400);
  }

  if (!isRecord(parsed)) {
    throw new PublicInsightBoardError("INVALID_INPUT", "Request body must be a JSON object", 400);
  }
  return parsed;
}

export interface BoardRouteHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
}

export function createBoardRouteHandlers(
  service: PublicInsightBoardService = createPublicInsightBoardService()
): BoardRouteHandlers {
  const handleGet = async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";
      const boardId = url.searchParams.get("boardId")?.trim() ?? "";
      const view = url.searchParams.get("view")?.trim() ?? "state";

      if (!tenantId || !boardId) {
        throw new PublicInsightBoardError(
          "INVALID_INPUT",
          'Query parameters "tenantId" and "boardId" are required',
          400
        );
      }

      if (view === "public") {
        const publicExport = service.getPublicExport(tenantId, boardId);
        return Response.json({ ok: true, data: publicExport }, { status: 200 });
      }

      const state = service.getBoardState(tenantId, boardId);
      return Response.json({ ok: true, data: state }, { status: 200 });
    } catch (error: unknown) {
      return jsonErrorResponse(error);
    }
  };

  const handlePost = async (request: Request): Promise<Response> => {
    try {
      const body = await readJsonBody(request);
      const action = body.action;

      if (action === "create_board") {
        const board = service.createBoard(parseCreateBoardInput(body));
        return Response.json({ ok: true, data: board }, { status: 201 });
      }

      if (action === "add_insight_item") {
        const item = service.addInsightItem(parseAddInsightItemInput(body));
        return Response.json({ ok: true, data: item }, { status: 201 });
      }

      if (action === "approve_item") {
        const item = service.approveItem(parseApproveItemInput(body));
        return Response.json({ ok: true, data: item }, { status: 200 });
      }

      if (action === "publish_board") {
        const result = service.publishBoard(parsePublishBoardInput(body));
        return Response.json({ ok: true, data: result }, { status: 200 });
      }

      throw new PublicInsightBoardError(
        "INVALID_INPUT",
        'Unsupported or missing "action"; expected create_board, add_insight_item, approve_item, or publish_board',
        400
      );
    } catch (error: unknown) {
      return jsonErrorResponse(error);
    }
  };

  return { handleGet, handlePost };
}

const defaultHandlers = createBoardRouteHandlers();

export async function handleGetBoardRequest(request: Request): Promise<Response> {
  return defaultHandlers.handleGet(request);
}

export async function handlePostBoardRequest(request: Request): Promise<Response> {
  return defaultHandlers.handlePost(request);
}
