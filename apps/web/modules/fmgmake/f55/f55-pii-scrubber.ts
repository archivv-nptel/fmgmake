import { decryptAes256Gcm, derivePurposeKeyHex, encryptAes256Gcm, sha256Hex } from "../crypto";
import type { PiiScrubCreateInput } from "./schemas";

interface PiiPatternRule {
  readonly type: string;
  readonly regex: RegExp;
}

const PII_RULES: readonly PiiPatternRule[] = [
  { type: "EMAIL", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { type: "SSN", regex: /\b\d{3}-\d{2}-\d{4}\b/g },
  { type: "CARD", regex: /\b(?:\d[ -]*?){13,19}\b/g },
  { type: "PHONE", regex: /\b(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g },
  { type: "IPV4", regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g },
];

export interface PiiScrubEvaluation {
  readonly scrubbedText: string;
  readonly redactionCount: number;
  readonly redactedTypes: readonly string[];
  readonly encryptedVaultCipher: string;
  readonly encryptedVaultIv: string;
  readonly scrubDigestSha256: string;
  readonly detokenizedPreview?: string;
  readonly cloudEvent: {
    readonly specversion: "1.0";
    readonly type: "com.fmgmake.privacy.pii_scrubbed.v1";
    readonly source: string;
    readonly id: string;
    readonly time: string;
    readonly data: {
      readonly tenantId: string;
      readonly responseKey: string;
      readonly redactionCount: number;
      readonly redactedTypes: readonly string[];
    };
  };
}

export async function scrubVerbatimPii(
  tenantId: string,
  input: PiiScrubCreateInput,
  encryptionSecret: string
): Promise<PiiScrubEvaluation> {
  let working = input.rawText;
  const tokenMap: Record<string, string> = {};
  const redactedTypesSet = new Set<string>();
  let tokenIndex = 0;

  for (const rule of PII_RULES) {
    working = working.replace(rule.regex, (matched) => {
      tokenIndex += 1;
      const token = `{{R08_PII_${rule.type}_${tokenIndex}}}`;
      tokenMap[token] = matched;
      redactedTypesSet.add(rule.type);
      return token;
    });
  }

  const vaultPayload = input.reversibleEnabled ? JSON.stringify(tokenMap) : JSON.stringify({});
  const aesKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  const encrypted = await encryptAes256Gcm(aesKey, vaultPayload);
  const redactedTypes = Array.from(redactedTypesSet);
  const scrubDigestSha256 = await sha256Hex(
    JSON.stringify({
      tenantId,
      responseKey: input.responseKey,
      scrubbedText: working,
      redactionCount: tokenIndex,
    })
  );

  let detokenizedPreview: string | undefined;
  if (input.detokenize && input.reversibleEnabled) {
    detokenizedPreview = await detokenizeScrubbedText(
      working,
      encrypted.cipherHex,
      encrypted.ivHex,
      encryptionSecret
    );
  }

  return {
    scrubbedText: working,
    redactionCount: tokenIndex,
    redactedTypes,
    encryptedVaultCipher: encrypted.cipherHex,
    encryptedVaultIv: encrypted.ivHex,
    scrubDigestSha256,
    detokenizedPreview,
    cloudEvent: {
      specversion: "1.0",
      type: "com.fmgmake.privacy.pii_scrubbed.v1",
      source: `/tenants/${tenantId}/fmgmake/r22-f55`,
      id: `pii-${scrubDigestSha256.slice(0, 16)}`,
      time: new Date().toISOString(),
      data: {
        tenantId,
        responseKey: input.responseKey,
        redactionCount: tokenIndex,
        redactedTypes,
      },
    },
  };
}

export async function detokenizeScrubbedText(
  scrubbedText: string,
  cipherHex: string,
  ivHex: string,
  encryptionSecret: string
): Promise<string> {
  const aesKey = await derivePurposeKeyHex(encryptionSecret, "aes-encryption");
  const rawJson = await decryptAes256Gcm(aesKey, cipherHex, ivHex);
  const map = JSON.parse(rawJson) as Record<string, string>;
  let restored = scrubbedText;
  for (const [token, original] of Object.entries(map)) {
    restored = restored.replaceAll(token, original);
  }
  return restored;
}
