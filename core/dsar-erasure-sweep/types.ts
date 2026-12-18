export const DOWNSTREAM_TARGETS = ["r26_crm", "r21_support"] as const;

export type DownstreamTarget = (typeof DOWNSTREAM_TARGETS)[number];

export const REGULATION_FRAMEWORKS = ["gdpr_art17", "ccpa"] as const;

export type RegulationFramework = (typeof REGULATION_FRAMEWORKS)[number];

export const K_ANONYMITY_THRESHOLD = 5;

export const ERASURE_SLA_MS = 60_000;

export const REDACTED_VALUE = "[REDACTED_DSAR]";

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export interface AttachmentInput {
  attachmentId: string;
  fileName: string;
  contentType: string;
  storageKey: string;
}

export interface SurveyAttachment extends AttachmentInput {
  purged: boolean;
  purgedAtIso?: string;
}

export interface DownstreamSyncLogInput {
  logId: string;
  target: DownstreamTarget;
  externalRecordId: string;
  syncedAtIso: string;
  payloadSnapshot: JsonObject;
}

export interface DownstreamSyncLog extends DownstreamSyncLogInput {
  erasureDispatched: boolean;
  erasureDispatchedAtIso?: string;
}

export interface IngestSurveyResponseInput {
  tenantId: string;
  responseId: string;
  surveyId: string;
  cohortKey: string;
  respondentIdentifier: string;
  npsScore?: number;
  csatScore?: number;
  payload: JsonObject;
  attachments?: readonly AttachmentInput[];
  downstreamSyncLogs?: readonly DownstreamSyncLogInput[];
  submittedAtIso?: string;
}

export interface StoredSurveyResponse {
  tenantId: string;
  responseId: string;
  surveyId: string;
  cohortKey: string;
  respondentHash: string;
  npsScore?: number;
  csatScore?: number;
  payload: JsonObject;
  attachments: SurveyAttachment[];
  downstreamSyncLogs: DownstreamSyncLog[];
  submittedAtIso: string;
  erased: boolean;
  erasedAtIso?: string;
  erasureCertificateId?: string;
}

export interface CohortAggregateStats {
  tenantId: string;
  cohortKey: string;
  sampleSize: number;
  kAnonymitySatisfied: boolean;
  kThreshold: number;
  npsMean: number | null;
  csatMean: number | null;
  erasedContributorCount: number;
}

export interface DownstreamErasureDispatch {
  target: DownstreamTarget;
  logId: string;
  externalRecordId: string;
  dispatchedAtIso: string;
  status: "dispatched";
}

export interface ExecuteErasureSweepInput {
  tenantId: string;
  respondentIdentifier?: string;
  respondentHash?: string;
  regulation: RegulationFramework;
  requestedBy: string;
  reason?: string;
}

export interface ErasureCertificate {
  certificateId: string;
  tenantId: string;
  respondentHash: string;
  regulation: RegulationFramework;
  requestedBy: string;
  reason?: string;
  issuedAtIso: string;
  purgedRecordCount: number;
  purgedAttachmentCount: number;
  scrubbedFieldCount: number;
  preservedAggregateCohorts: CohortAggregateStats[];
  downstreamDispatches: DownstreamErasureDispatch[];
  elapsedMs: number;
  slaTargetMs: number;
  slaMet: boolean;
  attestationHash: string;
}

export interface TenantComplianceStatus {
  tenantId: string;
  totalResponses: number;
  activeResponses: number;
  erasedResponses: number;
  certificateCount: number;
  allSlasMet: boolean;
  kAnonymityThreshold: number;
  certificates: ErasureCertificate[];
}
