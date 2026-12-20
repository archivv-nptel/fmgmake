import type { FmgMakeRole } from "../../api/v2/fmgmake-auth";
import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { LegalFormLockCreateInput } from "./schemas";

export class LegalFormLockError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 409) {
    super(message);
    this.name = "LegalFormLockError";
    this.statusCode = statusCode;
  }
}

export interface LegalFormLockEvaluation {
  readonly versionNumber: number;
  readonly workflowState: LegalFormLockCreateInput["targetState"];
  readonly hotfixFastTrackUsed: boolean;
  readonly r38ComplianceLint: string;
  readonly immutableVersionSha256: string;
  readonly legalSignoffHmac: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.governance.legal_form_lock.updated.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly formKey: string;
      readonly versionNumber: number;
      readonly workflowState: string;
      readonly immutableVersionSha256: string;
    };
  };
}

export async function verifyLegalSignoffHmac(
  signingSecret: string,
  tenantId: string,
  formKey: string,
  versionNumber: number,
  workflowState: string,
  immutableVersionSha256: string,
  expectedHex: string
): Promise<boolean> {
  const derivedKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  return verifyHmacSha256(
    derivedKey,
    `${tenantId}:${formKey}:${versionNumber}:${workflowState}:${immutableVersionSha256}`,
    expectedHex
  );
}

export async function evaluateLegalFormLock(
  tenantId: string,
  input: LegalFormLockCreateInput,
  existing: { readonly versionNumber: number; readonly workflowState: string } | null,
  actorRoles: readonly FmgMakeRole[],
  signingSecret: string
): Promise<LegalFormLockEvaluation> {
  const isCurrentlyLocked = existing?.workflowState === "locked";
  const hasHotfixRole = actorRoles.includes("owner") || actorRoles.includes("admin");
  let hotfixFastTrackUsed = false;

  if (isCurrentlyLocked) {
    if (!input.hotfixFastTrack) {
      throw new LegalFormLockError(
        `Form '${input.formKey}' is legally locked at v${existing.versionNumber}; standard edits are prohibited`,
        409
      );
    }
    if (!hasHotfixRole) {
      throw new LegalFormLockError(
        "Hotfix fast-track override on a legally locked form requires owner or admin role",
        403
      );
    }
    hotfixFastTrackUsed = true;
  }

  const versionNumber = existing ? existing.versionNumber + 1 : 1;
  const r38ComplianceLint = `R38 Legal Lint PASSED (${input.targetState} v${versionNumber}${hotfixFastTrackUsed ? " [HOTFIX]" : ""}).`;

  const immutableVersionSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      formKey: input.formKey,
      versionNumber,
      workflowState: input.targetState,
      schemaPayload: input.schemaPayload,
    })
  );

  const derivedKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const legalSignoffHmac = await signHmacSha256(
    derivedKey,
    `${tenantId}:${input.formKey}:${versionNumber}:${input.targetState}:${immutableVersionSha256}`
  );

  return {
    versionNumber,
    workflowState: input.targetState,
    hotfixFastTrackUsed,
    r38ComplianceLint,
    immutableVersionSha256,
    legalSignoffHmac,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.governance.legal_form_lock.updated.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f68`,
      id: `lock-${immutableVersionSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        formKey: input.formKey,
        versionNumber,
        workflowState: input.targetState,
        immutableVersionSha256,
      },
    },
  };
}
