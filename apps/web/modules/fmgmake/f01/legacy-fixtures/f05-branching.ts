import { derivePurposeKeyHex, signHmacSha256, verifyHmacSha256 } from "@/modules/fmgmake/crypto";

export type BranchLeafOperator = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "in";

export interface BranchLeafPredicate {
  readonly field: string;
  readonly operator: BranchLeafOperator;
  readonly value: string | number | readonly string[];
}

export type BranchPredicate =
  | BranchLeafPredicate
  | { readonly op: "and"; readonly rules: readonly BranchPredicate[] }
  | { readonly op: "or"; readonly rules: readonly BranchPredicate[] }
  | { readonly op: "not"; readonly rule: BranchPredicate };

export interface BranchEdge {
  readonly from: string;
  readonly to: string;
  readonly field?: string;
  readonly equals?: string;
  readonly predicate?: BranchPredicate;
}

export interface BranchDagRecord {
  readonly tenantId: string;
  readonly dagId: string;
  readonly nodes: readonly string[];
  readonly edges: readonly BranchEdge[];
}

export interface BranchDagRepository {
  saveDag(record: BranchDagRecord): Promise<BranchDagRecord>;
  getDag(tenantId: string, dagId: string): Promise<BranchDagRecord | null>;
  listDags(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly BranchDagRecord[]; nextCursor: string | null }>;
  deleteDag(tenantId: string, dagId: string): Promise<boolean>;
}

function evaluateNumericOperator(
  operator: "gt" | "gte" | "lt" | "lte",
  actual: string | number,
  expected: string | number | readonly string[]
): boolean {
  if (Array.isArray(expected)) return false;
  const lhs = Number(actual);
  const rhs = Number(expected);
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return false;
  if (operator === "gt") return lhs > rhs;
  if (operator === "gte") return lhs >= rhs;
  if (operator === "lt") return lhs < rhs;
  return lhs <= rhs;
}

function evaluateLeafPredicate(
  predicate: BranchLeafPredicate,
  answers: Record<string, string | number>
): boolean {
  const actual = answers[predicate.field];
  if (actual === undefined) return false;
  switch (predicate.operator) {
    case "eq":
      return !Array.isArray(predicate.value) && String(actual) === String(predicate.value);
    case "neq":
      return !Array.isArray(predicate.value) && String(actual) !== String(predicate.value);
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return evaluateNumericOperator(predicate.operator, actual, predicate.value);
    case "contains":
      return !Array.isArray(predicate.value) && String(actual).includes(String(predicate.value));
    case "in":
      return Array.isArray(predicate.value) && predicate.value.includes(String(actual));
  }
}

export function evaluateBranchPredicate(
  predicate: BranchPredicate,
  answers: Record<string, string | number>
): boolean {
  if ("op" in predicate) {
    if (predicate.op === "and") {
      return predicate.rules.every((rule) => evaluateBranchPredicate(rule, answers));
    }
    if (predicate.op === "or") {
      return predicate.rules.some((rule) => evaluateBranchPredicate(rule, answers));
    }
    return !evaluateBranchPredicate(predicate.rule, answers);
  }
  return evaluateLeafPredicate(predicate, answers);
}

export function hasCycle(nodes: readonly string[], edges: readonly BranchEdge[]): boolean {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n, 0);
    adj.set(n, []);
  }
  for (const e of edges) {
    if (!inDegree.has(e.from) || !inDegree.has(e.to)) {
      throw new Error(`Branching edge references unknown node: ${e.from} -> ${e.to}`);
    }
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }
  const queue = [...nodes.filter((n) => (inDegree.get(n) ?? 0) === 0)];
  let visited = 0;
  while (queue.length > 0) {
    const curr = queue.shift();
    if (curr === undefined) break;
    visited += 1;
    for (const next of adj.get(curr) ?? []) {
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  return visited !== nodes.length;
}

/**
 * R22-F05 (PR #46 Production Upgrade):
 * Fixes PR #46 weak FNV-1a hidden-field signing with real WebCrypto HMAC-SHA256
 * using a domain-separated derived key, validates edge node membership alongside
 * cycle checks, supports compound branching predicates, and keys DAGs by composite
 * (tenantId, dagId) to eliminate cross-tenant ID collisions.
 */
export class ProductionBranchingService {
  constructor(
    private readonly repo: BranchDagRepository,
    private readonly signingSecret: string
  ) {}

  async registerDag(record: BranchDagRecord): Promise<BranchDagRecord> {
    if (hasCycle(record.nodes, record.edges)) {
      throw new Error("Branching graph contains a cycle.");
    }
    return this.repo.saveDag(record);
  }

  async getDag(tenantId: string, dagId: string): Promise<BranchDagRecord | null> {
    return this.repo.getDag(tenantId, dagId);
  }

  async listDags(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly BranchDagRecord[]; nextCursor: string | null }> {
    return this.repo.listDags(tenantId, opts);
  }

  async updateDag(record: BranchDagRecord): Promise<BranchDagRecord> {
    if (hasCycle(record.nodes, record.edges)) {
      throw new Error("Branching graph contains a cycle.");
    }
    return this.repo.saveDag(record);
  }

  async deleteDag(tenantId: string, dagId: string): Promise<boolean> {
    return this.repo.deleteDag(tenantId, dagId);
  }

  async signHiddenFields(tenantId: string, dagId: string, fields: Record<string, string>): Promise<string> {
    const derivedKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    const keys = Object.keys(fields).sort();
    const canonical = keys.map((k) => `${k}=${fields[k]}`).join("&");
    return signHmacSha256(derivedKey, `${tenantId}:${dagId}:${canonical}`);
  }

  async verifyHiddenFields(
    tenantId: string,
    dagId: string,
    fields: Record<string, string>,
    signatureHex: string
  ): Promise<boolean> {
    const derivedKey = await derivePurposeKeyHex(this.signingSecret, "hmac-signing");
    const keys = Object.keys(fields).sort();
    const canonical = keys.map((k) => `${k}=${fields[k]}`).join("&");
    return verifyHmacSha256(derivedKey, `${tenantId}:${dagId}:${canonical}`, signatureHex);
  }

  async evaluateNextNode(
    tenantId: string,
    dagId: string,
    currentNode: string,
    answers: Record<string, string | number>
  ): Promise<string | null> {
    const dag = await this.repo.getDag(tenantId, dagId);
    if (!dag || dag.tenantId !== tenantId) return null;
    const match = dag.edges.find((e) => {
      if (e.from !== currentNode) return false;
      if (e.predicate) return evaluateBranchPredicate(e.predicate, answers);
      return e.field !== undefined && String(answers[e.field] ?? "") === String(e.equals ?? "");
    });
    return match ? match.to : null;
  }
}
