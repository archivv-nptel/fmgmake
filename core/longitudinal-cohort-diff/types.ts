export type AssessmentInstrument = "PHQ-9" | "GAD-7" | "NPS" | "CSAT" | "CUSTOM";

export type ImprovementDirection = "lower_is_better" | "higher_is_better";

export type OutcomeStatus = "clinically_improved" | "improved" | "unchanged" | "worsened";

export type R25ReminderPriority = "standard" | "medium" | "high";

export type R25ReminderChannel = "encrypted_portal" | "sms_deidentified" | "clinician_queue";

export type R25ReminderStatus = "queued" | "dispatched";

export type PseudonymizationScheme = "fnv1a_salted_token" | "external_pseudonym";

export type ClinicalNoteAuthorRole = "clinician" | "care_coordinator" | "client_success";

export interface ComplianceEnvelope {
  readonly hipaaBaaActive: boolean;
  readonly r08E2eeEnabled: boolean;
  readonly encryptionKeyRef: string;
  readonly pseudonymizationScheme: PseudonymizationScheme;
  readonly rawPiiStripped: boolean;
}

export interface R38ClinicalSummaryMetadata {
  readonly enabled: boolean;
  readonly noteId: string;
  readonly cipherTextHash: string;
  readonly encryptionKeyRef: string;
  readonly authorRole: ClinicalNoteAuthorRole;
  readonly updatedAt: string;
  readonly tags: readonly string[];
}

export interface InstrumentProfile {
  readonly instrument: AssessmentInstrument;
  readonly direction: ImprovementDirection;
  readonly clinicalImprovementThreshold: number;
  readonly minScore: number;
  readonly maxScore: number;
}

export interface CohortDefinition {
  readonly cohortId: string;
  readonly tenantId: string;
  readonly name: string;
  readonly instrument: AssessmentInstrument;
  readonly improvementDirection: ImprovementDirection;
  readonly clinicalImprovementThreshold: number;
  readonly minScore: number;
  readonly maxScore: number;
  readonly expectedMilestones: readonly string[];
  readonly compliance: ComplianceEnvelope;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
  readonly createdAt: string;
}

export interface CreateCohortInput {
  readonly cohortId?: string;
  readonly name: string;
  readonly instrument: AssessmentInstrument;
  readonly improvementDirection?: ImprovementDirection;
  readonly clinicalImprovementThreshold?: number;
  readonly minScore?: number;
  readonly maxScore?: number;
  readonly expectedMilestones?: readonly string[];
  readonly compliance: ComplianceEnvelope;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
  readonly createdAt?: string;
}

export interface AssessmentRecord {
  readonly assessmentId: string;
  readonly tenantId: string;
  readonly cohortId: string;
  readonly pseudonymousSubjectId: string;
  readonly milestone: string;
  readonly score: number;
  readonly recordedAt: string;
  readonly compliance: ComplianceEnvelope;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
}

export interface RecordAssessmentInput {
  readonly cohortId: string;
  readonly pseudonymousSubjectId: string;
  readonly milestone: string;
  readonly score: number;
  readonly recordedAt?: string;
  readonly compliance?: ComplianceEnvelope;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
}

export interface PairedSubjectDiff {
  readonly pseudonymousSubjectId: string;
  readonly baselineMilestone: string;
  readonly targetMilestone: string;
  readonly baselineScore: number;
  readonly followUpScore: number;
  readonly rawDelta: number;
  readonly improvementDelta: number;
  readonly percentChange: number | null;
  readonly clinicallySignificantImprovement: boolean;
  readonly outcomeStatus: OutcomeStatus;
  readonly baselineRecordedAt: string;
  readonly followUpRecordedAt: string;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
}

export interface DropoutSubjectRecord {
  readonly pseudonymousSubjectId: string;
  readonly baselineMilestone: string;
  readonly missingMilestone: string;
  readonly baselineScore: number;
  readonly baselineRecordedAt: string;
  readonly daysSinceBaseline: number;
}

export interface R25ReminderTrigger {
  readonly triggerId: string;
  readonly ruleCode: "R25_LONGITUDINAL_DROPOUT_REMINDER";
  readonly tenantId: string;
  readonly cohortId: string;
  readonly pseudonymousSubjectId: string;
  readonly missingMilestone: string;
  readonly baselineRecordedAt: string;
  readonly daysSinceBaseline: number;
  readonly priority: R25ReminderPriority;
  readonly channel: R25ReminderChannel;
  readonly status: R25ReminderStatus;
  readonly triggeredAt: string;
  readonly dispatchedAt?: string;
}

export interface ComputeCohortDiffInput {
  readonly cohortId: string;
  readonly baselineMilestone?: string;
  readonly targetMilestone: string;
  readonly asOf?: string;
  readonly autoTriggerR25Reminders?: boolean;
  readonly reminderChannel?: R25ReminderChannel;
}

export interface CohortDiffSummary {
  readonly cohortId: string;
  readonly tenantId: string;
  readonly cohortName: string;
  readonly instrument: AssessmentInstrument;
  readonly improvementDirection: ImprovementDirection;
  readonly clinicalImprovementThreshold: number;
  readonly baselineMilestone: string;
  readonly targetMilestone: string;
  readonly computedAt: string;
  readonly compliance: ComplianceEnvelope;
  readonly r38ClinicalSummary?: R38ClinicalSummaryMetadata;
  readonly enrolledCount: number;
  readonly pairedCount: number;
  readonly dropoutCount: number;
  readonly dropoutRate: number;
  readonly meanBaselineScore: number | null;
  readonly meanFollowUpScore: number | null;
  readonly meanRawDelta: number | null;
  readonly meanImprovementDelta: number | null;
  readonly clinicallySignificantImprovementCount: number;
  readonly clinicallySignificantImprovementRate: number;
  readonly pairedDiffs: readonly PairedSubjectDiff[];
  readonly dropouts: readonly DropoutSubjectRecord[];
  readonly r25ReminderTriggers: readonly R25ReminderTrigger[];
}

export interface DispatchR25RemindersInput {
  readonly cohortId: string;
  readonly targetMilestone?: string;
  readonly dispatchedAt?: string;
}

export interface DispatchR25RemindersResult {
  readonly cohortId: string;
  readonly tenantId: string;
  readonly dispatchedCount: number;
  readonly triggers: readonly R25ReminderTrigger[];
}

export interface CohortDetailSnapshot {
  readonly cohort: CohortDefinition;
  readonly enrolledSubjectCount: number;
  readonly totalAssessmentCount: number;
  readonly recordedMilestones: readonly string[];
  readonly activeR25Triggers: readonly R25ReminderTrigger[];
}

export type CohortDiffErrorCode =
  | "UNAUTHORIZED_TENANT"
  | "CROSS_TENANT_ACCESS"
  | "COHORT_NOT_FOUND"
  | "DUPLICATE_COHORT"
  | "HIPAA_BAA_REQUIRED"
  | "R08_E2EE_REQUIRED"
  | "INVALID_ENCRYPTION_KEY_REF"
  | "RAW_PII_DETECTED"
  | "INVALID_SCORE"
  | "INVALID_INPUT"
  | "INVALID_ACTION";

export class CohortDiffError extends Error {
  readonly code: CohortDiffErrorCode;
  readonly statusCode: number;

  constructor(code: CohortDiffErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "CohortDiffError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
