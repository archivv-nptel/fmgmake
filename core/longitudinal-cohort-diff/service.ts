import type {
  AssessmentInstrument,
  AssessmentRecord,
  CohortDefinition,
  CohortDetailSnapshot,
  CohortDiffSummary,
  ComplianceEnvelope,
  ComputeCohortDiffInput,
  CreateCohortInput,
  DispatchR25RemindersInput,
  DispatchR25RemindersResult,
  DropoutSubjectRecord,
  ImprovementDirection,
  InstrumentProfile,
  OutcomeStatus,
  PairedSubjectDiff,
  R25ReminderChannel,
  R25ReminderPriority,
  R25ReminderTrigger,
  R38ClinicalSummaryMetadata,
  RecordAssessmentInput,
} from "./types";
import { CohortDiffError } from "./types";

const MS_PER_DAY = 86_400_000;
const DEFAULT_BASELINE_MILESTONE = "BASELINE";
const DEFAULT_EXPECTED_MILESTONES: readonly string[] = ["BASELINE", "DAY_30", "DAY_90"];

const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/;
const PHONE_PATTERN = /\(\d{3}\)|\b\d{3}-\d{3}-\d{4}\b/;
const WHITESPACE_PATTERN = /\s/;

export function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function fnv1a64Hex(input: string): string {
  const high = fnv1a32Hex(input);
  const low = fnv1a32Hex(`r22-f62:${input}`);
  return `${high}${low}`;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function normalizeMilestone(raw: string): string {
  const normalized = raw.trim().toUpperCase().replaceAll("-", "_");
  if (normalized.length === 0) {
    throw new CohortDiffError("INVALID_INPUT", 400, "Milestone name must be a non-empty string");
  }
  return normalized;
}

export function getInstrumentProfile(instrument: AssessmentInstrument): InstrumentProfile {
  switch (instrument) {
    case "PHQ-9":
      return {
        instrument: "PHQ-9",
        direction: "lower_is_better",
        clinicalImprovementThreshold: 5,
        minScore: 0,
        maxScore: 27,
      };
    case "GAD-7":
      return {
        instrument: "GAD-7",
        direction: "lower_is_better",
        clinicalImprovementThreshold: 4,
        minScore: 0,
        maxScore: 21,
      };
    case "NPS":
      return {
        instrument: "NPS",
        direction: "higher_is_better",
        clinicalImprovementThreshold: 2,
        minScore: -100,
        maxScore: 100,
      };
    case "CSAT":
      return {
        instrument: "CSAT",
        direction: "higher_is_better",
        clinicalImprovementThreshold: 1,
        minScore: 0,
        maxScore: 100,
      };
    case "CUSTOM":
    default:
      return {
        instrument: "CUSTOM",
        direction: "higher_is_better",
        clinicalImprovementThreshold: 1,
        minScore: -10_000,
        maxScore: 10_000,
      };
  }
}

export function assertValidTenantId(tenantId: string): string {
  const trimmed = tenantId.trim();
  if (trimmed.length === 0) {
    throw new CohortDiffError("UNAUTHORIZED_TENANT", 401, "Missing x-tenant-id header");
  }
  return trimmed;
}

export function assertPseudonymousSubjectId(subjectId: string): string {
  const trimmed = subjectId.trim();
  if (trimmed.length < 3) {
    throw new CohortDiffError("INVALID_INPUT", 400, "pseudonymousSubjectId must be at least 3 characters");
  }
  const hasRawPii =
    trimmed.includes("@") ||
    WHITESPACE_PATTERN.test(trimmed) ||
    SSN_PATTERN.test(trimmed) ||
    PHONE_PATTERN.test(trimmed);
  if (hasRawPii) {
    throw new CohortDiffError(
      "RAW_PII_DETECTED",
      422,
      "Raw PII is not allowed in pseudonymousSubjectId; use pseudonymizeSubjectRef"
    );
  }
  return trimmed;
}

export function pseudonymizeSubjectRef(tenantId: string, rawSubjectRef: string): string {
  const safeTenant = assertValidTenantId(tenantId);
  const trimmedRef = rawSubjectRef.trim();
  if (trimmedRef.length === 0) {
    throw new CohortDiffError("INVALID_INPUT", 400, "rawSubjectRef must be a non-empty string");
  }
  return `subj_${fnv1a64Hex(`${safeTenant}::${trimmedRef}`)}`;
}

export function validateComplianceEnvelope(envelope: ComplianceEnvelope): ComplianceEnvelope {
  if (!envelope.hipaaBaaActive) {
    throw new CohortDiffError(
      "HIPAA_BAA_REQUIRED",
      422,
      "Active HIPAA BAA flag is required for longitudinal cohort operations"
    );
  }
  if (!envelope.r08E2eeEnabled) {
    throw new CohortDiffError(
      "R08_E2EE_REQUIRED",
      422,
      "R08 E2EE envelope must be enabled for longitudinal cohort operations"
    );
  }
  const keyRef = envelope.encryptionKeyRef.trim();
  if (keyRef.length === 0) {
    throw new CohortDiffError(
      "INVALID_ENCRYPTION_KEY_REF",
      422,
      "encryptionKeyRef must be a non-empty reference"
    );
  }
  if (!envelope.rawPiiStripped) {
    throw new CohortDiffError("RAW_PII_DETECTED", 422, "Compliance envelope must assert rawPiiStripped");
  }
  return {
    hipaaBaaActive: true,
    r08E2eeEnabled: true,
    encryptionKeyRef: keyRef,
    pseudonymizationScheme: envelope.pseudonymizationScheme,
    rawPiiStripped: true,
  };
}

function validateR38Metadata(
  metadata: R38ClinicalSummaryMetadata | undefined
): R38ClinicalSummaryMetadata | undefined {
  if (metadata === undefined) {
    return undefined;
  }
  if (
    metadata.noteId.trim().length === 0 ||
    metadata.cipherTextHash.trim().length === 0 ||
    metadata.encryptionKeyRef.trim().length === 0
  ) {
    throw new CohortDiffError(
      "INVALID_INPUT",
      400,
      "R38 clinical summary metadata requires noteId, cipherTextHash, and encryptionKeyRef"
    );
  }
  return {
    enabled: metadata.enabled,
    noteId: metadata.noteId.trim(),
    cipherTextHash: metadata.cipherTextHash.trim(),
    encryptionKeyRef: metadata.encryptionKeyRef.trim(),
    authorRole: metadata.authorRole,
    updatedAt: metadata.updatedAt,
    tags: [...metadata.tags],
  };
}

function computeImprovementDelta(
  direction: ImprovementDirection,
  baselineScore: number,
  followUpScore: number
): number {
  if (direction === "lower_is_better") {
    return round4(baselineScore - followUpScore);
  }
  return round4(followUpScore - baselineScore);
}

function classifyOutcome(improvementDelta: number, threshold: number): OutcomeStatus {
  if (improvementDelta >= threshold) {
    return "clinically_improved";
  }
  if (improvementDelta > 0) {
    return "improved";
  }
  if (improvementDelta < 0) {
    return "worsened";
  }
  return "unchanged";
}

function computeDaysBetween(earlierIso: string, laterIso: string): number {
  const earlierMs = Date.parse(earlierIso);
  const laterMs = Date.parse(laterIso);
  if (!Number.isFinite(earlierMs) || !Number.isFinite(laterMs)) {
    return 0;
  }
  const diffDays = Math.floor((laterMs - earlierMs) / MS_PER_DAY);
  return Math.max(0, diffDays);
}

function computeReminderPriority(daysSinceBaseline: number): R25ReminderPriority {
  if (daysSinceBaseline >= 90) {
    return "high";
  }
  if (daysSinceBaseline >= 30) {
    return "medium";
  }
  return "standard";
}

function computeMean(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  let sum = 0;
  for (const value of values) {
    sum += value;
  }
  return round4(sum / values.length);
}

function buildPairedSubjectDiff(
  cohort: CohortDefinition,
  baseline: AssessmentRecord,
  followUp: AssessmentRecord
): PairedSubjectDiff {
  const rawDelta = round4(followUp.score - baseline.score);
  const improvementDelta = computeImprovementDelta(
    cohort.improvementDirection,
    baseline.score,
    followUp.score
  );
  const percentChange =
    baseline.score === 0
      ? null
      : round4(((followUp.score - baseline.score) / Math.abs(baseline.score)) * 100);
  const clinicallySignificantImprovement = improvementDelta >= cohort.clinicalImprovementThreshold;
  const outcomeStatus = classifyOutcome(improvementDelta, cohort.clinicalImprovementThreshold);

  return {
    pseudonymousSubjectId: baseline.pseudonymousSubjectId,
    baselineMilestone: baseline.milestone,
    targetMilestone: followUp.milestone,
    baselineScore: baseline.score,
    followUpScore: followUp.score,
    rawDelta,
    improvementDelta,
    percentChange,
    clinicallySignificantImprovement,
    outcomeStatus,
    baselineRecordedAt: baseline.recordedAt,
    followUpRecordedAt: followUp.recordedAt,
    r38ClinicalSummary: followUp.r38ClinicalSummary ?? baseline.r38ClinicalSummary,
  };
}

function buildR25Trigger(
  cohort: CohortDefinition,
  dropout: DropoutSubjectRecord,
  channel: R25ReminderChannel,
  triggeredAt: string
): R25ReminderTrigger {
  const triggerSeed = [
    cohort.tenantId,
    cohort.cohortId,
    dropout.pseudonymousSubjectId,
    dropout.missingMilestone,
  ].join("::");
  return {
    triggerId: `r25_${fnv1a64Hex(triggerSeed)}`,
    ruleCode: "R25_LONGITUDINAL_DROPOUT_REMINDER",
    tenantId: cohort.tenantId,
    cohortId: cohort.cohortId,
    pseudonymousSubjectId: dropout.pseudonymousSubjectId,
    missingMilestone: dropout.missingMilestone,
    baselineRecordedAt: dropout.baselineRecordedAt,
    daysSinceBaseline: dropout.daysSinceBaseline,
    priority: computeReminderPriority(dropout.daysSinceBaseline),
    channel,
    status: "queued",
    triggeredAt,
  };
}

export class LongitudinalCohortDiffService {
  private readonly cohorts = new Map<string, CohortDefinition>();
  private readonly assessmentsByCohort = new Map<string, AssessmentRecord[]>();
  private readonly r25TriggersByCohort = new Map<string, Map<string, R25ReminderTrigger>>();

  createCohort(tenantId: string, input: CreateCohortInput): CohortDefinition {
    const safeTenant = assertValidTenantId(tenantId);
    const trimmedName = input.name.trim();
    if (trimmedName.length === 0) {
      throw new CohortDiffError("INVALID_INPUT", 400, "Cohort name must be a non-empty string");
    }

    const compliance = validateComplianceEnvelope(input.compliance);
    const r38ClinicalSummary = validateR38Metadata(input.r38ClinicalSummary);
    const profile = getInstrumentProfile(input.instrument);
    const createdAt = input.createdAt ?? new Date().toISOString();
    const cohortId =
      input.cohortId?.trim() || `coh_${fnv1a64Hex(`${safeTenant}::${trimmedName}::${createdAt}`)}`;

    if (this.cohorts.has(cohortId)) {
      throw new CohortDiffError("DUPLICATE_COHORT", 409, `Cohort ${cohortId} already exists`);
    }

    const expectedMilestones =
      input.expectedMilestones && input.expectedMilestones.length > 0
        ? input.expectedMilestones.map(normalizeMilestone)
        : [...DEFAULT_EXPECTED_MILESTONES];

    const threshold = input.clinicalImprovementThreshold ?? profile.clinicalImprovementThreshold;
    if (!Number.isFinite(threshold) || threshold <= 0) {
      throw new CohortDiffError(
        "INVALID_INPUT",
        400,
        "clinicalImprovementThreshold must be a positive number"
      );
    }

    const cohort: CohortDefinition = {
      cohortId,
      tenantId: safeTenant,
      name: trimmedName,
      instrument: input.instrument,
      improvementDirection: input.improvementDirection ?? profile.direction,
      clinicalImprovementThreshold: threshold,
      minScore: input.minScore ?? profile.minScore,
      maxScore: input.maxScore ?? profile.maxScore,
      expectedMilestones,
      compliance,
      r38ClinicalSummary,
      createdAt,
    };

    this.cohorts.set(cohortId, cohort);
    this.assessmentsByCohort.set(cohortId, []);
    this.r25TriggersByCohort.set(cohortId, new Map());
    return cohort;
  }

  listCohorts(tenantId: string): readonly CohortDefinition[] {
    const safeTenant = assertValidTenantId(tenantId);
    const results: CohortDefinition[] = [];
    for (const cohort of this.cohorts.values()) {
      if (cohort.tenantId === safeTenant) {
        results.push(cohort);
      }
    }
    return results.toSorted((a, b) => a.cohortId.localeCompare(b.cohortId));
  }

  getCohortSnapshot(tenantId: string, cohortId: string): CohortDetailSnapshot {
    const cohort = this.requireTenantCohort(tenantId, cohortId);
    const records = this.assessmentsByCohort.get(cohort.cohortId) ?? [];
    const subjectIds = new Set<string>();
    const milestones = new Set<string>();

    for (const record of records) {
      subjectIds.add(record.pseudonymousSubjectId);
      milestones.add(record.milestone);
    }

    const triggerMap = this.r25TriggersByCohort.get(cohort.cohortId);
    const triggers = triggerMap ? [...triggerMap.values()] : [];

    return {
      cohort,
      enrolledSubjectCount: subjectIds.size,
      totalAssessmentCount: records.length,
      recordedMilestones: [...milestones].toSorted((a, b) => a.localeCompare(b)),
      activeR25Triggers: triggers.toSorted((a, b) => a.triggerId.localeCompare(b.triggerId)),
    };
  }

  recordAssessment(tenantId: string, input: RecordAssessmentInput): AssessmentRecord {
    const cohort = this.requireTenantCohort(tenantId, input.cohortId);
    const subjectId = assertPseudonymousSubjectId(input.pseudonymousSubjectId);
    const milestone = normalizeMilestone(input.milestone);
    const compliance = validateComplianceEnvelope(input.compliance ?? cohort.compliance);
    const r38ClinicalSummary = validateR38Metadata(input.r38ClinicalSummary);

    if (!Number.isFinite(input.score) || input.score < cohort.minScore || input.score > cohort.maxScore) {
      throw new CohortDiffError(
        "INVALID_SCORE",
        400,
        `Score ${String(input.score)} is outside allowed range [${String(cohort.minScore)}, ${String(cohort.maxScore)}] for ${cohort.instrument}`
      );
    }

    const recordedAt = input.recordedAt ?? new Date().toISOString();
    const assessmentId = `asmt_${fnv1a64Hex(
      `${cohort.cohortId}::${subjectId}::${milestone}::${recordedAt}`
    )}`;

    const record: AssessmentRecord = {
      assessmentId,
      tenantId: cohort.tenantId,
      cohortId: cohort.cohortId,
      pseudonymousSubjectId: subjectId,
      milestone,
      score: round4(input.score),
      recordedAt,
      compliance,
      r38ClinicalSummary,
    };

    const existing = this.assessmentsByCohort.get(cohort.cohortId) ?? [];
    const filtered = existing.filter(
      (item) => !(item.pseudonymousSubjectId === subjectId && item.milestone === milestone)
    );
    filtered.push(record);
    this.assessmentsByCohort.set(cohort.cohortId, filtered);
    return record;
  }

  computeCohortDiff(tenantId: string, input: ComputeCohortDiffInput): CohortDiffSummary {
    const cohort = this.requireTenantCohort(tenantId, input.cohortId);
    const baselineMilestone = normalizeMilestone(input.baselineMilestone ?? DEFAULT_BASELINE_MILESTONE);
    const targetMilestone = normalizeMilestone(input.targetMilestone);
    if (baselineMilestone === targetMilestone) {
      throw new CohortDiffError("INVALID_INPUT", 400, "targetMilestone must differ from baselineMilestone");
    }

    const computedAt = input.asOf ?? new Date().toISOString();
    const records = this.assessmentsByCohort.get(cohort.cohortId) ?? [];
    const baselineBySubject = new Map<string, AssessmentRecord>();
    const followUpBySubject = new Map<string, AssessmentRecord>();

    for (const record of records) {
      if (record.milestone === baselineMilestone) {
        baselineBySubject.set(record.pseudonymousSubjectId, record);
      } else if (record.milestone === targetMilestone) {
        followUpBySubject.set(record.pseudonymousSubjectId, record);
      }
    }

    const sortedSubjects = [...baselineBySubject.keys()].toSorted((a, b) => a.localeCompare(b));
    const pairedDiffs: PairedSubjectDiff[] = [];
    const dropouts: DropoutSubjectRecord[] = [];

    for (const subjectId of sortedSubjects) {
      const baseline = baselineBySubject.get(subjectId);
      if (baseline === undefined) {
        continue;
      }
      const followUp = followUpBySubject.get(subjectId);
      if (followUp === undefined) {
        dropouts.push({
          pseudonymousSubjectId: subjectId,
          baselineMilestone,
          missingMilestone: targetMilestone,
          baselineScore: baseline.score,
          baselineRecordedAt: baseline.recordedAt,
          daysSinceBaseline: computeDaysBetween(baseline.recordedAt, computedAt),
        });
      } else {
        pairedDiffs.push(buildPairedSubjectDiff(cohort, baseline, followUp));
      }
    }

    const shouldTriggerR25 = input.autoTriggerR25Reminders ?? true;
    const channel = input.reminderChannel ?? "encrypted_portal";
    const r25ReminderTriggers = shouldTriggerR25
      ? this.upsertR25Triggers(cohort, dropouts, channel, computedAt)
      : [];

    return this.assembleDiffSummary(
      cohort,
      baselineMilestone,
      targetMilestone,
      computedAt,
      pairedDiffs,
      dropouts,
      r25ReminderTriggers
    );
  }

  dispatchR25Reminders(tenantId: string, input: DispatchR25RemindersInput): DispatchR25RemindersResult {
    const cohort = this.requireTenantCohort(tenantId, input.cohortId);
    const triggerMap = this.r25TriggersByCohort.get(cohort.cohortId);
    if (!triggerMap) {
      return {
        cohortId: cohort.cohortId,
        tenantId: cohort.tenantId,
        dispatchedCount: 0,
        triggers: [],
      };
    }

    const milestoneFilter = input.targetMilestone ? normalizeMilestone(input.targetMilestone) : undefined;
    const dispatchedAt = input.dispatchedAt ?? new Date().toISOString();
    const updatedTriggers: R25ReminderTrigger[] = [];

    for (const [key, trigger] of triggerMap.entries()) {
      const matchesMilestone = milestoneFilter === undefined || trigger.missingMilestone === milestoneFilter;
      if (matchesMilestone && trigger.status === "queued") {
        const updated: R25ReminderTrigger = {
          ...trigger,
          status: "dispatched",
          dispatchedAt,
        };
        triggerMap.set(key, updated);
        updatedTriggers.push(updated);
      }
    }

    return {
      cohortId: cohort.cohortId,
      tenantId: cohort.tenantId,
      dispatchedCount: updatedTriggers.length,
      triggers: updatedTriggers.toSorted((a, b) => a.triggerId.localeCompare(b.triggerId)),
    };
  }

  reset(): void {
    this.cohorts.clear();
    this.assessmentsByCohort.clear();
    this.r25TriggersByCohort.clear();
  }

  private requireTenantCohort(tenantId: string, cohortId: string): CohortDefinition {
    const safeTenant = assertValidTenantId(tenantId);
    const trimmedCohortId = cohortId.trim();
    const cohort = this.cohorts.get(trimmedCohortId);
    if (!cohort) {
      throw new CohortDiffError("COHORT_NOT_FOUND", 404, `Cohort ${trimmedCohortId} not found`);
    }
    if (cohort.tenantId !== safeTenant) {
      throw new CohortDiffError(
        "CROSS_TENANT_ACCESS",
        403,
        "Cross-tenant access to longitudinal cohort is forbidden"
      );
    }
    return cohort;
  }

  private upsertR25Triggers(
    cohort: CohortDefinition,
    dropouts: readonly DropoutSubjectRecord[],
    channel: R25ReminderChannel,
    triggeredAt: string
  ): readonly R25ReminderTrigger[] {
    let triggerMap = this.r25TriggersByCohort.get(cohort.cohortId);
    if (!triggerMap) {
      triggerMap = new Map();
      this.r25TriggersByCohort.set(cohort.cohortId, triggerMap);
    }

    const activeTriggers: R25ReminderTrigger[] = [];
    for (const dropout of dropouts) {
      const generated = buildR25Trigger(cohort, dropout, channel, triggeredAt);
      const existing = triggerMap.get(generated.triggerId);
      if (existing) {
        activeTriggers.push(existing);
      } else {
        triggerMap.set(generated.triggerId, generated);
        activeTriggers.push(generated);
      }
    }
    return activeTriggers;
  }

  private assembleDiffSummary(
    cohort: CohortDefinition,
    baselineMilestone: string,
    targetMilestone: string,
    computedAt: string,
    pairedDiffs: readonly PairedSubjectDiff[],
    dropouts: readonly DropoutSubjectRecord[],
    r25ReminderTriggers: readonly R25ReminderTrigger[]
  ): CohortDiffSummary {
    const pairedCount = pairedDiffs.length;
    const dropoutCount = dropouts.length;
    const enrolledCount = pairedCount + dropoutCount;
    const dropoutRate = enrolledCount > 0 ? round4(dropoutCount / enrolledCount) : 0;

    let improvedCount = 0;
    const baselineScores: number[] = [];
    const followUpScores: number[] = [];
    const rawDeltas: number[] = [];
    const improvementDeltas: number[] = [];

    for (const diff of pairedDiffs) {
      baselineScores.push(diff.baselineScore);
      followUpScores.push(diff.followUpScore);
      rawDeltas.push(diff.rawDelta);
      improvementDeltas.push(diff.improvementDelta);
      if (diff.clinicallySignificantImprovement) {
        improvedCount += 1;
      }
    }

    const improvementRate = pairedCount > 0 ? round4(improvedCount / pairedCount) : 0;

    return {
      cohortId: cohort.cohortId,
      tenantId: cohort.tenantId,
      cohortName: cohort.name,
      instrument: cohort.instrument,
      improvementDirection: cohort.improvementDirection,
      clinicalImprovementThreshold: cohort.clinicalImprovementThreshold,
      baselineMilestone,
      targetMilestone,
      computedAt,
      compliance: cohort.compliance,
      r38ClinicalSummary: cohort.r38ClinicalSummary,
      enrolledCount,
      pairedCount,
      dropoutCount,
      dropoutRate,
      meanBaselineScore: computeMean(baselineScores),
      meanFollowUpScore: computeMean(followUpScores),
      meanRawDelta: computeMean(rawDeltas),
      meanImprovementDelta: computeMean(improvementDeltas),
      clinicallySignificantImprovementCount: improvedCount,
      clinicallySignificantImprovementRate: improvementRate,
      pairedDiffs,
      dropouts,
      r25ReminderTriggers,
    };
  }
}

export function createCohortDiffService(): LongitudinalCohortDiffService {
  return new LongitudinalCohortDiffService();
}

export const defaultCohortDiffService = new LongitudinalCohortDiffService();
