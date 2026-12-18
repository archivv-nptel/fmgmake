import type {
  ComplianceLintResult,
  ComplianceRuleCode,
  ComplianceViolation,
  CreateReviewNudgeConfigInput,
  EvaluateSurveyInput,
  EvaluateSurveyResult,
  NpsSegment,
  PlatformTarget,
  PlatformVelocityBreakdown,
  R03EventType,
  R03WebhookEvent,
  R03WebhookPayload,
  R26FunnelStage,
  R26TrackingMetadata,
  R26VelocityMetrics,
  RecordConversionInput,
  RecordConversionResult,
  ReviewBranchAction,
  ReviewDeepLink,
  ReviewNudgeConfig,
  ReviewPlatform,
} from "./types";
import { ReviewNudgeError } from "./types";

const DEFAULT_NEUTRAL_COPY =
  "Thank you for sharing your feedback. If you would like to share an honest review of your experience, you can use any of the links below.";

const ALL_PLATFORMS: readonly ReviewPlatform[] = ["g2", "trustpilot", "app_store", "play_store"];

interface LintRule {
  readonly ruleCode: ComplianceRuleCode;
  readonly pattern: RegExp;
  readonly reason: string;
  readonly remediation: string;
}

const FTC_LINT_RULES: readonly LintRule[] = [
  {
    ruleCode: "FTC_STAR_SOLICITATION",
    pattern:
      /\b(?:leave\s+(?:us\s+)?a\s+5[-\s]?star|give\s+(?:us\s+)?5\s+stars?|rate\s+us\s+5|5[-\s]?star\s+review|positive\s+review|glowing\s+review|top\s+rating|10\/10\s+review)\b/gi,
    reason:
      "Soliciting a specific high star rating or positive review violates FTC endorsement and review neutrality guidelines.",
    remediation: "Ask neutrally for an honest review without specifying a star rating or sentiment.",
  },
  {
    ruleCode: "FTC_CONDITIONAL_GATING",
    pattern:
      /\b(?:only\s+if\s+you\s+(?:loved|liked|enjoyed)|if\s+you\s+(?:loved|are\s+happy|had\s+a\s+great\s+experience)|satisfied\s+customers?\s+only|happy\s+customers?\s+only)\b/gi,
    reason:
      "Conditioning review invitations on positive sentiment constitutes prohibited review gating under FTC rules.",
    remediation: "Invite all respondents to share honest feedback regardless of sentiment.",
  },
  {
    ruleCode: "FTC_NEGATIVE_SUPPRESSION",
    pattern:
      /\b(?:don'?t\s+leave\s+a\s+(?:bad|negative)\s+review|instead\s+of\s+a\s+(?:bad|negative)\s+review|avoid\s+leaving\s+a\s+negative)\b/gi,
    reason:
      "Discouraging or suppressing negative reviews violates the FTC Consumer Review Fairness framework.",
    remediation: "Offer support channels alongside unrestricted access to public review platforms.",
  },
  {
    ruleCode: "FTC_CONDITIONAL_INCENTIVE",
    pattern:
      /\b(?:(?:gift\s+card|reward|discount|coupon|free\s+month|prize|bonus)\s+(?:for|if\s+you\s+leave)\s+(?:a\s+)?(?:5[-\s]?star|positive|good|great)\s+(?:review|rating))\b/gi,
    reason: "Offering incentives conditioned on positive ratings violates FTC review-integrity rules.",
    remediation: "Remove sentiment conditions from incentives or invite unincentivized honest reviews.",
  },
];

export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function lintReviewNudgeCopy(copy: string): ComplianceLintResult {
  const violations: ComplianceViolation[] = [];

  for (const rule of FTC_LINT_RULES) {
    const matches = copy.match(rule.pattern);
    if (matches) {
      for (const matchedPhrase of matches) {
        violations.push({
          ruleCode: rule.ruleCode,
          severity: "error",
          matchedPhrase,
          reason: rule.reason,
          remediation: rule.remediation,
        });
      }
    }
  }

  return {
    compliant: violations.length === 0,
    violations,
    suggestedNeutralCopy: DEFAULT_NEUTRAL_COPY,
  };
}

export function classifyNpsSegment(npsScore: number): NpsSegment {
  if (!Number.isInteger(npsScore) || npsScore < 0 || npsScore > 10) {
    throw new ReviewNudgeError("npsScore must be an integer between 0 and 10", 400, "VALIDATION_ERROR");
  }
  if (npsScore >= 9) {
    return "promoter";
  }
  if (npsScore >= 7) {
    return "passive";
  }
  return "detractor";
}

function getBranchActionForSegment(segment: NpsSegment): ReviewBranchAction {
  switch (segment) {
    case "promoter":
      return "nudge_deep_link";
    case "passive":
      return "neutral_review_option";
    case "detractor":
      return "feedback_with_open_review_access";
    default:
      return "neutral_review_option";
  }
}

export function buildReviewDeepLink(
  target: PlatformTarget,
  configId: string,
  attributionHash: string
): ReviewDeepLink {
  const encodedId = encodeURIComponent(target.destinationId.trim());
  const params = new URLSearchParams({
    utm_source: "in_app_survey",
    utm_medium: "review_nudge",
    utm_campaign: configId,
    r26_ref: attributionHash,
  });

  let baseUrl = "";
  switch (target.platform) {
    case "g2":
      baseUrl = `https://www.g2.com/products/${encodedId}/take_survey`;
      break;
    case "trustpilot":
      baseUrl = `https://www.trustpilot.com/evaluate/${encodedId}`;
      break;
    case "app_store":
      baseUrl = `https://apps.apple.com/app/id${encodedId}?action=write-review`;
      break;
    case "play_store":
      baseUrl = `https://play.google.com/store/apps/details?id=${encodedId}&reviewId=0`;
      break;
    default:
      throw new ReviewNudgeError(
        `Unsupported review platform: ${String(target.platform)}`,
        400,
        "VALIDATION_ERROR"
      );
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  return {
    platform: target.platform,
    url: `${baseUrl}${separator}${params.toString()}`,
    priority: target.priority,
  };
}

function validatePlatforms(platforms: readonly PlatformTarget[]): readonly PlatformTarget[] {
  const enabledTargets = platforms.filter((item) => item.enabled && item.destinationId.trim().length > 0);
  if (enabledTargets.length === 0) {
    throw new ReviewNudgeError(
      "At least one enabled review platform with a destinationId is required",
      400,
      "VALIDATION_ERROR"
    );
  }
  return enabledTargets.toSorted((left, right) => left.priority - right.priority);
}

function collectConfigComplianceViolations(
  input: CreateReviewNudgeConfigInput,
  neutralFallbackCopy: string
): ComplianceViolation[] {
  const violations: ComplianceViolation[] = [];

  if (input.blockNonPromoters) {
    violations.push({
      ruleCode: "FTC_REVIEW_GATING_BLOCKED",
      severity: "error",
      matchedPhrase: "blockNonPromoters=true",
      reason:
        "Blocking non-promoters from accessing public review links is prohibited review gating under FTC rules.",
      remediation: "Set blockNonPromoters to false so all respondents retain access to review links.",
    });
  }

  if (input.incentiveOffered && input.incentiveConditionedOnPositiveRating) {
    violations.push({
      ruleCode: "FTC_CONDITIONAL_INCENTIVE",
      severity: "error",
      matchedPhrase: "incentiveConditionedOnPositiveRating=true",
      reason: "Offering incentives conditioned on positive ratings violates FTC review compliance rules.",
      remediation: "Set incentiveConditionedOnPositiveRating to false or disable incentives.",
    });
  }

  const promptLint = lintReviewNudgeCopy(input.promptCopy);
  const fallbackLint = lintReviewNudgeCopy(neutralFallbackCopy);
  violations.push(...promptLint.violations, ...fallbackLint.violations);
  return violations;
}

function selectPrimaryDeepLink(
  links: readonly ReviewDeepLink[],
  preferredPlatform?: ReviewPlatform
): ReviewDeepLink | null {
  if (links.length === 0) {
    return null;
  }
  if (preferredPlatform) {
    const matched = links.find((item) => item.platform === preferredPlatform);
    if (matched) {
      return matched;
    }
  }
  return links[0] ?? null;
}

function computeRate(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Number((numerator / denominator).toFixed(4));
}

function isWithinCooldown(
  lastNudgeIso: string | undefined,
  evaluatedAtIso: string,
  cooldownDays: number
): boolean {
  if (!lastNudgeIso || cooldownDays <= 0) {
    return false;
  }
  const previousMs = Date.parse(lastNudgeIso);
  const currentMs = Date.parse(evaluatedAtIso);
  if (Number.isNaN(previousMs) || Number.isNaN(currentMs)) {
    return false;
  }
  const diffMs = currentMs - previousMs;
  const cooldownMs = cooldownDays * 24 * 60 * 60 * 1000;
  return diffMs >= 0 && diffMs < cooldownMs;
}

interface EvaluationRecord {
  readonly tenantId: string;
  readonly configId: string;
  readonly segment: NpsSegment;
  readonly evaluatedAt: string;
}

export class ReviewNudgeService {
  private readonly configs = new Map<string, ReviewNudgeConfig>();
  private readonly webhookEvents: R03WebhookEvent[] = [];
  private readonly trackingRecords: R26TrackingMetadata[] = [];
  private readonly evaluations: EvaluationRecord[] = [];
  private readonly respondentCooldowns = new Map<string, string>();
  private sequence = 0;

  createConfig(input: CreateReviewNudgeConfigInput): ReviewNudgeConfig {
    const tenantId = input.tenantId.trim();
    const surveyId = input.surveyId.trim();
    const name = input.name.trim();
    if (tenantId.length === 0 || surveyId.length === 0 || name.length === 0) {
      throw new ReviewNudgeError("tenantId, surveyId, and name are required", 400, "VALIDATION_ERROR");
    }

    const sortedPlatforms = validatePlatforms(input.platforms);
    const neutralFallbackCopy =
      input.neutralFallbackCopy && input.neutralFallbackCopy.trim().length > 0
        ? input.neutralFallbackCopy.trim()
        : DEFAULT_NEUTRAL_COPY;

    const violations = collectConfigComplianceViolations(input, neutralFallbackCopy);
    if (violations.length > 0) {
      this.emitWebhookEvent(tenantId, "review_nudge.compliance_blocked", new Date().toISOString(), {
        configId: "rejected",
        surveyId,
        respondentHash: fnv1aHex(`${tenantId}:${surveyId}`),
        npsScore: null,
        segment: null,
        branchAction: null,
        platform: null,
        deepLinkUrl: null,
        ftcNonGatedVerified: false,
        suppressedByCooldown: false,
      });
      throw new ReviewNudgeError(
        "Review nudge configuration violates FTC non-gated compliance rules",
        422,
        "COMPLIANCE_VIOLATION",
        violations
      );
    }

    this.sequence += 1;
    const id = `cfg_${fnv1aHex(`${tenantId}:${surveyId}:${name}:${String(this.sequence)}`)}`;
    const config: ReviewNudgeConfig = {
      id,
      tenantId,
      surveyId,
      name,
      enabled: input.enabled ?? true,
      promptCopy: input.promptCopy.trim(),
      neutralFallbackCopy,
      platforms: sortedPlatforms,
      cooldownDays: Math.max(0, Math.floor(input.cooldownDays ?? 30)),
      incentiveOffered: Boolean(input.incentiveOffered),
      incentiveConditionedOnPositiveRating: false,
      blockNonPromoters: false,
      createdAt: new Date().toISOString(),
    };

    this.configs.set(id, config);
    return config;
  }

  getConfigForTenant(tenantId: string, configId: string): ReviewNudgeConfig {
    const config = this.configs.get(configId);
    if (!config) {
      throw new ReviewNudgeError(`Review nudge config not found: ${configId}`, 404, "NOT_FOUND");
    }
    if (config.tenantId !== tenantId) {
      throw new ReviewNudgeError("Cross-tenant access to review nudge config is forbidden", 403, "FORBIDDEN");
    }
    return config;
  }

  listConfigs(tenantId: string): readonly ReviewNudgeConfig[] {
    const items: ReviewNudgeConfig[] = [];
    for (const config of this.configs.values()) {
      if (config.tenantId === tenantId) {
        items.push(config);
      }
    }
    return items.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  evaluateSurveyResponse(input: EvaluateSurveyInput): EvaluateSurveyResult {
    const config = this.getConfigForTenant(input.tenantId, input.configId);
    const respondentId = input.respondentId.trim();
    if (respondentId.length === 0) {
      throw new ReviewNudgeError("respondentId is required", 400, "VALIDATION_ERROR");
    }

    const segment = classifyNpsSegment(input.npsScore);
    const branchAction = getBranchActionForSegment(segment);
    const evaluatedAt = input.evaluatedAt ?? new Date().toISOString();
    const respondentHash = fnv1aHex(`${config.tenantId}:${respondentId}`);
    const attributionHash = fnv1aHex(`${config.tenantId}:${config.id}:${respondentHash}:${evaluatedAt}`);

    const cooldownKey = `${config.tenantId}:${config.id}:${respondentHash}`;
    const suppressedByCooldown = isWithinCooldown(
      this.respondentCooldowns.get(cooldownKey),
      evaluatedAt,
      config.cooldownDays
    );

    const availableReviewLinks = config.platforms.map((target) =>
      buildReviewDeepLink(target, config.id, attributionHash)
    );
    const primaryDeepLink = selectPrimaryDeepLink(availableReviewLinks, input.preferredPlatform);
    const showPromoterNudge = segment === "promoter" && config.enabled && !suppressedByCooldown;

    if (showPromoterNudge) {
      this.respondentCooldowns.set(cooldownKey, evaluatedAt);
    }

    this.evaluations.push({
      tenantId: config.tenantId,
      configId: config.id,
      segment,
      evaluatedAt,
    });

    const r26Tracking =
      showPromoterNudge && primaryDeepLink
        ? this.recordTrackingEntry(
            config.tenantId,
            config.id,
            primaryDeepLink.platform,
            segment,
            "nudge_shown",
            evaluatedAt,
            attributionHash
          )
        : null;

    const r03WebhookEvent = this.emitWebhookEvent(config.tenantId, "review_nudge.evaluated", evaluatedAt, {
      configId: config.id,
      surveyId: config.surveyId,
      respondentHash,
      npsScore: input.npsScore,
      segment,
      branchAction,
      platform: primaryDeepLink ? primaryDeepLink.platform : null,
      deepLinkUrl: primaryDeepLink ? primaryDeepLink.url : null,
      ftcNonGatedVerified: availableReviewLinks.length > 0,
      suppressedByCooldown,
    });

    return {
      tenantId: config.tenantId,
      configId: config.id,
      surveyId: config.surveyId,
      npsScore: input.npsScore,
      segment,
      branchAction,
      copyToDisplay: showPromoterNudge ? config.promptCopy : config.neutralFallbackCopy,
      primaryDeepLink,
      availableReviewLinks,
      nonPromoterAccessPreserved: availableReviewLinks.length > 0,
      suppressedByCooldown,
      r03WebhookEvent,
      r26Tracking,
    };
  }

  recordConversionEvent(input: RecordConversionInput): RecordConversionResult {
    const config = this.getConfigForTenant(input.tenantId, input.configId);
    const respondentId = input.respondentId.trim();
    if (respondentId.length === 0) {
      throw new ReviewNudgeError("respondentId is required", 400, "VALIDATION_ERROR");
    }

    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const respondentHash = fnv1aHex(`${config.tenantId}:${respondentId}`);
    const attributionHash = fnv1aHex(`${config.tenantId}:${config.id}:${respondentHash}:${input.platform}`);

    const r26Tracking = this.recordTrackingEntry(
      config.tenantId,
      config.id,
      input.platform,
      input.segment,
      input.stage,
      recordedAt,
      attributionHash
    );

    const eventType: R03EventType =
      input.stage === "deep_link_clicked"
        ? "review_nudge.deep_link_clicked"
        : "review_nudge.review_submitted";

    const matchingTarget = config.platforms.find((item) => item.platform === input.platform);
    const deepLinkUrl = matchingTarget
      ? buildReviewDeepLink(matchingTarget, config.id, attributionHash).url
      : null;

    const r03WebhookEvent = this.emitWebhookEvent(config.tenantId, eventType, recordedAt, {
      configId: config.id,
      surveyId: config.surveyId,
      respondentHash,
      npsScore: null,
      segment: input.segment,
      branchAction: getBranchActionForSegment(input.segment),
      platform: input.platform,
      deepLinkUrl,
      ftcNonGatedVerified: true,
      suppressedByCooldown: false,
    });

    const metrics = this.getTrackingMetrics(config.tenantId, config.id, 30);
    return {
      r03WebhookEvent,
      r26Tracking,
      metrics,
    };
  }

  listWebhookEvents(tenantId: string, configId?: string): readonly R03WebhookEvent[] {
    if (configId) {
      this.getConfigForTenant(tenantId, configId);
    }
    return this.webhookEvents
      .filter((event) => {
        if (event.tenantId !== tenantId) {
          return false;
        }
        if (configId && event.payload.configId !== configId) {
          return false;
        }
        return true;
      })
      .toSorted((left, right) => left.occurredAt.localeCompare(right.occurredAt));
  }

  getTrackingMetrics(tenantId: string, configId?: string, windowDays = 30): R26VelocityMetrics {
    if (configId) {
      this.getConfigForTenant(tenantId, configId);
    }
    const safeWindowDays = Math.max(1, Math.floor(windowDays));

    const scopedEvaluations = this.evaluations.filter((entry) => {
      if (entry.tenantId !== tenantId) {
        return false;
      }
      if (configId && entry.configId !== configId) {
        return false;
      }
      return true;
    });

    const scopedTracking = this.trackingRecords.filter((entry) => {
      if (entry.tenantId !== tenantId) {
        return false;
      }
      if (configId && entry.configId !== configId) {
        return false;
      }
      return true;
    });

    const promoterEvaluations = scopedEvaluations.filter((entry) => entry.segment === "promoter").length;
    const nudgesShown = scopedTracking.filter((entry) => entry.funnelStage === "nudge_shown").length;
    const deepLinkClicks = scopedTracking.filter((entry) => entry.funnelStage === "deep_link_clicked").length;
    const reviewsSubmitted = scopedTracking.filter(
      (entry) => entry.funnelStage === "review_submitted"
    ).length;

    const byPlatform: PlatformVelocityBreakdown[] = ALL_PLATFORMS.map((platform) => {
      const platformRecords = scopedTracking.filter((entry) => entry.platform === platform);
      const shown = platformRecords.filter((entry) => entry.funnelStage === "nudge_shown").length;
      const clicks = platformRecords.filter((entry) => entry.funnelStage === "deep_link_clicked").length;
      const submitted = platformRecords.filter((entry) => entry.funnelStage === "review_submitted").length;
      return {
        platform,
        nudgesShown: shown,
        deepLinkClicks: clicks,
        reviewsSubmitted: submitted,
        clickThroughRate: computeRate(clicks, shown),
        conversionRate: computeRate(submitted, shown),
      };
    });

    return {
      trackingSchema: "r26.v1",
      tenantId,
      configId: configId ?? null,
      windowDays: safeWindowDays,
      totalEvaluations: scopedEvaluations.length,
      promoterEvaluations,
      nonPromoterEvaluations: scopedEvaluations.length - promoterEvaluations,
      nudgesShown,
      deepLinkClicks,
      reviewsSubmitted,
      clickThroughRate: computeRate(deepLinkClicks, nudgesShown),
      conversionRate: computeRate(reviewsSubmitted, nudgesShown),
      reviewVelocityPerDay: computeRate(reviewsSubmitted, safeWindowDays),
      byPlatform,
    };
  }

  private recordTrackingEntry(
    tenantId: string,
    configId: string,
    platform: ReviewPlatform,
    segment: NpsSegment,
    funnelStage: R26FunnelStage,
    recordedAt: string,
    attributionHash: string
  ): R26TrackingMetadata {
    this.sequence += 1;
    const trackingId = `r26_${fnv1aHex(
      `${tenantId}:${configId}:${platform}:${funnelStage}:${String(this.sequence)}`
    )}`;
    const record: R26TrackingMetadata = {
      trackingSchema: "r26.v1",
      trackingId,
      tenantId,
      configId,
      platform,
      segment,
      funnelStage,
      recordedAt,
      attributionHash,
    };
    this.trackingRecords.push(record);
    return record;
  }

  private emitWebhookEvent(
    tenantId: string,
    eventType: R03EventType,
    occurredAt: string,
    payload: R03WebhookPayload
  ): R03WebhookEvent {
    this.sequence += 1;
    const canonical = JSON.stringify({
      tenantId,
      eventType,
      occurredAt,
      payload,
      seq: this.sequence,
    });
    const signature = `fnv1a_${fnv1aHex(canonical)}`;
    const eventId = `r03_${fnv1aHex(`${eventType}:${signature}`)}`;
    const event: R03WebhookEvent = {
      schemaVersion: "r03.v1",
      eventId,
      eventType,
      tenantId,
      occurredAt,
      signature,
      payload,
    };
    this.webhookEvents.push(event);
    return event;
  }
}

export const defaultReviewNudgeService = new ReviewNudgeService();
