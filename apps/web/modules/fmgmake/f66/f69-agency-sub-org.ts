import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { AgencySubOrgCreateInput } from "./schemas";

export interface AgencySubOrgEvaluation {
  readonly rlsPolicyKey: string;
  readonly switchTokenHmac: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.agency.sub_org.provisioned.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly subOrgSlug: string;
      readonly rlsPolicyKey: string;
      readonly whiteLabelDomain: string;
    };
  };
}

export async function evaluateAgencySubOrg(
  tenantId: string,
  input: AgencySubOrgCreateInput,
  signingSecret: string
): Promise<AgencySubOrgEvaluation> {
  const scopeDigest = await sha256Hex(`${tenantId}:${input.subOrgSlug}`);
  const rlsPolicyKey = `rls_suborg_${scopeDigest.slice(0, 16)}`;
  const derivedKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const switchTokenHmac = await signHmacSha256(
    derivedKey,
    JSON.stringify({
      agencyTenantId: tenantId,
      subOrgSlug: input.subOrgSlug,
      delegatedAdminEmail: input.delegatedAdminEmail,
      rlsPolicyKey,
    })
  );

  return {
    rlsPolicyKey,
    switchTokenHmac,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.agency.sub_org.provisioned.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f69`,
      id: `suborg-${scopeDigest.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        subOrgSlug: input.subOrgSlug,
        rlsPolicyKey,
        whiteLabelDomain: input.whiteLabelDomain,
      },
    },
  };
}

export async function verifyAgencySwitchToken(
  signingSecret: string,
  agencyTenantId: string,
  subOrgSlug: string,
  delegatedAdminEmail: string,
  rlsPolicyKey: string,
  expectedHex: string
): Promise<boolean> {
  const derivedKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  return verifyHmacSha256(
    derivedKey,
    JSON.stringify({
      agencyTenantId,
      subOrgSlug,
      delegatedAdminEmail,
      rlsPolicyKey,
    }),
    expectedHex
  );
}
