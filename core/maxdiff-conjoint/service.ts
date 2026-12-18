import { MAX_ITEMS_PER_TASK, MAX_TASKS_PER_RESPONDENT, MIN_ITEMS_PER_TASK } from "./types";
import type {
  ActorContext,
  ActorRole,
  BibdDesign,
  BibdTask,
  ConjointPricingTradeoff,
  CreateStudyInput,
  DeleteStudyResult,
  ItemUtilityResult,
  PriceElasticityPoint,
  PricePoint,
  R37AnalyticsExportPayload,
  ResearchItem,
  RespondentSubmission,
  StudyRecord,
  SubmitResponseInput,
  TaskChoice,
  UtilityAnalysisResult,
  WillingnessToPayEntry,
} from "./types";

const FNV_OFFSET_PRIMARY = 0x811c9dc5;
const FNV_OFFSET_SECONDARY = 0x9e3779b9;
const FNV_PRIME = 0x01000193;
const HB_ITERATIONS = 12;
const HB_LEARNING_RATE = 0.28;
const HB_PRIOR_SHRINKAGE = 0.35;

const WRITE_ROLES: readonly ActorRole[] = ["owner", "admin", "analyst"];
const DELETE_ROLES: readonly ActorRole[] = ["owner", "admin"];
const READ_ROLES: readonly ActorRole[] = ["owner", "admin", "analyst", "viewer"];

export class MaxDiffConjointError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = "MaxDiffConjointError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fnv1a32(input: string, offsetBasis: number): number {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

export function generateDeterministicId(prefix: string, parts: readonly string[]): string {
  const canonical = parts.join("|");
  const primary = fnv1a32(canonical, FNV_OFFSET_PRIMARY).toString(16).padStart(8, "0");
  const secondary = fnv1a32(`${canonical}#r22f50`, FNV_OFFSET_SECONDARY).toString(16).padStart(8, "0");
  return `${prefix}_${primary}${secondary}`;
}

function assertValidActor(actor: ActorContext): void {
  if (actor.tenantId.trim().length === 0 || actor.userId.trim().length === 0) {
    throw new MaxDiffConjointError("Actor tenantId and userId are required", "UNAUTHORIZED", 401);
  }
  if (actor.roles.length === 0) {
    throw new MaxDiffConjointError("Actor must hold at least one role", "FORBIDDEN", 403);
  }
}

function assertAllowedRole(actor: ActorContext, allowedRoles: readonly ActorRole[]): void {
  assertValidActor(actor);
  const permitted = actor.roles.some((role) => allowedRoles.includes(role));
  if (!permitted) {
    throw new MaxDiffConjointError("Actor lacks required ReBAC role for this operation", "FORBIDDEN", 403);
  }
}

function assertTenantScope(study: StudyRecord, actor: ActorContext): void {
  if (study.tenantId !== actor.tenantId) {
    throw new MaxDiffConjointError("Access denied across tenant boundary", "TENANT_ISOLATION_VIOLATION", 403);
  }
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

function selectNextBalancedItem(
  itemIds: readonly string[],
  selectedInTask: readonly string[],
  appearances: ReadonlyMap<string, number>,
  pairCounts: ReadonlyMap<string, number>
): string {
  let bestId = "";
  let bestAppearance = Number.POSITIVE_INFINITY;
  let bestPairOverlap = Number.POSITIVE_INFINITY;

  for (const candidate of itemIds) {
    if (selectedInTask.includes(candidate)) {
      continue;
    }
    const appCount = appearances.get(candidate) ?? 0;
    let overlap = 0;
    for (const chosen of selectedInTask) {
      overlap += pairCounts.get(pairKey(candidate, chosen)) ?? 0;
    }
    const isBetterAppearance = appCount < bestAppearance;
    const isBetterOverlap = appCount === bestAppearance && overlap < bestPairOverlap;
    if (isBetterAppearance || isBetterOverlap) {
      bestId = candidate;
      bestAppearance = appCount;
      bestPairOverlap = overlap;
    }
  }
  return bestId;
}

function computeBalanceRatio(appearances: ReadonlyMap<string, number>): number {
  let minCount = Number.POSITIVE_INFINITY;
  let maxCount = 0;
  for (const count of appearances.values()) {
    if (count < minCount) {
      minCount = count;
    }
    if (count > maxCount) {
      maxCount = count;
    }
  }
  if (maxCount === 0 || minCount === Number.POSITIVE_INFINITY) {
    return 1;
  }
  return roundTo(minCount / maxCount, 4);
}

export function generateBibdDesign(
  items: readonly ResearchItem[],
  requestedTasksPerRespondent?: number,
  requestedItemsPerTask?: number
): BibdDesign {
  if (items.length < MIN_ITEMS_PER_TASK) {
    throw new MaxDiffConjointError(
      `At least ${MIN_ITEMS_PER_TASK} research items are required for BIBD`,
      "INVALID_STUDY_CONFIG",
      400
    );
  }

  const maxAllowedPerTask = Math.min(MAX_ITEMS_PER_TASK, items.length);
  const rawPerTask = requestedItemsPerTask ?? Math.min(4, items.length);
  const itemsPerTask = Math.max(MIN_ITEMS_PER_TASK, Math.min(maxAllowedPerTask, Math.floor(rawPerTask)));

  const requestedTasks =
    requestedTasksPerRespondent ?? Math.min(MAX_TASKS_PER_RESPONDENT, Math.max(items.length, 4));
  const clampedTasks = Math.max(1, Math.min(MAX_TASKS_PER_RESPONDENT, Math.floor(requestedTasks)));
  const fatigueCapApplied = requestedTasks > MAX_TASKS_PER_RESPONDENT;

  const itemIds = items.map((item) => item.id);
  const appearances = new Map<string, number>();
  const pairCounts = new Map<string, number>();
  for (const id of itemIds) {
    appearances.set(id, 0);
  }

  const tasks: BibdTask[] = [];
  for (let taskIndex = 0; taskIndex < clampedTasks; taskIndex += 1) {
    const chosen: string[] = [];
    for (let slot = 0; slot < itemsPerTask; slot += 1) {
      const nextId = selectNextBalancedItem(itemIds, chosen, appearances, pairCounts);
      for (const existing of chosen) {
        const key = pairKey(existing, nextId);
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
      chosen.push(nextId);
      appearances.set(nextId, (appearances.get(nextId) ?? 0) + 1);
    }
    tasks.push({ taskIndex, itemIds: chosen });
  }

  const itemAppearances: Record<string, number> = {};
  for (const [id, count] of appearances.entries()) {
    itemAppearances[id] = count;
  }

  return {
    tasksPerRespondent: clampedTasks,
    fatigueCapApplied,
    requestedTasks,
    itemsPerTask,
    tasks,
    itemAppearances,
    balanceRatio: computeBalanceRatio(appearances),
  };
}

interface ItemCounts {
  shown: number;
  best: number;
  worst: number;
}

function accumulateItemCounts(
  study: StudyRecord,
  submissions: readonly RespondentSubmission[]
): Map<string, ItemCounts> {
  const counts = new Map<string, ItemCounts>();
  for (const item of study.items) {
    counts.set(item.id, { shown: 0, best: 0, worst: 0 });
  }

  for (const submission of submissions) {
    for (const choice of submission.choices) {
      const task = study.design.tasks[choice.taskIndex];
      if (task === undefined) {
        continue;
      }
      for (const itemId of task.itemIds) {
        const entry = counts.get(itemId);
        if (entry !== undefined) {
          entry.shown += 1;
        }
      }
      const bestEntry = counts.get(choice.bestItemId);
      if (bestEntry !== undefined) {
        bestEntry.best += 1;
      }
      const worstEntry = counts.get(choice.worstItemId);
      if (worstEntry !== undefined) {
        worstEntry.worst += 1;
      }
    }
  }
  return counts;
}

function zeroCenterVector(values: Map<string, number>): void {
  if (values.size === 0) {
    return;
  }
  let sum = 0;
  for (const val of values.values()) {
    sum += val;
  }
  const mean = sum / values.size;
  for (const [key, val] of values.entries()) {
    values.set(key, val - mean);
  }
}

function computeTaskGradients(
  task: BibdTask,
  choice: TaskChoice,
  beta: ReadonlyMap<string, number>,
  gradients: Map<string, number>
): void {
  let sumExpPos = 0;
  let sumExpNeg = 0;
  for (const itemId of task.itemIds) {
    const u = beta.get(itemId) ?? 0;
    sumExpPos += Math.exp(u);
    sumExpNeg += Math.exp(-u);
  }
  for (const itemId of task.itemIds) {
    const u = beta.get(itemId) ?? 0;
    const pBest = Math.exp(u) / sumExpPos;
    const pWorst = Math.exp(-u) / sumExpNeg;
    const isBest = itemId === choice.bestItemId ? 1 : 0;
    const isWorst = itemId === choice.worstItemId ? 1 : 0;
    const delta = isBest - pBest - (isWorst - pWorst);
    gradients.set(itemId, (gradients.get(itemId) ?? 0) + delta);
  }
}

interface HbSolverOutput {
  readonly populationMeans: ReadonlyMap<string, number>;
  readonly posteriorStdDevs: ReadonlyMap<string, number>;
}

function solveHierarchicalBayesUtilities(
  study: StudyRecord,
  submissions: readonly RespondentSubmission[]
): HbSolverOutput {
  const itemIds = study.items.map((item) => item.id);
  const populationMeans = new Map<string, number>();
  const posteriorStdDevs = new Map<string, number>();

  for (const id of itemIds) {
    populationMeans.set(id, 0);
    posteriorStdDevs.set(id, 0);
  }

  if (submissions.length === 0) {
    return { populationMeans, posteriorStdDevs };
  }

  const respondentBetas: Map<string, number>[] = submissions.map(() => {
    const map = new Map<string, number>();
    for (const id of itemIds) {
      map.set(id, 0);
    }
    return map;
  });

  for (let iter = 0; iter < HB_ITERATIONS; iter += 1) {
    for (let r = 0; r < submissions.length; r += 1) {
      const submission = submissions[r];
      const beta = respondentBetas[r];
      if (submission === undefined || beta === undefined) {
        continue;
      }
      const gradients = new Map<string, number>();
      for (const id of itemIds) {
        gradients.set(id, 0);
      }
      for (const choice of submission.choices) {
        const task = study.design.tasks[choice.taskIndex];
        if (task !== undefined) {
          computeTaskGradients(task, choice, beta, gradients);
        }
      }
      for (const id of itemIds) {
        const current = beta.get(id) ?? 0;
        const priorMean = populationMeans.get(id) ?? 0;
        const grad = (gradients.get(id) ?? 0) - HB_PRIOR_SHRINKAGE * (current - priorMean);
        beta.set(id, current + HB_LEARNING_RATE * grad);
      }
      zeroCenterVector(beta);
    }

    for (const id of itemIds) {
      let sum = 0;
      for (const beta of respondentBetas) {
        sum += beta.get(id) ?? 0;
      }
      populationMeans.set(id, sum / respondentBetas.length);
    }
    zeroCenterVector(populationMeans);
  }

  for (const id of itemIds) {
    const mean = populationMeans.get(id) ?? 0;
    let sqDiffSum = 0;
    for (const beta of respondentBetas) {
      const diff = (beta.get(id) ?? 0) - mean;
      sqDiffSum += diff * diff;
    }
    const variance = respondentBetas.length > 1 ? sqDiffSum / (respondentBetas.length - 1) : 0.01;
    posteriorStdDevs.set(id, Math.sqrt(variance));
  }

  return { populationMeans, posteriorStdDevs };
}

function computeNormalizedPreferenceShares(
  itemIds: readonly string[],
  zeroCenteredUtilities: ReadonlyMap<string, number>,
  itemsPerTask: number
): Map<string, number> {
  const rawScores = new Map<string, number>();
  let totalRaw = 0;
  const kMinusOne = Math.max(1, itemsPerTask - 1);

  for (const id of itemIds) {
    const expU = Math.exp(zeroCenteredUtilities.get(id) ?? 0);
    const score = expU / (expU + kMinusOne);
    rawScores.set(id, score);
    totalRaw += score;
  }

  const shares = new Map<string, number>();
  let roundedSum = 0;
  let largestId = itemIds[0] ?? "";
  let largestShare = -1;

  for (const id of itemIds) {
    const raw = rawScores.get(id) ?? 0;
    const pct = totalRaw > 0 ? roundTo((raw / totalRaw) * 100, 2) : 0;
    shares.set(id, pct);
    roundedSum = roundTo(roundedSum + pct, 2);
    if (pct > largestShare) {
      largestShare = pct;
      largestId = id;
    }
  }

  if (largestId.length > 0 && roundedSum !== 100) {
    const residual = roundTo(100 - roundedSum, 2);
    const adjusted = roundTo((shares.get(largestId) ?? 0) + residual, 2);
    shares.set(largestId, adjusted);
  }
  return shares;
}

function estimatePriceUtilitySlope(
  study: StudyRecord,
  zeroCenteredUtilities: ReadonlyMap<string, number>,
  submissions: readonly RespondentSubmission[]
): number {
  const pricedItems = study.items.filter((item) => typeof item.priceDelta === "number");
  const fallbackSlope = -1 / Math.max(study.basePrice * 0.25, 1);

  if (pricedItems.length >= 2) {
    let meanX = 0;
    let meanY = 0;
    for (const item of pricedItems) {
      meanX += item.priceDelta ?? 0;
      meanY += zeroCenteredUtilities.get(item.id) ?? 0;
    }
    meanX /= pricedItems.length;
    meanY /= pricedItems.length;

    let cov = 0;
    let varX = 0;
    for (const item of pricedItems) {
      const dx = (item.priceDelta ?? 0) - meanX;
      const dy = (zeroCenteredUtilities.get(item.id) ?? 0) - meanY;
      cov += dx * dy;
      varX += dx * dx;
    }
    if (varX > 0) {
      const slope = cov / varX;
      if (slope < -0.0001) {
        return slope;
      }
    }
  }

  const selectedPrices: number[] = [];
  for (const submission of submissions) {
    for (const choice of submission.choices) {
      if (typeof choice.selectedPrice === "number") {
        selectedPrices.push(choice.selectedPrice);
      }
    }
  }

  if (selectedPrices.length > 0) {
    const avgSelected = selectedPrices.reduce((acc, p) => acc + p, 0) / selectedPrices.length;
    const priceRatio = Math.max(0.25, avgSelected / Math.max(study.basePrice, 1));
    return fallbackSlope / priceRatio;
  }

  return fallbackSlope;
}

function buildPricingTradeoff(
  study: StudyRecord,
  zeroCenteredUtilities: ReadonlyMap<string, number>,
  submissions: readonly RespondentSubmission[]
): ConjointPricingTradeoff {
  const slope = estimatePriceUtilitySlope(study, zeroCenteredUtilities, submissions);
  const absSlope = Math.max(Math.abs(slope), 0.0001);

  const wtpByItem: WillingnessToPayEntry[] = study.items.map((item) => {
    const utilityGain = zeroCenteredUtilities.get(item.id) ?? 0;
    const wtpDelta = roundTo(utilityGain / absSlope, 2);
    const impliedPrice = roundTo(Math.max(0, study.basePrice + wtpDelta), 2);
    return {
      itemId: item.id,
      label: item.label,
      utilityGainOverMean: roundTo(utilityGain, 4),
      wtpDelta,
      impliedPrice,
    };
  });

  const elasticityCurve: PriceElasticityPoint[] = [];
  let elasticitySum = 0;
  let optimalPricePoint = study.basePrice;
  let bestExpectedRevenue = -1;

  for (const point of study.pricePoints) {
    const logit = slope * (point.price - study.basePrice);
    const demandProb = 1 / (1 + Math.exp(-logit));
    const elasticity = slope * point.price * (1 - demandProb);
    const expectedRevenue = point.price * demandProb;

    if (expectedRevenue > bestExpectedRevenue) {
      bestExpectedRevenue = expectedRevenue;
      optimalPricePoint = point.price;
    }

    elasticitySum += elasticity;
    elasticityCurve.push({
      price: point.price,
      label: point.label,
      predictedSharePct: roundTo(demandProb * 100, 2),
      elasticity: roundTo(elasticity, 4),
    });
  }

  const averageElasticity =
    elasticityCurve.length > 0
      ? roundTo(elasticitySum / elasticityCurve.length, 4)
      : roundTo(slope * study.basePrice * 0.5, 4);

  return {
    currency: study.currency,
    basePrice: study.basePrice,
    priceUtilitySlope: roundTo(slope, 6),
    averageElasticity,
    optimalPricePoint,
    wtpByItem,
    elasticityCurve,
  };
}

function buildDefaultPricePoints(basePrice: number): readonly PricePoint[] {
  return [
    { price: roundTo(basePrice * 0.8, 2), label: "Discount (-20%)" },
    { price: roundTo(basePrice, 2), label: "Base" },
    { price: roundTo(basePrice * 1.2, 2), label: "Premium (+20%)" },
    { price: roundTo(basePrice * 1.4, 2), label: "Enterprise (+40%)" },
  ];
}

function validateTaskChoices(study: StudyRecord, choices: readonly TaskChoice[]): void {
  if (choices.length === 0) {
    throw new MaxDiffConjointError("At least one task choice is required", "INVALID_CHOICES", 400);
  }
  if (choices.length > MAX_TASKS_PER_RESPONDENT) {
    throw new MaxDiffConjointError(
      `Choices exceed hard fatigue cap of ${MAX_TASKS_PER_RESPONDENT} tasks`,
      "FATIGUE_CAP_EXCEEDED",
      400
    );
  }

  const seenTasks = new Set<number>();
  for (const choice of choices) {
    const task = study.design.tasks[choice.taskIndex];
    if (task === undefined) {
      throw new MaxDiffConjointError(
        `Task index ${choice.taskIndex} is out of bounds for this study`,
        "INVALID_TASK_INDEX",
        400
      );
    }
    if (seenTasks.has(choice.taskIndex)) {
      throw new MaxDiffConjointError(
        `Duplicate submission for task index ${choice.taskIndex}`,
        "DUPLICATE_TASK_CHOICE",
        400
      );
    }
    seenTasks.add(choice.taskIndex);

    if (choice.bestItemId === choice.worstItemId) {
      throw new MaxDiffConjointError(
        "Best and worst item selections must be distinct",
        "INVALID_CHOICE_PAIR",
        400
      );
    }
    if (!task.itemIds.includes(choice.bestItemId) || !task.itemIds.includes(choice.worstItemId)) {
      throw new MaxDiffConjointError(
        "Selected best and worst items must belong to the assigned BIBD task",
        "ITEM_NOT_IN_TASK",
        400
      );
    }
  }
}

export interface MaxDiffConjointServiceOptions {
  readonly now?: () => string;
}

export class MaxDiffConjointService {
  private readonly studies = new Map<string, StudyRecord>();
  private readonly responses = new Map<string, RespondentSubmission[]>();
  private readonly now: () => string;

  constructor(options?: MaxDiffConjointServiceOptions) {
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  createStudy(actor: ActorContext, input: CreateStudyInput): StudyRecord {
    assertAllowedRole(actor, WRITE_ROLES);

    const trimmedName = input.name.trim();
    if (trimmedName.length === 0) {
      throw new MaxDiffConjointError("Study name is required", "INVALID_STUDY_CONFIG", 400);
    }

    const uniqueItemIds = new Set(input.items.map((item) => item.id));
    if (uniqueItemIds.size !== input.items.length) {
      throw new MaxDiffConjointError("Research item IDs must be unique", "DUPLICATE_ITEM_ID", 400);
    }

    const design = generateBibdDesign(input.items, input.requestedTasksPerRespondent, input.itemsPerTask);

    const basePrice = input.basePrice !== undefined && input.basePrice > 0 ? input.basePrice : 100;
    const pricePoints =
      input.pricePoints !== undefined && input.pricePoints.length > 0
        ? input.pricePoints
        : buildDefaultPricePoints(basePrice);

    const id = generateDeterministicId("mdc", [
      actor.tenantId,
      trimmedName,
      input.mode,
      ...input.items.map((item) => item.id),
    ]);

    const record: StudyRecord = {
      id,
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      name: trimmedName,
      mode: input.mode,
      currency: input.currency ?? "USD",
      items: input.items,
      pricePoints,
      basePrice,
      design,
      createdAt: this.now(),
    };

    this.studies.set(id, record);
    this.responses.set(id, []);
    return record;
  }

  getStudy(actor: ActorContext, studyId: string): StudyRecord {
    assertAllowedRole(actor, READ_ROLES);
    const study = this.studies.get(studyId);
    if (study === undefined) {
      throw new MaxDiffConjointError(`Study ${studyId} not found`, "STUDY_NOT_FOUND", 404);
    }
    assertTenantScope(study, actor);
    return study;
  }

  listStudies(actor: ActorContext): readonly StudyRecord[] {
    assertAllowedRole(actor, READ_ROLES);
    const result: StudyRecord[] = [];
    for (const study of this.studies.values()) {
      if (study.tenantId === actor.tenantId) {
        result.push(study);
      }
    }
    return result;
  }

  submitResponse(actor: ActorContext, input: SubmitResponseInput): RespondentSubmission {
    assertAllowedRole(actor, WRITE_ROLES);
    const study = this.getStudy(actor, input.studyId);

    const respondentKey = input.respondentKey.trim();
    if (respondentKey.length === 0) {
      throw new MaxDiffConjointError("respondentKey is required", "INVALID_RESPONDENT", 400);
    }

    validateTaskChoices(study, input.choices);

    const id = generateDeterministicId("rsp", [
      actor.tenantId,
      study.id,
      respondentKey,
      String(input.choices.length),
    ]);

    const submission: RespondentSubmission = {
      id,
      studyId: study.id,
      tenantId: actor.tenantId,
      respondentKey,
      choices: input.choices,
      submittedAt: this.now(),
    };

    const existing = this.responses.get(study.id) ?? [];
    existing.push(submission);
    this.responses.set(study.id, existing);
    return submission;
  }

  listResponses(actor: ActorContext, studyId: string): readonly RespondentSubmission[] {
    const study = this.getStudy(actor, studyId);
    return this.responses.get(study.id) ?? [];
  }

  analyzeStudy(actor: ActorContext, studyId: string): UtilityAnalysisResult {
    const study = this.getStudy(actor, studyId);
    const submissions = this.responses.get(study.id) ?? [];
    const counts = accumulateItemCounts(study, submissions);
    const hb = solveHierarchicalBayesUtilities(study, submissions);
    const itemIds = study.items.map((item) => item.id);
    const shares = computeNormalizedPreferenceShares(itemIds, hb.populationMeans, study.design.itemsPerTask);

    const items: ItemUtilityResult[] = study.items.map((item) => {
      const c = counts.get(item.id) ?? { shown: 0, best: 0, worst: 0 };
      const bwScore = c.shown > 0 ? (c.best - c.worst) / c.shown : 0;
      const zeroCentered = hb.populationMeans.get(item.id) ?? 0;
      return {
        itemId: item.id,
        label: item.label,
        attribute: item.attribute ?? "feature",
        shownCount: c.shown,
        bestCount: c.best,
        worstCount: c.worst,
        bestWorstScore: roundTo(bwScore, 4),
        rawUtility: roundTo(zeroCentered, 4),
        zeroCenteredUtility: roundTo(zeroCentered, 4),
        preferenceSharePct: shares.get(item.id) ?? 0,
        posteriorStdDev: roundTo(hb.posteriorStdDevs.get(item.id) ?? 0, 4),
      };
    });

    const totalChoices = submissions.reduce((acc, sub) => acc + sub.choices.length, 0);
    const pricingTradeoff = buildPricingTradeoff(study, hb.populationMeans, submissions);

    return {
      studyId: study.id,
      tenantId: study.tenantId,
      respondentCount: submissions.length,
      totalChoices,
      convergenceIterations: submissions.length > 0 ? HB_ITERATIONS : 0,
      items,
      pricingTradeoff,
    };
  }

  exportR37Analytics(actor: ActorContext, studyId: string): R37AnalyticsExportPayload {
    const study = this.getStudy(actor, studyId);
    const analysis = this.analyzeStudy(actor, studyId);

    let topItem: ItemUtilityResult | null = null;
    let shareSum = 0;
    for (const item of analysis.items) {
      shareSum = roundTo(shareSum + item.preferenceSharePct, 2);
      if (topItem === null || item.preferenceSharePct > topItem.preferenceSharePct) {
        topItem = item;
      }
    }

    const exportId = generateDeterministicId("r37", [
      study.tenantId,
      study.id,
      String(analysis.respondentCount),
      String(analysis.totalChoices),
    ]);

    return {
      schemaVersion: "r37.v1",
      featureCode: "R22-F50",
      exportId,
      studyId: study.id,
      tenantId: study.tenantId,
      studyName: study.name,
      mode: study.mode,
      fatigueCompliance: {
        maxTasksCap: MAX_TASKS_PER_RESPONDENT,
        actualTasksPerRespondent: study.design.tasksPerRespondent,
        fatigueCapApplied: study.design.fatigueCapApplied,
        balanceRatio: study.design.balanceRatio,
      },
      summary: {
        respondentCount: analysis.respondentCount,
        totalChoices: analysis.totalChoices,
        topItemId: topItem?.itemId ?? null,
        topPreferenceSharePct: topItem?.preferenceSharePct ?? 0,
        preferenceShareSumPct: shareSum,
        averagePriceElasticity: analysis.pricingTradeoff.averageElasticity,
        optimalPricePoint: analysis.pricingTradeoff.optimalPricePoint,
      },
      utilities: analysis.items,
      pricingTradeoff: analysis.pricingTradeoff,
      exportedAt: this.now(),
    };
  }

  deleteStudy(actor: ActorContext, studyId: string): DeleteStudyResult {
    assertAllowedRole(actor, DELETE_ROLES);
    const study = this.getStudy(actor, studyId);
    this.studies.delete(study.id);
    this.responses.delete(study.id);
    return { deleted: true, studyId: study.id };
  }
}

export function createMaxDiffConjointService(
  options?: MaxDiffConjointServiceOptions
): MaxDiffConjointService {
  return new MaxDiffConjointService(options);
}
