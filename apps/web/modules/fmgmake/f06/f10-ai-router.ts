export interface AiRoutingTraceRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly modelId: string;
  readonly tokensUsed: number;
  readonly latencyMs: number;
  readonly dlpRedactions: number;
  readonly deletedAt: Date | null;
}

export interface AiTokenBudgetRecord {
  readonly tenantId: string;
  readonly monthlyLimit: number;
  readonly tokensUsed: number;
}

export interface AiRouterRepository {
  getBudget(tenantId: string): Promise<AiTokenBudgetRecord | null>;
  incrementBudgetUsage(tenantId: string, deltaTokens: number): Promise<AiTokenBudgetRecord>;
  createTrace(record: AiRoutingTraceRecord): Promise<AiRoutingTraceRecord>;
  softDeleteTrace(tenantId: string, traceId: string, deletedAt: Date): Promise<boolean>;
  listActiveTraces(tenantId: string): Promise<readonly AiRoutingTraceRecord[]>;
  findTraceById(tenantId: string, id: string): Promise<AiRoutingTraceRecord | null>;
  listActiveTracesPaginated(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly AiRoutingTraceRecord[]; nextCursor: string | null }>;
  updateBudgetLimit(tenantId: string, monthlyLimit: number): Promise<AiTokenBudgetRecord>;
}

export class BudgetExceededError extends Error {
  readonly status = 429;
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;
const CARD_DIGITS_RE = /^\d{13,19}$/;

/**
 * Validates a 13–19 digit string using the standard Luhn checksum algorithm.
 */
export function isValidLuhn(digits: string): boolean {
  if (!CARD_DIGITS_RE.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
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

/**
 * Server-side token estimator preventing callers from under-reporting prompt sizes.
 */
export function estimatePromptTokens(prompt: string): number {
  const trimmed = prompt.trim();
  if (!trimmed) return 1;
  const charEst = Math.ceil(trimmed.length / 4);
  const wordEst = Math.ceil(trimmed.split(/\s+/).length * 1.3);
  return Math.max(1, charEst, wordEst);
}

export function redactPiiForDlp(input: string): { sanitized: string; redactionCount: number } {
  let count = 0;
  const replaceCount = (text: string, re: RegExp, label: string): string =>
    text.replace(re, () => {
      count += 1;
      return `[REDACTED_${label}]`;
    });

  let out = replaceCount(input, EMAIL_RE, "EMAIL");
  out = replaceCount(out, SSN_RE, "SSN");
  out = out.replace(CARD_RE, (match: string) => {
    const digits = match.replace(/[ -]/g, "");
    if (!isValidLuhn(digits)) {
      return match;
    }
    count += 1;
    return "[REDACTED_CARD]";
  });

  return { sanitized: out, redactionCount: count };
}

/**
 * R22-F10 (PR #51 Production Upgrade):
 * Fixes INC-03 token-budget refund exploit: `deleteTrace` soft-deletes the trace ONLY and
 * NEVER decrements `tokensUsed` in the immutable tenant budget ledger.
 * Enforces server-side token estimation, Luhn-validated DLP card redaction, and Pareto model selection.
 */
export class ProductionAiRouterService {
  constructor(private readonly repo: AiRouterRepository) {}

  selectParetoModel(priority: "cost" | "balanced" | "quality"): string {
    if (priority === "cost") return "gemini-2.5-flash-lite";
    if (priority === "quality") return "gemini-2.5-pro";
    return "gemini-2.5-flash";
  }

  async routePrompt(params: {
    traceId: string;
    tenantId: string;
    prompt: string;
    estimatedTokens?: number;
    priority: "cost" | "balanced" | "quality";
  }): Promise<{
    trace: AiRoutingTraceRecord;
    sanitizedPrompt: string;
    remainingTokens: number;
  }> {
    const started = performance.now();
    const billedTokens = Math.max(estimatePromptTokens(params.prompt), params.estimatedTokens ?? 0);
    const budget = await this.repo.getBudget(params.tenantId);
    if (budget && budget.tokensUsed + billedTokens > budget.monthlyLimit) {
      throw new BudgetExceededError("Tenant monthly AI token budget exceeded.");
    }

    const { sanitized, redactionCount } = redactPiiForDlp(params.prompt);
    const modelId = this.selectParetoModel(params.priority);
    const updatedBudget = await this.repo.incrementBudgetUsage(params.tenantId, billedTokens);
    const latencyMs = Math.max(0, Math.round(performance.now() - started));

    const trace = await this.repo.createTrace({
      id: params.traceId,
      tenantId: params.tenantId,
      modelId,
      tokensUsed: billedTokens,
      latencyMs,
      dlpRedactions: redactionCount,
      deletedAt: null,
    });

    return {
      trace,
      sanitizedPrompt: sanitized,
      remainingTokens: Math.max(0, updatedBudget.monthlyLimit - updatedBudget.tokensUsed),
    };
  }

  /**
   * Soft-deletes a routing trace while keeping the tenant's token budget ledger immutable.
   */
  async deleteTrace(tenantId: string, traceId: string, now = new Date()): Promise<boolean> {
    return this.repo.softDeleteTrace(tenantId, traceId, now);
  }

  async getTraceById(tenantId: string, id: string): Promise<AiRoutingTraceRecord | null> {
    return this.repo.findTraceById(tenantId, id);
  }

  async listTraces(
    tenantId: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{ items: readonly AiRoutingTraceRecord[]; nextCursor: string | null }> {
    return this.repo.listActiveTracesPaginated(tenantId, opts);
  }

  async updateBudgetLimit(tenantId: string, monthlyLimit: number): Promise<AiTokenBudgetRecord> {
    return this.repo.updateBudgetLimit(tenantId, monthlyLimit);
  }

  async getBudgetStatus(tenantId: string): Promise<AiTokenBudgetRecord | null> {
    return this.repo.getBudget(tenantId);
  }
}
