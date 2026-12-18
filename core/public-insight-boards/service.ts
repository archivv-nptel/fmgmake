import type {
  AddInsightItemInput,
  ApproveItemInput,
  BoardBrandConfig,
  BoardStateView,
  CreateBoardInput,
  InsightItemStatus,
  InsightQuoteItem,
  PiiCategory,
  PiiRedactionMatch,
  PiiScrubResult,
  PublicInsightBoard,
  PublicInsightBoardErrorCode,
  PublishBoardInput,
  PublishBoardResult,
  R05ChangelogEntry,
  R05ChangelogExport,
} from "./types";

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

interface PiiPatternRule {
  readonly category: PiiCategory;
  readonly pattern: RegExp;
  readonly token: string;
}

const PII_PATTERN_RULES: readonly PiiPatternRule[] = [
  {
    category: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    token: "[REDACTED_EMAIL]",
  },
  {
    category: "ssn",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    token: "[REDACTED_SSN]",
  },
  {
    category: "credit_card",
    pattern: /\b\d{4}(?:[ -]?\d{4}){2,3}\b|\b\d{13,19}\b/g,
    token: "[REDACTED_CARD]",
  },
  {
    category: "ip_address",
    pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    token: "[REDACTED_IP]",
  },
  {
    category: "phone",
    pattern: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
    token: "[REDACTED_PHONE]",
  },
] as const;

export class PublicInsightBoardError extends Error {
  readonly code: PublicInsightBoardErrorCode;
  readonly statusCode: number;

  constructor(code: PublicInsightBoardErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "PublicInsightBoardError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function computeFnv1aHash(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function scrubPiiVerbatim(text: string): PiiScrubResult {
  let current = text;
  let totalCount = 0;
  const matches: PiiRedactionMatch[] = [];

  for (const rule of PII_PATTERN_RULES) {
    let count = 0;
    current = current.replace(rule.pattern, () => {
      count += 1;
      return rule.token;
    });
    if (count > 0) {
      totalCount += count;
      matches.push({
        category: rule.category,
        count,
        token: rule.token,
      });
    }
  }

  return {
    scrubbedText: current,
    hadPii: totalCount > 0,
    redactionCount: totalCount,
    matches,
  };
}

function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new PublicInsightBoardError("INVALID_INPUT", `${fieldName} must be a non-empty string`, 400);
  }
  return trimmed;
}

function normalizeBrandConfig(brand: BoardBrandConfig): BoardBrandConfig {
  const slug = requireNonEmpty(brand.slug, "brand.slug").toLowerCase();
  if (slug.length < 2 || slug.length > 64 || !SLUG_PATTERN.test(slug)) {
    throw new PublicInsightBoardError(
      "INVALID_INPUT",
      "brand.slug must be 2-64 lowercase alphanumeric characters or hyphens",
      400
    );
  }

  const brandTitle = requireNonEmpty(brand.brandTitle, "brand.brandTitle");
  const accentColor = requireNonEmpty(brand.accentColor, "brand.accentColor");
  if (!HEX_COLOR_PATTERN.test(accentColor)) {
    throw new PublicInsightBoardError(
      "INVALID_INPUT",
      "brand.accentColor must be a 6-digit hex color (e.g. #1A73E8)",
      400
    );
  }

  if (brand.logoUrl !== undefined) {
    const logoUrl = brand.logoUrl.trim();
    if (logoUrl && !logoUrl.startsWith("https://") && !logoUrl.startsWith("http://")) {
      throw new PublicInsightBoardError(
        "INVALID_INPUT",
        "brand.logoUrl must start with https:// or http://",
        400
      );
    }
    if (logoUrl) {
      return { slug, brandTitle, accentColor, logoUrl };
    }
  }

  return { slug, brandTitle, accentColor };
}

function mergePiiCategories(
  first: readonly PiiRedactionMatch[],
  second: readonly PiiRedactionMatch[]
): readonly PiiCategory[] {
  const categorySet = new Set<PiiCategory>();
  for (const match of first) {
    categorySet.add(match.category);
  }
  for (const match of second) {
    categorySet.add(match.category);
  }
  return Array.from(categorySet).toSorted((a, b) => a.localeCompare(b));
}

function isSensitiveUnapproved(item: InsightQuoteItem): boolean {
  if (!item.sensitive) {
    return false;
  }
  return item.status !== "approved" && item.status !== "published";
}

function buildBoardKey(tenantId: string, boardId: string): string {
  return `${tenantId}::${boardId}`;
}

function buildSlugKey(tenantId: string, slug: string): string {
  return `${tenantId}::${slug}`;
}

function buildSnapshotHash(board: PublicInsightBoard, entries: readonly R05ChangelogEntry[]): string {
  const canonicalPayload = JSON.stringify({
    schemaVersion: "r05.changelog.v1",
    boardId: board.boardId,
    slug: board.brand.slug,
    brandTitle: board.brand.brandTitle,
    accentColor: board.brand.accentColor,
    logoUrl: board.brand.logoUrl ?? null,
    entries: entries.map((entry) => ({
      entryId: entry.entryId,
      themeId: entry.themeId,
      themeTitle: entry.themeTitle,
      youSaid: entry.youSaid,
      weDid: entry.weDid,
    })),
  });
  return `fnv1a-${computeFnv1aHash(canonicalPayload)}`;
}

export interface PublicInsightBoardServiceOptions {
  readonly now?: () => Date;
}

export class PublicInsightBoardService {
  private readonly boards = new Map<string, PublicInsightBoard>();
  private readonly tenantSlugIndex = new Map<string, string>();
  private readonly now: () => Date;
  private boardSequence = 0;
  private itemSequence = 0;

  constructor(options?: PublicInsightBoardServiceOptions) {
    this.now = options?.now ?? (() => new Date());
  }

  createBoard(input: CreateBoardInput): PublicInsightBoard {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const actorId = requireNonEmpty(input.actorId, "actorId");
    const brand = normalizeBrandConfig(input.brand);
    const boardId = this.resolveBoardId(input.boardId);

    const boardKey = buildBoardKey(tenantId, boardId);
    if (this.boards.has(boardKey)) {
      throw new PublicInsightBoardError(
        "BOARD_ALREADY_EXISTS",
        `Board "${boardId}" already exists for tenant "${tenantId}"`,
        409
      );
    }

    const slugKey = buildSlugKey(tenantId, brand.slug);
    if (this.tenantSlugIndex.has(slugKey)) {
      throw new PublicInsightBoardError(
        "SLUG_ALREADY_EXISTS",
        `Slug "${brand.slug}" is already in use for tenant "${tenantId}"`,
        409
      );
    }

    const timestamp = this.now().toISOString();
    const board: PublicInsightBoard = {
      boardId,
      tenantId,
      brand,
      status: "draft",
      items: [],
      createdBy: actorId,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.boards.set(boardKey, board);
    this.tenantSlugIndex.set(slugKey, boardId);
    return board;
  }

  addInsightItem(input: AddInsightItemInput): InsightQuoteItem {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const boardId = requireNonEmpty(input.boardId, "boardId");
    const themeId = requireNonEmpty(input.themeId, "themeId");
    const themeTitle = requireNonEmpty(input.themeTitle, "themeTitle");
    const rawYouSaid = requireNonEmpty(input.youSaidVerbatim, "youSaidVerbatim");
    const rawWeDid = requireNonEmpty(input.weDidSummary, "weDidSummary");

    const board = this.requireTenantBoard(tenantId, boardId);
    const itemId = this.resolveItemId(input.itemId);
    const duplicate = board.items.some((existing) => existing.itemId === itemId);
    if (duplicate) {
      throw new PublicInsightBoardError(
        "ITEM_ALREADY_EXISTS",
        `Item "${itemId}" already exists on board "${boardId}"`,
        409
      );
    }

    const scrubbedYouSaid = scrubPiiVerbatim(rawYouSaid);
    const scrubbedWeDid = scrubPiiVerbatim(rawWeDid);
    const trimmedReason = input.flaggedReason?.trim();
    const sensitive = Boolean(input.sensitive) || Boolean(trimmedReason);
    const initialStatus: InsightItemStatus = sensitive ? "pending_review" : "draft";
    const timestamp = this.now().toISOString();

    const item: InsightQuoteItem = {
      itemId,
      boardId,
      tenantId,
      themeId,
      themeTitle,
      youSaid: scrubbedYouSaid.scrubbedText,
      weDid: scrubbedWeDid.scrubbedText,
      sensitive,
      status: initialStatus,
      piiRedactionCount: scrubbedYouSaid.redactionCount + scrubbedWeDid.redactionCount,
      piiCategoriesRedacted: mergePiiCategories(scrubbedYouSaid.matches, scrubbedWeDid.matches),
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(trimmedReason ? { flaggedReason: trimmedReason } : {}),
    };

    const updatedBoard: PublicInsightBoard = {
      ...board,
      items: [...board.items, item],
      updatedAt: timestamp,
    };
    this.boards.set(buildBoardKey(tenantId, boardId), updatedBoard);
    return item;
  }

  approveItem(input: ApproveItemInput): InsightQuoteItem {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const boardId = requireNonEmpty(input.boardId, "boardId");
    const itemId = requireNonEmpty(input.itemId, "itemId");
    const reviewerId = requireNonEmpty(input.reviewerId, "reviewerId");

    const board = this.requireTenantBoard(tenantId, boardId);
    const target = board.items.find((item) => item.itemId === itemId);
    if (!target) {
      throw new PublicInsightBoardError(
        "ITEM_NOT_FOUND",
        `Item "${itemId}" was not found on board "${boardId}"`,
        404
      );
    }

    const timestamp = this.now().toISOString();
    const updatedItem = this.applyReviewDecision(target, input.decision, reviewerId, timestamp);

    const updatedItems = board.items.map((item) => (item.itemId === itemId ? updatedItem : item));
    const updatedBoard: PublicInsightBoard = {
      ...board,
      items: updatedItems,
      updatedAt: timestamp,
    };
    this.boards.set(buildBoardKey(tenantId, boardId), updatedBoard);
    return updatedItem;
  }

  publishBoard(input: PublishBoardInput): PublishBoardResult {
    const tenantId = requireNonEmpty(input.tenantId, "tenantId");
    const boardId = requireNonEmpty(input.boardId, "boardId");
    const publisherId = requireNonEmpty(input.publisherId, "publisherId");

    const board = this.requireTenantBoard(tenantId, boardId);
    if (board.items.length === 0) {
      throw new PublicInsightBoardError(
        "EMPTY_BOARD",
        `Board "${boardId}" has no insight items to publish`,
        400
      );
    }

    const blockingItems = board.items.filter((item) => isSensitiveUnapproved(item));
    if (blockingItems.length > 0) {
      const blockingIds = blockingItems.map((item) => item.itemId).join(", ");
      throw new PublicInsightBoardError(
        "UNAPPROVED_SENSITIVE_ITEMS",
        `Cannot publish board "${boardId}": unapproved sensitive quotes remain (${blockingIds})`,
        409
      );
    }

    const timestamp = this.now().toISOString();
    const publishedItems = board.items.map((item) => this.toPublishedItem(item, timestamp));
    const changelogExport = this.buildChangelogExport(board, publishedItems, timestamp);

    const updatedBoard: PublicInsightBoard = {
      ...board,
      status: "published",
      items: publishedItems,
      updatedAt: timestamp,
      lastPublishedAt: timestamp,
      lastPublishedBy: publisherId,
      latestExport: changelogExport,
    };
    this.boards.set(buildBoardKey(tenantId, boardId), updatedBoard);

    return {
      board: updatedBoard,
      changelogExport,
    };
  }

  getBoardState(tenantId: string, boardId: string): BoardStateView {
    const cleanTenantId = requireNonEmpty(tenantId, "tenantId");
    const cleanBoardId = requireNonEmpty(boardId, "boardId");
    const board = this.requireTenantBoard(cleanTenantId, cleanBoardId);

    const pendingSensitiveCount = board.items.filter((item) => isSensitiveUnapproved(item)).length;
    const canPublish = board.items.length > 0 && pendingSensitiveCount === 0;

    return {
      board,
      pendingSensitiveCount,
      canPublish,
      ...(board.latestExport ? { publicExport: board.latestExport } : {}),
    };
  }

  getPublicExport(tenantId: string, boardId: string): R05ChangelogExport {
    const state = this.getBoardState(tenantId, boardId);
    if (!state.publicExport) {
      throw new PublicInsightBoardError(
        "BOARD_NOT_PUBLISHED",
        `Board "${boardId}" has not been published yet`,
        404
      );
    }
    return state.publicExport;
  }

  private resolveBoardId(boardId?: string): string {
    if (boardId !== undefined) {
      return requireNonEmpty(boardId, "boardId");
    }
    this.boardSequence += 1;
    return `board-${String(this.boardSequence).padStart(4, "0")}`;
  }

  private resolveItemId(itemId?: string): string {
    if (itemId !== undefined) {
      return requireNonEmpty(itemId, "itemId");
    }
    this.itemSequence += 1;
    return `item-${String(this.itemSequence).padStart(4, "0")}`;
  }

  private requireTenantBoard(tenantId: string, boardId: string): PublicInsightBoard {
    const board = this.boards.get(buildBoardKey(tenantId, boardId));
    if (!board) {
      throw new PublicInsightBoardError(
        "BOARD_NOT_FOUND",
        `Board "${boardId}" was not found for tenant "${tenantId}"`,
        404
      );
    }
    return board;
  }

  private applyReviewDecision(
    target: InsightQuoteItem,
    decision: "approve" | "reject",
    reviewerId: string,
    timestamp: string
  ): InsightQuoteItem {
    if (decision === "approve") {
      return {
        ...target,
        status: "approved",
        approvedBy: reviewerId,
        approvedAt: timestamp,
        updatedAt: timestamp,
      };
    }

    const { approvedBy: _prevBy, approvedAt: _prevAt, ...rest } = target;
    return {
      ...rest,
      status: "draft",
      updatedAt: timestamp,
    };
  }

  private toPublishedItem(item: InsightQuoteItem, timestamp: string): InsightQuoteItem {
    const reScrubbedYouSaid = scrubPiiVerbatim(item.youSaid);
    const reScrubbedWeDid = scrubPiiVerbatim(item.weDid);
    return {
      ...item,
      youSaid: reScrubbedYouSaid.scrubbedText,
      weDid: reScrubbedWeDid.scrubbedText,
      status: "published",
      updatedAt: timestamp,
    };
  }

  private buildChangelogExport(
    board: PublicInsightBoard,
    publishedItems: readonly InsightQuoteItem[],
    publishedAt: string
  ): R05ChangelogExport {
    const sortedEntries: R05ChangelogEntry[] = publishedItems
      .map((item) => ({
        entryId: item.itemId,
        themeId: item.themeId,
        themeTitle: item.themeTitle,
        youSaid: item.youSaid,
        weDid: item.weDid,
        publishedAt,
      }))
      .toSorted((a, b) => a.entryId.localeCompare(b.entryId));

    const snapshotHash = buildSnapshotHash(board, sortedEntries);

    return {
      schemaVersion: "r05.changelog.v1",
      boardId: board.boardId,
      slug: board.brand.slug,
      brandTitle: board.brand.brandTitle,
      accentColor: board.brand.accentColor,
      ...(board.brand.logoUrl ? { logoUrl: board.brand.logoUrl } : {}),
      publishedAt,
      entryCount: sortedEntries.length,
      entries: sortedEntries,
      snapshotHash,
    };
  }
}

export function createPublicInsightBoardService(
  options?: PublicInsightBoardServiceOptions
): PublicInsightBoardService {
  return new PublicInsightBoardService(options);
}
