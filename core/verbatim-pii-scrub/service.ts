import { ALL_PII_TYPES, AUTHORIZED_DETOKENIZE_ROLES, PiiScrubError } from "./types";
import type {
  AuthorizedDetokenizeRole,
  ComplianceAuditRecord,
  ComplianceFramework,
  DetokenizationEvent,
  DetokenizeVerbatimInput,
  DetokenizeVerbatimResult,
  ListAuditRecordsOptions,
  NerEntitySpan,
  PiiEntityType,
  RedactedSpan,
  ScrubVerbatimInput,
  ScrubVerbatimResult,
} from "./types";

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;
const DEFAULT_MIN_NER_CONFIDENCE = 0.5;
const TOKEN_PATTERN = /\[\[PII:([A-Z_]+):([0-9a-f]{8})\]\]/g;

interface CandidateSpan {
  readonly start: number;
  readonly end: number;
  readonly type: PiiEntityType;
  readonly value: string;
  readonly detector: "REGEX" | "R38_NER";
}

interface VaultEntry {
  readonly tenantId: string;
  readonly type: PiiEntityType;
  readonly token: string;
  readonly ciphertextHex: string;
  readonly createdAt: string;
}

export function fnv1aHex(input: string): string {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function deriveKeystreamBytes(tenantId: string, tokenHash: string, length: number): number[] {
  const result = Array.from({ length }, () => 0);
  let blockIndex = 0;
  let offset = 0;

  while (offset < length) {
    const blockHex = fnv1aHex(`r08-vault:${tenantId}:${tokenHash}:${String(blockIndex)}`);
    for (let j = 0; j < 8 && offset < length; j += 2) {
      result[offset] = Number.parseInt(blockHex.slice(j, j + 2), 16);
      offset += 1;
    }
    blockIndex += 1;
  }

  return result;
}

function encodeUtf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function decodeUtf8Bytes(bytes: readonly number[]): string {
  let output = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      output += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      output += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      output += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else {
      i += 1;
    }
  }
  return output;
}

function encryptForVault(tenantId: string, tokenHash: string, plaintext: string): string {
  const plainBytes = encodeUtf8Bytes(plaintext);
  const keystream = deriveKeystreamBytes(tenantId, tokenHash, plainBytes.length);
  let hex = "";
  for (let i = 0; i < plainBytes.length; i += 1) {
    const masked = (plainBytes[i] ?? 0) ^ (keystream[i] ?? 0);
    hex += masked.toString(16).padStart(2, "0");
  }
  return hex;
}

function decryptFromVault(tenantId: string, tokenHash: string, ciphertextHex: string): string {
  const byteCount = Math.floor(ciphertextHex.length / 2);
  const keystream = deriveKeystreamBytes(tenantId, tokenHash, byteCount);
  const plainBytes = Array.from({ length: byteCount }, (_, i) => {
    const cipherByte = Number.parseInt(ciphertextHex.slice(i * 2, i * 2 + 2), 16);
    return cipherByte ^ (keystream[i] ?? 0);
  });
  return decodeUtf8Bytes(plainBytes);
}

export function isValidLuhn(rawDigits: string): boolean {
  const digits = rawDigits.replace(/[^\d]/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  if (/^0+$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number.parseInt(digits.charAt(i), 10);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

export function isValidIpv4(candidate: string): boolean {
  const parts = candidate.split(".");
  if (parts.length !== 4) {
    return false;
  }
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return false;
    }
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) {
      return false;
    }
  }
  return true;
}

function getEntityPriority(type: PiiEntityType): number {
  switch (type) {
    case "CREDIT_CARD":
      return 100;
    case "SSN":
      return 95;
    case "EMAIL":
      return 90;
    case "MRN":
      return 85;
    case "IPV4":
      return 80;
    case "PHONE":
      return 75;
    case "MEDICAL_ENTITY":
      return 65;
    case "PERSON":
      return 60;
    case "ORGANIZATION":
      return 55;
    case "LOCATION":
      return 50;
    default:
      return 0;
  }
}

function getComplianceFrameworksForType(type: PiiEntityType): readonly ComplianceFramework[] {
  switch (type) {
    case "CREDIT_CARD":
      return ["PCI_DSS", "GDPR"];
    case "SSN":
    case "MRN":
    case "MEDICAL_ENTITY":
      return ["HIPAA", "GDPR"];
    case "EMAIL":
    case "PHONE":
    case "IPV4":
    case "PERSON":
    case "LOCATION":
    case "ORGANIZATION":
      return ["GDPR"];
    default:
      return [];
  }
}

function isAuthorizedRole(role: string): role is AuthorizedDetokenizeRole {
  return (AUTHORIZED_DETOKENIZE_ROLES as readonly string[]).includes(role);
}

function collectRegexCandidates(text: string, enabledSet: ReadonlySet<PiiEntityType>): CandidateSpan[] {
  const candidates: CandidateSpan[] = [];

  if (enabledSet.has("EMAIL")) {
    const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    let match = emailRegex.exec(text);
    while (match !== null) {
      candidates.push({
        start: match.index,
        end: match.index + match[0].length,
        type: "EMAIL",
        value: match[0],
        detector: "REGEX",
      });
      match = emailRegex.exec(text);
    }
  }

  if (enabledSet.has("SSN")) {
    const ssnRegex = /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
    let match = ssnRegex.exec(text);
    while (match !== null) {
      candidates.push({
        start: match.index,
        end: match.index + match[0].length,
        type: "SSN",
        value: match[0],
        detector: "REGEX",
      });
      match = ssnRegex.exec(text);
    }
  }

  if (enabledSet.has("CREDIT_CARD")) {
    const cardRegex = /\b(?:\d[ -]?){12,18}\d\b/g;
    let match = cardRegex.exec(text);
    while (match !== null) {
      const value = match[0];
      if (isValidLuhn(value)) {
        candidates.push({
          start: match.index,
          end: match.index + value.length,
          type: "CREDIT_CARD",
          value,
          detector: "REGEX",
        });
      }
      match = cardRegex.exec(text);
    }
  }

  if (enabledSet.has("MRN")) {
    const mrnRegex = /\b(?:MRN|MED[- ]?REC|MEDICAL[- ]?RECORD)[:#\s-]+[A-Z0-9][A-Z0-9-]{4,15}\b/gi;
    let match = mrnRegex.exec(text);
    while (match !== null) {
      candidates.push({
        start: match.index,
        end: match.index + match[0].length,
        type: "MRN",
        value: match[0],
        detector: "REGEX",
      });
      match = mrnRegex.exec(text);
    }
  }

  if (enabledSet.has("IPV4")) {
    const ipv4Regex = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g;
    let match = ipv4Regex.exec(text);
    while (match !== null) {
      const value = match[0];
      if (isValidIpv4(value)) {
        candidates.push({
          start: match.index,
          end: match.index + value.length,
          type: "IPV4",
          value,
          detector: "REGEX",
        });
      }
      match = ipv4Regex.exec(text);
    }
  }

  if (enabledSet.has("PHONE")) {
    const phoneRegex =
      /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g;
    let match = phoneRegex.exec(text);
    while (match !== null) {
      const value = match[0];
      const digitCount = value.replace(/[^\d]/g, "").length;
      if (digitCount >= 10 && digitCount <= 15) {
        candidates.push({
          start: match.index,
          end: match.index + value.length,
          type: "PHONE",
          value,
          detector: "REGEX",
        });
      }
      match = phoneRegex.exec(text);
    }
  }

  return candidates;
}

function collectNerCandidates(
  text: string,
  nerSpans: readonly NerEntitySpan[] | undefined,
  minConfidence: number,
  enabledSet: ReadonlySet<PiiEntityType>
): CandidateSpan[] {
  if (!nerSpans || nerSpans.length === 0) {
    return [];
  }

  const candidates: CandidateSpan[] = [];
  for (const span of nerSpans) {
    const confidence = span.confidence ?? 1;
    if (confidence < minConfidence) {
      continue;
    }
    if (!enabledSet.has(span.type)) {
      continue;
    }
    if (
      !Number.isInteger(span.start) ||
      !Number.isInteger(span.end) ||
      span.start < 0 ||
      span.end > text.length ||
      span.start >= span.end
    ) {
      continue;
    }
    candidates.push({
      start: span.start,
      end: span.end,
      type: span.type,
      value: text.slice(span.start, span.end),
      detector: "R38_NER",
    });
  }

  return candidates;
}

function resolveOverlaps(candidates: readonly CandidateSpan[]): CandidateSpan[] {
  const ordered = candidates.toSorted((a, b) => {
    if (a.start !== b.start) {
      return a.start - b.start;
    }
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) {
      return lenDiff;
    }
    return getEntityPriority(b.type) - getEntityPriority(a.type);
  });

  const accepted: CandidateSpan[] = [];
  let cursor = 0;

  for (const candidate of ordered) {
    if (candidate.start >= cursor) {
      accepted.push(candidate);
      cursor = candidate.end;
    }
  }

  return accepted;
}

export class VerbatimPiiScrubService {
  private readonly vaultByToken = new Map<string, VaultEntry>();
  private readonly auditRecords = new Map<string, ComplianceAuditRecord>();
  private sequence = 0;

  scrubVerbatim(input: ScrubVerbatimInput): ScrubVerbatimResult {
    const tenantId = input.tenantId.trim();
    if (!tenantId) {
      throw new PiiScrubError("INVALID_INPUT", "tenantId is required to scrub verbatim text.", 400);
    }

    const enabledTypes =
      input.enabledTypes && input.enabledTypes.length > 0 ? input.enabledTypes : ALL_PII_TYPES;
    const enabledSet = new Set<PiiEntityType>(enabledTypes);
    const minNerConfidence = input.minNerConfidence ?? DEFAULT_MIN_NER_CONFIDENCE;

    const regexCandidates = collectRegexCandidates(input.verbatim, enabledSet);
    const nerCandidates = collectNerCandidates(input.verbatim, input.nerSpans, minNerConfidence, enabledSet);
    const resolvedSpans = resolveOverlaps([...regexCandidates, ...nerCandidates]);

    const now = new Date().toISOString();
    const redactions: RedactedSpan[] = [];
    const countsByType: Partial<Record<PiiEntityType, number>> = {};
    const frameworkSet = new Set<ComplianceFramework>();
    const issuedTokens = new Set<string>();

    let scrubbedText = "";
    let lastIndex = 0;
    let nerSpansApplied = 0;

    for (const span of resolvedSpans) {
      const tokenHash = fnv1aHex(`${tenantId}:${span.type}:${span.value}`);
      const token = `[[PII:${span.type}:${tokenHash}]]`;

      if (!this.vaultByToken.has(token)) {
        this.vaultByToken.set(token, {
          tenantId,
          type: span.type,
          token,
          ciphertextHex: encryptForVault(tenantId, tokenHash, span.value),
          createdAt: now,
        });
      }

      scrubbedText += input.verbatim.slice(lastIndex, span.start) + token;
      lastIndex = span.end;

      redactions.push({
        type: span.type,
        token,
        tokenHash,
        start: span.start,
        end: span.end,
        length: span.end - span.start,
        detector: span.detector,
      });

      countsByType[span.type] = (countsByType[span.type] ?? 0) + 1;
      issuedTokens.add(token);
      if (span.detector === "R38_NER") {
        nerSpansApplied += 1;
      }

      for (const framework of getComplianceFrameworksForType(span.type)) {
        frameworkSet.add(framework);
      }
    }

    scrubbedText += input.verbatim.slice(lastIndex);

    this.sequence += 1;
    const sourceId = input.sourceId?.trim() || `verbatim-${String(this.sequence)}`;
    const auditId = `audit-${fnv1aHex(`${tenantId}:${sourceId}:${now}:${String(this.sequence)}`)}`;

    const complianceFrameworks = Array.from(frameworkSet).toSorted((a, b) => a.localeCompare(b));

    const auditRecord: ComplianceAuditRecord = {
      auditId,
      tenantId,
      sourceId,
      pipelineStage: "PRE_STORAGE_AI_BI",
      createdAt: now,
      totalRedactions: redactions.length,
      redactionCountsByType: countsByType,
      complianceFrameworks,
      tokensIssued: Array.from(issuedTokens),
      nerSpansApplied,
      detokenizationEvents: [],
      status: redactions.length > 0 ? "SCRUBBED" : "CLEAN",
    };

    this.auditRecords.set(auditId, auditRecord);

    return {
      scrubbedText,
      redactions,
      auditRecord,
    };
  }

  detokenizeVerbatim(input: DetokenizeVerbatimInput): DetokenizeVerbatimResult {
    const tenantId = input.tenantId.trim();
    if (!tenantId) {
      throw new PiiScrubError("INVALID_INPUT", "tenantId is required to detokenize verbatim text.", 400);
    }

    if (!isAuthorizedRole(input.actorRole)) {
      throw new PiiScrubError(
        "UNAUTHORIZED_ROLE",
        `Role '${input.actorRole}' is not authorized to detokenize R08 vault tokens.`,
        403
      );
    }

    const actorId = input.actorId.trim();
    const reason = input.reason.trim();
    if (!actorId || !reason) {
      throw new PiiScrubError(
        "INVALID_INPUT",
        "actorId and reason are required for compliance-audited detokenization.",
        400
      );
    }

    let linkedAudit: ComplianceAuditRecord | null = null;
    if (input.auditId) {
      linkedAudit = this.getAuditRecord(tenantId, input.auditId);
    }

    const filterSet = input.tokenFilter && input.tokenFilter.length > 0 ? new Set(input.tokenFilter) : null;

    const unresolvedTokens: string[] = [];
    let restoredCount = 0;

    const restoredText = input.scrubbedText.replace(
      TOKEN_PATTERN,
      (fullToken: string, _type: string, tokenHash: string) => {
        if (filterSet && !filterSet.has(fullToken)) {
          return fullToken;
        }

        const entry = this.vaultByToken.get(fullToken);
        if (!entry) {
          unresolvedTokens.push(fullToken);
          return fullToken;
        }

        if (entry.tenantId !== tenantId) {
          throw new PiiScrubError(
            "FORBIDDEN_CROSS_TENANT",
            "Cross-tenant access to R08 PII vault token is forbidden.",
            403
          );
        }

        restoredCount += 1;
        return decryptFromVault(tenantId, tokenHash, entry.ciphertextHex);
      }
    );

    let updatedAudit: ComplianceAuditRecord | null = linkedAudit;
    if (linkedAudit) {
      const now = new Date().toISOString();
      this.sequence += 1;
      const event: DetokenizationEvent = {
        eventId: `detok-${fnv1aHex(
          `${tenantId}:${linkedAudit.auditId}:${actorId}:${now}:${String(this.sequence)}`
        )}`,
        actorId,
        actorRole: input.actorRole,
        reason,
        timestamp: now,
        tokensRestored: restoredCount,
      };

      updatedAudit = {
        ...linkedAudit,
        detokenizationEvents: [...linkedAudit.detokenizationEvents, event],
      };
      this.auditRecords.set(linkedAudit.auditId, updatedAudit);
    }

    return {
      restoredText,
      restoredCount,
      unresolvedTokens,
      auditRecord: updatedAudit,
    };
  }

  getAuditRecord(tenantId: string, auditId: string): ComplianceAuditRecord {
    const normalizedTenant = tenantId.trim();
    const record = this.auditRecords.get(auditId);
    if (!record) {
      throw new PiiScrubError("AUDIT_NOT_FOUND", `Compliance audit record '${auditId}' was not found.`, 404);
    }

    if (record.tenantId !== normalizedTenant) {
      throw new PiiScrubError(
        "FORBIDDEN_CROSS_TENANT",
        "Cross-tenant access to compliance audit record is forbidden.",
        403
      );
    }

    return record;
  }

  listAuditRecords(tenantId: string, options?: ListAuditRecordsOptions): ComplianceAuditRecord[] {
    const normalizedTenant = tenantId.trim();
    const records: ComplianceAuditRecord[] = [];

    for (const record of this.auditRecords.values()) {
      if (record.tenantId !== normalizedTenant) {
        continue;
      }
      if (options?.framework && !record.complianceFrameworks.includes(options.framework)) {
        continue;
      }
      records.push(record);
    }

    const sorted = records.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

    if (options?.limit !== undefined && options.limit > 0) {
      return sorted.slice(0, options.limit);
    }

    return sorted;
  }
}

export function createVerbatimPiiScrubService(): VerbatimPiiScrubService {
  return new VerbatimPiiScrubService();
}

export const verbatimPiiScrubService = createVerbatimPiiScrubService();
