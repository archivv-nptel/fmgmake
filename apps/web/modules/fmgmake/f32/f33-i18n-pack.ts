import { sha256Hex } from "../crypto";
import type { F33I18nOverrideBundleRecord, F33I18nOverrideBundleRepository } from "./prisma-repositories";
import { BATCH7_CONTRACTS, type CloudEventEnvelope, type F33I18nPackInput } from "./schemas";

const RTL_LANGUAGE_PREFIXES = new Set(["ar", "he", "fa", "ur"]);
const MAX_GZIP_BUNDLE_BYTES = 15 * 1024;

export class F33DomainError extends Error {
  public constructor(
    public readonly statusCode: 400 | 413,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "F33DomainError";
  }
}

export interface F33I18nPackResult {
  readonly record: F33I18nOverrideBundleRecord;
  readonly cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly localeCode: string;
    readonly textDirection: string;
    readonly complianceRegime: string;
  }>;
}

function hasBalancedIcuBraces(message: string): boolean {
  let depth = 0;
  for (const ch of message) {
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth < 0) {
        return false;
      }
    }
  }
  return depth === 0;
}

function detectTextDirection(localeCode: string): "rtl" | "ltr" {
  const baseLang = localeCode.split("-")[0]?.toLowerCase() ?? "en";
  return RTL_LANGUAGE_PREFIXES.has(baseLang) ? "rtl" : "ltr";
}

export async function processI18nCompliancePack(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly input: F33I18nPackInput;
  readonly repository: F33I18nOverrideBundleRepository;
}): Promise<F33I18nPackResult> {
  const entries = Object.entries(params.input.messages);
  if (entries.length === 0) {
    throw new F33DomainError(400, "EMPTY_MESSAGES", "At least one ICU message key is required");
  }

  for (const [key, value] of entries) {
    if (!hasBalancedIcuBraces(value)) {
      throw new F33DomainError(400, "INVALID_ICU_SYNTAX", `Unbalanced ICU braces in message key: ${key}`);
    }
  }

  const serialized = JSON.stringify(params.input.messages);
  const estimatedGzipBytes = Math.max(1, Math.ceil(Buffer.byteLength(serialized, "utf8") * 0.45));
  if (estimatedGzipBytes > MAX_GZIP_BUNDLE_BYTES) {
    throw new F33DomainError(
      413,
      "BUNDLE_BUDGET_EXCEEDED",
      `Estimated gzipped bundle (${String(estimatedGzipBytes)} bytes) exceeds the 15 KiB SLA budget`
    );
  }

  const textDirection = detectTextDirection(params.input.localeCode);
  const bundleHashHex = await sha256Hex(
    `${params.tenantId}|${params.input.localeCode}|${params.input.complianceRegime}|${serialized}`
  );
  const cloudEventId = `evt_f33_${crypto.randomUUID()}`;

  const record = await params.repository.create({
    tenantId: params.tenantId,
    actorId: params.actorId,
    localeCode: params.input.localeCode,
    textDirection,
    complianceRegime: params.input.complianceRegime,
    icuMessagesJson: params.input.messages,
    extractedKeyCount: entries.length,
    estimatedGzipBytes,
    bundleHashHex,
    status: "compiled_verified",
    cloudEventId,
  });

  const cloudEvent: CloudEventEnvelope<{
    readonly recordId: string;
    readonly tenantId: string;
    readonly localeCode: string;
    readonly textDirection: string;
    readonly complianceRegime: string;
  }> = {
    specversion: "1.0",
    id: cloudEventId,
    source: `/fmgmake/${BATCH7_CONTRACTS.f33.routeSlug}`,
    type: BATCH7_CONTRACTS.f33.cloudEventType,
    subject: record.id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      recordId: record.id,
      tenantId: params.tenantId,
      localeCode: record.localeCode,
      textDirection: record.textDirection,
      complianceRegime: record.complianceRegime,
    },
  };

  return { record, cloudEvent };
}

export async function getI18nOverrideBundleById(
  tenantId: string,
  id: string,
  repository: F33I18nOverrideBundleRepository
): Promise<F33I18nOverrideBundleRecord | null> {
  const rows = await repository.listByTenant(tenantId, 100);
  const match = rows.find((row) => row.id === id);
  if (!match || match.tenantId !== tenantId) {
    return null;
  }
  return match;
}
