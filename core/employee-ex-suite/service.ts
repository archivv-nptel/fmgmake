import { ExSuiteError, R08_E2EE_PROTOCOL, R38_THEME_SCHEMA_VERSION, STRICT_MIN_ANONYMITY_K } from "./types";
import type {
  AnonymizedThemeSummary,
  AnonymizedUnitAggregate,
  CreateCycleInput,
  ExActorRole,
  ExAggregateReport,
  ExSurveyCycle,
  OrgUnit,
  R08E2eeAuditSummary,
  R08E2eeEnvelopeMetadata,
  R38AnonymizedThemePayload,
  RebacActorContext,
  StoredExResponse,
  SubmitResponseInput,
  SubmitResponseReceipt,
  ThemeSentimentBand,
  UnitDisposition,
} from "./types";

const ADMIN_ROLES: ReadonlySet<ExActorRole> = new Set(["hr_admin", "ex_analyst"]);
const REPORT_VIEWER_ROLES: ReadonlySet<ExActorRole> = new Set(["hr_admin", "ex_analyst", "people_manager"]);
const DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function createDeterministicId(prefix: string, seedInput: string): string {
  const partA = fnv1a32(`a:${seedInput}`, 0x811c9dc5).toString(16).padStart(8, "0");
  const partB = fnv1a32(`b:${seedInput}`, 0x9e3779b9).toString(16).padStart(8, "0");
  return `${prefix}_${partA}${partB}`;
}

function assertValidActor(actor: RebacActorContext): void {
  if (actor.tenantId.trim().length === 0 || actor.actorId.trim().length === 0) {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "Actor tenantId and actorId are required.");
  }
  if (actor.roles.length === 0) {
    throw new ExSuiteError("FORBIDDEN_ROLE", 403, "Actor must hold at least one ReBAC role.");
  }
}

function assertRoleAllowed(
  actor: RebacActorContext,
  allowedRoles: ReadonlySet<ExActorRole>,
  actionLabel: string
): void {
  const permitted = actor.roles.some((role) => allowedRoles.has(role));
  if (!permitted) {
    throw new ExSuiteError("FORBIDDEN_ROLE", 403, `Actor does not have permission to ${actionLabel}.`);
  }
}

function assertTenantMatch(actor: RebacActorContext, resourceTenantId: string): void {
  if (actor.tenantId !== resourceTenantId) {
    throw new ExSuiteError("FORBIDDEN_TENANT", 403, "Cross-tenant access is denied by ReBAC isolation.");
  }
}

function validateOrgUnits(orgUnits: readonly OrgUnit[]): void {
  if (orgUnits.length === 0) {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "At least one org unit is required.");
  }
  const seenIds = new Set<string>();
  for (const unit of orgUnits) {
    if (unit.id.trim().length === 0 || unit.name.trim().length === 0) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, "Org unit id and name must be non-empty.");
    }
    if (seenIds.has(unit.id)) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, `Duplicate org unit id: ${unit.id}`);
    }
    seenIds.add(unit.id);
  }
  for (const unit of orgUnits) {
    if (unit.parentId !== null && !seenIds.has(unit.parentId)) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, `Parent org unit not found: ${unit.parentId}`);
    }
    if (unit.parentId === unit.id) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, `Org unit cannot parent itself: ${unit.id}`);
    }
  }
}

function validateE2eeEnvelope(envelope: R08E2eeEnvelopeMetadata): void {
  if (envelope.protocol !== R08_E2EE_PROTOCOL) {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "Unsupported R08 E2EE envelope protocol.");
  }
  const hasRequiredFields =
    envelope.keyId.trim().length > 0 &&
    envelope.ciphertextDigest.trim().length > 0 &&
    envelope.nonce.trim().length > 0 &&
    envelope.encryptedAt.trim().length > 0;
  if (!hasRequiredFields) {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "Incomplete R08 E2EE envelope metadata.");
  }
}

function validateScores(scores: Readonly<Record<string, number>>): void {
  const entries = Object.entries(scores);
  if (entries.length === 0) {
    throw new ExSuiteError("VALIDATION_ERROR", 400, "At least one score dimension is required.");
  }
  for (const [dimension, value] of entries) {
    if (dimension.trim().length === 0 || !Number.isFinite(value) || value < 1 || value > 5) {
      throw new ExSuiteError(
        "VALIDATION_ERROR",
        400,
        `Invalid score for dimension "${dimension}": expected finite number between 1 and 5.`
      );
    }
  }
}

function normalizeThemes(themes: readonly string[]): readonly string[] {
  const normalized = new Set<string>();
  for (const raw of themes) {
    const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (cleaned.length > 0) {
      normalized.add(cleaned);
    }
  }
  return Array.from(normalized).toSorted((a, b) => a.localeCompare(b));
}

function computeUnitDepth(unitId: string, unitMap: ReadonlyMap<string, OrgUnit>): number {
  let depth = 0;
  let currentId: string | null = unitId;
  const visited = new Set<string>();
  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId);
    const unit = unitMap.get(currentId);
    if (unit === undefined || unit.parentId === null) {
      break;
    }
    depth += 1;
    currentId = unit.parentId;
  }
  return depth;
}

function countUniqueRespondents(responses: readonly StoredExResponse[]): number {
  const hashes = new Set<string>();
  for (const response of responses) {
    hashes.add(response.respondentHash);
  }
  return hashes.size;
}

function roundToTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeAverageResponseScore(response: StoredExResponse): number {
  const values = Object.values(response.scores);
  if (values.length === 0) {
    return 0;
  }
  const sum = values.reduce((acc, current) => acc + current, 0);
  return sum / values.length;
}

function buildUnitAggregate(
  unit: OrgUnit,
  responses: readonly StoredExResponse[],
  absorbedUnitIds: readonly string[]
): AnonymizedUnitAggregate {
  const dimensionTotals = new Map<string, { sum: number; count: number }>();
  let totalScoreSum = 0;
  let totalScoreCount = 0;

  for (const response of responses) {
    for (const [dimension, score] of Object.entries(response.scores)) {
      const existing = dimensionTotals.get(dimension) ?? { sum: 0, count: 0 };
      existing.sum += score;
      existing.count += 1;
      dimensionTotals.set(dimension, existing);
      totalScoreSum += score;
      totalScoreCount += 1;
    }
  }

  const dimensionAverages: Record<string, number> = {};
  const sortedDimensions = Array.from(dimensionTotals.keys()).toSorted((a, b) => a.localeCompare(b));
  for (const dimension of sortedDimensions) {
    const entry = dimensionTotals.get(dimension);
    if (entry !== undefined && entry.count > 0) {
      dimensionAverages[dimension] = roundToTwo(entry.sum / entry.count);
    }
  }

  return {
    unitId: unit.id,
    unitName: unit.name,
    absorbedUnitIds: Array.from(new Set(absorbedUnitIds)).toSorted((a, b) => a.localeCompare(b)),
    uniqueRespondentCount: countUniqueRespondents(responses),
    dimensionAverages,
    overallAverage: totalScoreCount > 0 ? roundToTwo(totalScoreSum / totalScoreCount) : 0,
    e2eeVerifiedCount: responses.length,
  };
}

function buildE2eeSummary(responses: readonly StoredExResponse[]): R08E2eeAuditSummary {
  const keyIdSet = new Set<string>();
  let verifiedCount = 0;
  for (const response of responses) {
    if (response.e2eeEnvelope.protocol === R08_E2EE_PROTOCOL) {
      verifiedCount += 1;
      keyIdSet.add(response.e2eeEnvelope.keyId);
    }
  }
  return {
    protocol: R08_E2EE_PROTOCOL,
    verifiedEnvelopeCount: verifiedCount,
    keyIds: Array.from(keyIdSet).toSorted((a, b) => a.localeCompare(b)),
    allVerified: verifiedCount === responses.length,
  };
}

function classifySentimentBand(averageScore: number): ThemeSentimentBand {
  if (averageScore >= 3.8) {
    return "positive";
  }
  if (averageScore <= 2.6) {
    return "concern";
  }
  return "neutral";
}

function buildR38ThemePayload(
  cycle: ExSurveyCycle,
  responses: readonly StoredExResponse[],
  suppressed: boolean
): R38AnonymizedThemePayload {
  if (suppressed) {
    return {
      schemaVersion: R38_THEME_SCHEMA_VERSION,
      cycleId: cycle.id,
      tenantId: cycle.tenantId,
      kThreshold: cycle.kThreshold,
      suppressed: true,
      themes: [],
    };
  }

  const themeBuckets = new Map<
    string,
    { mentionCount: number; respondentHashes: Set<string>; scoreSum: number }
  >();

  for (const response of responses) {
    const avgScore = computeAverageResponseScore(response);
    for (const theme of response.themes) {
      const bucket = themeBuckets.get(theme) ?? {
        mentionCount: 0,
        respondentHashes: new Set<string>(),
        scoreSum: 0,
      };
      bucket.mentionCount += 1;
      bucket.respondentHashes.add(response.respondentHash);
      bucket.scoreSum += avgScore;
      themeBuckets.set(theme, bucket);
    }
  }

  const summaries: AnonymizedThemeSummary[] = [];
  const sortedThemes = Array.from(themeBuckets.keys()).toSorted((a, b) => a.localeCompare(b));
  for (const theme of sortedThemes) {
    const bucket = themeBuckets.get(theme);
    if (bucket !== undefined && bucket.respondentHashes.size >= cycle.kThreshold) {
      const averageScore = roundToTwo(bucket.scoreSum / bucket.mentionCount);
      summaries.push({
        theme,
        mentionCount: bucket.mentionCount,
        uniqueRespondentCount: bucket.respondentHashes.size,
        averageScore,
        sentimentBand: classifySentimentBand(averageScore),
      });
    }
  }

  return {
    schemaVersion: R38_THEME_SCHEMA_VERSION,
    cycleId: cycle.id,
    tenantId: cycle.tenantId,
    kThreshold: cycle.kThreshold,
    suppressed: false,
    themes: summaries,
  };
}

interface RollupComputation {
  readonly publishedUnits: readonly AnonymizedUnitAggregate[];
  readonly unitDispositions: readonly UnitDisposition[];
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
}

function resolveFinalRolledUpTarget(
  unitId: string,
  directRollupMap: ReadonlyMap<string, string>,
  publishedIds: ReadonlySet<string>
): string | null {
  let cursor: string | undefined = directRollupMap.get(unitId);
  const visited = new Set<string>();
  while (cursor !== undefined && !visited.has(cursor)) {
    visited.add(cursor);
    if (publishedIds.has(cursor)) {
      return cursor;
    }
    cursor = directRollupMap.get(cursor);
  }
  return null;
}

function computeHierarchyRollup(
  cycle: ExSurveyCycle,
  responses: readonly StoredExResponse[]
): RollupComputation {
  const unitMap = new Map<string, OrgUnit>();
  const bucketMap = new Map<string, StoredExResponse[]>();
  const absorbedMap = new Map<string, string[]>();

  for (const unit of cycle.orgUnits) {
    unitMap.set(unit.id, unit);
    bucketMap.set(unit.id, []);
    absorbedMap.set(unit.id, []);
  }

  for (const response of responses) {
    const bucket = bucketMap.get(response.orgUnitId);
    if (bucket !== undefined) {
      bucket.push(response);
    }
  }

  const sortedByDepthDesc = cycle.orgUnits.toSorted((a, b) => {
    const depthDiff = computeUnitDepth(b.id, unitMap) - computeUnitDepth(a.id, unitMap);
    return depthDiff !== 0 ? depthDiff : a.id.localeCompare(b.id);
  });

  const publishedUnits: AnonymizedUnitAggregate[] = [];
  const publishedIds = new Set<string>();
  const directRollupMap = new Map<string, string>();

  for (const unit of sortedByDepthDesc) {
    const unitResponses = bucketMap.get(unit.id) ?? [];
    const absorbedUnits = absorbedMap.get(unit.id) ?? [];
    const uniqueCount = countUniqueRespondents(unitResponses);

    if (uniqueCount >= cycle.kThreshold) {
      publishedUnits.push(buildUnitAggregate(unit, unitResponses, absorbedUnits));
      publishedIds.add(unit.id);
      continue;
    }

    if (unit.parentId !== null) {
      const parentBucket = bucketMap.get(unit.parentId);
      const parentAbsorbed = absorbedMap.get(unit.parentId);
      if (parentBucket !== undefined && parentAbsorbed !== undefined) {
        parentBucket.push(...unitResponses);
        parentAbsorbed.push(unit.id, ...absorbedUnits);
        directRollupMap.set(unit.id, unit.parentId);
      }
    }
  }

  const sortedPublishedUnits = publishedUnits.toSorted((a, b) => a.unitId.localeCompare(b.unitId));

  const unitDispositions: UnitDisposition[] = cycle.orgUnits.map((unit) => {
    if (publishedIds.has(unit.id)) {
      return {
        unitId: unit.id,
        unitName: unit.name,
        disposition: "published",
        rolledUpIntoUnitId: null,
      };
    }
    const targetId = resolveFinalRolledUpTarget(unit.id, directRollupMap, publishedIds);
    if (targetId !== null) {
      return {
        unitId: unit.id,
        unitName: unit.name,
        disposition: "rolled_up",
        rolledUpIntoUnitId: targetId,
      };
    }
    return {
      unitId: unit.id,
      unitName: unit.name,
      disposition: "suppressed",
      rolledUpIntoUnitId: null,
    };
  });

  const suppressed = sortedPublishedUnits.length === 0;
  const suppressionReason = suppressed
    ? `Root org unit has fewer than k=${cycle.kThreshold} unique respondents; breakdown suppressed to prevent deanonymization.`
    : null;

  return {
    publishedUnits: sortedPublishedUnits,
    unitDispositions,
    suppressed,
    suppressionReason,
  };
}

function filterPublishedUnitsForActor(
  actor: RebacActorContext,
  publishedUnits: readonly AnonymizedUnitAggregate[]
): readonly AnonymizedUnitAggregate[] {
  const isPrivileged = actor.roles.some((role) => ADMIN_ROLES.has(role));
  if (isPrivileged || actor.allowedOrgUnitIds === undefined) {
    return publishedUnits;
  }
  const allowedSet = new Set(actor.allowedOrgUnitIds);
  return publishedUnits.filter((unit) => allowedSet.has(unit.unitId));
}

export class EmployeeExSuiteService {
  private readonly cycles = new Map<string, ExSurveyCycle>();
  private readonly responsesByCycle = new Map<string, StoredExResponse[]>();

  public createCycle(actor: RebacActorContext, input: CreateCycleInput): ExSurveyCycle {
    assertValidActor(actor);
    assertRoleAllowed(actor, ADMIN_ROLES, "create EX survey cycles");
    if (input.title.trim().length === 0) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, "Cycle title must be non-empty.");
    }
    validateOrgUnits(input.orgUnits);

    const kThreshold = Math.max(
      STRICT_MIN_ANONYMITY_K,
      Math.floor(input.kThreshold ?? STRICT_MIN_ANONYMITY_K)
    );
    const createdAt = input.createdAt ?? DEFAULT_TIMESTAMP;
    const cycleSeed = `${actor.tenantId}|${input.mode}|${input.title.trim()}|${createdAt}`;
    const cycleId = createDeterministicId("excyc", cycleSeed);

    const cycle: ExSurveyCycle = {
      id: cycleId,
      tenantId: actor.tenantId,
      title: input.title.trim(),
      mode: input.mode,
      kThreshold,
      status: "active",
      orgUnits: input.orgUnits.map((unit) => ({
        id: unit.id.trim(),
        name: unit.name.trim(),
        parentId: unit.parentId,
      })),
      createdBy: actor.actorId,
      createdAt,
    };

    this.cycles.set(cycleId, cycle);
    if (!this.responsesByCycle.has(cycleId)) {
      this.responsesByCycle.set(cycleId, []);
    }
    return cycle;
  }

  public listCycles(actor: RebacActorContext): readonly ExSurveyCycle[] {
    assertValidActor(actor);
    const tenantCycles: ExSurveyCycle[] = [];
    for (const cycle of this.cycles.values()) {
      if (cycle.tenantId === actor.tenantId) {
        tenantCycles.push(cycle);
      }
    }
    return tenantCycles.toSorted((a, b) => a.id.localeCompare(b.id));
  }

  public submitResponse(actor: RebacActorContext, input: SubmitResponseInput): SubmitResponseReceipt {
    assertValidActor(actor);
    const cycle = this.getCycleForActor(actor, input.cycleId);
    if (cycle.status !== "active") {
      throw new ExSuiteError("VALIDATION_ERROR", 400, "Cannot submit response to a closed cycle.");
    }
    const unitExists = cycle.orgUnits.some((unit) => unit.id === input.orgUnitId);
    if (!unitExists) {
      throw new ExSuiteError(
        "VALIDATION_ERROR",
        400,
        `Org unit "${input.orgUnitId}" does not exist in cycle "${cycle.id}".`
      );
    }
    if (input.respondentId.trim().length === 0) {
      throw new ExSuiteError("VALIDATION_ERROR", 400, "Respondent identifier is required.");
    }

    validateScores(input.scores);
    validateE2eeEnvelope(input.e2eeEnvelope);

    const submittedAt = input.submittedAt ?? input.e2eeEnvelope.encryptedAt;
    const respondentHash = createDeterministicId(
      "resp",
      `${cycle.tenantId}|${cycle.id}|${input.respondentId.trim()}`
    );
    const submissionId = createDeterministicId(
      "exsub",
      `${cycle.id}|${respondentHash}|${input.orgUnitId}|${input.e2eeEnvelope.nonce}`
    );

    const stored: StoredExResponse = {
      id: submissionId,
      tenantId: cycle.tenantId,
      cycleId: cycle.id,
      orgUnitId: input.orgUnitId,
      respondentHash,
      scores: { ...input.scores },
      themes: normalizeThemes(input.themes),
      e2eeEnvelope: { ...input.e2eeEnvelope },
      submittedAt,
    };

    const existingList = this.responsesByCycle.get(cycle.id) ?? [];
    existingList.push(stored);
    this.responsesByCycle.set(cycle.id, existingList);

    return {
      submissionId,
      cycleId: cycle.id,
      orgUnitId: input.orgUnitId,
      e2eeProtocol: stored.e2eeEnvelope.protocol,
      e2eeKeyId: stored.e2eeEnvelope.keyId,
      recordedAt: submittedAt,
    };
  }

  public getAggregateReport(actor: RebacActorContext, cycleId: string): ExAggregateReport {
    assertValidActor(actor);
    assertRoleAllowed(actor, REPORT_VIEWER_ROLES, "view aggregate EX reports");
    const cycle = this.getCycleForActor(actor, cycleId);
    const responses = this.responsesByCycle.get(cycle.id) ?? [];

    const rollup = computeHierarchyRollup(cycle, responses);
    const totalUnique = countUniqueRespondents(responses);
    const scopedUnits = filterPublishedUnitsForActor(actor, rollup.publishedUnits);

    return {
      cycleId: cycle.id,
      tenantId: cycle.tenantId,
      title: cycle.title,
      mode: cycle.mode,
      kThreshold: cycle.kThreshold,
      suppressed: rollup.suppressed,
      suppressionReason: rollup.suppressionReason,
      totalUniqueRespondents: totalUnique >= cycle.kThreshold ? totalUnique : null,
      publishedUnits: scopedUnits,
      unitDispositions: rollup.unitDispositions,
      e2eeSummary: buildE2eeSummary(responses),
      r38ThemePayload: buildR38ThemePayload(cycle, responses, rollup.suppressed),
    };
  }

  public deleteCycle(actor: RebacActorContext, cycleId: string): { deletedCycleId: string } {
    assertValidActor(actor);
    assertRoleAllowed(actor, ADMIN_ROLES, "delete EX survey cycles");
    const cycle = this.getCycleForActor(actor, cycleId);
    this.cycles.delete(cycle.id);
    this.responsesByCycle.delete(cycle.id);
    return { deletedCycleId: cycle.id };
  }

  public clear(): void {
    this.cycles.clear();
    this.responsesByCycle.clear();
  }

  private getCycleForActor(actor: RebacActorContext, cycleId: string): ExSurveyCycle {
    const cycle = this.cycles.get(cycleId);
    if (cycle === undefined) {
      throw new ExSuiteError("NOT_FOUND", 404, `EX survey cycle not found: ${cycleId}`);
    }
    assertTenantMatch(actor, cycle.tenantId);
    return cycle;
  }
}
