export const REGEX_PII_TYPES = ["EMAIL", "PHONE", "SSN", "CREDIT_CARD", "IPV4", "MRN"] as const;

export const NER_PII_TYPES = ["PERSON", "LOCATION", "ORGANIZATION", "MEDICAL_ENTITY"] as const;

export const ALL_PII_TYPES = [...REGEX_PII_TYPES, ...NER_PII_TYPES] as const;

export type RegexPiiType = (typeof REGEX_PII_TYPES)[number];
export type NerPiiType = (typeof NER_PII_TYPES)[number];
export type PiiEntityType = (typeof ALL_PII_TYPES)[number];

export const COMPLIANCE_FRAMEWORKS = ["GDPR", "HIPAA", "PCI_DSS"] as const;
export type ComplianceFramework = (typeof COMPLIANCE_FRAMEWORKS)[number];

export const AUTHORIZED_DETOKENIZE_ROLES = ["ADMIN", "COMPLIANCE_OFFICER"] as const;
export type AuthorizedDetokenizeRole = (typeof AUTHORIZED_DETOKENIZE_ROLES)[number];

export type ActorRole = AuthorizedDetokenizeRole | "ANALYST" | "VIEWER";

export type PiiScrubErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED_ROLE"
  | "FORBIDDEN_CROSS_TENANT"
  | "AUDIT_NOT_FOUND";

export class PiiScrubError extends Error {
  readonly code: PiiScrubErrorCode;
  readonly statusCode: number;

  constructor(code: PiiScrubErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "PiiScrubError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface NerEntitySpan {
  readonly start: number;
  readonly end: number;
  readonly type: NerPiiType;
  readonly confidence?: number;
  readonly source?: string;
}

export interface RedactedSpan {
  readonly type: PiiEntityType;
  readonly token: string;
  readonly tokenHash: string;
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly detector: "REGEX" | "R38_NER";
}

export interface ScrubVerbatimInput {
  readonly tenantId: string;
  readonly verbatim: string;
  readonly sourceId?: string;
  readonly nerSpans?: readonly NerEntitySpan[];
  readonly minNerConfidence?: number;
  readonly enabledTypes?: readonly PiiEntityType[];
}

export interface DetokenizationEvent {
  readonly eventId: string;
  readonly actorId: string;
  readonly actorRole: AuthorizedDetokenizeRole;
  readonly reason: string;
  readonly timestamp: string;
  readonly tokensRestored: number;
}

export interface ComplianceAuditRecord {
  readonly auditId: string;
  readonly tenantId: string;
  readonly sourceId: string;
  readonly pipelineStage: "PRE_STORAGE_AI_BI";
  readonly createdAt: string;
  readonly totalRedactions: number;
  readonly redactionCountsByType: Readonly<Partial<Record<PiiEntityType, number>>>;
  readonly complianceFrameworks: readonly ComplianceFramework[];
  readonly tokensIssued: readonly string[];
  readonly nerSpansApplied: number;
  readonly detokenizationEvents: readonly DetokenizationEvent[];
  readonly status: "SCRUBBED" | "CLEAN";
}

export interface ScrubVerbatimResult {
  readonly scrubbedText: string;
  readonly redactions: readonly RedactedSpan[];
  readonly auditRecord: ComplianceAuditRecord;
}

export interface DetokenizeVerbatimInput {
  readonly tenantId: string;
  readonly scrubbedText: string;
  readonly actorId: string;
  readonly actorRole: ActorRole;
  readonly reason: string;
  readonly auditId?: string;
  readonly tokenFilter?: readonly string[];
}

export interface DetokenizeVerbatimResult {
  readonly restoredText: string;
  readonly restoredCount: number;
  readonly unresolvedTokens: readonly string[];
  readonly auditRecord: ComplianceAuditRecord | null;
}

export interface ListAuditRecordsOptions {
  readonly framework?: ComplianceFramework;
  readonly limit?: number;
}
