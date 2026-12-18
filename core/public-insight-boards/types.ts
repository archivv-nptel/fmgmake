export const INSIGHT_ITEM_STATUSES = ["draft", "pending_review", "approved", "published"] as const;

export type InsightItemStatus = (typeof INSIGHT_ITEM_STATUSES)[number];

export const BOARD_STATUSES = ["draft", "published"] as const;

export type BoardStatus = (typeof BOARD_STATUSES)[number];

export const PII_CATEGORIES = ["email", "ssn", "credit_card", "ip_address", "phone"] as const;

export type PiiCategory = (typeof PII_CATEGORIES)[number];

export const APPROVAL_DECISIONS = ["approve", "reject"] as const;

export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const BOARD_POST_ACTIONS = [
  "create_board",
  "add_insight_item",
  "approve_item",
  "publish_board",
] as const;

export type BoardPostAction = (typeof BOARD_POST_ACTIONS)[number];

export type PublicInsightBoardErrorCode =
  | "INVALID_INPUT"
  | "BOARD_NOT_FOUND"
  | "ITEM_NOT_FOUND"
  | "BOARD_ALREADY_EXISTS"
  | "SLUG_ALREADY_EXISTS"
  | "ITEM_ALREADY_EXISTS"
  | "EMPTY_BOARD"
  | "UNAPPROVED_SENSITIVE_ITEMS"
  | "BOARD_NOT_PUBLISHED";

export interface PiiRedactionMatch {
  readonly category: PiiCategory;
  readonly count: number;
  readonly token: string;
}

export interface PiiScrubResult {
  readonly scrubbedText: string;
  readonly hadPii: boolean;
  readonly redactionCount: number;
  readonly matches: readonly PiiRedactionMatch[];
}

export interface BoardBrandConfig {
  readonly slug: string;
  readonly brandTitle: string;
  readonly accentColor: string;
  readonly logoUrl?: string;
}

export interface CreateBoardInput {
  readonly tenantId: string;
  readonly boardId?: string;
  readonly brand: BoardBrandConfig;
  readonly actorId: string;
}

export interface InsightQuoteItem {
  readonly itemId: string;
  readonly boardId: string;
  readonly tenantId: string;
  readonly themeId: string;
  readonly themeTitle: string;
  readonly youSaid: string;
  readonly weDid: string;
  readonly sensitive: boolean;
  readonly flaggedReason?: string;
  readonly status: InsightItemStatus;
  readonly piiRedactionCount: number;
  readonly piiCategoriesRedacted: readonly PiiCategory[];
  readonly approvedBy?: string;
  readonly approvedAt?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AddInsightItemInput {
  readonly tenantId: string;
  readonly boardId: string;
  readonly itemId?: string;
  readonly themeId: string;
  readonly themeTitle: string;
  readonly youSaidVerbatim: string;
  readonly weDidSummary: string;
  readonly sensitive?: boolean;
  readonly flaggedReason?: string;
}

export interface ApproveItemInput {
  readonly tenantId: string;
  readonly boardId: string;
  readonly itemId: string;
  readonly reviewerId: string;
  readonly decision: ApprovalDecision;
}

export interface PublishBoardInput {
  readonly tenantId: string;
  readonly boardId: string;
  readonly publisherId: string;
}

export interface R05ChangelogEntry {
  readonly entryId: string;
  readonly themeId: string;
  readonly themeTitle: string;
  readonly youSaid: string;
  readonly weDid: string;
  readonly publishedAt: string;
}

export interface R05ChangelogExport {
  readonly schemaVersion: "r05.changelog.v1";
  readonly boardId: string;
  readonly slug: string;
  readonly brandTitle: string;
  readonly accentColor: string;
  readonly logoUrl?: string;
  readonly publishedAt: string;
  readonly entryCount: number;
  readonly entries: readonly R05ChangelogEntry[];
  readonly snapshotHash: string;
}

export interface PublicInsightBoard {
  readonly boardId: string;
  readonly tenantId: string;
  readonly brand: BoardBrandConfig;
  readonly status: BoardStatus;
  readonly items: readonly InsightQuoteItem[];
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastPublishedAt?: string;
  readonly lastPublishedBy?: string;
  readonly latestExport?: R05ChangelogExport;
}

export interface PublishBoardResult {
  readonly board: PublicInsightBoard;
  readonly changelogExport: R05ChangelogExport;
}

export interface BoardStateView {
  readonly board: PublicInsightBoard;
  readonly pendingSensitiveCount: number;
  readonly canPublish: boolean;
  readonly publicExport?: R05ChangelogExport;
}
