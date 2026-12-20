import { derivePurposeKeyHex, sha256Hex, signHmacSha256 } from "../crypto";
import type { DsarErasureRecord } from "./prisma-repositories";
import type { DsarErasureCreateInput } from "./schemas";

export interface DsarErasureCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: "fmgmake.r22.f75.dsar_erasure.completed";
  readonly time: string;
  readonly subject: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly tenantId: string;
    readonly requestKey: string;
    readonly regulation: "GDPR_ART_17" | "CCPA_DELETE";
    readonly respondentHashSha256: string;
    readonly purgedRecordCount: number;
    readonly kAnonStatsPreserved: boolean;
    readonly erasureCertHmac: string;
  };
}

export interface SanitizedDsarRecord {
  readonly table: string;
  readonly recordId: string;
  readonly piiFieldsPurged: number;
  readonly sanitizedPayload: Record<string, unknown>;
}

export interface DsarErasureEvaluationResult {
  readonly recordData: Omit<DsarErasureRecord, "id" | "createdAt" | "updatedAt">;
  readonly purgedTables: readonly { readonly table: string; readonly purgedCount: number }[];
  readonly sanitizedRecords: readonly SanitizedDsarRecord[];
  readonly event: DsarErasureCloudEvent;
}

const PII_FIELD_KEYS = new Set([
  "email",
  "phone",
  "phonenumber",
  "name",
  "fullname",
  "firstname",
  "lastname",
  "ssn",
  "address",
  "ip",
  "ipaddress",
  "respondentid",
  "userid",
]);

function scrubNestedValue(
  value: unknown,
  normalizedIdentifier: string
): { readonly cleaned: unknown; readonly removedCount: number } {
  if (typeof value === "string") {
    if (value.toLowerCase().includes(normalizedIdentifier)) {
      return { cleaned: "[ERASED_DSAR]", removedCount: 1 };
    }
    return { cleaned: value, removedCount: 0 };
  }
  if (Array.isArray(value)) {
    let total = 0;
    const cleaned = value.map((item) => {
      const res = scrubNestedValue(item, normalizedIdentifier);
      total += res.removedCount;
      return res.cleaned;
    });
    return { cleaned, removedCount: total };
  }
  if (value !== null && typeof value === "object") {
    let total = 0;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (PII_FIELD_KEYS.has(key.toLowerCase())) {
        out[key] = "[ERASED_DSAR]";
        total += 1;
      } else {
        const res = scrubNestedValue(entry, normalizedIdentifier);
        out[key] = res.cleaned;
        total += res.removedCount;
      }
    }
    return { cleaned: out, removedCount: total };
  }
  return { cleaned: value, removedCount: 0 };
}

export async function executeDsarErasureSweep(params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly signingKey: string;
  readonly input: DsarErasureCreateInput;
  readonly degraded?: boolean;
}): Promise<DsarErasureEvaluationResult> {
  const normalizedRespondent = params.input.respondentIdentifier.trim().toLowerCase();
  const tokenKey = await derivePurposeKeyHex(params.signingKey, "token-hash");
  const respondentHashSha256 = await sha256Hex(`${tokenKey}:${params.tenantId}:dsar:${normalizedRespondent}`);

  const uniqueTables = [...new Set(params.input.targetTables)];
  const allowedTables = new Set(uniqueTables);
  const tableCounts = new Map<string, number>();
  for (const table of uniqueTables) {
    tableCounts.set(table, 0);
  }

  const sanitizedRecords: SanitizedDsarRecord[] = [];
  for (const rec of params.input.respondentRecords) {
    if (!allowedTables.has(rec.table)) continue;
    const scrubbed = scrubNestedValue(rec.payload, normalizedRespondent);
    if (scrubbed.removedCount > 0) {
      tableCounts.set(rec.table, (tableCounts.get(rec.table) ?? 0) + 1);
      sanitizedRecords.push({
        table: rec.table,
        recordId: rec.recordId,
        piiFieldsPurged: scrubbed.removedCount,
        sanitizedPayload: scrubbed.cleaned as Record<string, unknown>,
      });
    }
  }

  const purgedTables = uniqueTables.map((table) => ({
    table,
    purgedCount: tableCounts.get(table) ?? 0,
  }));
  const purgedRecordCount = purgedTables.reduce((sum, entry) => sum + entry.purgedCount, 0);
  const kAnonStatsPreserved = params.input.preserveKAnonAggregates;

  const signingDerivedKey = await derivePurposeKeyHex(params.signingKey, "hmac-signing");
  const certPayload = JSON.stringify({
    tenantId: params.tenantId,
    requestKey: params.input.requestKey,
    regulation: params.input.regulation,
    respondentHashSha256,
    purgedTables,
    purgedRecordCount,
    kAnonStatsPreserved,
  });
  const erasureCertHmac = await signHmacSha256(signingDerivedKey, certPayload);

  return {
    recordData: {
      tenantId: params.tenantId,
      requestKey: params.input.requestKey,
      regulation: params.input.regulation,
      respondentHashSha256,
      purgedTablesJson: purgedTables,
      purgedRecordCount,
      kAnonStatsPreserved,
      erasureCertHmac,
      degraded: Boolean(params.degraded) || !kAnonStatsPreserved,
      createdBy: params.actorId,
    },
    purgedTables,
    sanitizedRecords,
    event: {
      specversion: "1.0",
      id: `f75-${erasureCertHmac.slice(0, 16)}`,
      source: "/api/v2/fmgmake/automated-dsar-right-to-erasure-sweep",
      type: "fmgmake.r22.f75.dsar_erasure.completed",
      time: new Date().toISOString(),
      subject: params.input.requestKey,
      datacontenttype: "application/json",
      data: {
        tenantId: params.tenantId,
        requestKey: params.input.requestKey,
        regulation: params.input.regulation,
        respondentHashSha256,
        purgedRecordCount,
        kAnonStatsPreserved,
        erasureCertHmac,
      },
    },
  };
}
