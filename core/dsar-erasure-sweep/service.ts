import {
  type CohortAggregateStats,
  type DownstreamErasureDispatch,
  type DownstreamSyncLog,
  ERASURE_SLA_MS,
  type ErasureCertificate,
  type ExecuteErasureSweepInput,
  type IngestSurveyResponseInput,
  type JsonObject,
  type JsonValue,
  K_ANONYMITY_THRESHOLD,
  REDACTED_VALUE,
  type StoredSurveyResponse,
  type SurveyAttachment,
  type TenantComplianceStatus,
} from "./types";

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

const SENSITIVE_KEY_TOKENS = [
  "email",
  "mail",
  "name",
  "phone",
  "mobile",
  "tel",
  "address",
  "street",
  "zip",
  "postal",
  "ip",
  "ssn",
  "dob",
  "birth",
  "user",
  "account",
  "customer",
  "contact",
  "handle",
  "device",
  "session",
  "cookie",
  "token",
  "comment",
  "verbatim",
  "feedback",
  "note",
  "message",
  "text",
  "body",
  "description",
  "reason",
  "openended",
  "freeform",
  "response",
  "answer",
  "summary",
  "transcript",
  "quote",
  "remark",
] as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[0-9][0-9\s\-().]{6,18}[0-9]$/;

interface CohortAccumulator {
  sampleSize: number;
  npsSum: number;
  npsCount: number;
  csatSum: number;
  csatCount: number;
  erasedContributorCount: number;
}

interface TenantStore {
  responsesById: Map<string, StoredSurveyResponse>;
  responseIdsByHash: Map<string, Set<string>>;
  cohorts: Map<string, CohortAccumulator>;
  certificates: ErasureCertificate[];
  certificateSeq: number;
}

interface ScrubResult<T> {
  value: T;
  scrubbedCount: number;
}

export function fnv1a64Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = FNV1A_64_OFFSET;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

export function computeRespondentHash(tenantId: string, respondentIdentifier: string): string {
  const normalizedTenant = tenantId.trim();
  const normalizedIdentifier = respondentIdentifier.trim().toLowerCase();
  if (normalizedTenant.length === 0 || normalizedIdentifier.length === 0) {
    throw new Error("tenantId and respondentIdentifier must be non-empty");
  }
  return fnv1a64Hex(`${normalizedTenant}::${normalizedIdentifier}`);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEY_TOKENS.some((token) => normalized.includes(token));
}

function looksLikeInlinePii(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === REDACTED_VALUE) {
    return false;
  }
  return EMAIL_PATTERN.test(trimmed) || PHONE_PATTERN.test(trimmed);
}

function cloneJsonValue(value: JsonValue): JsonValue {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  return cloneJsonObject(value);
}

function cloneJsonObject(obj: JsonObject): JsonObject {
  const copy: JsonObject = {};
  for (const [key, val] of Object.entries(obj)) {
    copy[key] = cloneJsonValue(val);
  }
  return copy;
}

function scrubJsonValue(key: string, value: JsonValue): ScrubResult<JsonValue> {
  if (value === null) {
    return { value: null, scrubbedCount: 0 };
  }
  if (typeof value === "string") {
    if (value !== REDACTED_VALUE && (isSensitiveKey(key) || looksLikeInlinePii(value))) {
      return { value: REDACTED_VALUE, scrubbedCount: 1 };
    }
    return { value, scrubbedCount: 0 };
  }
  if (Array.isArray(value)) {
    return scrubJsonArray(key, value);
  }
  if (typeof value === "object") {
    return scrubJsonObject(value);
  }
  return { value, scrubbedCount: 0 };
}

function scrubJsonArray(parentKey: string, items: JsonValue[]): ScrubResult<JsonValue[]> {
  let scrubbedCount = 0;
  const nextItems: JsonValue[] = [];
  for (const item of items) {
    const result = scrubJsonValue(parentKey, item);
    nextItems.push(result.value);
    scrubbedCount += result.scrubbedCount;
  }
  return { value: nextItems, scrubbedCount };
}

function scrubJsonObject(obj: JsonObject): ScrubResult<JsonObject> {
  let scrubbedCount = 0;
  const nextObj: JsonObject = {};
  for (const [key, val] of Object.entries(obj)) {
    const result = scrubJsonValue(key, val);
    nextObj[key] = result.value;
    scrubbedCount += result.scrubbedCount;
  }
  return { value: nextObj, scrubbedCount };
}

function roundMetric(sum: number, count: number): number | null {
  if (count === 0) {
    return null;
  }
  return Math.round((sum / count) * 100) / 100;
}

function toCohortStats(
  tenantId: string,
  cohortKey: string,
  accumulator: CohortAccumulator
): CohortAggregateStats {
  const kAnonymitySatisfied = accumulator.sampleSize >= K_ANONYMITY_THRESHOLD;
  return {
    tenantId,
    cohortKey,
    sampleSize: accumulator.sampleSize,
    kAnonymitySatisfied,
    kThreshold: K_ANONYMITY_THRESHOLD,
    npsMean: kAnonymitySatisfied ? roundMetric(accumulator.npsSum, accumulator.npsCount) : null,
    csatMean: kAnonymitySatisfied ? roundMetric(accumulator.csatSum, accumulator.csatCount) : null,
    erasedContributorCount: accumulator.erasedContributorCount,
  };
}

function buildAttestationPayload(certificate: Omit<ErasureCertificate, "attestationHash">): string {
  const dispatchRefs = certificate.downstreamDispatches
    .map((entry) => `${entry.target}:${entry.logId}:${entry.externalRecordId}`)
    .toSorted();
  const cohortRefs = certificate.preservedAggregateCohorts
    .map(
      (cohort) =>
        `${cohort.cohortKey}:${cohort.sampleSize}:${String(cohort.kAnonymitySatisfied)}:${String(cohort.npsMean)}:${String(cohort.csatMean)}`
    )
    .toSorted();

  return JSON.stringify({
    certificateId: certificate.certificateId,
    tenantId: certificate.tenantId,
    respondentHash: certificate.respondentHash,
    regulation: certificate.regulation,
    requestedBy: certificate.requestedBy,
    issuedAtIso: certificate.issuedAtIso,
    purgedRecordCount: certificate.purgedRecordCount,
    purgedAttachmentCount: certificate.purgedAttachmentCount,
    scrubbedFieldCount: certificate.scrubbedFieldCount,
    slaTargetMs: certificate.slaTargetMs,
    slaMet: certificate.slaMet,
    dispatchRefs,
    cohortRefs,
  });
}

export function verifyErasureCertificate(certificate: ErasureCertificate): boolean {
  const { attestationHash, ...unsignedCertificate } = certificate;
  const expectedHash = fnv1a64Hex(buildAttestationPayload(unsignedCertificate));
  return attestationHash === expectedHash;
}

function validateNonEmpty(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  return trimmed;
}

function cloneResponse(record: StoredSurveyResponse): StoredSurveyResponse {
  return {
    ...record,
    payload: cloneJsonObject(record.payload),
    attachments: record.attachments.map((att) => ({ ...att })),
    downstreamSyncLogs: record.downstreamSyncLogs.map((log) => ({
      ...log,
      payloadSnapshot: cloneJsonObject(log.payloadSnapshot),
    })),
  };
}

export class DsarErasureSweepService {
  private readonly tenants = new Map<string, TenantStore>();

  private getOrCreateTenant(tenantId: string): TenantStore {
    const normalized = validateNonEmpty(tenantId, "tenantId");
    const existing = this.tenants.get(normalized);
    if (existing) {
      return existing;
    }
    const created: TenantStore = {
      responsesById: new Map(),
      responseIdsByHash: new Map(),
      cohorts: new Map(),
      certificates: [],
      certificateSeq: 0,
    };
    this.tenants.set(normalized, created);
    return created;
  }

  private recordCohortContribution(
    store: TenantStore,
    cohortKey: string,
    npsScore?: number,
    csatScore?: number
  ): void {
    const current = store.cohorts.get(cohortKey) ?? {
      sampleSize: 0,
      npsSum: 0,
      npsCount: 0,
      csatSum: 0,
      csatCount: 0,
      erasedContributorCount: 0,
    };
    current.sampleSize += 1;
    if (typeof npsScore === "number" && Number.isFinite(npsScore)) {
      current.npsSum += npsScore;
      current.npsCount += 1;
    }
    if (typeof csatScore === "number" && Number.isFinite(csatScore)) {
      current.csatSum += csatScore;
      current.csatCount += 1;
    }
    store.cohorts.set(cohortKey, current);
  }

  public ingestResponse(input: IngestSurveyResponseInput): StoredSurveyResponse {
    const tenantId = validateNonEmpty(input.tenantId, "tenantId");
    const responseId = validateNonEmpty(input.responseId, "responseId");
    const surveyId = validateNonEmpty(input.surveyId, "surveyId");
    const cohortKey = validateNonEmpty(input.cohortKey, "cohortKey");
    const respondentHash = computeRespondentHash(tenantId, input.respondentIdentifier);

    const store = this.getOrCreateTenant(tenantId);
    if (store.responsesById.has(responseId)) {
      throw new Error(`Response ${responseId} already exists for tenant ${tenantId}`);
    }

    const attachments: SurveyAttachment[] = (input.attachments ?? []).map((att) => ({
      ...att,
      purged: false,
    }));
    const downstreamSyncLogs: DownstreamSyncLog[] = (input.downstreamSyncLogs ?? []).map((log) => ({
      ...log,
      payloadSnapshot: cloneJsonObject(log.payloadSnapshot),
      erasureDispatched: false,
    }));

    const stored: StoredSurveyResponse = {
      tenantId,
      responseId,
      surveyId,
      cohortKey,
      respondentHash,
      npsScore: input.npsScore,
      csatScore: input.csatScore,
      payload: cloneJsonObject(input.payload),
      attachments,
      downstreamSyncLogs,
      submittedAtIso: input.submittedAtIso ?? new Date().toISOString(),
      erased: false,
    };

    store.responsesById.set(responseId, stored);
    const indexedIds = store.responseIdsByHash.get(respondentHash) ?? new Set<string>();
    indexedIds.add(responseId);
    store.responseIdsByHash.set(respondentHash, indexedIds);

    this.recordCohortContribution(store, cohortKey, input.npsScore, input.csatScore);
    return cloneResponse(stored);
  }

  private resolveTargetHash(tenantId: string, input: ExecuteErasureSweepInput): string {
    if (typeof input.respondentHash === "string" && input.respondentHash.trim().length > 0) {
      return input.respondentHash.trim().toLowerCase();
    }
    if (typeof input.respondentIdentifier === "string" && input.respondentIdentifier.trim().length > 0) {
      return computeRespondentHash(tenantId, input.respondentIdentifier);
    }
    throw new Error("Either respondentIdentifier or respondentHash must be provided");
  }

  private purgeSingleResponse(
    record: StoredSurveyResponse,
    certificateId: string,
    nowIso: string,
    store: TenantStore
  ): {
    scrubbedFieldCount: number;
    purgedAttachmentCount: number;
    dispatches: DownstreamErasureDispatch[];
  } {
    const payloadScrub = scrubJsonObject(record.payload);
    record.payload = payloadScrub.value;
    let scrubbedFieldCount = payloadScrub.scrubbedCount;
    let purgedAttachmentCount = 0;

    for (const attachment of record.attachments) {
      if (!attachment.purged) {
        attachment.purged = true;
        attachment.purgedAtIso = nowIso;
        attachment.fileName = REDACTED_VALUE;
        attachment.storageKey = REDACTED_VALUE;
        purgedAttachmentCount += 1;
      }
    }

    const dispatches: DownstreamErasureDispatch[] = [];
    for (const log of record.downstreamSyncLogs) {
      const logScrub = scrubJsonObject(log.payloadSnapshot);
      log.payloadSnapshot = logScrub.value;
      scrubbedFieldCount += logScrub.scrubbedCount;
      if (!log.erasureDispatched) {
        log.erasureDispatched = true;
        log.erasureDispatchedAtIso = nowIso;
        dispatches.push({
          target: log.target,
          logId: log.logId,
          externalRecordId: log.externalRecordId,
          dispatchedAtIso: nowIso,
          status: "dispatched",
        });
      }
    }

    record.erased = true;
    record.erasedAtIso = nowIso;
    record.erasureCertificateId = certificateId;

    const cohort = store.cohorts.get(record.cohortKey);
    if (cohort) {
      cohort.erasedContributorCount += 1;
    }

    return { scrubbedFieldCount, purgedAttachmentCount, dispatches };
  }

  public executeErasureSweep(input: ExecuteErasureSweepInput): ErasureCertificate {
    const startMs = Date.now();
    const tenantId = validateNonEmpty(input.tenantId, "tenantId");
    const requestedBy = validateNonEmpty(input.requestedBy, "requestedBy");
    const respondentHash = this.resolveTargetHash(tenantId, input);
    const store = this.getOrCreateTenant(tenantId);

    store.certificateSeq += 1;
    const nowIso = new Date().toISOString();
    const certificateId = `dsar-cert-${fnv1a64Hex(`${tenantId}:${respondentHash}:${String(store.certificateSeq)}`).slice(0, 12)}`;

    const matchedIds = Array.from(store.responseIdsByHash.get(respondentHash) ?? []).toSorted();
    let purgedRecordCount = 0;
    let purgedAttachmentCount = 0;
    let scrubbedFieldCount = 0;
    const downstreamDispatches: DownstreamErasureDispatch[] = [];
    const affectedCohortKeys = new Set<string>();

    for (const responseId of matchedIds) {
      const record = store.responsesById.get(responseId);
      if (!record || record.erased) {
        continue;
      }
      const outcome = this.purgeSingleResponse(record, certificateId, nowIso, store);
      purgedRecordCount += 1;
      purgedAttachmentCount += outcome.purgedAttachmentCount;
      scrubbedFieldCount += outcome.scrubbedFieldCount;
      downstreamDispatches.push(...outcome.dispatches);
      affectedCohortKeys.add(record.cohortKey);
    }

    const preservedAggregateCohorts = Array.from(affectedCohortKeys)
      .toSorted()
      .flatMap((cohortKey) => {
        const accumulator = store.cohorts.get(cohortKey);
        return accumulator ? [toCohortStats(tenantId, cohortKey, accumulator)] : [];
      });

    const elapsedMs = Math.max(0, Date.now() - startMs);
    const unsignedCertificate: Omit<ErasureCertificate, "attestationHash"> = {
      certificateId,
      tenantId,
      respondentHash,
      regulation: input.regulation,
      requestedBy,
      reason: input.reason,
      issuedAtIso: nowIso,
      purgedRecordCount,
      purgedAttachmentCount,
      scrubbedFieldCount,
      preservedAggregateCohorts,
      downstreamDispatches,
      elapsedMs,
      slaTargetMs: ERASURE_SLA_MS,
      slaMet: elapsedMs < ERASURE_SLA_MS,
    };

    const certificate: ErasureCertificate = {
      ...unsignedCertificate,
      attestationHash: fnv1a64Hex(buildAttestationPayload(unsignedCertificate)),
    };

    store.certificates.push(certificate);
    return structuredClone(certificate);
  }

  public getCohortStats(tenantId: string, cohortKey?: string): CohortAggregateStats[] {
    const normalizedTenant = validateNonEmpty(tenantId, "tenantId");
    const store = this.tenants.get(normalizedTenant);
    if (!store) {
      return [];
    }
    if (typeof cohortKey === "string" && cohortKey.trim().length > 0) {
      const normalizedCohort = cohortKey.trim();
      const accumulator = store.cohorts.get(normalizedCohort);
      return accumulator ? [toCohortStats(normalizedTenant, normalizedCohort, accumulator)] : [];
    }
    return Array.from(store.cohorts.entries())
      .toSorted(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
      .map(([key, accumulator]) => toCohortStats(normalizedTenant, key, accumulator));
  }

  public getComplianceStatus(tenantId: string): TenantComplianceStatus {
    const normalizedTenant = validateNonEmpty(tenantId, "tenantId");
    const store = this.tenants.get(normalizedTenant);
    if (!store) {
      return {
        tenantId: normalizedTenant,
        totalResponses: 0,
        activeResponses: 0,
        erasedResponses: 0,
        certificateCount: 0,
        allSlasMet: true,
        kAnonymityThreshold: K_ANONYMITY_THRESHOLD,
        certificates: [],
      };
    }

    let erasedResponses = 0;
    for (const record of store.responsesById.values()) {
      if (record.erased) {
        erasedResponses += 1;
      }
    }

    const totalResponses = store.responsesById.size;
    const certificates = store.certificates.map((cert) => structuredClone(cert));

    return {
      tenantId: normalizedTenant,
      totalResponses,
      activeResponses: totalResponses - erasedResponses,
      erasedResponses,
      certificateCount: certificates.length,
      allSlasMet: certificates.every((cert) => cert.slaMet),
      kAnonymityThreshold: K_ANONYMITY_THRESHOLD,
      certificates,
    };
  }

  public getCertificateById(tenantId: string, certificateId: string): ErasureCertificate | null {
    const normalizedTenant = validateNonEmpty(tenantId, "tenantId");
    const store = this.tenants.get(normalizedTenant);
    if (!store) {
      return null;
    }
    const found = store.certificates.find((cert) => cert.certificateId === certificateId);
    return found ? structuredClone(found) : null;
  }

  public getResponseById(tenantId: string, responseId: string): StoredSurveyResponse | null {
    const normalizedTenant = validateNonEmpty(tenantId, "tenantId");
    const store = this.tenants.get(normalizedTenant);
    if (!store) {
      return null;
    }
    const found = store.responsesById.get(responseId);
    return found ? cloneResponse(found) : null;
  }
}

export function createDsarErasureSweepService(): DsarErasureSweepService {
  return new DsarErasureSweepService();
}
