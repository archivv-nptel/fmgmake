import {
  CLOUDEVENT_TYPE,
  CONTRACT_TIER,
  ConditionalServiceError,
  FEATURE_ID,
  LATENCY_BUDGET_CACHED_MS,
  LATENCY_BUDGET_COLD_MS,
} from "./types";
import type {
  ActorContext,
  BranchEdge,
  BranchPredicate,
  BranchingDagDefinition,
  CloudEventEnvelope,
  DagNode,
  DegradedModeEventData,
  DeleteDagEventData,
  DeleteDagResult,
  EvaluateBranchEventData,
  EvaluateBranchInput,
  EvaluateBranchResult,
  FieldValue,
  LatencyTelemetry,
  ListDagsResult,
  RegisterDagEventData,
  RegisterDagResult,
  RegisteredDagRecord,
  SetDegradedModeResult,
  SignedHiddenFieldInput,
} from "./types";

const FNV_OFFSET_A = 0x811c9dc5;
const FNV_OFFSET_B = 0x050c5d1f;
const FNV_PRIME = 0x01000193;
const DEFAULT_SIGNING_SECRET = "r22-f05-meridian-hidden-field-secret";

interface CachedBranchDecision {
  readonly nextNodeId: string | null;
  readonly matchedEdgeId: string | null;
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function fnv1aHex(input: string): string {
  return `${fnv1a32(input, FNV_OFFSET_A)}${fnv1a32(input, FNV_OFFSET_B)}`;
}

export function computeHiddenFieldSignature(
  tenantId: string,
  dagId: string,
  key: string,
  value: string,
  secret: string = DEFAULT_SIGNING_SECRET
): string {
  const payload = `${secret}|${tenantId}|${dagId}|${key}|${value}`;
  return `fnv1a:${fnv1aHex(payload)}`;
}

export function computePolicyDigest(definition: BranchingDagDefinition): string {
  const canonical = {
    dagId: definition.dagId,
    tenantId: definition.tenantId,
    version: definition.version,
    entryNodeId: definition.entryNodeId,
    nodes: definition.nodes.toSorted((a, b) => a.id.localeCompare(b.id)),
    edges: definition.edges.toSorted((a, b) => a.id.localeCompare(b.id)),
    hiddenFields: definition.hiddenFields.toSorted((a, b) => a.key.localeCompare(b.key)),
  };
  return `fnv1a:${fnv1aHex(JSON.stringify(canonical))}`;
}

function addDirectedLink(
  adjacency: Map<string, Set<string>>,
  inDegree: Map<string, number>,
  fromId: string,
  toId: string
): void {
  const neighbors = adjacency.get(fromId);
  if (!neighbors || neighbors.has(toId)) {
    return;
  }
  neighbors.add(toId);
  inDegree.set(toId, (inDegree.get(toId) ?? 0) + 1);
}

function buildGraphTables(
  nodes: readonly DagNode[],
  edges: readonly BranchEdge[]
): { adjacency: Map<string, Set<string>>; inDegree: Map<string, number> } {
  const adjacency = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const node of nodes) {
    adjacency.set(node.id, new Set<string>());
    inDegree.set(node.id, 0);
  }
  for (const node of nodes) {
    if (node.defaultNextNodeId !== undefined) {
      addDirectedLink(adjacency, inDegree, node.id, node.defaultNextNodeId);
    }
  }
  for (const edge of edges) {
    addDirectedLink(adjacency, inDegree, edge.fromNodeId, edge.toNodeId);
  }
  return { adjacency, inDegree };
}

export function detectCycle(nodes: readonly DagNode[], edges: readonly BranchEdge[]): readonly string[] {
  const { adjacency, inDegree } = buildGraphTables(nodes, edges);
  const queue: string[] = [];

  for (const [nodeId, degree] of inDegree.entries()) {
    if (degree === 0) {
      queue.push(nodeId);
    }
  }

  let visitedCount = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    visitedCount += 1;
    const neighbors = adjacency.get(current) ?? new Set<string>();
    for (const next of neighbors) {
      const updated = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, updated);
      if (updated === 0) {
        queue.push(next);
      }
    }
  }

  if (visitedCount === nodes.length) {
    return [];
  }

  const remaining: string[] = [];
  for (const [nodeId, degree] of inDegree.entries()) {
    if (degree > 0) {
      remaining.push(nodeId);
    }
  }
  return remaining.toSorted((a, b) => a.localeCompare(b));
}

function collectNodeIds(nodes: readonly DagNode[]): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) {
      throw new ConditionalServiceError("INVALID_DAG", 400, `Duplicate node ID detected: ${node.id}`);
    }
    ids.add(node.id);
  }
  return ids;
}

function validateNodeAndEdgeReferences(
  definition: BranchingDagDefinition,
  nodeIds: ReadonlySet<string>
): void {
  if (!nodeIds.has(definition.entryNodeId)) {
    throw new ConditionalServiceError(
      "INVALID_DAG",
      400,
      `Entry node "${definition.entryNodeId}" does not exist in DAG nodes.`
    );
  }
  for (const node of definition.nodes) {
    if (node.defaultNextNodeId !== undefined && !nodeIds.has(node.defaultNextNodeId)) {
      throw new ConditionalServiceError(
        "INVALID_DAG",
        400,
        `Default next node "${node.defaultNextNodeId}" on "${node.id}" does not exist.`
      );
    }
  }
  for (const edge of definition.edges) {
    if (!nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId)) {
      throw new ConditionalServiceError("INVALID_DAG", 400, `Edge "${edge.id}" references an unknown node.`);
    }
  }
}

function validateDagStructure(definition: BranchingDagDefinition): void {
  const nodeIds = collectNodeIds(definition.nodes);
  validateNodeAndEdgeReferences(definition, nodeIds);
  const cyclicNodes = detectCycle(definition.nodes, definition.edges);
  if (cyclicNodes.length > 0) {
    throw new ConditionalServiceError(
      "CYCLE_DETECTED",
      400,
      `Cycle detected in branching DAG "${definition.dagId}".`,
      cyclicNodes
    );
  }
}

function evalEq(actual: FieldValue | undefined, expected: FieldValue): boolean {
  if (actual === undefined) {
    return false;
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && actual.every((item, idx) => item === expected[idx]);
  }
  return actual === expected;
}

function evalNumeric(actual: FieldValue | undefined, expected: FieldValue, operator: "gt" | "lt"): boolean {
  if (typeof actual !== "number" || typeof expected !== "number") {
    return false;
  }
  return operator === "gt" ? actual > expected : actual < expected;
}

function evalContains(actual: FieldValue | undefined, expected: FieldValue): boolean {
  if (typeof actual === "string" && typeof expected === "string") {
    return actual.includes(expected);
  }
  if (Array.isArray(actual) && typeof expected === "string") {
    return actual.includes(expected);
  }
  return false;
}

function evalIn(actual: FieldValue | undefined, expected: FieldValue): boolean {
  if (!Array.isArray(expected)) {
    return false;
  }
  if (typeof actual === "string") {
    return expected.includes(actual);
  }
  return false;
}

function evaluatePredicate(predicate: BranchPredicate, context: ReadonlyMap<string, FieldValue>): boolean {
  const actual = context.get(predicate.field);
  switch (predicate.operator) {
    case "eq":
      return evalEq(actual, predicate.value);
    case "neq":
      return !evalEq(actual, predicate.value);
    case "gt":
      return evalNumeric(actual, predicate.value, "gt");
    case "lt":
      return evalNumeric(actual, predicate.value, "lt");
    case "contains":
      return evalContains(actual, predicate.value);
    case "in":
      return evalIn(actual, predicate.value);
    default:
      return false;
  }
}

function evaluateEdge(edge: BranchEdge, context: ReadonlyMap<string, FieldValue>): boolean {
  return edge.predicates.every((predicate) => evaluatePredicate(predicate, context));
}

function resolveHiddenFields(
  definition: BranchingDagDefinition,
  inputs: readonly SignedHiddenFieldInput[],
  secret: string
): Record<string, string> {
  const inputMap = new Map<string, SignedHiddenFieldInput>();
  for (const item of inputs) {
    inputMap.set(item.key, item);
  }

  const resolved: Record<string, string> = {};
  for (const fieldDef of definition.hiddenFields) {
    const provided = inputMap.get(fieldDef.key);
    if (provided !== undefined) {
      if (fieldDef.requiredSignature) {
        const expected = computeHiddenFieldSignature(
          definition.tenantId,
          definition.dagId,
          provided.key,
          provided.value,
          secret
        );
        if (provided.signature !== expected) {
          throw new ConditionalServiceError(
            "INVALID_SIGNATURE",
            400,
            `Invalid signature for hidden field "${provided.key}".`
          );
        }
      }
      resolved[fieldDef.key] = provided.value;
    } else if (fieldDef.defaultValue !== undefined) {
      resolved[fieldDef.key] = fieldDef.defaultValue;
    }
  }
  return resolved;
}

function resolveLinearFallbackNode(nodes: readonly DagNode[], currentNodeId: string): string | null {
  const ordered = nodes.toSorted((a, b) => a.order - b.order);
  const currentIndex = ordered.findIndex((node) => node.id === currentNodeId);
  if (currentIndex < 0) {
    return null;
  }
  const nextNode = ordered[currentIndex + 1];
  return nextNode ? nextNode.id : null;
}

function computeP99(samples: readonly number[]): number {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = samples.toSorted((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.99) - 1));
  const value = sorted[index] ?? 0;
  return Number(value.toFixed(3));
}

function buildContextMap(
  answers: Readonly<Record<string, FieldValue>>,
  resolvedHidden: Readonly<Record<string, string>>
): Map<string, FieldValue> {
  const merged = new Map<string, FieldValue>();
  for (const [key, value] of Object.entries(resolvedHidden)) {
    merged.set(key, value);
  }
  for (const [key, value] of Object.entries(answers)) {
    merged.set(key, value);
  }
  return merged;
}

function computeEvaluationCacheKey(
  dagId: string,
  policyDigest: string,
  currentNodeId: string,
  degradedMode: boolean,
  context: ReadonlyMap<string, FieldValue>
): string {
  const entries = Array.from(context.entries()).toSorted((a, b) => a[0].localeCompare(b[0]));
  const contextHash = fnv1aHex(JSON.stringify(entries));
  return `${dagId}|${policyDigest}|${currentNodeId}|${String(degradedMode)}|${contextHash}`;
}

function buildCloudEvent<TData>(subject: string, data: TData, seed: string): CloudEventEnvelope<TData> {
  return {
    specversion: "1.0",
    id: `evt-${fnv1aHex(`${subject}|${seed}`)}`,
    source: "/api/v2/fmgmake/conditional-branching-hidden-fields",
    type: CLOUDEVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    subject,
    data,
  };
}

export class ConditionalBranchingService {
  private readonly dags = new Map<string, RegisteredDagRecord>();
  private readonly degradedByTenant = new Map<string, boolean>();
  private readonly registerIdempotency = new Map<string, RegisterDagResult>();
  private readonly evaluateIdempotency = new Map<string, EvaluateBranchResult>();
  private readonly degradedIdempotency = new Map<string, SetDegradedModeResult>();
  private readonly evaluationCache = new Map<string, CachedBranchDecision>();
  private readonly cachedLatenciesMs: number[] = [];
  private readonly coldLatenciesMs: number[] = [];
  private readonly signingSecret: string;

  public constructor(signingSecret: string = DEFAULT_SIGNING_SECRET) {
    this.signingSecret = signingSecret;
  }

  public registerDag(
    actor: ActorContext,
    definition: BranchingDagDefinition,
    idempotencyKey?: string
  ): RegisterDagResult {
    if (definition.tenantId !== actor.tenantId) {
      throw new ConditionalServiceError("FORBIDDEN", 403, "Cross-tenant DAG registration is forbidden.");
    }

    const existing = this.dags.get(definition.dagId);
    if (existing && existing.definition.tenantId !== actor.tenantId) {
      throw new ConditionalServiceError("FORBIDDEN", 403, "Cross-tenant DAG overwrite is forbidden.");
    }

    if (idempotencyKey !== undefined) {
      const cached = this.registerIdempotency.get(`${actor.tenantId}:${idempotencyKey}`);
      if (cached !== undefined) {
        return {
          record: cached.record,
          deduplicated: true,
          cloudEvent: cached.cloudEvent,
        };
      }
    }

    validateDagStructure(definition);
    const policyDigest = computePolicyDigest(definition);
    const record: RegisteredDagRecord = {
      definition,
      policyDigest,
      registeredAt: new Date().toISOString(),
      registeredBy: actor.actorId,
    };

    this.dags.set(definition.dagId, record);
    this.clearEvaluationCacheForDag(definition.dagId);

    const cloudEvent = buildCloudEvent<RegisterDagEventData>(
      `dag/${definition.dagId}`,
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        action: "register_dag",
        dagId: definition.dagId,
        tenantId: actor.tenantId,
        policyDigest,
      },
      `${policyDigest}|${idempotencyKey ?? "direct"}`
    );

    const result: RegisterDagResult = {
      record,
      deduplicated: false,
      cloudEvent,
    };

    if (idempotencyKey !== undefined) {
      this.registerIdempotency.set(`${actor.tenantId}:${idempotencyKey}`, result);
    }
    return result;
  }

  public evaluateBranch(
    actor: ActorContext,
    input: EvaluateBranchInput,
    idempotencyKey: string
  ): EvaluateBranchResult {
    const record = this.getAuthorizedDagOrThrow(actor, input.dagId);
    const dedupKey = `${actor.tenantId}:${idempotencyKey}`;
    const existingResult = this.evaluateIdempotency.get(dedupKey);
    if (existingResult !== undefined) {
      return {
        dagId: existingResult.dagId,
        tenantId: existingResult.tenantId,
        currentNodeId: existingResult.currentNodeId,
        nextNodeId: existingResult.nextNodeId,
        matchedEdgeId: existingResult.matchedEdgeId,
        resolvedHiddenFields: existingResult.resolvedHiddenFields,
        degradedMode: existingResult.degradedMode,
        cacheHit: existingResult.cacheHit,
        latencyMs: existingResult.latencyMs,
        policyDigest: existingResult.policyDigest,
        idempotencyKey: existingResult.idempotencyKey,
        deduplicated: true,
        cloudEvent: existingResult.cloudEvent,
      };
    }

    const startMs = performance.now();
    const currentNode = record.definition.nodes.find((node) => node.id === input.currentNodeId);
    if (currentNode === undefined) {
      throw new ConditionalServiceError(
        "VALIDATION_ERROR",
        400,
        `Current node "${input.currentNodeId}" does not exist in DAG "${input.dagId}".`
      );
    }

    const resolvedHiddenFields = resolveHiddenFields(
      record.definition,
      input.hiddenFields,
      this.signingSecret
    );
    const contextMap = buildContextMap(input.answers, resolvedHiddenFields);
    const degradedMode = this.isDegradedMode(actor.tenantId);
    const cacheKey = computeEvaluationCacheKey(
      input.dagId,
      record.policyDigest,
      input.currentNodeId,
      degradedMode,
      contextMap
    );

    const cachedDecision = this.evaluationCache.get(cacheKey);
    const cacheHit = cachedDecision !== undefined;
    const decision =
      cachedDecision ?? this.computeBranchDecision(record.definition, currentNode, degradedMode, contextMap);

    if (!cacheHit) {
      this.evaluationCache.set(cacheKey, decision);
    }

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    if (cacheHit) {
      this.cachedLatenciesMs.push(latencyMs);
    } else {
      this.coldLatenciesMs.push(latencyMs);
    }

    const cloudEvent = buildCloudEvent<EvaluateBranchEventData>(
      `dag/${input.dagId}/node/${input.currentNodeId}`,
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        action: "evaluate_branch",
        dagId: input.dagId,
        tenantId: actor.tenantId,
        nextNodeId: decision.nextNodeId,
        degradedMode,
        policyDigest: record.policyDigest,
      },
      `${idempotencyKey}|${decision.nextNodeId ?? "end"}`
    );

    const result: EvaluateBranchResult = {
      dagId: input.dagId,
      tenantId: actor.tenantId,
      currentNodeId: input.currentNodeId,
      nextNodeId: decision.nextNodeId,
      matchedEdgeId: decision.matchedEdgeId,
      resolvedHiddenFields,
      degradedMode,
      cacheHit,
      latencyMs,
      policyDigest: record.policyDigest,
      idempotencyKey,
      deduplicated: false,
      cloudEvent,
    };

    this.evaluateIdempotency.set(dedupKey, result);
    return result;
  }

  public setDegradedMode(
    actor: ActorContext,
    enabled: boolean,
    idempotencyKey?: string
  ): SetDegradedModeResult {
    if (idempotencyKey !== undefined) {
      const cached = this.degradedIdempotency.get(`${actor.tenantId}:${idempotencyKey}`);
      if (cached !== undefined) {
        return {
          tenantId: cached.tenantId,
          degradedMode: cached.degradedMode,
          deduplicated: true,
          cloudEvent: cached.cloudEvent,
        };
      }
    }

    this.degradedByTenant.set(actor.tenantId, enabled);

    const cloudEvent = buildCloudEvent<DegradedModeEventData>(
      `tenant/${actor.tenantId}/degraded-mode`,
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        action: "set_degraded_mode",
        tenantId: actor.tenantId,
        degradedMode: enabled,
      },
      `${actor.tenantId}|${String(enabled)}|${idempotencyKey ?? "direct"}`
    );

    const result: SetDegradedModeResult = {
      tenantId: actor.tenantId,
      degradedMode: enabled,
      deduplicated: false,
      cloudEvent,
    };

    if (idempotencyKey !== undefined) {
      this.degradedIdempotency.set(`${actor.tenantId}:${idempotencyKey}`, result);
    }
    return result;
  }

  public isDegradedMode(tenantId: string): boolean {
    return this.degradedByTenant.get(tenantId) ?? false;
  }

  public listDags(actor: ActorContext): ListDagsResult {
    const tenantDags: RegisteredDagRecord[] = [];
    for (const record of this.dags.values()) {
      if (record.definition.tenantId === actor.tenantId) {
        tenantDags.push(record);
      }
    }
    const sortedDags = tenantDags.toSorted((a, b) => a.definition.dagId.localeCompare(b.definition.dagId));
    return {
      featureId: FEATURE_ID,
      contractTier: CONTRACT_TIER,
      tenantId: actor.tenantId,
      degradedMode: this.isDegradedMode(actor.tenantId),
      dags: sortedDags,
      telemetry: this.getLatencyTelemetry(),
    };
  }

  public deleteDag(actor: ActorContext, dagId: string): DeleteDagResult {
    this.getAuthorizedDagOrThrow(actor, dagId);
    this.dags.delete(dagId);
    this.clearEvaluationCacheForDag(dagId);

    const cloudEvent = buildCloudEvent<DeleteDagEventData>(
      `dag/${dagId}`,
      {
        featureId: FEATURE_ID,
        contractTier: CONTRACT_TIER,
        action: "delete_dag",
        dagId,
        tenantId: actor.tenantId,
      },
      `${actor.tenantId}|${dagId}|delete`
    );

    return {
      dagId,
      tenantId: actor.tenantId,
      deleted: true,
      cloudEvent,
    };
  }

  public getLatencyTelemetry(): LatencyTelemetry {
    const cachedP99Ms = computeP99(this.cachedLatenciesMs);
    const coldP99Ms = computeP99(this.coldLatenciesMs);
    return {
      sampleCount: this.cachedLatenciesMs.length + this.coldLatenciesMs.length,
      cachedSampleCount: this.cachedLatenciesMs.length,
      coldSampleCount: this.coldLatenciesMs.length,
      cachedP99Ms,
      coldP99Ms,
      cachedBudgetMs: LATENCY_BUDGET_CACHED_MS,
      coldBudgetMs: LATENCY_BUDGET_COLD_MS,
      withinSlo: cachedP99Ms < LATENCY_BUDGET_CACHED_MS && coldP99Ms < LATENCY_BUDGET_COLD_MS,
    };
  }

  private getAuthorizedDagOrThrow(actor: ActorContext, dagId: string): RegisteredDagRecord {
    const record = this.dags.get(dagId);
    if (record === undefined) {
      throw new ConditionalServiceError("NOT_FOUND", 404, `DAG "${dagId}" was not found.`);
    }
    if (record.definition.tenantId !== actor.tenantId) {
      throw new ConditionalServiceError(
        "FORBIDDEN",
        403,
        `Cross-tenant access to DAG "${dagId}" is forbidden.`
      );
    }
    return record;
  }

  private computeBranchDecision(
    definition: BranchingDagDefinition,
    currentNode: DagNode,
    degradedMode: boolean,
    contextMap: ReadonlyMap<string, FieldValue>
  ): CachedBranchDecision {
    if (degradedMode) {
      return {
        nextNodeId: resolveLinearFallbackNode(definition.nodes, currentNode.id),
        matchedEdgeId: null,
      };
    }

    const outgoingEdges = definition.edges
      .filter((edge) => edge.fromNodeId === currentNode.id)
      .toSorted((a, b) => a.priority - b.priority);

    for (const edge of outgoingEdges) {
      if (evaluateEdge(edge, contextMap)) {
        return {
          nextNodeId: edge.toNodeId,
          matchedEdgeId: edge.id,
        };
      }
    }

    return {
      nextNodeId: currentNode.defaultNextNodeId ?? null,
      matchedEdgeId: null,
    };
  }

  private clearEvaluationCacheForDag(dagId: string): void {
    const prefix = `${dagId}|`;
    for (const key of this.evaluationCache.keys()) {
      if (key.startsWith(prefix)) {
        this.evaluationCache.delete(key);
      }
    }
  }
}
