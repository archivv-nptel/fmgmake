import { sha256Hex } from "../crypto";
import type { TrustBoardRecord } from "./prisma-repositories";
import type { TrustBoardCreateInput } from "./schemas";

export class TrustBoardGateError extends Error {
  readonly code: "manual_approval_required";
  readonly status: 409;

  constructor(message: string) {
    super(message);
    this.name = "TrustBoardGateError";
    this.code = "manual_approval_required";
    this.status = 409;
  }
}

export interface SanitizedTrustBoardItem {
  readonly theme: string;
  readonly actionTaken: string;
  readonly quote: string;
  readonly sensitive: boolean;
  readonly manuallyApproved: boolean;
}

export interface TrustBoardCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f72.trust_board.published";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly boardSlug: string;
    readonly itemCount: number;
    readonly piiRedactionCount: number;
    readonly zeroPiiVerified: boolean;
    readonly boardDigestSha256: string;
  };
}

export interface TrustBoardEvaluationResult {
  readonly recordData: Omit<TrustBoardRecord, "id" | "createdAt" | "updatedAt">;
  readonly publishedItems: readonly SanitizedTrustBoardItem[];
  readonly event: TrustBoardCloudEvent;
}

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_PATTERN = /\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;

function redactPii(text: string): { readonly redacted: string; readonly count: number } {
  let count = 0;
  const replaceWith = (pattern: RegExp, token: string, value: string): string =>
    value.replaceAll(pattern, () => {
      count += 1;
      return token;
    });

  let redacted = replaceWith(EMAIL_PATTERN, "[REDACTED_EMAIL]", text);
  redacted = replaceWith(SSN_PATTERN, "[REDACTED_SSN]", redacted);
  redacted = replaceWith(PHONE_PATTERN, "[REDACTED_PHONE]", redacted);
  return { redacted, count };
}

function hasResidualPii(text: string): boolean {
  EMAIL_PATTERN.lastIndex = 0;
  PHONE_PATTERN.lastIndex = 0;
  SSN_PATTERN.lastIndex = 0;
  return EMAIL_PATTERN.test(text) || PHONE_PATTERN.test(text) || SSN_PATTERN.test(text);
}

export async function buildBrandedTrustBoard(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: TrustBoardCreateInput;
  readonly degraded?: boolean;
}): Promise<TrustBoardEvaluationResult> {
  const unapprovedSensitive = params.input.items.find((item) => item.sensitive && !item.manuallyApproved);
  if (unapprovedSensitive) {
    throw new TrustBoardGateError(
      `Sensitive quote under theme "${unapprovedSensitive.theme}" requires manual approval before publishing.`
    );
  }

  let piiRedactionCount = 0;
  const publishedItems: SanitizedTrustBoardItem[] = params.input.items.map((item) => {
    const cleanQuote = redactPii(item.quote);
    const cleanAction = redactPii(item.actionTaken);
    piiRedactionCount += cleanQuote.count + cleanAction.count;
    return {
      theme: item.theme,
      actionTaken: cleanAction.redacted,
      quote: cleanQuote.redacted,
      sensitive: item.sensitive,
      manuallyApproved: item.manuallyApproved,
    };
  });

  const zeroPiiVerified = publishedItems.every(
    (item) => !hasResidualPii(item.quote) && !hasResidualPii(item.actionTaken)
  );

  const boardDigestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId: params.tenantId,
      boardSlug: params.input.boardSlug,
      title: params.input.title,
      publishedItems,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      boardSlug: params.input.boardSlug,
      title: params.input.title,
      publishedItemsJson: publishedItems,
      piiRedactionCount,
      manualApprovalPassed: true,
      zeroPiiVerified,
      boardDigestSha256,
      degraded: Boolean(params.degraded) || !zeroPiiVerified,
      createdBy: params.actorId,
    },
    publishedItems,
    event: {
      specversion: "1.0",
      id: `f72-${boardDigestSha256.slice(0, 16)}`,
      source: "/api/v2/fmgmake/branded-public-insight-trust-boards",
      type: "fmgmake.r22.f72.trust_board.published",
      time: new Date().toISOString(),
      subject: params.input.boardSlug,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        boardSlug: params.input.boardSlug,
        itemCount: publishedItems.length,
        piiRedactionCount,
        zeroPiiVerified,
        boardDigestSha256,
      },
    },
  };
}
