import { derivePurposeKeyHex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { ChurnSaveOfferCreateInput } from "./schemas";

export const SAVE_OFFER_COOLDOWN_DAYS = 365;

export interface ChurnSaveEvaluation {
  readonly offerCode: string;
  readonly offerEligible: boolean;
  readonly abuseGuardTriggered: boolean;
  readonly accepted: boolean;
  readonly r20ActionStatus: string;
  readonly auditSealHmac: string;
  readonly r38ReasonSummary: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.churn.save_offer.routed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly subscriptionId: string;
      readonly offerCode: string;
      readonly offerEligible: boolean;
      readonly abuseGuardTriggered: boolean;
    };
  };
}

function selectOfferCode(reason: ChurnSaveOfferCreateInput["cancelReason"]): string {
  if (reason === "too_expensive") {
    return "R20_DISCOUNT_25PCT_3M";
  }
  if (reason === "temporary_pause" || reason === "low_usage") {
    return "R20_PAUSE_60D";
  }
  if (reason === "missing_feature") {
    return "R20_CONCIERGE_ROADMAP_CREDIT";
  }
  return "R20_RETENTION_CHECKIN";
}

export async function evaluateChurnSaveOffer(
  tenantId: string,
  input: ChurnSaveOfferCreateInput,
  hasRecentEligibleOfferWithin365d: boolean,
  signingSecret: string
): Promise<ChurnSaveEvaluation> {
  const abuseGuardTriggered = hasRecentEligibleOfferWithin365d;
  const offerEligible = !abuseGuardTriggered;
  const offerCode = offerEligible ? selectOfferCode(input.cancelReason) : "NONE_ABUSE_GUARD_1X_YEAR";
  const accepted = offerEligible && input.acceptOffer;

  let r20ActionStatus = "offer_presented";
  if (abuseGuardTriggered) {
    r20ActionStatus = "blocked_1x_year_r20_guard";
  } else if (accepted) {
    r20ActionStatus = "r20_save_applied";
  }

  const r38ReasonSummary = `R38 Cancel Reason (${input.cancelReason}): ${r20ActionStatus} (${offerCode}).`;
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const auditSealHmac = await signHmacSha256(
    hmacKey,
    JSON.stringify({
      tenantId,
      subscriptionId: input.subscriptionId,
      cancelReason: input.cancelReason,
      offerCode,
      offerEligible,
      abuseGuardTriggered,
      accepted,
    })
  );

  return {
    offerCode,
    offerEligible,
    abuseGuardTriggered,
    accepted,
    r20ActionStatus,
    auditSealHmac,
    r38ReasonSummary,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.churn.save_offer.routed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f54`,
      id: `save-${auditSealHmac.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        subscriptionId: input.subscriptionId,
        offerCode,
        offerEligible,
        abuseGuardTriggered,
      },
    },
  };
}

export async function verifyChurnSaveAuditSeal(
  signingSecret: string,
  payloadJson: string,
  sealHex: string
): Promise<boolean> {
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  return verifyHmacSha256(hmacKey, payloadJson, sealHex);
}
