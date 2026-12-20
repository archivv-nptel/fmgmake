import { derivePurposeKeyHex, sha256Hex, signHmacSha256, verifyHmacSha256 } from "../crypto";
import type { PaymentDepositCreateInput } from "./schemas";

const FORBIDDEN_PCI_KEYS = new Set([
  "cardnumber",
  "card_number",
  "pan",
  "cvv",
  "cvc",
  "securitycode",
  "security_code",
  "expirymonth",
  "expiryyear",
]);

export class PciScopeViolationError extends Error {
  public readonly statusCode: number;
  public readonly offendingKey: string;

  constructor(offendingKey: string) {
    super(`Zero PCI scope enforced on R22: forbidden raw payment card field '${offendingKey}' rejected`);
    this.name = "PciScopeViolationError";
    this.statusCode = 400;
    this.offendingKey = offendingKey;
  }
}

export interface PaymentDepositEvaluation {
  readonly chargeCents: number;
  readonly paymentStatus: string;
  readonly r20SessionId: string;
  readonly handoffSignatureHmac: string;
  readonly partialSaveUrl: string | null;
  readonly pciScopeZero: true;
  readonly degraded: boolean;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.payments.r20_handoff.created.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly submissionKey: string;
      readonly chargeCents: number;
      readonly paymentStatus: string;
      readonly r20SessionId: string;
    };
  };
}

export async function evaluatePaymentDepositHandoff(
  tenantId: string,
  input: PaymentDepositCreateInput,
  signingSecret: string
): Promise<PaymentDepositEvaluation> {
  const scanForPciKeys = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) scanForPciKeys(item);
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_PCI_KEYS.has(k.toLowerCase())) {
          throw new PciScopeViolationError(k);
        }
        scanForPciKeys(v);
      }
    }
  };
  scanForPciKeys(input);

  const chargeCents = input.conditionMet ? Math.round((input.amountCents * input.depositPercent) / 100) : 0;
  const paymentStatus = input.conditionMet ? input.paymentStatus : "waived_condition_not_met";
  const sessionDigest = await sha256Hex(
    `${tenantId}:${input.submissionKey}:${chargeCents}:${input.currency}`
  );
  const r20SessionId = `r20_cs_${sessionDigest.slice(0, 20)}`;

  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  const handoffSignatureHmac = await signHmacSha256(
    hmacKey,
    JSON.stringify({
      tenantId,
      submissionKey: input.submissionKey,
      r20SessionId,
      chargeCents,
      currency: input.currency,
      paymentStatus,
    })
  );

  let partialSaveUrl: string | null = null;
  if (paymentStatus === "abandoned") {
    const resumeSig = handoffSignatureHmac.slice(0, 24);
    partialSaveUrl = `${input.returnBaseUrl}?submission=${encodeURIComponent(input.submissionKey)}&sig=${resumeSig}`;
  }

  return {
    chargeCents,
    paymentStatus,
    r20SessionId,
    handoffSignatureHmac,
    partialSaveUrl,
    pciScopeZero: true,
    degraded: paymentStatus === "abandoned",
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.payments.r20_handoff.created.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f60`,
      id: `pay-${sessionDigest.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        submissionKey: input.submissionKey,
        chargeCents,
        paymentStatus,
        r20SessionId,
      },
    },
  };
}

export async function verifyPaymentHandoffSignature(
  signingSecret: string,
  payloadJson: string,
  signatureHex: string
): Promise<boolean> {
  const hmacKey = await derivePurposeKeyHex(signingSecret, "hmac-signing");
  return verifyHmacSha256(hmacKey, payloadJson, signatureHex);
}
