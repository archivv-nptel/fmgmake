import { sha256Hex } from "../crypto";
import type { ResponseQuotaCreateInput } from "./schemas";

export interface ResponseQuotaEvaluation {
  readonly currentCount: number;
  readonly waitlistCount: number;
  readonly quotaReached: boolean;
  readonly lastActionStatus: "accepted_within_quota" | "waitlisted_redirect";
  readonly digestSha256: string;
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.quota.response_counter.updated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly quotaKey: string;
      readonly currentCount: number;
      readonly maxQuota: number;
      readonly waitlistCount: number;
      readonly quotaReached: boolean;
    };
  };
}

export async function evaluateResponseQuota(
  tenantId: string,
  input: ResponseQuotaCreateInput,
  existing: { readonly currentCount: number; readonly waitlistCount: number } | null
): Promise<ResponseQuotaEvaluation> {
  const prevCount = existing?.currentCount ?? 0;
  const prevWaitlist = existing?.waitlistCount ?? 0;

  let currentCount = prevCount;
  let waitlistCount = prevWaitlist;
  let lastActionStatus: ResponseQuotaEvaluation["lastActionStatus"] = "accepted_within_quota";

  if (prevCount + input.incrementBy <= input.maxQuota) {
    currentCount = prevCount + input.incrementBy;
  } else {
    waitlistCount = prevWaitlist + input.incrementBy;
    lastActionStatus = "waitlisted_redirect";
  }

  const quotaReached = currentCount >= input.maxQuota || lastActionStatus === "waitlisted_redirect";
  const digestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      quotaKey: input.quotaKey,
      maxQuota: input.maxQuota,
      currentCount,
      waitlistCount,
      lastActionStatus,
    })
  );

  return {
    currentCount,
    waitlistCount,
    quotaReached,
    lastActionStatus,
    digestSha256,
    degraded: lastActionStatus === "waitlisted_redirect",
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.quota.response_counter.updated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f70`,
      id: `qta-${digestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        quotaKey: input.quotaKey,
        currentCount,
        maxQuota: input.maxQuota,
        waitlistCount,
        quotaReached,
      },
    },
  };
}
