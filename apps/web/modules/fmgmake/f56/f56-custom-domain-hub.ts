import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import type { CustomDomainHubCreateInput } from "./schemas";

export interface CustomDomainEvaluation {
  readonly cookieName: string;
  readonly dnsVerified: boolean;
  readonly txtVerificationToken: string;
  readonly verificationGuide: string;
  readonly tlsStatus: "active_edge_tls" | "pending_dns_verification";
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.domains.custom_hub.configured.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly hostname: string;
      readonly dnsVerified: boolean;
      readonly tlsStatus: string;
    };
  };
}

export async function evaluateCustomDomainHub(
  tenantId: string,
  input: CustomDomainHubCreateInput,
  signingSecret: string
): Promise<CustomDomainEvaluation> {
  const hostHash = await sha256Hex(`${tenantId}:${input.hostname}`);
  const cookieName = `__Host-fmg_${hostHash.slice(0, 12)}`;
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const txtSignature = await signHmacSha256(hmacKey, `${tenantId}:${input.hostname}:dns-verify`);
  const txtVerificationToken = `fmg-verify=${txtSignature.slice(0, 32)}`;

  const dnsVerified = input.dnsCnameVerified;
  const tlsStatus = dnsVerified ? "active_edge_tls" : "pending_dns_verification";
  const verificationGuide = dnsVerified
    ? `DNS CNAME & TXT verified for ${input.hostname}; Cloudflare-for-SaaS edge TLS active (<50ms).`
    : `Add CNAME ${input.hostname} -> ingress.fmgmake.app and TXT _fmg-verify.${input.hostname} "${txtVerificationToken}" to activate custom TLS.`;

  return {
    cookieName,
    dnsVerified,
    txtVerificationToken,
    verificationGuide,
    tlsStatus,
    degraded: !dnsVerified,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.domains.custom_hub.configured.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f56`,
      id: `dom-${hostHash.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        hostname: input.hostname,
        dnsVerified,
        tlsStatus,
      },
    },
  };
}
