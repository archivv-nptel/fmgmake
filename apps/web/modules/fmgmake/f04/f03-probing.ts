export interface ProbingTurn {
  readonly role: "respondent" | "probe";
  readonly text: string;
  readonly timestampMs: number;
}

export interface ProbingSessionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly surveyId: string;
  readonly respondentId: string;
  readonly version: number;
  readonly status: "active" | "closed";
  readonly turns: readonly ProbingTurn[];
}

export interface ProbingRepository {
  getSession(tenantId: string, sessionId: string): Promise<ProbingSessionRecord | null>;
  saveSession(record: ProbingSessionRecord): Promise<ProbingSessionRecord>;
  listSessions(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly ProbingSessionRecord[]; nextCursor: string | null }>;
  deleteSession(tenantId: string, sessionId: string): Promise<boolean>;
}

export type ProbeGenerator = (tenantId: string, answerText: string) => Promise<string>;

export class ProbingConflictError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "ProbingConflictError";
  }
}

const MAX_TURNS_BEFORE_CLOSE = 10;
const SHORT_ANSWER_THRESHOLD = 25;
const PRICING_PATTERN = /\b(pric(?:e|ing|ey)|cost(?:s|ly)?|expensive|cheap|value|fee|budget|plan)\b/i;
const ISSUE_PATTERN =
  /\b(slow|slower|bug|bugs|buggy|error|errors|crash|crashed|broken|lag|laggy|fail|failed)\b/i;

export async function generateAdaptiveProbe(_tenantId: string, answerText: string): Promise<string> {
  const trimmed = answerText.trim();
  if (trimmed.length < SHORT_ANSWER_THRESHOLD) {
    return "Could you share a concrete example to help illustrate what you mean?";
  }
  if (PRICING_PATTERN.test(trimmed)) {
    return "How does the current pricing compare to the value you are getting from it?";
  }
  if (ISSUE_PATTERN.test(trimmed)) {
    return "Could you describe how to reproduce that issue and how strongly it impacts your workflow?";
  }
  return "Could you elaborate further on what mattered most in that experience?";
}

/**
 * R22-F03 (PR #44 Production Upgrade):
 * Fixes PR #44 global `degradedMode` & latency cross-tenant leak by strictly scoping
 * degraded state per tenant, enforces optimistic `expectedVersion` 409 conflicts,
 * and supports a pluggable LLM probe generator.
 */
export class ProductionProbingService {
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repo: ProbingRepository,
    private readonly generateProbe: ProbeGenerator
  ) {}

  setTenantDegradedMode(tenantId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(tenantId);
    } else {
      this.degradedTenants.delete(tenantId);
    }
  }

  isTenantDegraded(tenantId: string): boolean {
    return this.degradedTenants.has(tenantId);
  }

  async createSession(params: {
    tenantId: string;
    surveyId: string;
    respondentId: string;
    id?: string;
  }): Promise<ProbingSessionRecord> {
    const record: ProbingSessionRecord = {
      id: params.id ?? crypto.randomUUID(),
      tenantId: params.tenantId,
      surveyId: params.surveyId,
      respondentId: params.respondentId,
      version: 1,
      status: "active",
      turns: [],
    };
    return this.repo.saveSession(record);
  }

  async listSessions(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly ProbingSessionRecord[]; nextCursor: string | null }> {
    return this.repo.listSessions(tenantId, opts);
  }

  async getSession(tenantId: string, sessionId: string): Promise<ProbingSessionRecord | null> {
    const existing = await this.repo.getSession(tenantId, sessionId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    return existing;
  }

  async updateSessionStatus(
    tenantId: string,
    sessionId: string,
    status: "active" | "closed"
  ): Promise<ProbingSessionRecord | null> {
    const existing = await this.repo.getSession(tenantId, sessionId);
    if (!existing || existing.tenantId !== tenantId) {
      return null;
    }
    const updated: ProbingSessionRecord = {
      ...existing,
      version: existing.version + 1,
      status,
    };
    return this.repo.saveSession(updated);
  }

  async deleteSession(tenantId: string, sessionId: string): Promise<boolean> {
    return this.repo.deleteSession(tenantId, sessionId);
  }

  async submitTurn(params: {
    tenantId: string;
    sessionId: string;
    expectedVersion: number;
    answerText: string;
    nowMs: number;
  }): Promise<ProbingSessionRecord> {
    const existing = await this.repo.getSession(params.tenantId, params.sessionId);
    if (!existing || existing.tenantId !== params.tenantId) {
      throw new Error("Session not found in tenant scope.");
    }
    if (existing.status === "closed") {
      throw new Error("Session is closed.");
    }
    if (existing.version !== params.expectedVersion) {
      throw new ProbingConflictError(
        `Version conflict: expected ${params.expectedVersion}, actual ${existing.version}.`
      );
    }

    const followUp = this.degradedTenants.has(params.tenantId)
      ? "Could you share one more specific detail?"
      : await this.generateProbe(params.tenantId, params.answerText);

    const nextTurns: readonly ProbingTurn[] = [
      ...existing.turns,
      { role: "respondent", text: params.answerText, timestampMs: params.nowMs },
      { role: "probe", text: followUp, timestampMs: params.nowMs + 1 },
    ];

    const updated: ProbingSessionRecord = {
      ...existing,
      version: existing.version + 1,
      status: nextTurns.length >= MAX_TURNS_BEFORE_CLOSE ? "closed" : existing.status,
      turns: nextTurns,
    };
    return this.repo.saveSession(updated);
  }
}
