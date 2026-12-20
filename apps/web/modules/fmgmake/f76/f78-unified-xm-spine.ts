import { derivePurposeKeyHex, signHmacSha256 } from "../crypto";
import type { UnifiedXmSyncRecord } from "./prisma-repositories";
import type { UnifiedXmSyncCreateInput } from "./schemas";

export class UnifiedXmPolicyError extends Error {
  readonly code: "hipaa_enforcement_required" | "rebac_verification_required";
  readonly status: 403;

  constructor(code: "hipaa_enforcement_required" | "rebac_verification_required", message: string) {
    super(message);
    this.name = "UnifiedXmPolicyError";
    this.code = code;
    this.status = 403;
  }
}

export interface UnifiedXmCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly syncKey: string;
    readonly pillar: "P1_PRODUCT" | "P6_FINOPS" | "P7_CLINICAL";
    readonly targets: readonly string[];
    readonly syncMode: "live_cloudevents_spine" | "local_queue_l1_cache";
    readonly spineSignatureHmac: string;
  };
}

export interface UnifiedXmEvaluationResult {
  readonly recordData: Omit<UnifiedXmSyncRecord, "id" | "createdAt" | "updatedAt">;
  readonly event: UnifiedXmCloudEvent;
}

export async function dispatchUnifiedXmSpine(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: UnifiedXmSyncCreateInput;
}): Promise<UnifiedXmEvaluationResult> {
  if (!params.input.rebacVerified) {
    throw new UnifiedXmPolicyError(
      "rebac_verification_required",
      "Global ReBAC verification is mandatory before dispatching unified XM spine events."
    );
  }
  if (params.input.pillar === "P7_CLINICAL" && !params.input.hipaaEnforced) {
    throw new UnifiedXmPolicyError(
      "hipaa_enforcement_required",
      "P7 clinical pillar sync requires HIPAA enforcement (fail-closed)."
    );
  }

  const uniqueTargets = [...new Set(params.input.targets)].toSorted();
  const syncMode = params.input.partnerAvailable ? "live_cloudevents_spine" : "local_queue_l1_cache";
  const derivedKey = await derivePurposeKeyHex(params.signingKey, "hmac-signing");
  const spineSignatureHmac = await signHmacSha256(
    derivedKey,
    JSON.stringify({
      tenantId: params.tenantId,
      syncKey: params.input.syncKey,
      pillar: params.input.pillar,
      eventType: params.input.eventType,
      targets: uniqueTargets,
      syncMode,
    })
  );

  return {
    recordData: {
      tenantId: params.tenantId,
      syncKey: params.input.syncKey,
      pillar: params.input.pillar,
      eventType: params.input.eventType,
      targetsJson: uniqueTargets,
      syncMode,
      hipaaEnforced: params.input.hipaaEnforced,
      rebacVerified: params.input.rebacVerified,
      spineSignatureHmac,
      degraded: !params.input.partnerAvailable,
      createdBy: params.actorId,
    },
    event: {
      specversion: "1.0",
      id: `f78-${spineSignatureHmac.slice(0, 16)}`,
      source: "/api/v2/fmgmake/p1-p6-p7-unified-xm-rebac-blueprint",
      type: params.input.eventType,
      time: new Date().toISOString(),
      subject: params.input.syncKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        syncKey: params.input.syncKey,
        pillar: params.input.pillar,
        targets: uniqueTargets,
        syncMode,
        spineSignatureHmac,
      },
    },
  };
}
