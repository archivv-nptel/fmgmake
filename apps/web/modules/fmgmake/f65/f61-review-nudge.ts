import { derivePurposeKeyHex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { ReviewNudgeCreateInput } from "./schemas";

const BIASED_COPY_PATTERNS: readonly RegExp[] = [
  /\b5[\s-]*star/i,
  /\bfive[\s-]*star/i,
  /\bonly\s+if\s+you\s+(love|loved|like|enjoyed)/i,
  /\bgift\s*card\b/i,
  /\bpositive\s+review\b/i,
  /\bdiscount\s+for\s+(a\s+)?review\b/i,
];

export class FtcReviewPolicyError extends Error {
  public readonly statusCode: number;

  constructor(message: string) {
    super(message);
    this.name = "FtcReviewPolicyError";
    this.statusCode = 400;
  }
}

export interface ReviewNudgeEvaluation {
  readonly deepLinkUrl: string;
  readonly ftcNonGatedCompliant: true;
  readonly neutralWordingPassed: true;
  readonly trackingSigHmac: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.growth.review_nudge.configured.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly campaignKey: string;
      readonly targetPlatform: string;
      readonly deepLinkUrl: string;
    };
  };
}

function buildPlatformDeepLink(platform: ReviewNudgeCreateInput["targetPlatform"], slug: string): string {
  const safeSlug = encodeURIComponent(slug);
  if (platform === "g2") {
    return `https://www.g2.com/products/${safeSlug}/take_survey`;
  }
  if (platform === "trustpilot") {
    return `https://www.trustpilot.com/evaluate/${safeSlug}`;
  }
  if (platform === "app_store") {
    return `https://apps.apple.com/app/id${safeSlug}?action=write-review`;
  }
  return `https://play.google.com/store/apps/details?id=${safeSlug}&showAllReviews=true`;
}

export async function evaluateReviewNudge(
  tenantId: string,
  input: ReviewNudgeCreateInput,
  signingSecret: string
): Promise<ReviewNudgeEvaluation> {
  if (input.gatedToPromotersOnly) {
    throw new FtcReviewPolicyError(
      "FTC non-gated rule violation: review nudges must not restrict review links strictly to positive respondents"
    );
  }

  for (const pattern of BIASED_COPY_PATTERNS) {
    if (pattern.test(input.promptCopy)) {
      throw new FtcReviewPolicyError(
        "Neutral wording lint failed: remove 5-star demands, selective gating phrases, or review incentives"
      );
    }
  }

  const deepLinkUrl = buildPlatformDeepLink(input.targetPlatform, input.productSlug);
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const trackingSigHmac = await signHmacSha256(
    hmacKey,
    JSON.stringify({
      tenantId,
      campaignKey: input.campaignKey,
      targetPlatform: input.targetPlatform,
      deepLinkUrl,
    })
  );

  return {
    deepLinkUrl,
    ftcNonGatedCompliant: true,
    neutralWordingPassed: true,
    trackingSigHmac,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.growth.review_nudge.configured.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f61`,
      id: `rev-${trackingSigHmac.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        campaignKey: input.campaignKey,
        targetPlatform: input.targetPlatform,
        deepLinkUrl,
      },
    },
  };
}

export async function verifyReviewNudgeSignature(
  signingSecret: string,
  payloadJson: string,
  signatureHex: string
): Promise<boolean> {
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  return verifyHmacSha256(hmacKey, payloadJson, signatureHex);
}
